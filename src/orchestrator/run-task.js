import { join } from 'path';
import { readFileSync, existsSync } from 'fs';
import { EventEmitter } from 'events';
import { createDoer } from '../doers/index.js';
import { runShell, truncateOutput } from '../doers/exec.js';
import { Supervisor } from '../supervisor/supervisor.js';
import { Policy } from '../supervisor/policy.js';
import { classifyCommand } from '../supervisor/bash-classifier.js';
import { Worktree, gitRoot, applyPatch, savePatch } from '../supervisor/worktree.js';
import { Ledger } from '../ledger/index.js';

/**
 * Run one task end to end under taskwerk's control:
 *
 *   claim -> isolate (git worktree) -> doer works, every call gated by the supervisor
 *   -> taskwerk runs the verify command itself -> on failure, feed the output back and
 *   retry -> save the patch -> submit for review (or apply it, with autoAccept)
 *
 * The doer never decides that the task is done. It can only say it has finished;
 * taskwerk checks, and a human (or a passing verify with autoAccept) accepts.
 *
 * Emits 'supervisor' (supervisor, doer) for each attempt so a UI can attach.
 */
export class TaskRunner extends EventEmitter {
  /**
   * @param {Object} o
   * @param {import('../api/taskwerk-api.js').TaskwerkAPI} o.api
   * @param {Object} o.model doer model ({complete, label})
   * @param {string} o.cwd directory taskwerk was invoked in
   * @param {string} [o.doer='pi']
   * @param {string} [o.mode='auto']
   * @param {string[]} [o.allowPaths]
   * @param {string[]} [o.protectedPaths]
   * @param {string} [o.verify] verify command given by the user (trusted)
   * @param {number} [o.retries=2] extra attempts after a failed verification
   * @param {boolean} [o.isolate=true] use a git worktree when in a git repo
   * @param {boolean} [o.autoAccept=false] apply and accept when verification passes
   * @param {boolean} [o.keepWorktree=false]
   * @param {Function} [o.ask] approval callback for the supervisor
   * @param {Object} [o.limits] supervisor limits
   * @param {number} [o.maxSteps=40]
   */
  constructor(o) {
    super();
    this.o = { doer: 'pi', mode: 'auto', retries: 2, isolate: true, maxSteps: 40, ...o };
    this.api = o.api;
    this.ledger = new Ledger(o.api);
    this.root = gitRoot(o.cwd);
    this.runsDir = join(this.root || o.cwd, '.taskwerk', 'runs');
    this.agent = `@doer-${this.o.doer}`;
  }

  /**
   * @param {string} taskId
   * @param {Object} [opts]
   * @param {string} [opts.extra] additional instruction from the user
   * @returns {Promise<Object>} outcome
   */
  async run(taskId, { extra } = {}) {
    const task = this.api.getTask(taskId);
    if (!(await this.ledger.claim(task.id, this.agent))) {
      const fresh = this.api.getTask(task.id);
      return {
        task: fresh,
        outcome: 'skipped',
        reason: fresh.claimed_by
          ? `claimed by ${fresh.claimed_by}`
          : `status is ${fresh.status} (only todo tasks can be run)`,
      };
    }

    let workspace = null;
    let cwd = this.o.cwd;
    let isolation = 'in-place';
    if (this.o.isolate && this.root) {
      try {
        workspace = Worktree.create(this.root, task.id);
        cwd = workspace.path;
        isolation = 'worktree';
      } catch (error) {
        await this.ledger.release(task.id, this.agent, {
          note: `Could not create a worktree: ${error.message}`,
        });
        throw error;
      }
    }

    try {
      return await this.attempts(task, cwd, workspace, isolation, extra);
    } catch (error) {
      await this.ledger.release(task.id, this.agent, {
        status: 'blocked',
        note: `Run failed: ${error.message}`,
      });
      throw error;
    } finally {
      if (workspace && !this.o.keepWorktree) {
        workspace.remove();
      }
    }
  }

