import { EventEmitter } from 'events';
import { runShell } from '../exec.js';
import { allowAll } from '../hooks.js';

export const SUBMIT_SENTINEL = 'COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT';
const ACTION_RE = /```(?:mswea_bash_command|bash|sh)\s*\n([\s\S]*?)\n```/g;
const MAX_OBSERVATION = 10000;

/**
 * SweDoer: a small re-implementation of mini-swe-agent's text-based agent
 * (SWE-agent/mini-swe-agent, agents/default.py + mini_textbased.yaml).
 *
 * - No tool-calling API: every reply must contain exactly ONE fenced bash block.
 *   That makes it work with any chat model, including local ones.
 * - Each command runs in a fresh subprocess (no shell state between steps).
 * - Done when a command's first output line is COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT
 *   and it exits 0; the remaining output is the submission.
 * - Limits: step limit, wall-time limit, 3 consecutive format errors.
 *
 * Every command goes through hooks.beforeToolCall as { tool: 'bash', args: { command } }
 * so the same taskwerk supervisor policy covers both doers.
 */
export class SweDoer extends EventEmitter {
  static id = 'swe';

  constructor({
    model,
    cwd,
    hooks = allowAll,
    stepLimit = 50,
    wallTimeLimitMs = 30 * 60 * 1000,
    commandTimeoutMs = 60000,
    maxConsecutiveFormatErrors = 3,
  } = {}) {
    super();
    if (!model) {
      throw new Error('SweDoer requires a model');
    }
    this.model = model;
    this.cwd = cwd || process.cwd();
    this.hooks = hooks;
    this.stepLimit = stepLimit;
    this.wallTimeLimitMs = wallTimeLimitMs;
    this.commandTimeoutMs = commandTimeoutMs;
    this.maxConsecutiveFormatErrors = maxConsecutiveFormatErrors;
    this.abortController = new AbortController();
    this.messages = [];
    this.steeringQueue = [];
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

  async run(task) {
    const messages = this.messages;
    // First call gets the full instance template; follow-ups (e.g. "verification failed")
    // continue the same conversation as plain user messages.
    messages.push({
      role: 'user',
      content: messages.length ? task : instanceTemplate(task, this.cwd),
    });
    const started = Date.now();
    const usage = { input: 0, output: 0 };
    let steps = 0;
    let formatErrors = 0;
    let lastThought = '';

    this.emit('agent_start', { doer: 'swe', instruction: task });

    try {
      for (;;) {
        if (this.aborted) {
          return this.finish('halted', lastThought, steps, usage, this.abortReason);
        }
        if (this.stepLimit > 0 && steps >= this.stepLimit) {
          return this.finish('step_limit', lastThought, steps, usage, 'LimitsExceeded');
        }
        if (Date.now() - started > this.wallTimeLimitMs) {
          return this.finish('step_limit', lastThought, steps, usage, 'TimeExceeded');
        }
        steps++;
        this.emit('turn_start', { turn: steps });

        const res = await this.model.complete({ system: SYSTEM_TEMPLATE, messages });
        if (res.usage) {
          usage.input += res.usage.prompt_tokens || 0;
          usage.output += res.usage.completion_tokens || 0;
        }
        const text = res.text || '';
        messages.push({ role: 'assistant', content: text, raw_content: res.raw?.raw_content });
        this.emit('message_end', { turn: steps, text });

        const actions = [...text.matchAll(ACTION_RE)].map(m => m[1].trim());
        if (actions.length !== 1) {
          formatErrors++;
          if (formatErrors >= this.maxConsecutiveFormatErrors) {
            return this.finish('error', lastThought, steps, usage, 'RepeatedFormatError');
          }
          messages.push({ role: 'user', content: formatErrorTemplate(actions.length) });
          this.emit('turn_end', { turn: steps });
          continue;
        }
        formatErrors = 0;
        lastThought = text.replace(ACTION_RE, '').trim() || lastThought;

        const command = actions[0];
        const event = {
          doer: 'swe',
          turn: steps,
          id: `step_${steps}`,
          tool: 'bash',
          args: { command },
        };
        this.emit('tool_execution_start', event);

        let result;
        const gate = await this.hooks.beforeToolCall(event);
        if (!gate.allow) {
          result = {
            content: `Blocked by taskwerk supervisor: ${gate.reason}`,
            isError: true,
            blocked: true,
            returncode: 126,
          };
        } else {
          const out = await runShell(command, {
            cwd: this.cwd,
            timeoutMs: this.commandTimeoutMs,
            signal: this.abortController.signal,
          });
          result = {
            content: out.output,
            isError: out.timedOut || out.exitCode !== 0,
            returncode: out.exitCode,
            timedOut: out.timedOut,
          };
        }

        const after = (await this.hooks.afterToolCall(event, result)) || {};
        this.emit('tool_execution_end', { ...event, result });
        if (after.halt) {
          this.abort(after.reason || 'halted by supervisor');
        }
        if (after.steer) {
          this.steer(after.steer);
        }

        const lines = (result.content || '').replace(/^\s+/, '').split('\n');
        if (!result.blocked && result.returncode === 0 && lines[0].trim() === SUBMIT_SENTINEL) {
          this.emit('turn_end', { turn: steps });
          return this.finish('completed', lines.slice(1).join('\n').trim(), steps, usage);
        }

        messages.push({ role: 'user', content: observationTemplate(result) });
        while (this.steeringQueue.length > 0) {
          messages.push({ role: 'user', content: this.steeringQueue.shift() });
        }
        this.emit('turn_end', { turn: steps });
      }
    } catch (error) {
      return this.finish('error', lastThought, steps, usage, error.message);
    }
  }

  finish(status, summary, steps, usage, reason) {
    const out = { doer: 'swe', status, summary: summary || '', steps, usage, reason };
    this.emit('agent_end', out);
    return out;
  }
}

export const SYSTEM_TEMPLATE = `You are a helpful assistant that can interact with a computer.

Your response must contain exactly ONE bash code block with ONE command (or commands connected with && or ||).
Include a THOUGHT section before your command where you explain your reasoning process.
Format your response as shown in <format_example>.

<format_example>
THOUGHT: Your reasoning and analysis here. Explain why you want to perform the action.

\`\`\`mswea_bash_command
your_command_here
\`\`\`
</format_example>

Failure to follow these rules will cause your response to be rejected.`;

function instanceTemplate(task, cwd) {
  return `<task>
${task}
</task>

<instructions>
You are working in the repository at ${cwd}. Complete the task above by running shell commands and editing files.

Recommended workflow:
1. Analyze the codebase: find and read the relevant files
2. Make the changes needed to complete the task
3. Verify your changes (run the tests or a small script)
4. Submit (see below)

Important rules:
1. Every response must contain exactly one action
2. The action must be enclosed in triple backticks with the mswea_bash_command tag
3. Directory or environment variable changes are not persistent. Every action is executed in a new subshell. Prefix commands with \`cd /path &&\` when needed.
4. A supervisor (taskwerk) reviews every command. If a command is blocked, do not repeat it unchanged; try another approach.
5. Do not run git commit/push and do not touch .git or .taskwerk. The supervisor manages version control and task state.

Useful command examples:
- View part of a file: \`nl -ba src/file.js | sed -n '10,40p'\`
- Replace text in a file: \`sed -i.bak 's/old/new/g' file && rm file.bak\` (portable across macOS and Linux)
- Create or overwrite a file:
\`\`\`
cat <<'EOF' > newfile.js
contents here
EOF
\`\`\`

Submission: when the task is complete and verified, run exactly this as your only command, with a short summary of what you changed and how you verified it:
\`echo ${SUBMIT_SENTINEL} && echo "<summary>"\`
Do not combine it with any other command. You cannot continue working after submitting.
</instructions>`;
}

function formatErrorTemplate(found) {
  return `Format error: expected exactly 1 action, found ${found}.

Please always provide EXACTLY ONE action in triple backticks with the mswea_bash_command tag, for example:

THOUGHT: why I am doing this

\`\`\`mswea_bash_command
ls -la
\`\`\`

If you have completed your assignment, submit with: \`echo ${SUBMIT_SENTINEL} && echo "<summary>"\``;
}

function observationTemplate(result) {
  const output = result.content || '';
  const rc = `<returncode>${result.returncode ?? 'null'}</returncode>`;
  const extra = result.timedOut ? '\n<exception>Command timed out and was killed.</exception>' : '';
  if (output.length < MAX_OBSERVATION) {
    return `${rc}${extra}\n<output>\n${output}</output>`;
  }
  const half = MAX_OBSERVATION / 2;
  return `${rc}${extra}
<warning>
The output of your last command was too long.
Please try a different command that produces less output.
Use head, tail, grep or sed -n to look at a narrower range.
</warning>
<output_head>
${output.slice(0, half)}
</output_head>
<elided_chars>
${output.length - 2 * half} characters elided
</elided_chars>
<output_tail>
${output.slice(-half)}
</output_tail>`;
}
