import { Command } from 'commander';
import chalk from 'chalk';
import { Ledger, renderTree } from '../ledger/index.js';
import { gitRoot, applyPatch } from '../supervisor/worktree.js';
import { planTask, reviewPatch } from '../orchestrator/index.js';
import { buildModel, explainError, openApi } from './doer-cli.js';

/** Commands over the task tree: plan, tree, ready, review, accept, reject. */

export function planCommand() {
  return new Command('plan')
    .description('Decompose a task (or a new goal) into a tree of subtasks')
    .argument('<goal...>', 'A task ID to decompose, or a goal; a goal creates the root task')
    .option(
      '--depth <n>',
      'Levels to decompose (non-leaf subtasks are planned again)',
      v => parseInt(v, 10),
      1
    )
    .option('--max-children <n>', 'Most subtasks per level', v => parseInt(v, 10), 7)
    .option('--dry-run', 'Show the plan without writing it')
    .option('--provider <name>', 'Override AI provider')
    .option('--model <name>', 'Override AI model')
    .option('--json', 'Print the result as JSON')
    .addHelpText(
      'after',
      `
A subtask is a leaf when one agent can complete and verify it in a single bounded
run. Others are tagged needs-plan and decomposed again with --depth or a later plan.
Each subtask may carry a verify command; taskwerk only runs planned verify commands
that classify as read or test/build.

Examples:
  $ twrk plan "Add rate limiting to the API" --depth 2
  $ twrk plan TASK-010 --dry-run
  $ twrk tree TASK-010 && twrk run TASK-010`
    )
    .action(async (goalArgs, options) => {
      const api = openApi();
      try {
        const arg = goalArgs.join(' ');
        const first = goalArgs[0];
        let taskId;
        if (/^(TASK-)?\d+(\.\d+)*$/i.test(first) && goalArgs.length === 1) {
          taskId = api.getTask(first).id;
        } else if (options.dryRun) {
          throw new Error('--dry-run needs an existing task ID (a goal would create a task)');
        } else {
          const root = await api.createTask({
            name: arg.length > 120 ? `${arg.slice(0, 117)}...` : arg,
            description: arg.slice(0, 1000),
            created_by: 'human',
          });
          taskId = root.id;
          if (!options.json) {
            console.log(chalk.gray(`Created ${root.id}`));
          }
        }
        const model = buildModel(options);
        const result = await planTask({
          api,
          model,
          taskId,
          cwd: gitRoot(process.cwd()) || process.cwd(),
          depth: options.depth,
          maxChildren: options.maxChildren,
          dryRun: !!options.dryRun,
          onPlan: (task, plan) => {
            if (options.json) {
              return;
            }
            console.log(chalk.bold(`\n${task.id} ${task.name}`) + chalk.gray(`  [${model.label}]`));
            if (!plan.subtasks.length) {
              console.log(chalk.gray('  already a leaf; nothing to split'));
            }
            for (const s of plan.subtasks) {
              const meta = [
                s.leaf ? null : 'needs-plan',
                s.depends_on.length ? `after ${s.depends_on.join(',')}` : null,
                s.verify ? `verify: ${s.verify}` : null,
              ].filter(Boolean);
              console.log(
                `  ${s.key}. ${s.name}${meta.length ? chalk.gray(`  (${meta.join('; ')})`) : ''}`
              );
            }
            if (plan.rationale) {
              console.log(chalk.gray(`  ${plan.rationale}`));
            }
          },
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              { task: result.task.id, plan: result.plan, created: result.created.map(t => t.id) },
              null,
              2
            )
          );
        } else if (!options.dryRun) {
          console.log(`\n${renderTree(new Ledger(api).tree(taskId)).join('\n')}`);
          console.log(chalk.gray(`\nNext: twrk run ${taskId}`));
        }
      } catch (error) {
        explainError(error);
      }
    });
}

export function treeCommand() {
  return new Command('tree')
    .description('Show the task tree with status, claims, dependencies and what is ready')
    .argument('[root]', 'Only this subtree')
    .option('--json', 'Print as JSON')
    .action((root, options) => {
      const api = openApi();
      try {
        const tree = new Ledger(api).tree(root);
        console.log(
          options.json ? JSON.stringify(tree, null, 2) : renderTree(tree).join('\n') || 'No tasks.'
        );
      } catch (error) {
        explainError(error);
      }
    });
}

export function readyCommand() {
  return new Command('ready')
    .description('List leaf tasks an agent could start now (todo, unclaimed, dependencies done)')
    .argument('[root]', 'Only under this task')
    .option('--json', 'Print as JSON')
    .action((root, options) => {
      const api = openApi();
      try {
        const ready = new Ledger(api).ready({ root });
        if (options.json) {
          console.log(
            JSON.stringify(
              ready.map(t => ({ id: t.id, name: t.name, priority: t.priority })),
              null,
              2
            )
          );
        } else if (!ready.length) {
          console.log('Nothing is ready.');
        } else {
          ready.forEach(t => console.log(`${t.id}  ${t.name}${chalk.gray(`  [${t.priority}]`)}`));
        }
      } catch (error) {
        explainError(error);
      }
    });
}

