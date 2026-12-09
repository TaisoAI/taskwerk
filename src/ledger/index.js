/**
 * The task ledger: taskwerk's memory for agents.
 *
 * Agents decompose work and then forget it. The ledger keeps the tree, who holds
 * which leaf, what has been claimed done but not verified, and why things failed,
 * so the next run (or the next agent) starts from what is already known.
 *
 * Lifecycle of a leaf:
 *   todo --claim--> in-progress --submit--> review --accept--> done
 *                        |                     \--reject--> todo (with feedback)
 *                        \--release/fail--> todo | blocked
 *
 * A parent closes itself when every child is closed (rollup).
 */

export const CLOSED = new Set(['done', 'completed', 'cancelled']);
export const NEEDS_PLAN_TAG = 'needs-plan';
const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const DEFAULT_LEASE_MINUTES = 120;

export class Ledger {
  /** @param {import('../api/taskwerk-api.js').TaskwerkAPI} api */
  constructor(api) {
    this.api = api;
  }

  get db() {
    return this.api.getDatabase();
  }

  /** Load the task graph in one pass (a local task store is small). */
  snapshot() {
    const tasks = new Map();
    for (const t of this.db.prepare('SELECT * FROM tasks').all()) {
      t.children = [];
      t.deps = [];
      t.tags = [];
      tasks.set(t.id, t);
    }
    for (const t of tasks.values()) {
      if (t.parent_id && tasks.has(t.parent_id)) {
        tasks.get(t.parent_id).children.push(t);
      }
    }
    for (const d of this.db.prepare('SELECT task_id, depends_on_id FROM task_dependencies').all()) {
      tasks.get(d.task_id)?.deps.push(d.depends_on_id);
    }
    for (const g of this.db.prepare('SELECT task_id, tag FROM task_tags').all()) {
      tasks.get(g.task_id)?.tags.push(g.tag);
    }
    for (const t of tasks.values()) {
      t.children.sort(byId);
    }
    return tasks;
  }

  resolveId(id) {
    return this.api.getTask(id).id;
  }

  /** Ids of root and all its descendants. */
  scope(tasks, rootId) {
    const out = new Set();
    const walk = t => {
      out.add(t.id);
      t.children.forEach(walk);
    };
    walk(tasks.get(rootId));
    return out;
  }

  ancestors(tasks, task) {
    const chain = [];
    let p = task.parent_id && tasks.get(task.parent_id);
    while (p) {
      chain.unshift(p);
      p = p.parent_id && tasks.get(p.parent_id);
    }
    return chain;
  }

  /** Why a task is not ready, or null if it is. */
  blocker(tasks, t, { agent, leaseMinutes = DEFAULT_LEASE_MINUTES } = {}) {
    if (t.status !== 'todo') {
      return `status is ${t.status}`;
    }
    if (t.claimed_by && t.claimed_by !== agent && !leaseExpired(t.claimed_at, leaseMinutes)) {
      return `claimed by ${t.claimed_by}`;
    }
    if (t.tags.includes(NEEDS_PLAN_TAG)) {
      return 'needs decomposing first (twrk plan)';
    }
    if (t.children.some(c => !CLOSED.has(c.status))) {
      return 'has open subtasks';
    }
    if (t.children.length) {
      // Its work was decomposed and is finished; it should be closed, not re-run.
      return 'all subtasks closed (twrk accept to close it)';
    }
    for (const node of [...this.ancestors(tasks, t), t]) {
      if (node !== t && (CLOSED.has(node.status) || node.status === 'blocked')) {
        return `parent ${node.id} is ${node.status}`;
      }
      const open = node.deps.filter(id => !CLOSED.has(tasks.get(id)?.status));
      if (open.length) {
        return `waiting on ${open.join(', ')}`;
      }
    }
    return null;
  }

