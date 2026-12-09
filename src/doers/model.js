/**
 * Model adapters for doers.
 *
 * A doer only needs one method:
 *   complete({ system, messages, tools? }) -> { text, toolCalls, usage, stopReason, raw }
 *
 * `messages` use the OpenAI-style shape the rest of taskwerk already uses
 * ({role, content, tool_calls?, tool_call_id?}), so they pass straight through
 * LLMManager and its providers.
 */

/**
 * Wraps taskwerk's LLMManager (whatever provider/model `twrk aiconfig` selected).
 */
export class LLMManagerModel {
  constructor(llmManager, { provider, model, maxTokens = 16000 } = {}) {
    this.llm = llmManager;
    this.provider = provider;
    this.model = model;
    this.maxTokens = maxTokens;
  }

  get label() {
    const provider = this.provider || this.llm.configManager?.get('ai.current_provider');
    const model = this.model || this.llm.configManager?.get('ai.current_model');
    return `${provider || '?'}/${model || '?'}`;
  }

  async complete({ system, messages, tools }) {
    const params = {
      messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
      maxTokens: this.maxTokens,
      // Current Claude and OpenAI reasoning models reject sampling params; let providers default.
      temperature: undefined,
    };
    if (tools && tools.length > 0) {
      params.tools = tools;
    }
    if (this.provider) {
      params.provider = this.provider;
    }
    if (this.model) {
      params.model = this.model;
    }

    const res = await this.llm.complete(params);
    return {
      text: res.content || '',
      toolCalls: (res.tool_calls || []).map(tc => ({
        id: tc.id,
        name: tc.function?.name,
        args: parseArgs(tc.function?.arguments),
      })),
      usage: res.usage || null,
      stopReason: res.stop_reason || null,
      raw: res,
    };
  }
}

/**
 * Deterministic model for tests and `--dry-run`: replays a fixed list of responses.
 * Each entry is { text?, toolCalls?: [{name, args}] } or a function(messages) -> entry.
 */
export class ScriptedModel {
  constructor(script) {
    this.script = [...script];
    this.calls = [];
    this.label = 'scripted';
  }

  async complete(req) {
    this.calls.push({ ...req, messages: [...req.messages] });
    let next = this.script.shift();
    if (typeof next === 'function') {
      next = next(req.messages);
    }
    if (!next) {
      return { text: 'Script exhausted.', toolCalls: [], usage: null, stopReason: 'end_turn' };
    }
    return {
      text: next.text || '',
      toolCalls: (next.toolCalls || []).map((tc, i) => ({
        id: tc.id || `call_${this.calls.length}_${i}`,
        name: tc.name,
        args: tc.args || {},
      })),
      usage: null,
      stopReason: next.toolCalls?.length ? 'tool_use' : 'end_turn',
      raw: null,
    };
  }
}

function parseArgs(args) {
  if (args && typeof args === 'object') {
    return args;
  }
  try {
    return JSON.parse(args || '{}');
  } catch {
    return { __invalid_json: String(args) };
  }
}
