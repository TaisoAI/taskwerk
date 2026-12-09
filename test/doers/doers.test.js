import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PiDoer, SweDoer, ScriptedModel } from '../../src/doers/index.js';
import { Supervisor } from '../../src/supervisor/supervisor.js';
import { createTestDatabase } from '../helpers/database-test-helper.js';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'twrk-doer-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'math.js'), 'export const add = (a, b) => a - b;\n');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fence = cmd => `THOUGHT: next step.\n\n\`\`\`mswea_bash_command\n${cmd}\n\`\`\``;

describe('PiDoer', () => {
  it('reads, edits, writes and finishes when the model stops calling tools', async () => {
    const model = new ScriptedModel([
      { toolCalls: [{ name: 'read', args: { path: 'src/math.js' } }] },
      {
        toolCalls: [
          {
            name: 'edit',
            args: { path: 'src/math.js', edits: [{ oldText: 'a - b', newText: 'a + b' }] },
          },
          { name: 'write', args: { path: 'NOTES.md', content: '# fixed add\n' } },
        ],
      },
      { toolCalls: [{ name: 'bash', args: { command: 'cat src/math.js' } }] },
      { text: 'Fixed add() in src/math.js and wrote NOTES.md.' },
    ]);
    const events = [];
    const doer = new PiDoer({ model, cwd: dir });
    doer.on('tool_execution_end', e => events.push(e.tool));

    const result = await doer.run('fix add');

    expect(result.status).toBe('completed');
    expect(result.summary).toContain('Fixed add()');
    expect(events).toEqual(['read', 'edit', 'write', 'bash']);
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf-8')).toContain('a + b');
    expect(existsSync(join(dir, 'NOTES.md'))).toBe(true);
    // The read result went back to the model as a tool message.
    const toolMsg = model.calls[1].messages.find(m => m.role === 'tool');
    expect(toolMsg.content).toContain('a - b');
    // Tools were offered in OpenAI function shape.
    expect(model.calls[0].tools.map(t => t.function.name)).toEqual([
      'read',
      'write',
      'edit',
      'bash',
    ]);
  });

  it('reports edit errors to the model instead of throwing', async () => {
    const model = new ScriptedModel([
      {
        toolCalls: [
          {
            name: 'edit',
            args: { path: 'src/math.js', edits: [{ oldText: 'nope', newText: 'x' }] },
          },
        ],
      },
      { text: 'gave up' },
    ]);
    const doer = new PiDoer({ model, cwd: dir });
    await doer.run('x');
    const toolMsg = model.calls[1].messages.find(m => m.role === 'tool');
    expect(toolMsg.content).toMatch(/^Error: .*not found/);
  });

  it('refuses paths outside the workspace even without a supervisor', async () => {
    const model = new ScriptedModel([
      { toolCalls: [{ name: 'write', args: { path: '../escape.txt', content: 'x' } }] },
      { text: 'ok' },
    ]);
    await new PiDoer({ model, cwd: dir }).run('x');
    expect(existsSync(join(dir, '..', 'escape.txt'))).toBe(false);
  });
});

describe('SweDoer', () => {
  it('runs one command per step and submits with the sentinel', async () => {
    const model = new ScriptedModel([
      { text: fence('cat src/math.js') },
      { text: fence("sed -i.bak 's/a - b/a + b/' src/math.js && rm src/math.js.bak") },
      { text: fence('echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT && echo "fixed add"') },
    ]);
    const result = await new SweDoer({ model, cwd: dir }).run('fix add');
    expect(result.status).toBe('completed');
    expect(result.summary).toBe('fixed add');
    expect(result.steps).toBe(3);
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf-8')).toContain('a + b');
    const obs = model.calls[1].messages.at(-1).content;
    expect(obs).toContain('<returncode>0</returncode>');
    expect(obs).toContain('a - b');
  });

  it('sends a format error when a reply has zero or several actions, then gives up after 3', async () => {
    const model = new ScriptedModel([
      { text: 'no action here' },
      { text: `${fence('ls')}\n${fence('pwd')}` },
      { text: 'still nothing' },
    ]);
    const result = await new SweDoer({ model, cwd: dir }).run('x');
    expect(result.status).toBe('error');
    expect(result.reason).toBe('RepeatedFormatError');
    expect(model.calls[1].messages.at(-1).content).toContain('expected exactly 1 action, found 0');
    expect(model.calls[2].messages.at(-1).content).toContain('found 2');
  });

  it('stops at the step limit', async () => {
    const model = new ScriptedModel(Array.from({ length: 10 }, () => ({ text: fence('ls') })));
    const result = await new SweDoer({ model, cwd: dir, stepLimit: 2 }).run('x');
    expect(result.status).toBe('step_limit');
  });
});

