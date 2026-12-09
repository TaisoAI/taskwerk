import { createInterface } from 'readline';
import { Ledger, renderTree } from '../ledger/index.js';
import { version as taskwerkVersion } from '../version.js';

/**
 * Minimal MCP server (JSON-RPC 2.0, newline-delimited over stdio) exposing the
 * task ledger to any agent: Claude Code, pi, Cursor, or taskwerk's own doers.
 *
 * Agents can read the tree, claim leaves, take notes, add subtasks, and submit
 * work for review. They cannot accept work: closing a task stays with a human
 * (twrk accept) or with taskwerk's own verification.
 */

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const agentProp = {
  agent: {
    type: 'string',
    description: 'Your agent name, e.g. "claude-code". Defaults to the MCP client name.',
  },
};

export const TOOLS = [
  {
    name: 'taskwerk_tree',
    description:
      'Show the task tree (or one subtree) with status, claims, dependencies, and which leaves are ready. Start here to see the plan.',
    inputSchema: {
      type: 'object',
      properties: { root: { type: 'string', description: 'Task ID of the subtree root' } },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'taskwerk_ready',
    description:
      'List leaf tasks you could start now: todo, unclaimed, all dependencies done. Highest priority first.',
    inputSchema: {
      type: 'object',
      properties: { root: { type: 'string' }, limit: { type: 'integer' } },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'taskwerk_show',
    description:
      'Get one task with its briefing: where it sits in the tree, what its dependencies produced, earlier failed attempts and reviewer feedback, and its notes.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'taskwerk_claim',
    description:
      'Claim a ready task before working on it, so no other agent takes it. Fails if someone else holds it. Claims expire after 2 hours without activity.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, ...agentProp },
      required: ['id'],
    },
  },
  {
    name: 'taskwerk_note',
    description:
      'Record progress, a decision, or a finding on a task. Notes are shown to whoever works on it next.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, note: { type: 'string' }, ...agentProp },
      required: ['id', 'note'],
    },
  },
  {
    name: 'taskwerk_submit',
    description:
      'Say you have finished a task you claimed. It moves to "review"; it is not done until a human accepts it. Include what you changed and how you checked it.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        summary: { type: 'string', description: 'What changed and how you verified it' },
        ...agentProp,
      },
      required: ['id', 'summary'],
    },
  },
  {
    name: 'taskwerk_release',
    description:
      'Give back a task you claimed but cannot finish. Use blocked=true when it needs a human; otherwise it returns to todo for another attempt.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        reason: { type: 'string' },
        blocked: { type: 'boolean' },
        ...agentProp,
      },
      required: ['id', 'reason'],
    },
  },
  {
    name: 'taskwerk_plan',
    description:
      'Add subtasks under a task (or new top-level tasks if parent is omitted). A subtask is a leaf if one agent can complete and verify it in one bounded run; set leaf=false otherwise. depends_on lists keys of other items in this call.',
    inputSchema: {
      type: 'object',
      properties: {
        parent: { type: 'string' },
        subtasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              depends_on: { type: 'array', items: { type: 'string' } },
              leaf: { type: 'boolean' },
              verify: {
                type: 'string',
                description: 'Shell command that exits 0 when this subtask is done',
              },
              priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
            },
            required: ['name'],
          },
        },
        ...agentProp,
      },
      required: ['subtasks'],
    },
  },
];

export class McpServer {
  /** @param {import('../api/taskwerk-api.js').TaskwerkAPI} api */
  constructor(api, { input = process.stdin, output = process.stdout } = {}) {
    this.api = api;
    this.ledger = new Ledger(api);
    this.input = input;
    this.output = output;
    this.clientName = 'mcp-agent';
  }

  start() {
    const rl = createInterface({ input: this.input });
    // One message at a time, in order: a claim must not race the plan that created the task.
    let queue = Promise.resolve();
    rl.on('line', line => {
      queue = queue.then(() => this.onLine(line));
    });
    return new Promise(resolve => rl.on('close', () => queue.then(resolve)));
  }

  send(msg) {
    this.output.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  }