  async attempts(task, cwd, workspace, isolation, extra) {
    const verify = this.resolveVerify(task);
    const policy = new Policy({
      cwd,
      mode: this.o.mode,
      allowPaths: this.o.allowPaths || [],
      protectedPaths: this.o.protectedPaths || [],
    });
    const doer = createDoer(this.o.doer, {
      model: this.o.model,
      cwd,
      maxTurns: this.o.maxSteps,
      stepLimit: this.o.maxSteps,
      hooks: {
        beforeToolCall: e => this.current.hooks.beforeToolCall(e),
        afterToolCall: (e, r) => this.current.hooks.afterToolCall(e, r),
      },
    });
    this.doer = doer;

    let instruction = this.instruction(task, extra, isolation);
    let report;
    let check = null;
    const maxAttempts = 1 + (verify.command ? this.o.retries : 0);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const supervisor = new Supervisor({
        cwd,
        api: this.api,
        taskId: task.id,
        doerName: this.o.doer,
        policy, // shared, so "allow for the rest of this run" grants carry across attempts
        ask: this.o.ask,
        ledgerDir: this.runsDir,
        limits: this.o.limits,
      });
      this.current = supervisor;
      this.emit('supervisor', supervisor, doer, { attempt, maxAttempts, isolation, cwd });
      const beat = setInterval(() => this.ledger.heartbeat(task.id, this.agent), 60000);
      beat.unref?.();

      await supervisor.start({ instruction, model: this.o.model.label, mode: this.o.mode });
      let result;
      try {
        result = await doer.run(instruction);
      } finally {
        clearInterval(beat);
      }
      report = supervisor.report(result);

      check = null;
      if (report.status === 'completed' && report.violations.length === 0 && verify.command) {
        this.emit('verify_start', { command: verify.command, attempt });
        check = await runVerify(verify.command, cwd);
        supervisor.record({ type: 'verify', command: verify.command, ...check });
        this.emit('verify_end', check);
      }
      await supervisor.finish(result, {
        attempt,
        isolation,
        verify: check
          ? {
              command: verify.command,
              passed: check.passed,
              exitCode: check.exitCode,
              tail: check.tail.slice(-1500),
            }
          : undefined,
      });

      if (check && !check.passed && attempt < maxAttempts && !doer.aborted) {
        instruction = [
          `taskwerk ran the verification command \`${verify.command}\` and it failed (exit ${check.exitCode}).`,
          'Output (tail):',
          '```',
          check.tail,
          '```',
          'Fix the problem, then finish the same way as before.',
        ].join('\n');
        continue;
      }
      break;
    }

