import { PiDoer } from './pi/index.js';
import { SweDoer } from './swe/index.js';

export { PiDoer, SweDoer };
export { LLMManagerModel, ScriptedModel } from './model.js';
export { allowAll } from './hooks.js';

export const DOERS = {
  pi: {
    Class: PiDoer,
    description:
      'pi-style: native tool calling with read/write/edit/bash (needs a tool-calling model)',
  },
  swe: {
    Class: SweDoer,
    description:
      'mini-swe-agent-style: one bash command per step, text-parsed (works with any model)',
  },
};

/**
 * @param {'pi'|'swe'} name
 * @param {Object} opts constructor options (model, cwd, hooks, limits)
 */
export function createDoer(name, opts) {
  const entry = DOERS[name];
  if (!entry) {
    throw new Error(`Unknown doer "${name}". Available: ${Object.keys(DOERS).join(', ')}`);
  }
  return new entry.Class(opts);
}
