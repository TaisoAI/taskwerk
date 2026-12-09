import { EventEmitter } from 'events';
import { createPiTools, toolSpecs } from './tools.js';
import { allowAll } from '../hooks.js';

/**
 * PiDoer: a small re-implementation of the pi coding agent's loop
 * (badlogic/pi-mono, packages/agent + packages/coding-agent).
 *
 * - Native tool calling with four tools: read, write, edit, bash.
 * - Loop: call model -> run every tool call in the reply -> append results -> repeat.
 *   Stops when the model replies with no tool calls and nothing is queued.
 * - Emits pi-style lifecycle events (agent_start, turn_start, message_end,
 *   tool_execution_start, tool_execution_end, turn_end, agent_end).
 * - steer(text) queues a user message delivered after the current tool batch.
 *
 * The doer does the work (it writes files, runs commands). It has no permission
 * logic: every tool call goes through hooks.beforeToolCall / hooks.afterToolCall,
 * which taskwerk's Supervisor provides.
 */
export class PiDoer extends EventEmitter {
  static id = 'pi';

  constructor({ model, cwd, hooks = allowAll, maxTurns = 40, bashTimeoutMs, systemPrompt } = {}) {
    super();
    if (!model) {
      throw new Error('PiDoer requires a model');
    }
    this.model = model;
    this.cwd = cwd || process.cwd();
    this.hooks = hooks;
    this.maxTurns = maxTurns;
    this.tools = createPiTools({ cwd: this.cwd, bashTimeoutMs });
    this.systemPrompt = systemPrompt || defaultSystemPrompt(this.cwd);
    this.steeringQueue = [];
    this.abortController = new AbortController();
    this.messages = [];
  }

  steer(text) {
    this.steeringQueue.push(text);
  }

  abort(reason = 'aborted') {
    this.abortReason = reason;
    this.abortController.abort();
  }

  get aborted() {
    return this.abortController.signal.aborted;
  }

  async run(instruction) {
    const messages = this.messages;
    messages.push({ role: 'user', content: instruction });
    const usage = { input: 0, output: 0 };
    let turns = 0;
    let lastText = '';

    this.emit('agent_start', { doer: 'pi', instruction });

    try {
      while (turns < this.maxTurns) {
        if (this.aborted) {
          return this.finish('halted', lastText, turns, usage, this.abortReason);
        }
        turns++;
        this.emit('turn_start', { turn: turns });

        const res = await this.model.complete({
          system: this.systemPrompt,
          messages,
          tools: toolSpecs(this.tools),
        });
        addUsage(usage, res.usage);
        lastText = res.text || lastText;

        messages.push({
          role: 'assistant',
          content: res.text || '',
          tool_calls: res.toolCalls.length
            ? res.toolCalls.map(tc => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              }))
            : undefined,
          // Provider-native blocks (e.g. Claude thinking) replayed verbatim on the next call.
          raw_content: res.raw?.raw_content,
        });
        this.emit('message_end', { turn: turns, text: res.text, toolCalls: res.toolCalls });

        if (res.stopReason === 'refusal') {
          return this.finish('error', res.text, turns, usage, 'model refused');
        }

        if (res.toolCalls.length === 0) {
          if (this.steeringQueue.length > 0) {
            this.drainSteering(messages);
            this.emit('turn_end', { turn: turns });
            continue;
          }
          this.emit('turn_end', { turn: turns });
          return this.finish('completed', res.text, turns, usage);
        }

        for (const call of res.toolCalls) {
          const result = await this.executeTool(call, turns);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: result.isError ? `Error: ${result.content}` : result.content,
          });
          if (this.aborted) {
            break;
          }
        }

        this.drainSteering(messages);
        this.emit('turn_end', { turn: turns });
      }
      return this.finish('step_limit', lastText, turns, usage, `reached ${this.maxTurns} turns`);
    } catch (error) {
      return this.finish('error', lastText, turns, usage, error.message);
    }
  }

  async executeTool(call, turn) {
    const event = { doer: 'pi', turn, id: call.id, tool: call.name, args: call.args };
    this.emit('tool_execution_start', event);

    let result;
    const tool = this.tools[call.name];
    if (!tool) {
      result = { content: `Unknown tool: ${call.name}`, isError: true };
    } else if (call.args?.__invalid_json !== undefined) {
      result = { content: 'Tool arguments were not valid JSON.', isError: true };
    } else {
      const gate = await this.hooks.beforeToolCall(event);
      if (!gate.allow) {
        result = {
          content: `Blocked by taskwerk supervisor: ${gate.reason}`,
          isError: true,
          blocked: true,
        };
      } else {
        try {
          result = await tool.execute(call.args, { signal: this.abortController.signal });
        } catch (error) {
          result = { content: error.message, isError: true };
        }
      }
    }

    const after = (await this.hooks.afterToolCall(event, result)) || {};
    if (after.steer) {
      this.steer(after.steer);
    }
    if (after.halt) {
      this.abort(after.reason || 'halted by supervisor');
    }
    this.emit('tool_execution_end', { ...event, result });
    return result;
  }

  drainSteering(messages) {
    while (this.steeringQueue.length > 0) {
      messages.push({ role: 'user', content: this.steeringQueue.shift() });
    }
  }

  finish(status, summary, turns, usage, reason) {
    const out = { doer: 'pi', status, summary: summary || '', steps: turns, usage, reason };
    this.emit('agent_end', out);
    return out;
  }
}

function addUsage(acc, u) {
  if (!u) {
    return;
  }
  acc.input += u.prompt_tokens || u.input_tokens || 0;
  acc.output += u.completion_tokens || u.output_tokens || 0;
}

export function defaultSystemPrompt(cwd) {
  return `You are a coding assistant running inside a doer harness supervised by taskwerk. Help complete the task by inspecting files, running commands, and modifying code.

Tools:
- read: read file contents (line-numbered; page with offset/limit)
- bash: run shell commands (ls, grep, find, tests, builds). Each call is a fresh shell.
- edit: exact-text replacements in a file (edits: [{oldText, newText}], each unique)
- write: create a file or overwrite it completely

Guidelines:
- Look before you change: read the relevant files first.
- Prefer edit for changes to existing files; use write for new files or full rewrites.
- Keep changes minimal and focused on the task. Run tests when they exist.
- Some tool calls may be blocked by the supervisor that owns this workspace. If a call is blocked, do not retry it unchanged: choose another approach or explain what you need.
- Do not commit, push, or modify .git or .taskwerk; the supervisor manages version control and task state.
- When done, reply without tool calls and give a short summary: what changed, which files, and how you verified it.

Working directory: ${cwd}`;
}
