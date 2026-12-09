import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { Ledger, NEEDS_PLAN_TAG } from '../ledger/index.js';

export const PLANNER_SYSTEM = `You break software tasks into subtasks for autonomous coding agents.

The leaf test: a subtask is a leaf when ONE agent can complete it AND show it works in a
single bounded run (a few files, well under 30 tool calls, with a concrete check).
Anything bigger is not a leaf (leaf: false); it will be broken down again later.

Rules:
- Return between 2 and {max} subtasks, or an empty list if the task already passes the leaf test.
- Subtasks must not overlap. Together they must cover the whole task.
- Use depends_on (keys of earlier subtasks) only when one subtask truly needs another's result.
- "verify" is an optional shell command that exits 0 only when the subtask is done, e.g. a
  focused test run. Read-only or test/build commands only; never install, delete or push.
- Write each description so an agent with no other context can do the work.

Reply with one JSON object in a \`\`\`json fenced block and nothing else:
{"subtasks":[{"key":"a","name":"...","description":"...","depends_on":[],"leaf":true,"verify":"npm test -- auth","priority":"medium"}],
 "rationale":"one or two sentences"}`;

/**
 * Decompose a task into a subtree in the ledger.
 *
 * @param {Object} o
 * @param {import('../api/taskwerk-api.js').TaskwerkAPI} o.api
 * @param {Object} o.model {complete, label}
 * @param {string} o.taskId task to decompose
 * @param {string} [o.cwd] repo, used to give the planner an outline
 * @param {number} [o.depth=1] how many levels to decompose (non-leaves are planned again)
 * @param {number} [o.maxChildren=7]
 * @param {boolean} [o.dryRun=false] return the plan without writing it
 * @param {Function} [o.onPlan] (task, plan) callback per level, for display
 */
export async function planTask(o) {
  const { api, model, depth = 1, maxChildren = 7, dryRun = false, onPlan } = o;
  const ledger = new Ledger(api);
  const task = api.getTask(o.taskId);
  const plan = await proposePlan({ api, ledger, model, task, cwd: o.cwd, maxChildren });
  onPlan?.(task, plan);

  if (dryRun || plan.subtasks.length === 0) {
    if (
      !dryRun &&
      plan.subtasks.length === 0 &&
      api.getTaskTags(task.id).includes(NEEDS_PLAN_TAG)
    ) {
      await api.removeTaskTags(task.id, [NEEDS_PLAN_TAG], 'planner');
      await api.addTaskNote(
        task.id,
        `Planner: already a leaf. ${plan.rationale || ''}`.trim(),
        'planner'
      );
    }
    return { task, plan, created: [] };
  }

  const created = await ledger.createSubtree(task.id, plan.subtasks, {
    by: 'planner',
    source: 'plan',
    model: model.label,
    instruction: task.name,
  });
  if (plan.rationale) {
    await api.addTaskNote(task.id, `Plan (${model.label}): ${plan.rationale}`, 'planner');
  }

  if (depth > 1) {
    for (const child of created) {
      if (api.getTaskTags(child.id).includes(NEEDS_PLAN_TAG)) {
        const sub = await planTask({ ...o, taskId: child.id, depth: depth - 1 });
        created.push(...sub.created);
      }
    }
  }
  return { task, plan, created };
}

async function proposePlan({ api, ledger, model, task, cwd, maxChildren }) {
  const messages = [{ role: 'user', content: planPrompt({ api, ledger, task, cwd }) }];
  const system = PLANNER_SYSTEM.replace('{max}', String(maxChildren));
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await model.complete({ system, messages });
    try {
      return normalizePlan(parsePlan(res.text || ''), maxChildren);
    } catch (error) {
      lastError = error;
      messages.push({
        role: 'assistant',
        content: res.text || '',
        raw_content: res.raw?.raw_content,
      });
      messages.push({
        role: 'user',
        content: `That could not be used: ${error.message}. Reply with only the JSON object in a \`\`\`json block.`,
      });
    }
  }
  throw new Error(`Planner did not return a usable plan: ${lastError.message}`);
}

function planPrompt({ api, ledger, task, cwd }) {
  const parts = [`# Task to decompose\n${task.id}: ${task.name}`];
  if (task.description && task.description !== task.name) {
    parts.push(task.description);
  }
  if (task.content) {
    parts.push(task.content);
  }
  const briefing = ledger.briefing(task.id);
  if (briefing) {
    parts.push(briefing);
  }
  const existing = api.getSubtasks(task.id);
  if (existing.length) {
    parts.push(
      `# Existing subtasks (do not repeat them; add only what is missing)\n${existing
        .map(s => `- ${s.id} [${s.status}] ${s.name}`)
        .join('\n')}`
    );
  }
  const outline = repoOutline(cwd);
  if (outline) {
    parts.push(`# Repository outline\n${outline}`);
  }
  return parts.join('\n\n');
}

/** A cheap, bounded picture of the repo: file list and the top of the README. */
export function repoOutline(cwd, { maxFiles = 300 } = {}) {
  if (!cwd) {
    return '';
  }
  let files = [];
  try {
    files = execFileSync('git', ['ls-files'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .filter(Boolean);
  } catch {
    return '';
  }
  const out = [];
  const shown = files.slice(0, maxFiles);
  out.push('Files:', ...shown.map(f => `  ${f}`));
  if (files.length > maxFiles) {
    out.push(`  … ${files.length - maxFiles} more`);
  }
  const readme = ['README.md', 'readme.md', 'README'].map(f => join(cwd, f)).find(existsSync);
  if (readme) {
    out.push(
      '',
      'README (start):',
      readFileSync(readme, 'utf8').split('\n').slice(0, 40).join('\n')
    );
  }
  return out.join('\n');
}

export function parsePlan(text) {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const raw = fenced ? fenced[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  if (!raw.trim()) {
    throw new Error('no JSON object found');
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`invalid JSON (${error.message})`);
  }
}

function normalizePlan(plan, maxChildren) {
  const list = Array.isArray(plan) ? plan : plan?.subtasks;
  if (!Array.isArray(list)) {
    throw new Error('expected {"subtasks": [...]}');
  }
  if (list.length > maxChildren) {
    throw new Error(`too many subtasks (${list.length}); at most ${maxChildren}`);
  }
  return {
    rationale: typeof plan.rationale === 'string' ? plan.rationale : '',
    subtasks: list.map((s, i) => ({
      key: String(s.key ?? i + 1),
      name: String(s.name || '').trim(),
      description: s.description ? String(s.description) : '',
      depends_on: Array.isArray(s.depends_on) ? s.depends_on.map(String) : [],
      leaf: s.leaf !== false,
      verify: typeof s.verify === 'string' && s.verify.trim() ? s.verify.trim() : undefined,
      priority: s.priority,
    })),
  };
}
