import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createTestDatabase } from '../helpers/database-test-helper.js';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';
import { Ledger, NEEDS_PLAN_TAG, renderTree } from '../../src/ledger/index.js';
import { MigrationRunner } from '../../src/db/migrations.js';
import { SCHEMA_SQL } from '../../src/db/schema.js';

let db;
let api;
let ledger;
beforeEach(() => {
  db = createTestDatabase();
  api = new TaskwerkAPI(db.database);
  ledger = new Ledger(api);
});
afterEach(() => db.cleanup());

const ids = list => list.map(t => t.id);

async function plan(parent, items) {
  return ledger.createSubtree(parent, items, { by: 'test' });
}

describe('Ledger tree and ready queue', () => {
  it("only offers leaves whose dependencies (and ancestors' dependencies) are closed", async () => {
    const root = await api.createTask({ name: 'Feature' });
    const [a, b, c] = await plan(root.id, [
      { key: 'a', name: 'Schema' },
      { key: 'b', name: 'API', depends_on: ['a'] },
      { key: 'c', name: 'UI', depends_on: ['b'], leaf: false },
    ]);
    expect(a.id).toBe(`${root.id}.1`);
    // Nested decomposition: subtasks of subtasks.
    const [c1] = await plan(c.id, [{ name: 'Form' }]);
    expect(c1.id).toBe(`${c.id}.1`);

    expect(ids(ledger.ready())).toEqual([a.id]);
    await ledger.claim(a.id, 'agent-1');
    await ledger.submit(a.id, 'agent-1', { summary: 'added table' });
    // Review is not done: dependents stay blocked.
    expect(ids(ledger.ready())).toEqual([]);
    await ledger.accept(a.id);
    expect(ids(ledger.ready())).toEqual([b.id]);
    await ledger.accept(b.id);
    // c1 inherits c's dependency on b; c itself has an open child so is not a leaf.
    expect(ids(ledger.ready())).toEqual([c1.id]);
  });

  it('tags non-leaves needs-plan and keeps them out of the ready queue until planned', async () => {
    const root = await api.createTask({ name: 'Big' });
    const [x] = await plan(root.id, [{ name: 'Huge thing', leaf: false }]);
    expect(api.getTaskTags(x.id)).toContain(NEEDS_PLAN_TAG);
    expect(ids(ledger.ready())).toEqual([]);
    await plan(x.id, [{ name: 'Small part' }]);
    expect(api.getTaskTags(x.id)).not.toContain(NEEDS_PLAN_TAG);
    expect(ids(ledger.ready())).toEqual([`${x.id}.1`]);
  });

  it('validates plans before writing anything', async () => {
    const root = await api.createTask({ name: 'R' });
    await expect(
      plan(root.id, [
        { key: 'a', name: 'A', depends_on: ['b'] },
        { key: 'b', name: 'B', depends_on: ['a'] },
      ])
    ).rejects.toThrow(/cycle/);
    await expect(plan(root.id, [{ key: 'a', name: 'A', depends_on: ['zzz'] }])).rejects.toThrow(
      /unknown key/
    );
    expect(api.getSubtasks(root.id)).toHaveLength(0);
  });

  it('rejects dependency cycles in the API', async () => {
    const a = await api.createTask({ name: 'A' });
    const b = await api.createTask({ name: 'B' });
    const c = await api.createTask({ name: 'C' });
    await api.addTaskDependency(b.id, a.id);
    await api.addTaskDependency(c.id, b.id);
    await expect(api.addTaskDependency(a.id, c.id)).rejects.toThrow(/Circular/);
  });

  it('renders the tree with ready, claim and dependency flags', async () => {
    const root = await api.createTask({ name: 'Root' });
    const [a] = await plan(root.id, [
      { key: 'a', name: 'First' },
      { key: 'b', name: 'Second', depends_on: ['a'] },
    ]);
    await ledger.claim(a.id, 'bob');
    const text = renderTree(ledger.tree(root.id)).join('\n');
    expect(text).toContain(`${a.id} First  (claimed by bob)`);
    expect(text).toContain(`after ${a.id}`);
  });
});