  /**
   * Leaves an agent could pick up now: todo, unclaimed (or lease expired), no open
   * subtasks, and every dependency of the task and its ancestors closed.
   */
  ready({ root, agent, leaseMinutes, limit } = {}) {
    const tasks = this.snapshot();
    const inScope = root ? this.scope(tasks, this.resolveId(root)) : null;
    const out = [...tasks.values()]
      .filter(t => !inScope || inScope.has(t.id))
      .filter(t => !this.blocker(tasks, t, { agent, leaseMinutes }))
      .sort(
        (a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || byId(a, b)
      );
    return limit ? out.slice(0, limit) : out;
  }

  /**
   * Atomically claim a task for an agent. Returns false if someone else holds it,
   * so two agents on one tree never take the same leaf.
   */
  async claim(id, agent, { leaseMinutes = DEFAULT_LEASE_MINUTES } = {}) {
    const taskId = this.resolveId(id);
    const res = this.db
      .prepare(
        `UPDATE tasks SET
           claimed_by = @agent, claimed_at = CURRENT_TIMESTAMP, status = 'in-progress',
           started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
           assignee = COALESCE(assignee, @agent), updated_by = @agent
         WHERE id = @id AND (
           (status = 'todo' AND (claimed_by IS NULL OR claimed_by = @agent OR claimed_at < datetime('now', @lease)))
           OR (status = 'in-progress' AND (claimed_by = @agent OR (claimed_by IS NOT NULL AND claimed_at < datetime('now', @lease))))
         )`
      )
      .run({ agent, id: taskId, lease: `-${leaseMinutes} minutes` });
    if (res.changes === 0) {
      return false;
    }
    await this.api.addTimelineEvent(taskId, 'claimed', agent, `Claimed by ${agent}`);
    return true;
  }

  /** Keep a claim alive during a long run. */
  heartbeat(id, agent) {
    this.db
      .prepare('UPDATE tasks SET claimed_at = CURRENT_TIMESTAMP WHERE id = ? AND claimed_by = ?')
      .run(id, agent);
  }

  /** Give a task back, e.g. after a failed run. */
  async release(id, agent, { status = 'todo', note } = {}) {
    const taskId = this.resolveId(id);
    this.db
      .prepare(
        'UPDATE tasks SET claimed_by = NULL, claimed_at = NULL, status = ?, updated_by = ? WHERE id = ?'
      )
      .run(status, agent, taskId);
    await this.api.addTimelineEvent(taskId, 'released', agent, note || `Released (${status})`);
    if (note) {
      await this.api.addTaskNote(taskId, note, agent);
    }
  }

  /**
   * An agent says it is done. The task moves to review; it is not done until
   * someone (a human, or taskwerk's own verification) accepts it.
   */
  async submit(id, agent, { summary = '', evidence = {} } = {}) {
    const task = this.api.getTask(id);
    const metadata = {
      ...task.metadata,
      review: { by: agent, at: new Date().toISOString(), summary, ...evidence },
    };
    this.db
      .prepare(
        `UPDATE tasks SET status = 'review', claimed_by = NULL, claimed_at = NULL,
           metadata = ?, updated_by = ? WHERE id = ?`
      )
      .run(JSON.stringify(metadata), agent, task.id);
    await this.api.addTimelineEvent(task.id, 'submitted', agent, summary.slice(0, 500) || null);
    if (summary) {
      await this.api.addTaskNote(task.id, `Submitted for review by ${agent}:\n${summary}`, agent);
    }
    return this.api.getTask(task.id);
  }

  /** Mark a task done and close any parent whose children are now all closed. */
  async accept(id, user = 'human', note) {
    const task = this.api.getTask(id);
    await this.api.updateTask(
      task.id,
      {
        status: 'done',
        completed_at: new Date().toISOString(),
        claimed_by: null,
        claimed_at: null,
      },
      user
    );
    await this.api.addTimelineEvent(task.id, 'accepted', user, note || null);
    if (note) {
      await this.api.addTaskNote(task.id, `Accepted: ${note}`, user);
    }
    return this.rollup(task.parent_id, user);
  }

  /** Send a task back with feedback. The next run sees the feedback in its context. */
  async reject(id, user = 'human', feedback = '') {
    const task = this.api.getTask(id);
    const history = [
      ...(task.metadata.feedback || []),
      { by: user, at: new Date().toISOString(), feedback, run: task.metadata.review?.runId },
    ];
    // The rejected submission is dropped so it can never be accepted later by mistake.
    const rest = { ...task.metadata };
    delete rest.review;
    await this.api.updateTask(
      task.id,
      {
        status: 'todo',
        claimed_by: null,
        claimed_at: null,
        metadata: { ...rest, feedback: history },
      },
      user
    );
    await this.api.addTimelineEvent(task.id, 'rejected', user, feedback || null);
    await this.api.addTaskNote(task.id, `Rejected${feedback ? `: ${feedback}` : ''}`, user);
  }

  /** Close parents whose subtasks are all closed. Returns the ids it closed. */
  async rollup(parentId, user = 'system') {
    const closed = [];
    let pid = parentId;
    while (pid) {
      const tasks = this.snapshot();
      const parent = tasks.get(pid);
      if (!parent || CLOSED.has(parent.status) || !parent.children.length) {
        break;
      }
      // All closed, and at least one actually done (all-cancelled is a human call).
      if (
        !parent.children.every(c => CLOSED.has(c.status)) ||
        !parent.children.some(c => c.status === 'done' || c.status === 'completed')
      ) {
        break;
      }
      await this.api.updateTask(
        pid,
        { status: 'done', completed_at: new Date().toISOString() },
        user
      );
      await this.api.addTimelineEvent(pid, 'rolled_up', user, 'All subtasks closed');
      closed.push(pid);
      pid = parent.parent_id;
    }
    return closed;
  }

  /**
   * Create a decomposition under a parent. Items reference each other by `key`
   * in depends_on; everything is validated before anything is written.
   *
   * @param {string|null} parentId
   * @param {{key:string,name:string,description?:string,depends_on?:string[],leaf?:boolean,verify?:string,priority?:string}[]} items
   * @param {{by:string, source?:string, instruction?:string, model?:string}} provenance
   */
  async createSubtree(parentId, items, provenance) {
    const keys = new Map();
    for (const [i, item] of items.entries()) {
      if (!item?.name) {
        throw new Error(`plan item ${i + 1} has no name`);
      }
      const key = String(item.key ?? i + 1);
      if (keys.has(key)) {
        throw new Error(`duplicate plan key "${key}"`);
      }
      keys.set(key, item);
    }
    for (const [key, item] of keys) {
      for (const dep of item.depends_on || []) {
        if (!keys.has(String(dep))) {
          throw new Error(`plan item "${key}" depends on unknown key "${dep}"`);
        }
      }
    }
    assertAcyclic(keys);

    const parent = parentId ? this.api.getTask(parentId) : null;
    const plannedAt = new Date().toISOString();
    const created = new Map();
    for (const [key, item] of keys) {
      const task = await this.api.createTask({
        name: String(item.name).slice(0, 200),
        description: item.description ? String(item.description).slice(0, 1000) : null,
        parent_id: parent?.id,
        priority: ['low', 'medium', 'high', 'critical'].includes(item.priority)
          ? item.priority
          : parent?.priority || 'medium',
        created_by: provenance.by,
        source: provenance.source || 'plan',
        metadata: {
          plan: {
            key,
            by: provenance.by,
            model: provenance.model,
            instruction: provenance.instruction,
            at: plannedAt,
          },
          ...(item.verify ? { verify: item.verify } : {}),
        },
      });
      created.set(key, task);
      if (item.leaf === false) {
        await this.api.addTaskTags(task.id, [NEEDS_PLAN_TAG], provenance.by);
      }
    }
    for (const [key, item] of keys) {
      for (const dep of item.depends_on || []) {
        await this.api.addTaskDependency(
          created.get(key).id,
          created.get(String(dep)).id,
          provenance.by
        );
      }
    }
    if (parent) {
      if (this.api.getTaskTags(parent.id).includes(NEEDS_PLAN_TAG)) {
        await this.api.removeTaskTags(parent.id, [NEEDS_PLAN_TAG], provenance.by);
      }
      await this.api.addTimelineEvent(
        parent.id,
        'planned',
        provenance.by,
        `Decomposed into ${created.size} subtasks`
      );
    }
    return [...created.values()];
  }

  /** Nested view of a subtree (or the whole store) for display and for agents. */
  tree(rootId) {
    const tasks = this.snapshot();
    const shape = t => ({
      id: t.id,
      name: t.name,
      status: t.status,
      priority: t.priority,
      claimed_by: t.claimed_by || undefined,
      depends_on: t.deps.length ? t.deps : undefined,
      needs_plan: t.tags.includes(NEEDS_PLAN_TAG) || undefined,
      ready: !this.blocker(tasks, t) || undefined,
      children: t.children.map(shape),
    });
    if (rootId) {
      return [shape(tasks.get(this.resolveId(rootId)))];
    }
    return [...tasks.values()]
      .filter(t => !t.parent_id || !tasks.has(t.parent_id))
      .sort(byId)
      .map(shape);
  }

  /**
   * The briefing an agent gets for one task: where it sits in the tree, what its
   * dependencies produced, and what went wrong on earlier attempts.
   */
  briefing(id) {
    const tasks = this.snapshot();
    const task = tasks.get(this.resolveId(id));
    const meta = parse(task.metadata);
    const lines = [];

    const chain = this.ancestors(tasks, task);
    if (chain.length) {
      lines.push('## Where this task sits');
      chain.forEach((a, i) => {
        lines.push(
          `${'  '.repeat(i)}- ${a.id} ${a.name}${a.description ? ` — ${clip(a.description, 300)}` : ''}`
        );
      });
      lines.push(`${'  '.repeat(chain.length)}- **${task.id} ${task.name}** (this task)`);
      const siblings = tasks.get(task.parent_id)?.children.filter(s => s.id !== task.id) || [];
      if (siblings.length) {
        lines.push('', 'Sibling tasks (do not do their work):');
        siblings.forEach(s => lines.push(`- ${s.id} [${s.status}] ${s.name}`));
      }
      lines.push('');
    }

    const deps = [...chain, task]
      .flatMap(n => n.deps)
      .map(d => tasks.get(d))
      .filter(Boolean);
    if (deps.length) {
      lines.push('## Finished work this task builds on');
      for (const d of deps) {
        const summary = parse(d.metadata).review?.summary;
        lines.push(`- ${d.id} [${d.status}] ${d.name}${summary ? `: ${clip(summary, 400)}` : ''}`);
      }
      lines.push('');
    }

    const feedback = meta.feedback || [];
    const failures = (meta.doer_runs || []).filter(
      r => r.status !== 'completed' || r.verify?.passed === false
    );
    if (feedback.length || failures.length) {
      lines.push('## Earlier attempts');
      for (const f of feedback.slice(-3)) {
        lines.push(`- Reviewer ${f.by} rejected it: ${clip(f.feedback, 600)}`);
      }
      for (const r of failures.slice(-3)) {
        const why =
          r.verify?.passed === false
            ? `verification failed: ${clip(r.verify.tail, 400)}`
            : r.reason;
        lines.push(`- Run ${r.runId} (${r.doer}) ended ${r.status}${why ? `: ${why}` : ''}`);
      }
      lines.push('');
    }

    if (meta.verify) {
      lines.push(
        '## How this will be checked',
        `taskwerk will run \`${meta.verify}\` after you finish. It must pass.`,
        ''
      );
    }
    return lines.join('\n').trim();
  }
}

export function renderTree(nodes, { indent = '' } = {}) {
  const icon = {
    'todo': '⏳',
    'in-progress': '🔄',
    'blocked': '🚫',
    'review': '👀',
    'done': '✅',
    'completed': '✅',
    'cancelled': '❌',
  };
  const out = [];
  for (const n of nodes) {
    const flags = [
      n.ready ? 'ready' : null,
      n.needs_plan ? 'needs plan' : null,
      n.claimed_by ? `claimed by ${n.claimed_by}` : null,
      n.depends_on ? `after ${n.depends_on.join(', ')}` : null,
    ].filter(Boolean);
    out.push(
      `${indent}${icon[n.status] || '•'} ${n.id} ${n.name}${flags.length ? `  (${flags.join('; ')})` : ''}`
    );
    out.push(...renderTree(n.children, { indent: `${indent}   ` }));
  }
  return out;
}

function assertAcyclic(keys) {
  const state = new Map();
  const visit = (key, path) => {
    if (state.get(key) === 'done') {
      return;
    }
    if (state.get(key) === 'visiting') {
      throw new Error(`plan has a dependency cycle: ${[...path, key].join(' -> ')}`);
    }
    state.set(key, 'visiting');
    for (const dep of keys.get(key).depends_on || []) {
      visit(String(dep), [...path, key]);
    }
    state.set(key, 'done');
  };
  for (const key of keys.keys()) {
    visit(key, []);
  }
}

function leaseExpired(claimedAt, minutes) {
  if (!claimedAt) {
    return true;
  }
  const t = Date.parse(`${claimedAt.replace(' ', 'T')}Z`);
  return Number.isFinite(t) && Date.now() - t > minutes * 60000;
}

function byId(a, b) {
  return a.id.localeCompare(b.id, undefined, { numeric: true });
}

function parse(json) {
  if (json && typeof json === 'object') {
    return json;
  }
  try {
    return JSON.parse(json || '{}');
  } catch {
    return {};
  }
}

function clip(text = '', n) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