describe('Supervisor', () => {
  let db;
  let api;
  beforeEach(() => {
    db = createTestDatabase();
    api = new TaskwerkAPI(db.database);
  });
  afterEach(() => db.cleanup());

  it('records the run on the task (note, timeline, doer_runs) without changing status', async () => {
    const task = await api.createTask({ name: 'Fix add', created_by: 'test' });
    const sup = new Supervisor({
      cwd: dir,
      api,
      taskId: task.id,
      doerName: 'pi',
      ledgerDir: join(dir, '.taskwerk', 'runs'),
    });
    const model = new ScriptedModel([
      {
        toolCalls: [
          {
            name: 'edit',
            args: { path: 'src/math.js', edits: [{ oldText: 'a - b', newText: 'a + b' }] },
          },
        ],
      },
      { text: 'done' },
    ]);
    const doer = new PiDoer({ model, cwd: dir, hooks: sup.hooks });

    await sup.start({ instruction: 'fix', model: 'scripted' });
    // Status belongs to the ledger (claim/submit/release), not the supervisor.
    expect(api.getTask(task.id).status).toBe('todo');

    const report = await sup.finish(await doer.run('fix'));
    expect(report.status).toBe('completed');
    expect(report.filesChanged.modified).toEqual(['src/math.js']);

    const after = api.getTask(task.id);
    expect(after.status).toBe('todo');
    expect(after.metadata.doer_runs.at(-1)).toMatchObject({ status: 'completed', files: 1 });
    const notes = db.database
      .getDB()
      .prepare('SELECT note FROM task_notes WHERE task_id = ?')
      .all(task.id);
    expect(notes[0].note).toContain('~ src/math.js');
    const timeline = api.getTaskTimeline(task.id).map(e => e.action);
    expect(timeline).toEqual(
      expect.arrayContaining(['doer_started', 'doer_changed_files', 'doer_completed'])
    );

    // Ledger is append-only JSONL with every decision.
    const files = readdirSync(join(dir, '.taskwerk', 'runs'));
    const lines = readFileSync(join(dir, '.taskwerk', 'runs', files[0]), 'utf-8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    expect(lines[0].type).toBe('run_start');
    expect(
      lines.some(l => l.type === 'decision' && l.tool === 'edit' && l.decision === 'allow')
    ).toBe(true);
    expect(lines.at(-1).type).toBe('run_end');
  });

  it('blocks a denied call before the doer runs it, and tells the model why', async () => {
    const sup = new Supervisor({ cwd: dir, policy: { mode: 'read-only' } });
    const model = new ScriptedModel([
      { toolCalls: [{ name: 'write', args: { path: 'src/math.js', content: 'hacked' } }] },
      { text: 'ok, cannot write' },
    ]);
    const result = await new PiDoer({ model, cwd: dir, hooks: sup.hooks }).run('x');
    expect(result.status).toBe('completed');
    expect(readFileSync(join(dir, 'src', 'math.js'), 'utf-8')).toContain('a - b');
    expect(model.calls[1].messages.find(m => m.role === 'tool').content).toContain(
      'Blocked by taskwerk supervisor'
    );
    expect(sup.stats.denied).toBe(1);
  });

  it('applies the same policy to the swe doer and denies approval-needing calls without a human', async () => {
    const sup = new Supervisor({ cwd: dir, policy: { mode: 'auto' } });
    const model = new ScriptedModel([
      { text: fence('curl -s https://example.com') },
      { text: fence('echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT && echo "skipped"') },
    ]);
    const result = await new SweDoer({ model, cwd: dir, hooks: sup.hooks }).run('x');
    expect(result.status).toBe('completed');
    const obs = model.calls[1].messages.at(-1).content;
    expect(obs).toContain('Blocked by taskwerk supervisor');
    expect(obs).toContain('non-interactive');
  });

  it('asks the human callback and honours "always" for the rest of the run', async () => {
    const asked = [];
    const sup = new Supervisor({
      cwd: dir,
      policy: { mode: 'ask' },
      ask: async event => {
        asked.push(event.args.command);
        return 'always';
      },
    });
    const model = new ScriptedModel([
      { text: fence('node -e "1"') },
      { text: fence('node -e "2"') },
      { text: fence('echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT') },
    ]);
    await new SweDoer({ model, cwd: dir, hooks: sup.hooks }).run('x');
    expect(asked).toEqual(['node -e "1"']);
    expect(sup.stats.approvals).toBe(1);
  });

  it('catches an out-of-scope write the classifier missed and halts the run', async () => {
    const sup = new Supervisor({ cwd: dir, policy: { mode: 'auto', allowPaths: ['src/**'] } });
    // Classified as exec (allowed), but it writes outside src/.
    const sneaky = `node -e "require('fs').writeFileSync('README.md','x')"`;
    const model = new ScriptedModel([
      { toolCalls: [{ name: 'bash', args: { command: sneaky } }] },
      { toolCalls: [{ name: 'bash', args: { command: 'ls' } }] },
      { text: 'done' },
    ]);
    const result = await new PiDoer({ model, cwd: dir, hooks: sup.hooks }).run('x');
    const report = sup.report(result);
    expect(result.status).toBe('halted');
    expect(report.status).toBe('halted');
    expect(report.violations[0]).toContain('README.md');
    expect(model.calls.length).toBe(1);
  });

  it('steers on repeated identical calls and halts if they continue', async () => {
    const sup = new Supervisor({ cwd: dir, limits: { repeatWarn: 2, repeatHalt: 3 } });
    const model = new ScriptedModel(Array.from({ length: 6 }, () => ({ text: fence('ls src') })));
    const result = await new SweDoer({ model, cwd: dir, hooks: sup.hooks }).run('x');
    expect(result.status).toBe('halted');
    expect(result.reason).toContain('repeated 3 times');
    const steered = model.calls[2].messages.some(
      m => m.role === 'user' && m.content.includes('[taskwerk supervisor]')
    );
    expect(steered).toBe(true);
  });

  it('records failed runs with their reason and extra fields', async () => {
    const task = await api.createTask({ name: 'Doomed', created_by: 'test' });
    const sup = new Supervisor({ cwd: dir, api, taskId: task.id, doerName: 'swe' });
    await sup.start({ instruction: 'x' });
    await sup.finish({ status: 'step_limit', reason: 'LimitsExceeded', steps: 5 }, { attempt: 2 });
    expect(api.getTask(task.id).metadata.doer_runs.at(-1)).toMatchObject({
      status: 'step_limit',
      reason: 'LimitsExceeded',
      attempt: 2,
    });
  });
});