    return this.conclude(task, report, check, verify, workspace, isolation);
  }

  async conclude(task, report, check, verify, workspace, isolation) {
    const ok = report.status === 'completed' && report.violations.length === 0;
    const verified = ok && check?.passed === true;

    if (!ok || check?.passed === false) {
      const why = !ok
        ? `${report.status}${report.reason ? `: ${report.reason}` : ''}`
        : `verification \`${verify.command}\` still failing after ${this.o.retries + 1} attempts`;
      // Halts (violations, loops, user abort) need a human; plain failures go back to todo
      // so another run, or another agent, can pick the task up with this attempt in its briefing.
      const status = report.status === 'halted' || report.violations.length ? 'blocked' : 'todo';
      await this.ledger.release(task.id, this.agent, {
        status,
        note: `Run ${report.runId} ended ${why}`,
      });
      return {
        task: this.api.getTask(task.id),
        outcome: 'failed',
        status,
        reason: why,
        report,
        check,
      };
    }

    let patchFile = null;
    let stat = '';
    if (workspace) {
      const patch = workspace.diff();
      stat = workspace.stat();
      if (patch.trim()) {
        patchFile = join(this.runsDir, `${report.runId}.patch`);
        savePatch(patchFile, patch);
      }
    }

    const evidence = {
      runId: report.runId,
      doer: this.o.doer,
      isolation,
      patch: patchFile,
      stat: stat || undefined,
      files: report.filesChanged,
      ledger: report.ledger,
      verify: verify.command
        ? { command: verify.command, passed: verified, source: verify.source }
        : undefined,
      verify_skipped: verify.skipped,
    };
    await this.ledger.submit(task.id, this.agent, { summary: report.summary || '', evidence });

    if (this.o.autoAccept && verified) {
      const applied = patchFile
        ? applyPatch(this.root, readFileSync(patchFile, 'utf8'))
        : { ok: true, empty: true };
      if (applied.ok) {
        await this.ledger.accept(
          task.id,
          'taskwerk',
          `verified by \`${verify.command}\`; auto-accepted`
        );
        return {
          task: this.api.getTask(task.id),
          outcome: 'accepted',
          report,
          check,
          patchFile,
          applied,
        };
      }
      await this.api.addTaskNote(task.id, `Auto-accept skipped: ${applied.reason}`, 'taskwerk');
    }
    return {
      task: this.api.getTask(task.id),
      outcome: 'review',
      report,
      check,
      patchFile,
      verified,
    };
  }

  /**
   * Which command proves this task is done. A command typed by the user is trusted.
   * One written by a planner model (task or ancestor metadata) only runs if the
   * classifier says it is a read or test/build command.
   */
  resolveVerify(task) {
    if (this.o.verify) {
      return { command: this.o.verify, source: 'user' };
    }
    let node = task;
    while (node) {
      if (node.metadata?.verify) {
        // Every segment must be a read or a test/build command: "rm -rf x && npm test"
        // ranks as exec overall but must not run.
        const { segments, kind } = classifyCommand(node.metadata.verify);
        const bad =
          kind === 'dangerous'
            ? { cmd: kind, kind }
            : segments.find(seg => seg.kind !== 'read' && seg.kind !== 'exec');
        if (!bad && segments.length) {
          return {
            command: node.metadata.verify,
            source: node.id === task.id ? 'task' : `parent ${node.id}`,
          };
        }
        return {
          command: null,
          skipped: `planned verify \`${node.metadata.verify}\` not run (${bad ? `${bad.cmd} is ${bad.kind}` : 'empty'})`,
        };
      }
      node = node.parent_id ? this.api.getTask(node.parent_id) : null;
    }
    return { command: null };
  }

  instruction(task, extra, isolation) {
    const parts = [`Task ${task.id}: ${task.name}`];
    if (task.description && task.description !== task.name) {
      parts.push(task.description);
    }
    if (task.content) {
      parts.push(task.content);
    }
    const briefing = this.ledger.briefing(task.id);
    if (briefing) {
      parts.push(`# Context from taskwerk\n\n${briefing}`);
    }
    if (extra) {
      parts.push(`Additional instruction: ${extra}`);
    }
    parts.push(
      [
        'Do only this task. When you are finished, give a short summary of what you changed and how you checked it.',
        isolation === 'worktree'
          ? 'You are working in an isolated copy of the repository; taskwerk will turn your changes into a patch for review. Do not commit.'
          : 'Do not commit.',
      ].join(' ')
    );
    return parts.join('\n\n');
  }
}

export async function runVerify(command, cwd, { timeoutMs = 10 * 60000 } = {}) {
  const res = await runShell(command, { cwd, timeoutMs });
  return {
    passed: res.exitCode === 0 && !res.timedOut,
    exitCode: res.exitCode,
    timedOut: res.timedOut,
    tail: truncateOutput(res.output, 4000),
  };
}

/** Patch saved for a task in review, if any. */
export function reviewPatch(task) {
  const file = task.metadata?.review?.patch;
  return file && existsSync(file) ? { file, patch: readFileSync(file, 'utf8') } : null;
}