describe('Ledger claims', () => {
  it('lets only one agent hold a task', async () => {
    const t = await api.createTask({ name: 'Leaf' });
    expect(await ledger.claim(t.id, 'a1')).toBe(true);
    expect(await ledger.claim(t.id, 'a2')).toBe(false);
    expect(await ledger.claim(t.id, 'a1')).toBe(true); // re-claim by holder is fine
    expect(api.getTask(t.id)).toMatchObject({ status: 'in-progress', claimed_by: 'a1' });
  });

  it('frees expired claims', async () => {
    const t = await api.createTask({ name: 'Leaf' });
    await ledger.claim(t.id, 'a1');
    api
      .getDatabase()
      .prepare("UPDATE tasks SET claimed_at = datetime('now', '-3 hours') WHERE id = ?")
      .run(t.id);
    expect(await ledger.claim(t.id, 'a2')).toBe(true);
    expect(api.getTask(t.id).claimed_by).toBe('a2');
  });

  it('does not take a task a human started by hand', async () => {
    const t = await api.createTask({ name: 'Mine', status: 'in-progress' });
    expect(await ledger.claim(t.id, 'agent')).toBe(false);
  });
});

describe('Ledger review, rollup and briefing', () => {
  it('rolls a parent up when its last child is accepted, and not when all were cancelled', async () => {
    const root = await api.createTask({ name: 'Root' });
    const [a, b] = await plan(root.id, [{ name: 'A' }, { name: 'B' }]);
    await api.updateTask(a.id, { status: 'cancelled' });
    expect(await ledger.accept(b.id)).toEqual([root.id]);
    expect(api.getTask(root.id).status).toBe('done');

    const other = await api.createTask({ name: 'Other' });
    const [c] = await plan(other.id, [{ name: 'C' }]);
    await api.updateTask(c.id, { status: 'cancelled' });
    expect(await ledger.rollup(other.id)).toEqual([]);
    // A decomposed parent whose work is finished is never offered as a leaf.
    expect(ids(ledger.ready())).not.toContain(other.id);
  });

  it('reject drops the submission and feeds the feedback into the next briefing', async () => {
    const root = await api.createTask({ name: 'Auth', description: 'Add login' });
    const [dep, t] = await plan(root.id, [
      { key: 'd', name: 'Token helper' },
      { key: 't', name: 'Login route', depends_on: ['d'], verify: 'npm test' },
    ]);
    await ledger.claim(dep.id, 'x');
    await ledger.submit(dep.id, 'x', { summary: 'signToken() in src/token.js' });
    await ledger.accept(dep.id);

    await ledger.claim(t.id, 'x');
    await ledger.submit(t.id, 'x', { summary: 'route added', evidence: { patch: '/tmp/p' } });
    await ledger.reject(t.id, 'human', 'missing rate limit');
    const after = api.getTask(t.id);
    expect(after.status).toBe('todo');
    expect(after.metadata.review).toBeUndefined();

    const brief = ledger.briefing(t.id);
    expect(brief).toContain(`${root.id} Auth — Add login`);
    expect(brief).toContain('signToken() in src/token.js');
    expect(brief).toContain('rejected it: missing rate limit');
    expect(brief).toContain('`npm test`');
  });
});

describe('migration 004 (task ledger)', () => {
  it('rebuilds an old tasks table to allow review and claims without losing rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'twrk-mig-'));
    try {
      const raw = new Database(join(dir, 'old.db'));
      raw.pragma('foreign_keys = ON');
      // The pre-review schema: same SQL with the old status list.
      raw.exec(SCHEMA_SQL.replace("'blocked', 'review', 'done'", "'blocked', 'done'"));
      raw
        .prepare("INSERT INTO tasks (id, name) VALUES ('TASK-001', 'old'), ('TASK-001.1', 'child')")
        .run();
      raw.prepare("UPDATE tasks SET parent_id = 'TASK-001' WHERE id = 'TASK-001.1'").run();
      raw.prepare("INSERT INTO task_tags (task_id, tag) VALUES ('TASK-001', 'keep')").run();
      raw.prepare("INSERT INTO task_notes (task_id, note) VALUES ('TASK-001', 'n')").run();
      expect(() => raw.prepare("UPDATE tasks SET status = 'review'").run()).toThrow();

      new MigrationRunner(raw).runPendingMigrations();

      raw
        .prepare("UPDATE tasks SET status = 'review', claimed_by = 'a' WHERE id = 'TASK-001'")
        .run();
      expect(raw.prepare('SELECT COUNT(*) c FROM task_tags').get().c).toBe(1);
      expect(raw.prepare('SELECT COUNT(*) c FROM task_notes').get().c).toBe(1);
      expect(
        raw.prepare("SELECT is_subtask FROM tasks WHERE id = 'TASK-001.1'").get().is_subtask
      ).toBe(1);
      const triggers = raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tasks'")
        .all()
        .map(r => r.name);
      expect(triggers).toContain('update_task_timestamp');
      expect(raw.pragma('foreign_keys', { simple: true })).toBe(1);
      raw.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
