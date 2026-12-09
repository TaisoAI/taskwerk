import { Command } from 'commander';
import chalk from 'chalk';
import { DOERS } from '../doers/index.js';
import { MODES } from '../supervisor/policy.js';
import { TaskRunner, orchestrate } from '../orchestrator/index.js';
import {
  addRunOptions,
  attachDisplay,
  buildModel,
  explainError,
  jsonResult,
  openApi,
  printOutcome,
  runnerOptions,
} from './doer-cli.js';

const SAFETY_HELP = `
Doers:
${Object.entries(DOERS)
  .map(([k, v]) => `  ${k.padEnd(5)} ${v.description}`)
  .join('\n')}

Modes:
  read-only  only reads and read-only commands
  ask        ask before every write, edit or non-read command
  auto       allow reads, in-scope writes and test/build commands; ask for the rest (default)
  yolo       allow everything except the hard-deny list (still monitored)

How a run works:
  1. taskwerk claims the task, so no other agent takes it
  2. the doer works in an isolated git worktree (unless --in-place)
  3. every tool call is checked before it runs; the workspace is diffed after it
  4. taskwerk runs the verify command itself; on failure the doer sees the output and retries
  5. the result is saved as a patch and the task moves to "review"
     (--auto-accept applies it when verification passed)
  Nothing is ever committed.

Always enforced: no writes to .git, .taskwerk or .env*; no sudo, rm -rf /, curl|sh;
git push always asks.`;

export function doCommand() {
  const cmd = new Command('do');
  cmd
    .description('Run a doer agent on one task, supervised by taskwerk')
    .argument(
      '<task...>',
      'A task ID (e.g. TASK-003) or an instruction; an instruction creates a task'
    );
  addRunOptions(cmd, DOERS, MODES).addHelpText(
    'after',
    `${SAFETY_HELP}

Examples:
  $ twrk do TASK-003 --verify "npm test"
  $ twrk do --doer swe "Fix the failing test in test/utils" --verify "npx vitest run test/utils"
  $ twrk do TASK-007 --mode ask --allow-path "src/**" --allow-path "test/**"
  $ twrk do TASK-007 --mode read-only --in-place "Explain how config loading works"`
  );

  cmd.action(async (taskArgs, options) => {
    const cwd = process.cwd();
    const api = openApi();
    try {
      const { task, extra } = await resolveTask(api, taskArgs.join(' '));
      const model = buildModel(options);
      const runner = new TaskRunner(runnerOptions(options, { api, model, cwd }));
      if (!options.json) {
        attachDisplay(runner, options);
        console.log(
          chalk.bold(`▶ ${task.id}: ${task.name}`) +
            chalk.gray(`  [doer ${options.doer} · mode ${options.mode} · ${model.label}]`)
        );
      }
      const stop = onInterrupt(runner);
      const result = await runner.run(task.id, { extra });
      stop();
      if (options.json) {
        console.log(JSON.stringify(jsonResult(result), null, 2));
      } else {
        printOutcome(result);
      }
      process.exitCode = result.outcome === 'review' || result.outcome === 'accepted' ? 0 : 1;
    } catch (error) {
      explainError(error);
    }
  });
  return cmd;
}

export function runCommand() {
  const cmd = new Command('run');
  cmd
    .description('Work through the ready tasks of a tree, one doer run per leaf')
    .argument('[root]', 'Only run tasks under this task')
    .option('--max-tasks <n>', 'Stop after this many tasks', v => parseInt(v, 10), 5)
    .option('--keep-going', 'Continue to the next task after a failure');
  addRunOptions(cmd, DOERS, MODES).addHelpText(
    'after',
    `${SAFETY_HELP}

Tasks in review do not unblock tasks that depend on them until accepted. With a
review gate the run stops at the frontier; with --auto-accept and verify commands
it can work down a whole dependency chain.

Examples:
  $ twrk run TASK-010                         # up to 5 ready leaves under TASK-010
  $ twrk run TASK-010 --auto-accept --verify "npm test"
  $ twrk run --max-tasks 1 --doer swe`
  );

  cmd.action(async (root, options) => {
    const cwd = process.cwd();
    const api = openApi();
    try {
      const model = buildModel(options);
      const runner = new TaskRunner(runnerOptions(options, { api, model, cwd }));
      if (!options.json) {
        attachDisplay(runner, options);
      }
      let stopped = false;
      const stop = onInterrupt(runner, () => (stopped = true));
      const summary = await orchestrate({
        runner,
        root,
        maxTasks: options.maxTasks,
        stopOnFailure: !options.keepGoing,
        shouldStop: () => stopped,
        onTask: (task, result) => {
          if (options.json) {
            return;
          }
          if (!result) {
            console.log(
              chalk.bold(`\n▶ ${task.id}: ${task.name}`) +
                chalk.gray(`  [doer ${options.doer} · ${model.label}]`)
            );
          } else {
            printOutcome(result);
          }
        },
      });
      stop();
      if (options.json) {
        console.log(
          JSON.stringify({ ...summary, results: summary.results.map(jsonResult) }, null, 2)
        );
      } else {
        const counts = summary.results.reduce(
          (m, r) => ({ ...m, [r.outcome]: (m[r.outcome] || 0) + 1 }),
          {}
        );
        console.log(
          chalk.bold(
            `\n═ ran ${summary.results.length} task(s): ${
              Object.entries(counts)
                .map(([k, v]) => `${v} ${k}`)
                .join(', ') || 'none ready'
            }`
          )
        );
        if (summary.review.length) {
          console.log(`  in review: ${summary.review.join(', ')}  → twrk review`);
        }
        if (summary.blocked.length) {
          console.log(chalk.red(`  blocked:   ${summary.blocked.join(', ')}`));
        }
        if (summary.ready.length) {
          console.log(chalk.gray(`  still ready: ${summary.ready.join(', ')}`));
        }
      }
      process.exitCode = summary.results.some(r => r.outcome === 'failed') ? 1 : 0;
    } catch (error) {
      explainError(error);
    }
  });
  return cmd;
}

/** First Ctrl-C stops the current doer cleanly; the outcome is still recorded. */
function onInterrupt(runner, also) {
  const handler = () => {
    also?.();
    if (runner.current) {
      runner.current.haltReason = 'interrupted by user';
    }
    runner.doer?.abort('interrupted by user');
  };
  process.once('SIGINT', handler);
  return () => process.removeListener('SIGINT', handler);
}

/**
 * "TASK-003 extra words" runs an existing task with an extra instruction;
 * anything else creates a new task from the text.
 */
export async function resolveTask(api, arg) {
  const [first, ...rest] = arg.trim().split(/\s+/);
  if (/^(TASK-)?\d+(\.\d+)*$/i.test(first)) {
    const task = api.getTask(first);
    return { task, extra: rest.length ? rest.join(' ') : undefined };
  }
  const task = await api.createTask({
    name: arg.length > 120 ? `${arg.slice(0, 117)}...` : arg,
    description: arg.slice(0, 1000),
    created_by: 'taskwerk',
  });
  return { task };
}