  async onLine(line) {
    if (!line.trim()) {
      return;
    }
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.send({ id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const isRequest = msg.id !== undefined && msg.id !== null;
    try {
      const result = await this.handle(msg);
      if (isRequest) {
        this.send({ id: msg.id, result });
      }
    } catch (error) {
      if (isRequest) {
        this.send({ id: msg.id, error: { code: error.code || -32603, message: error.message } });
      }
    }
  }

  async handle({ method, params = {} }) {
    switch (method) {
      case 'initialize': {
        this.clientName = params.clientInfo?.name || this.clientName;
        const requested = params.protocolVersion;
        return {
          protocolVersion: SUPPORTED_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_VERSIONS[1],
          capabilities: { tools: {} },
          serverInfo: { name: 'taskwerk', version: taskwerkVersion },
          instructions:
            'taskwerk is the shared task ledger. Check taskwerk_ready, claim a task before working on it, take notes as you go, and submit when done. A human accepts submitted work.',
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS };
      case 'tools/call':
        return this.callTool(params.name, params.arguments || {});
      default: {
        const error = new Error(`Method not found: ${method}`);
        error.code = -32601;
        throw error;
      }
    }
  }

  async callTool(name, args) {
    try {
      const text = await this.runTool(name, args);
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      // Tool failures are results the agent can read, not protocol errors.
      return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
    }
  }

  async runTool(name, args) {
    const agent = args.agent || this.clientName;
    const L = this.ledger;
    switch (name) {
      case 'taskwerk_tree': {
        const tree = L.tree(args.root);
        return tree.length ? renderTree(tree).join('\n') : 'No tasks.';
      }
      case 'taskwerk_ready': {
        const ready = L.ready({ root: args.root, agent, limit: args.limit || 20 });
        return ready.length
          ? ready.map(t => `${t.id} [${t.priority}] ${t.name}`).join('\n')
          : 'Nothing is ready.';
      }
      case 'taskwerk_show': {
        const t = this.api.getTask(args.id);
        const notes = this.api.getTaskNotes(t.id).slice(0, 10);
        return [
          `${t.id}: ${t.name}`,
          `status: ${t.status}${t.claimed_by ? ` (claimed by ${t.claimed_by})` : ''} · priority: ${t.priority}`,
          t.description && t.description !== t.name ? `\n${t.description}` : null,
          t.content ? `\n${t.content}` : null,
          t.metadata.verify ? `\nVerify with: ${t.metadata.verify}` : null,
          L.briefing(t.id) ? `\n${L.briefing(t.id)}` : null,
          notes.length
            ? `\n## Notes (newest first)\n${notes.map(n => `- [${n.user}] ${n.note}`).join('\n')}`
            : null,
        ]
          .filter(Boolean)
          .join('\n');
      }
      case 'taskwerk_claim': {
        const task = this.api.getTask(args.id);
        const snap = L.snapshot();
        const blocker = L.blocker(snap, snap.get(task.id), { agent });
        if (blocker && !(task.status === 'in-progress' && task.claimed_by === agent)) {
          throw new Error(`${task.id} is not ready: ${blocker}`);
        }
        if (!(await L.claim(task.id, agent))) {
          throw new Error(`${task.id} is held by ${this.api.getTask(task.id).claimed_by}`);
        }
        return `Claimed ${task.id} for ${agent}. Submit with taskwerk_submit when finished, or taskwerk_release if you stop.`;
      }
      case 'taskwerk_note': {
        const t = this.api.getTask(args.id);
        await this.api.addTaskNote(t.id, String(args.note), agent);
        if (t.claimed_by === agent) {
          L.heartbeat(t.id, agent);
        }
        return `Noted on ${t.id}.`;
      }
      case 'taskwerk_submit': {
        const t = this.requireClaim(args.id, agent);
        await L.submit(t.id, agent, {
          summary: String(args.summary || ''),
          evidence: { via: 'mcp' },
        });
        return `${t.id} is in review. A human will accept or reject it.`;
      }
      case 'taskwerk_release': {
        const t = this.requireClaim(args.id, agent);
        await L.release(t.id, agent, {
          status: args.blocked ? 'blocked' : 'todo',
          note: `Released by ${agent}: ${args.reason}`,
        });
        return `${t.id} released (${args.blocked ? 'blocked' : 'todo'}).`;
      }
      case 'taskwerk_plan': {
        const created = await L.createSubtree(args.parent || null, args.subtasks || [], {
          by: agent,
          source: 'mcp',
          instruction: args.parent ? `plan under ${args.parent}` : 'plan',
        });
        return `Created ${created.length} task(s):\n${created.map(c => `${c.id} ${c.name}`).join('\n')}`;
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  requireClaim(id, agent) {
    const t = this.api.getTask(id);
    if (t.claimed_by !== agent || t.status !== 'in-progress') {
      throw new Error(
        `${t.id} is not claimed by ${agent} (status ${t.status}${t.claimed_by ? `, claimed by ${t.claimed_by}` : ''}); claim it first`
      );
    }
    return t;
  }
}
