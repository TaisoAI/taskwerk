import chalk from 'chalk';
import inquirer from 'inquirer';
import { TaskwerkAPI } from '../api/taskwerk-api.js';
import { LLMManager } from '../ai/llm-manager.js';
import { LLMManagerModel } from '../doers/index.js';

/** Shared plumbing for the commands that drive doers (do, run, plan). */

export const collect = (value, previous) => [...previous, value];

export function openApi() {
  try {
    const api = new TaskwerkAPI();
    api.getDatabase();
    return api;
  } catch (error) {
    console.error(chalk.red(`❌ Could not open the taskwerk database: ${error.message}`));
    console.error('   Run "twrk init" in this directory first.');
    process.exit(1);
  }
}

export function buildModel(options) {
  return new LLMManagerModel(new LLMManager(), {
    provider: options.provider,
    model: options.model,
  });
}

export function explainError(error) {
  console.error(chalk.red(`❌ ${error.message}`));
  if (/No AI provider|No model|API key/i.test(error.message || '')) {
    console.error('   Run "twrk aiconfig --choose" to pick a provider and model.');
  }
  process.exitCode = 1;
}

export async function askUser(event, verdict) {
  const what = event.args?.command || `${event.tool} ${event.args?.path || ''}`;
  console.log(chalk.yellow(`\n⚠  ${event.doer} wants to run [${verdict.kind}] ${verdict.reason}`));
  console.log(chalk.white(`   ${what.split('\n').join('\n   ')}`));
  const { answer } = await inquirer.prompt([
    {
      type: 'list',
      name: 'answer',
      message: 'Allow?',
      choices: [
        { name: 'Allow once', value: 'once' },
        { name: 'Allow this kind of call for the rest of the run', value: 'always' },
        { name: 'Deny (the doer is told why and continues)', value: 'deny' },
        { name: 'Deny and stop the run', value: 'abort' },
      ],
      default: 'deny',
    },
  ]);
  return answer;
}

/** Live view of one task run: decisions, file changes, steering, verification. */
export function attachDisplay(runner, options) {
  runner.on('supervisor', (supervisor, doer, { attempt, maxAttempts, isolation, cwd }) => {
    if (attempt === 1) {
      console.log(
        chalk.gray(
          `  workspace: ${isolation === 'worktree' ? `isolated worktree ${cwd}` : 'in place'}`
        )
      );
      doer.on('message_end', ({ text }) => {
        if (text && text.trim()) {
          const shown = options.verbose ? text.trim() : firstLines(text.trim(), 3);
          console.log(chalk.cyan(`\n${shown}`));
        }
      });
    } else {
      console.log(chalk.magenta(`\n↻ attempt ${attempt}/${maxAttempts}`));
    }
    supervisor.on('decision', ({ event, verdict }) => {
      const what = event.args?.command
        ? firstLines(event.args.command, 1).slice(0, 140)
        : `${event.args?.path || ''}`;
      const tag = verdict.decision === 'allow' ? chalk.green('✓') : chalk.red('✗');
      const note = verdict.decision === 'allow' ? '' : chalk.red(`  ← ${verdict.reason}`);
      console.log(`${tag} ${chalk.bold(event.tool)} ${chalk.gray(what)}${note}`);
    });
    supervisor.on('result', ({ result, diff, action }) => {
      if (options.verbose && result?.content) {
        console.log(chalk.gray(firstLines(String(result.content), 15)));
      }
      if (diff) {
        const parts = [
          ...diff.created.map(f => chalk.green(`+${f}`)),
          ...diff.modified.map(f => chalk.yellow(`~${f}`)),
          ...diff.deleted.map(f => chalk.red(`-${f}`)),
        ];
        if (parts.length) {
          console.log(`  ${parts.join(' ')}`);
        }
      }
      if (action?.steer) {
        console.log(chalk.magenta(`  ↺ supervisor: ${action.steer}`));
      }
      if (action?.halt) {
        console.log(chalk.red.bold(`  ■ supervisor halting run: ${action.reason}`));
      }
    });
  });
  runner.on('verify_start', ({ command }) =>
    console.log(chalk.blue(`\n⚖  taskwerk verifying: ${command}`))
  );
  runner.on('verify_end', check =>
    console.log(
      check.passed
        ? chalk.green('   ✓ verification passed')
        : chalk.red(
            `   ✗ verification failed (exit ${check.exitCode})\n${chalk.gray(lastLines(check.tail, 12))}`
          )
    )
  );
}

