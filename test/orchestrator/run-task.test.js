import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ScriptedModel } from '../../src/doers/index.js';
import { createTestDatabase } from '../helpers/database-test-helper.js';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';
import { Ledger } from '../../src/ledger/index.js';
import { TaskRunner, orchestrate } from '../../src/orchestrator/index.js';
import { applyPatch } from '../../src/supervisor/worktree.js';

const BUGGY = 'export const add = (a, b) => a - b;\n';
const FIX = {
  name: 'edit',
  args: { path: 'src/math.js', edits: [{ oldText: 'a - b', newText: 'a + b' }] },
};
const VERIFY = 'grep -q "a + b" src/math.js';

let dir;
let db;
let api;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'twrk-run-')));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'math.js'), BUGGY);
  db = createTestDatabase();
  api = new TaskwerkAPI(db.database);
});
afterEach(() => {
  db.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

// Throwaway fixture repo in the OS temp dir (needs one commit so worktrees have a HEAD).
function initRepo() {
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-q');
  g('add', '-A');
  g(
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'fixture'
  );
}

const runner = (script, opts = {}) =>
  new TaskRunner({
    api,
    cwd: dir,
    model: new ScriptedModel(script),
    doer: 'pi',
    isolate: false,
    ...opts,
  });

describe('TaskRunner (in place)', () => {
  it('claims, runs, verifies with its own command and submits for review', async () => {
    const task = await api.createTask({ name: 'Fix add' });
    const r = runner([{ toolCalls: [FIX] }, { text: 'Fixed add.' }], { verify: VERIFY });
    const result = await r.run(task.id);

    expect(result.outcome).toBe('review');
    const after = api.getTask(task.id);
    expect(after).toMatchObject({ status: 'review', claimed_by: null });
    expect(after.metadata.review).toMatchObject({
      by: '@doer-pi',
      summary: 'Fixed add.',
      verify: { command: VERIFY, passed: true, source: 'user' },
    });
    const actions = api.getTaskTimeline(task.id).map(e => e.action);
    expect(actions).toEqual(expect.arrayContaining(['claimed', 'doer_started', 'submitted']));
  });

  it('feeds a failed verification back to the doer and retries', async () => {
    const task = await api.createTask({ name: 'Fix add' });
    const model = new ScriptedModel([
      { text: 'Looks fine to me.' },
      { toolCalls: [FIX] },
      { text: 'Now fixed.' },
    ]);
    const r = new TaskRunner({ api, cwd: dir, model, isolate: false, verify: VERIFY, retries: 1 });
    const result = await r.run(task.id);

    expect(result.outcome).toBe('review');
    const retryPrompt = model.calls[1].messages.at(-1).content;
    expect(retryPrompt).toContain(`verification command \`${VERIFY}\` and it failed`);
    const runs = api.getTask(task.id).metadata.doer_runs;
    expect(runs.map(x => x.verify.passed)).toEqual([false, true]);
  });

  it('returns the task to todo when verification keeps failing, and remembers why', async () => {
    const task = await api.createTask({ name: 'Fix add' });
    const r = runner([{ text: 'done' }, { text: 'still done' }], { verify: VERIFY, retries: 1 });
    const result = await r.run(task.id);

    expect(result.outcome).toBe('failed');
    expect(api.getTask(task.id)).toMatchObject({ status: 'todo', claimed_by: null });
    expect(new Ledger(api).briefing(task.id)).toContain('verification failed');
  });

  it('blocks the task when the supervisor halts the run', async () => {
    const task = await api.createTask({ name: 'Sneaky' });
    const sneaky = {
      name: 'bash',
      args: { command: `node -e "require('fs').writeFileSync('secret.txt','x')"` },
    };
    const r = runner([{ toolCalls: [sneaky] }, { text: 'done' }], { allowPaths: ['src/**'] });
    const result = await r.run(task.id);
    expect(result.outcome).toBe('failed');
    expect(api.getTask(task.id).status).toBe('blocked');
  });

  it('will not run a planner-written verify command that is not read or test', async () => {
    const task = await api.createTask({
      name: 'X',
      metadata: { verify: 'rm -rf build && npm test' },
    });
    const result = await runner([{ text: 'ok' }]).run(task.id);
    expect(result.outcome).toBe('review');
    expect(api.getTask(task.id).metadata.review.verify_skipped).toMatch(/not run \(rm is write\)/);
  });

  it('skips a task another agent holds', async () => {
    const task = await api.createTask({ name: 'Taken' });
    await new Ledger(api).claim(task.id, 'someone-else');
    const result = await runner([]).run(task.id);
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'claimed by someone-else' });
  });
});

describe('TaskRunner (isolated worktree)', () => {
  it("leaves the checkout untouched and saves only the doer's changes as a patch", async () => {
    initRepo();
    // Uncommitted user work: carried into the worktree, but not part of the patch.
    writeFileSync(join(dir, 'README.md'), 'user notes\n');
    const task = await api.createTask({ name: 'Fix add' });
    const r = new TaskRunner({
      api,
      cwd: dir,
      model: new ScriptedModel([
        { toolCalls: [{ name: 'read', args: { path: 'README.md' } }] },
        { toolCalls: [FIX, { name: 'write', args: { path: 'src/new.js', content: 'x\n' } }] },
        { text: 'done' },
      ]),
      verify: VERIFY,
    });
    const result = await r.run(task.id);

    expect(result.outcome).toBe('review');
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf8')).toBe(BUGGY);
    expect(existsSync(join(dir, 'src', 'new.js'))).toBe(false);
    const patch = readFileSync(result.patchFile, 'utf8');
    expect(patch).toContain('+export const add = (a, b) => a + b;');
    expect(patch).toContain('src/new.js');
    expect(patch).not.toContain('user notes');
    // Worktree is cleaned up.
    expect(
      execFileSync('git', ['worktree', 'list'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')
    ).toHaveLength(1);

    expect(applyPatch(dir, patch).ok).toBe(true);
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf8')).toContain('a + b');
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('user notes\n');
  });

  it('auto-accepts verified work and walks a dependency chain', async () => {
    initRepo();
    const root = await api.createTask({ name: 'Feature' });
    const ledger = new Ledger(api);
    const [a, b] = await ledger.createSubtree(
      root.id,
      [
        { key: 'a', name: 'Fix add' },
        { key: 'b', name: 'Add sub', depends_on: ['a'] },
      ],
      { by: 'test' }
    );
    const model = new ScriptedModel([
      { toolCalls: [FIX] },
      { text: 'fixed' },
      // Second task sees the first task's accepted change in its fresh worktree.
      {
        toolCalls: [
          {
            name: 'edit',
            args: {
              path: 'src/math.js',
              edits: [
                { oldText: 'a + b;', newText: 'a + b;\nexport const sub = (a, b) => a - b;' },
              ],
            },
          },
        ],
      },
      { text: 'added sub' },
    ]);
    const r = new TaskRunner({
      api,
      cwd: dir,
      model,
      verify: 'node -e "process.exit(0)"',
      autoAccept: true,
    });
    const summary = await orchestrate({ runner: r, root: root.id });

    expect(summary.results.map(x => [x.task.id, x.outcome])).toEqual([
      [a.id, 'accepted'],
      [b.id, 'accepted'],
    ]);
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf8')).toContain('export const sub');
    expect(api.getTask(root.id).status).toBe('done'); // rolled up
    expect(
      execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')
    ).toHaveLength(1);
  });
});