export function reviewCommand() {
  return new Command('review')
    .description("List tasks waiting for review, or show one task's result and patch")
    .argument('[id]', 'Task to show')
    .option('--stat', 'Show only the file summary, not the full patch')
    .action((id, options) => {
      const api = openApi();
      try {
        if (!id) {
          const tasks = api.listTasks({
            status: 'review',
            order_by: 'updated_at',
            order_dir: 'ASC',
          });
          if (!tasks.length) {
            console.log('Nothing is waiting for review.');
            return;
          }
          for (const t of tasks) {
            const r = t.metadata.review || {};
            const v = r.verify
              ? r.verify.passed
                ? chalk.green(' ✓ verified')
                : chalk.yellow(' unverified')
              : chalk.gray(' no verify');
            console.log(`${t.id}  ${t.name}${chalk.gray(`  by ${r.by || '?'}`)}${v}`);
          }
          console.log(
            chalk.gray(
              '\ntwrk review <id> to see one; twrk accept <id> / twrk reject <id> -m "why"'
            )
          );
          return;
        }
        const task = api.getTask(id);
        const r = task.metadata.review;
        if (!r) {
          console.log(`${task.id} has no submitted work (status: ${task.status}).`);
          return;
        }
        console.log(chalk.bold(`${task.id} ${task.name}`) + chalk.gray(`  [${task.status}]`));
        console.log(
          chalk.gray(`submitted by ${r.by} at ${r.at}${r.runId ? ` · run ${r.runId}` : ''}`)
        );
        if (r.verify) {
          console.log(
            r.verify.passed
              ? chalk.green(`✓ taskwerk verified: ${r.verify.command}`)
              : chalk.yellow(`✗ verify did not pass: ${r.verify.command}`)
          );
        } else {
          console.log(
            chalk.yellow(
              `⚠ not verified by taskwerk${r.verify_skipped ? ` (${r.verify_skipped})` : ''}`
            )
          );
        }
        if (r.summary) {
          console.log(`\n${r.summary.trim()}`);
        }
        const saved = reviewPatch(task);
        if (saved) {
          console.log(chalk.gray(`\nPatch ${saved.file}`));
          console.log(options.stat ? r.stat || '' : colorDiff(saved.patch));
        } else if (r.isolation === 'in-place') {
          console.log(chalk.gray('\nChanges were made in place; see git diff.'));
        } else if (r.patch === null || r.patch === undefined) {
          console.log(chalk.gray('\nNo file changes.'));
        }
      } catch (error) {
        explainError(error);
      }
    });
}

export function acceptCommand() {
  return new Command('accept')
    .description('Accept a task in review: apply its patch (no commit) and mark it done')
    .argument('<id>', 'Task ID')
    .option('-m, --message <note>', 'Note to record')
    .action(async (id, options) => {
      const api = openApi();
      try {
        const task = api.getTask(id);
        let saved = null;
        if (task.status === 'review') {
          saved = reviewPatch(task);
          if (task.metadata.review?.patch && !saved) {
            throw new Error(`patch file is missing: ${task.metadata.review.patch}`);
          }
        } else if (!new Ledger(api).snapshot().get(task.id).children.length) {
          // Only a decomposed parent can be closed directly; leaves go through review.
          throw new Error(`${task.id} is ${task.status}, not in review`);
        }
        if (saved) {
          const root = gitRoot(process.cwd());
          if (!root) {
            throw new Error('not in a git repository; cannot apply the patch');
          }
          const applied = applyPatch(root, saved.patch);
          if (!applied.ok) {
            throw new Error(`${applied.reason} (patch: ${saved.file})`);
          }
          console.log(
            chalk.green(
              `✓ applied ${saved.file}${applied.threeWay ? ' (3-way merge; results are staged)' : ''}`
            )
          );
        }
        const closed = await new Ledger(api).accept(task.id, 'human', options.message);
        console.log(chalk.green(`✓ ${task.id} done`));
        closed.forEach(pid => console.log(chalk.green(`✓ ${pid} done (all subtasks closed)`)));
        console.log(chalk.gray('Nothing was committed.'));
      } catch (error) {
        explainError(error);
      }
    });
}

export function rejectCommand() {
  return new Command('reject')
    .description('Send a task in review back to todo with feedback for the next attempt')
    .argument('<id>', 'Task ID')
    .option('-m, --message <feedback>', 'What was wrong; the next doer run sees this')
    .action(async (id, options) => {
      const api = openApi();
      try {
        const task = api.getTask(id);
        if (task.status !== 'review') {
          throw new Error(`${task.id} is ${task.status}, not in review`);
        }
        await new Ledger(api).reject(task.id, 'human', options.message || '');
        console.log(
          `↩ ${task.id} back to todo${options.message ? ' with your feedback' : ''}. Nothing was applied.`
        );
      } catch (error) {
        explainError(error);
      }
    });
}

function colorDiff(patch) {
  return patch
    .split('\n')
    .map(l =>
      l.startsWith('+++') || l.startsWith('---')
        ? chalk.bold(l)
        : l.startsWith('+')
          ? chalk.green(l)
          : l.startsWith('-')
            ? chalk.red(l)
            : l.startsWith('@@')
              ? chalk.cyan(l)
              : l
    )
    .join('\n');
}