export function printOutcome(result) {
  const { task, outcome, report, reason, patchFile } = result;
  const color =
    { review: chalk.cyan, accepted: chalk.green, failed: chalk.red, skipped: chalk.yellow }[
      outcome
    ] || chalk.white;
  console.log(
    `\n${color.bold(`■ ${task.id} ${outcome}`)}${reason ? chalk.gray(` (${reason})`) : ''}`
  );
  if (report) {
    const f = report.filesChanged;
    const n = f.created.length + f.modified.length + f.deleted.length;
    console.log(
      chalk.gray(
        `  ${report.steps} steps · ${report.stats.toolCalls} tool calls · ${report.stats.denied} denied · ${n} files changed`
      )
    );
    f.created.forEach(p => console.log(chalk.green(`  + ${p}`)));
    f.modified.forEach(p => console.log(chalk.yellow(`  ~ ${p}`)));
    f.deleted.forEach(p => console.log(chalk.red(`  - ${p}`)));
    report.violations.forEach(v => console.log(chalk.red(`  ! ${v}`)));
    if (report.summary && outcome !== 'failed') {
      console.log(`\n${report.summary.trim()}`);
    }
  }
  const next = {
    review: `Review: twrk review ${task.id}   then: twrk accept ${task.id}  or  twrk reject ${task.id} -m "why"`,
    accepted: 'Changes applied to your working tree (not committed).',
    failed: `See: twrk showtask ${task.id}`,
    skipped: '',
  }[outcome];
  if (next) {
    console.log(chalk.gray(`\n${next}`));
  }
  if (patchFile) {
    console.log(chalk.gray(`Patch: ${patchFile}`));
  }
  if (report?.ledger) {
    console.log(chalk.gray(`Ledger: ${report.ledger}`));
  }
}

export function firstLines(text, n) {
  const lines = text.split('\n');
  return lines.length > n ? `${lines.slice(0, n).join('\n')} …` : text;
}

function lastLines(text, n) {
  return text.split('\n').slice(-n).join('\n');
}

/** Options shared by `do` and `run`. */
export function addRunOptions(cmd, DOERS, MODES) {
  return cmd
    .option('-d, --doer <name>', `Doer to use: ${Object.keys(DOERS).join(', ')}`, 'pi')
    .option('-m, --mode <mode>', `Permission mode: ${MODES.join(', ')}`, 'auto')
    .option(
      '--verify <command>',
      "Command taskwerk runs to check the work (default: the task's planned verify)"
    )
    .option('--retries <n>', 'Extra attempts when verification fails', v => parseInt(v, 10), 2)
    .option('--auto-accept', 'Apply and accept the work when verification passes')
    .option('--in-place', 'Work directly in your checkout instead of an isolated git worktree')
    .option('--keep-worktree', 'Do not delete the worktree after the run (debugging)')
    .option('--allow-path <glob>', 'Limit writes to these paths (repeatable)', collect, [])
    .option('--protect <glob>', 'Never allow writes to these paths (repeatable)', collect, [])
    .option('--max-steps <n>', 'Maximum doer turns/steps per attempt', v => parseInt(v, 10), 40)
    .option(
      '--max-tool-calls <n>',
      'Supervisor budget for tool calls per attempt',
      v => parseInt(v, 10),
      200
    )
    .option('--provider <name>', 'Override AI provider')
    .option('--model <name>', 'Override AI model')
    .option('--non-interactive', 'Never prompt; calls that need approval are denied')
    .option('--verbose', 'Show tool output as the doer works')
    .option('--json', 'Print the result as JSON');
}

export function runnerOptions(options, { api, model, cwd }) {
  const interactive = !options.nonInteractive && process.stdin.isTTY;
  return {
    api,
    model,
    cwd,
    doer: options.doer,
    mode: options.mode,
    verify: options.verify,
    retries: options.retries,
    autoAccept: !!options.autoAccept,
    isolate: !options.inPlace,
    keepWorktree: !!options.keepWorktree,
    allowPaths: options.allowPath,
    protectedPaths: options.protect,
    maxSteps: options.maxSteps,
    limits: { maxToolCalls: options.maxToolCalls },
    ask: interactive ? askUser : null,
  };
}

export function jsonResult(r) {
  return {
    task: r.task?.id,
    status: r.task?.status,
    outcome: r.outcome,
    reason: r.reason,
    patch: r.patchFile,
    verify: r.check ? { passed: r.check.passed, exitCode: r.check.exitCode } : undefined,
    report: r.report,
  };
}
