export { TaskRunner, runVerify, reviewPatch } from './run-task.js';
export { planTask, parsePlan, repoOutline, PLANNER_SYSTEM } from './planner.js';

/**
 * Work through the ready leaves of a tree, one at a time.
 *
 * Tasks that end in review do not unblock their dependents until accepted, so with
 * a human review gate the loop naturally stops at the frontier; with autoAccept and
 * verify commands it can walk a whole dependency chain.
 *
 * @param {Object} o
 * @param {import('./run-task.js').TaskRunner} o.runner
 * @param {string} [o.root] limit to this subtree
 * @param {number} [o.maxTasks=10]
 * @param {boolean} [o.stopOnFailure=true]
 * @param {Function} [o.onTask] (task, outcome|null) before (null) and after each task
 * @param {() => boolean} [o.shouldStop]
 */
export async function orchestrate({
  runner,
  root,
  maxTasks = 10,
  stopOnFailure = true,
  onTask,
  shouldStop,
}) {
  const attempted = new Set();
  const results = [];
  while (results.length < maxTasks && !shouldStop?.()) {
    const next = runner.ledger.ready({ root, agent: runner.agent }).find(t => !attempted.has(t.id));
    if (!next) {
      break;
    }
    attempted.add(next.id);
    onTask?.(next, null);
    let result;
    try {
      result = await runner.run(next.id);
    } catch (error) {
      result = { task: next, outcome: 'failed', reason: error.message };
    }
    results.push(result);
    onTask?.(next, result);
    if (result.outcome === 'failed' && stopOnFailure) {
      break;
    }
  }
  const tasks = runner.ledger.snapshot();
  const scope = root ? runner.ledger.scope(tasks, runner.ledger.resolveId(root)) : null;
  const inScope = [...tasks.values()].filter(t => !scope || scope.has(t.id));
  return {
    results,
    ready: runner.ledger.ready({ root }).map(t => t.id),
    review: inScope.filter(t => t.status === 'review').map(t => t.id),
    blocked: inScope.filter(t => t.status === 'blocked').map(t => t.id),
  };
}
