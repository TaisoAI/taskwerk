import { EventEmitter } from 'events';
import { appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { Policy } from './policy.js';
import { snapshotWorkspace, diffSnapshots } from '../doers/workspace.js';

const READ_TOOLS = new Set(['read', 'ls', 'grep', 'find']);

/**
 * Supervisor: taskwerk's side of a doer run.
 *
 * The doer writes files and runs commands. The supervisor:
 *   1. decides every tool call before it runs (Policy + optional human approval),
 *   2. checks what actually changed on disk after each call (workspace diff),
 *      and halts the run if anything changed outside the allowed scope,
 *   3. watches for loops, repeated denials and budget overruns,
 *   4. writes an append-only JSONL ledger of every call, decision and change,
 *   5. owns the task's state in the taskwerk DB (status, assignee, timeline, notes).
 *
 * Wire it up with: doer = createDoer(name, { ..., hooks: supervisor.hooks })
 */
export class Supervisor extends EventEmitter {
  /**
   * @param {Object} opts
   * @param {string} opts.cwd workspace root
   * @param {Policy|Object} [opts.policy] a Policy, or options for one
   * @param {Object} [opts.api] TaskwerkAPI instance (omit to run without task state)
   * @param {string} [opts.taskId]
   * @param {string} [opts.doerName]
   * @param {Function} [opts.ask] async (event, verdict) => 'once'|'always'|'deny'|'abort'.
   *   Without it, any call that needs approval is denied.
   * @param {string} [opts.ledgerDir] where to write <runId>.jsonl (omit to keep in memory only)
   * @param {Object} [opts.limits]
   */
  constructor({
    cwd,
    policy,
    api = null,
    taskId = null,
    doerName = 'doer',
    ask = null,
    ledgerDir = null,
    limits = {},
  }) {
    super();
    this.cwd = cwd;
    this.policy = policy instanceof Policy ? policy : new Policy({ cwd, ...(policy || {}) });
    this.api = api;
    this.taskId = taskId;
    this.doerName = doerName;
    this.actor = `@doer-${doerName}`;
    this.ask = ask;
    this.limits = {
      maxToolCalls: 200,
      maxFilesChanged: 100,
      repeatWarn: 3,
      repeatHalt: 5,
      maxConsecutiveDenials: 5,
      ...limits,
    };

    this.runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    this.ledgerPath = ledgerDir ? join(ledgerDir, `${this.runId}.jsonl`) : null;
    if (ledgerDir) {
      mkdirSync(ledgerDir, { recursive: true });
    }
    this.ledger = [];

    this.stats = { toolCalls: 0, allowed: 0, denied: 0, approvals: 0 };
    this.changes = { created: new Set(), modified: new Set(), deleted: new Set() };
    this.violations = [];
    this.pending = new Map(); // call id -> { verdict, snapshot }
    this.repeats = new Map();
    this.consecutiveDenials = 0;
    this.haltReason = null;

    this.hooks = {
      beforeToolCall: event => this.beforeToolCall(event),
      afterToolCall: (event, result) => this.afterToolCall(event, result),
    };
  }

  record(entry) {
    const line = { ts: new Date().toISOString(), runId: this.runId, taskId: this.taskId, ...entry };
    this.ledger.push(line);
    if (this.ledgerPath) {
      appendFileSync(this.ledgerPath, `${JSON.stringify(line)}\n`);
    }
    return line;
  }

  async timeline(action, note, changes = null) {
    if (this.api && this.taskId) {
      await this.api.addTimelineEvent(this.taskId, action, this.actor, note, changes);
    }
  }

  // ---- task state -------------------------------------------------------

  async start({ instruction, model, mode }) {
    this.record({
      type: 'run_start',
      doer: this.doerName,
      model,
      mode: this.policy.mode,
      instruction,
    });
    if (this.api && this.taskId) {
      // Task status belongs to the ledger (claim/submit/release); the supervisor only records.
      await this.timeline(
        'doer_started',
        `${this.doerName} doer started (mode: ${mode || this.policy.mode}, model: ${model || '?'}, run ${this.runId})`
      );
    }
  }

  /**
   * Record the run's outcome on the task (note + metadata.doer_runs). Does not change
   * status: the orchestrator decides that after taskwerk's own verification.
   * @param {Object} result doer result {status, summary, steps, usage, reason}
   * @param {Object} [extra] extra fields for the run record, e.g. {verify, attempt}
   */
  async finish(result, extra = {}) {
    const report = this.report(result);
    this.record({ type: 'run_end', ...report });
    if (!this.api || !this.taskId) {
      return report;
    }

    const files = report.filesChanged;
    const fileList = [
      ...files.created.map(f => `+ ${f}`),
      ...files.modified.map(f => `~ ${f}`),
      ...files.deleted.map(f => `- ${f}`),
    ];
    const note = [
      `Doer run ${this.runId} (${this.doerName}) ended: ${report.status}${report.reason ? ` (${report.reason})` : ''}`,
      `Steps: ${report.steps}; tool calls: ${report.stats.toolCalls} (${report.stats.denied} denied, ${report.stats.approvals} approved by user)`,
      fileList.length ? `Files changed:\n${fileList.join('\n')}` : 'No files changed.',
      report.violations.length
        ? `Violations:\n${report.violations.map(v => `! ${v}`).join('\n')}`
        : null,
      report.summary ? `Doer summary:\n${report.summary}` : null,
      this.ledgerPath ? `Ledger: ${this.ledgerPath}` : null,
    ]
      .filter(Boolean)
      .join('\n\n');
    await this.api.addTaskNote(this.taskId, note, this.actor);

    const task = this.api.getTask(this.taskId);
    let metadata = {};
    try {
      metadata =
        typeof task.metadata === 'string' ? JSON.parse(task.metadata || '{}') : task.metadata || {};
    } catch {
      metadata = {};
    }
    metadata.doer_runs = [
      ...(metadata.doer_runs || []).slice(-9),
      {
        runId: this.runId,
        doer: this.doerName,
        mode: this.policy.mode,
        status: report.status,
        files: fileList.length,
        violations: report.violations.length,
        reason: report.reason,
        ledger: this.ledgerPath,
        ...extra,
      },
    ];

    await this.api.updateTask(this.taskId, { metadata }, 'taskwerk');
    await this.timeline(`doer_${report.status}`, `${this.doerName} doer ${report.status}`);
    return report;
  }

  report(result = {}) {
    return {
      runId: this.runId,
      doer: this.doerName,
      status: this.violations.length && result.status === 'completed' ? 'halted' : result.status,
      reason: result.reason || this.haltReason || null,
      summary: result.summary || '',
      steps: result.steps || 0,
      usage: result.usage || null,
      stats: { ...this.stats },
      filesChanged: {
        created: [...this.changes.created].sort(),
        modified: [...this.changes.modified].sort(),
        deleted: [...this.changes.deleted].sort(),
      },
      violations: [...this.violations],
      ledger: this.ledgerPath,
    };
  }

  // ---- hooks --------------------------------------------------------------

  async beforeToolCall(event) {
    this.stats.toolCalls++;

    if (this.haltReason) {
      return this.deny(event, { reason: `run is halting: ${this.haltReason}`, kind: 'halt' });
    }
    if (this.stats.toolCalls > this.limits.maxToolCalls) {
      this.haltReason = `tool call budget (${this.limits.maxToolCalls}) exhausted`;
      return this.deny(event, { reason: this.haltReason, kind: 'budget' });
    }

    let verdict = this.policy.evaluate(event);
    let approvedBy = 'policy';

    if (verdict.decision === 'ask') {
      if (!this.ask) {
        verdict = {
          ...verdict,
          decision: 'deny',
          reason: `${verdict.reason}: needs approval, none available (non-interactive)`,
        };
      } else {
        this.emit('ask', { event, verdict });
        const answer = await this.ask(event, verdict);
        this.stats.approvals += answer === 'once' || answer === 'always' ? 1 : 0;
        if (answer === 'always') {
          this.policy.grant(event);
        }
        if (answer === 'abort') {
          this.haltReason = 'stopped by user';
        }
        approvedBy = 'user';
        verdict = {
          ...verdict,
          decision: answer === 'once' || answer === 'always' ? 'allow' : 'deny',
          reason:
            answer === 'once' || answer === 'always'
              ? `${verdict.reason} (approved by user)`
              : `${verdict.reason}: denied by user`,
        };
      }
    }

    if (verdict.decision !== 'allow') {
      return this.deny(event, verdict);
    }

    this.stats.allowed++;
    this.consecutiveDenials = 0;
    const watch = !READ_TOOLS.has(event.tool);
    this.pending.set(event.id, { verdict, snapshot: watch ? snapshotWorkspace(this.cwd) : null });
    this.record({
      type: 'decision',
      decision: 'allow',
      by: approvedBy,
      tool: event.tool,
      args: redactArgs(event.args),
      kind: verdict.kind,
      reason: verdict.reason,
      turn: event.turn,
    });
    this.emit('decision', { event, verdict });
    return { allow: true };
  }

  deny(event, verdict) {
    this.stats.denied++;
    this.consecutiveDenials++;
    this.pending.set(event.id, { verdict: { ...verdict, decision: 'deny' }, snapshot: null });
    this.record({
      type: 'decision',
      decision: 'deny',
      tool: event.tool,
      args: redactArgs(event.args),
      kind: verdict.kind,
      reason: verdict.reason,
      turn: event.turn,
    });
    this.emit('decision', { event, verdict: { ...verdict, decision: 'deny' } });
    this.timeline('doer_denied', `${event.tool} ${describe(event)}: ${verdict.reason}`);
    return { allow: false, reason: verdict.reason };
  }

  async afterToolCall(event, result) {
    const pending = this.pending.get(event.id) || {};
    this.pending.delete(event.id);
    const out = {};

    // 1. What actually changed on disk, whatever the doer said it would do.
    let diff = null;
    if (pending.snapshot) {
      diff = diffSnapshots(pending.snapshot, snapshotWorkspace(this.cwd));
      const touched = [...diff.created, ...diff.modified, ...diff.deleted];
      for (const f of diff.created) {
        if (this.changes.deleted.has(f)) {
          // Deleted earlier in the run, then recreated: net effect is a modification.
          this.changes.deleted.delete(f);
          this.changes.modified.add(f);
        } else {
          this.changes.created.add(f);
        }
      }
      for (const f of diff.modified) {
        if (!this.changes.created.has(f)) {
          this.changes.modified.add(f);
        }
      }
      for (const f of diff.deleted) {
        if (this.changes.created.has(f)) {
          this.changes.created.delete(f);
        } else {
          this.changes.modified.delete(f);
          this.changes.deleted.add(f);
        }
      }

      for (const f of touched) {
        const scope = this.policy.canWrite(f);
        if (!scope.ok) {
          const v = `${event.tool} ${describe(event)} changed ${f}: ${scope.reason}`;
          this.violations.push(v);
          this.haltReason = `scope violation: ${scope.reason}`;
          out.halt = true;
          out.reason = this.haltReason;
        }
      }
      if (touched.length && pending.verdict?.kind === 'read') {
        // Classifier said read-only but files changed. Not fatal if in scope; flag it.
        this.record({
          type: 'unexpected_change',
          tool: event.tool,
          args: redactArgs(event.args),
          files: touched,
        });
      }
      if (touched.length) {
        await this.timeline('doer_changed_files', `${event.tool} ${describe(event)}`, diff);
      }
      const total =
        this.changes.created.size + this.changes.modified.size + this.changes.deleted.size;
      if (total > this.limits.maxFilesChanged) {
        this.haltReason = `changed more than ${this.limits.maxFilesChanged} files`;
        out.halt = true;
        out.reason = this.haltReason;
      }
    }

    // 2. Loop detection on identical calls.
    const key = `${event.tool}:${JSON.stringify(event.args)}`;
    const n = (this.repeats.get(key) || 0) + 1;
    this.repeats.set(key, n);
    if (n >= this.limits.repeatHalt) {
      this.haltReason = `same ${event.tool} call repeated ${n} times`;
      out.halt = true;
      out.reason = this.haltReason;
    } else if (n === this.limits.repeatWarn) {
      out.steer = `[taskwerk supervisor] You have made the same ${event.tool} call ${n} times. It will not give a different result. Change approach, or finish and explain what is blocking you.`;
    }

    // 3. A doer that keeps hitting the policy is stuck.
    if (this.consecutiveDenials >= this.limits.maxConsecutiveDenials) {
      this.haltReason = `${this.consecutiveDenials} tool calls in a row were denied`;
      out.halt = true;
      out.reason = this.haltReason;
    }
    if (this.haltReason && !out.halt) {
      out.halt = true;
      out.reason = this.haltReason;
    }

    this.record({
      type: 'result',
      tool: event.tool,
      turn: event.turn,
      isError: !!result?.isError,
      blocked: !!result?.blocked,
      output: String(result?.content ?? '').slice(0, 2000),
      diff,
      supervisor: Object.keys(out).length ? out : undefined,
    });
    this.emit('result', { event, result, diff, action: out });
    return out;
  }
}

function describe(event) {
  const a = event.args || {};
  if (a.command) {
    return truncate(a.command.replace(/\s+/g, ' '), 120);
  }
  return a.path || '';
}

function truncate(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** Keep the ledger readable: don't store whole file bodies. */
function redactArgs(args = {}) {
  const out = { ...args };
  if (typeof out.content === 'string' && out.content.length > 500) {
    out.content = `${out.content.slice(0, 500)}… [${out.content.length} chars]`;
  }
  if (Array.isArray(out.edits)) {
    out.edits = out.edits.map(e => ({
      oldText: truncate(String(e?.oldText ?? ''), 300),
      newText: truncate(String(e?.newText ?? ''), 300),
    }));
  }
  return out;
}
