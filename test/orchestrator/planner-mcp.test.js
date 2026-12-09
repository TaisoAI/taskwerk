import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PassThrough } from 'stream';
import { ScriptedModel } from '../../src/doers/index.js';
import { createTestDatabase } from '../helpers/database-test-helper.js';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';
import { Ledger, NEEDS_PLAN_TAG } from '../../src/ledger/index.js';
import { planTask, parsePlan } from '../../src/orchestrator/index.js';
import { McpServer } from '../../src/mcp/server.js';

let db;
let api;
beforeEach(() => {
  db = createTestDatabase();
  api = new TaskwerkAPI(db.database);
});
afterEach(() => db.cleanup());

const json = obj => ({ text: `Here is the plan.\n\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\`` });

describe('planner', () => {
  it('writes a validated subtree with provenance, and recurses into non-leaves', async () => {
    const root = await api.createTask({ name: 'Add rate limiting' });
    const model = new ScriptedModel([
      json({
        rationale: 'store first, then middleware',
        subtasks: [
          { key: 's', name: 'Token bucket store', verify: 'npm test -- bucket' },
          { key: 'm', name: 'Middleware and config', depends_on: ['s'], leaf: false },
        ],
      }),
      json({ subtasks: [{ name: 'Express middleware' }, { name: 'Config flag' }] }),
    ]);
    const result = await planTask({ api, model, taskId: root.id, depth: 2 });

    expect(result.created.map(t => t.name)).toEqual([
      'Token bucket store',
      'Middleware and config',
      'Express middleware',
      'Config flag',
    ]);
    const store = api.getTask(`${root.id}.1`);
    expect(store.metadata).toMatchObject({
      verify: 'npm test -- bucket',
      plan: { by: 'planner', model: 'scripted' },
    });
    expect(store.source).toBe('plan');
    expect(api.getTaskDependencies(`${root.id}.2`).map(d => d.id)).toEqual([store.id]);
    expect(api.getTaskTags(`${root.id}.2`)).not.toContain(NEEDS_PLAN_TAG);
    expect(new Ledger(api).ready().map(t => t.id)).toEqual([store.id]);
    // The planner saw the leaf test.
    expect(model.calls[0].system).toContain('The leaf test');
  });

  it('retries once on unusable output and supports dry runs', async () => {
    const root = await api.createTask({ name: 'X' });
    const model = new ScriptedModel([
      { text: 'sorry, no json' },
      json({ subtasks: [{ name: 'A' }, { name: 'B' }] }),
    ]);
    const result = await planTask({ api, model, taskId: root.id, dryRun: true });
    expect(result.plan.subtasks).toHaveLength(2);
    expect(api.getSubtasks(root.id)).toHaveLength(0);
    expect(model.calls[1].messages.at(-1).content).toContain('could not be used');
  });

  it('parses fenced or bare JSON', () => {
    expect(parsePlan('{"subtasks":[]}')).toEqual({ subtasks: [] });
    expect(() => parsePlan('nothing')).toThrow();
  });
});

describe('MCP server', () => {
  function connect() {
    const input = new PassThrough();
    const output = new PassThrough();
    const server = new McpServer(api, { input, output });
    server.start();
    let buffer = '';
    const waiting = new Map();
    output.on('data', chunk => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        waiting.get(msg.id)?.(msg);
      }
    });
    let id = 0;
    const request = (method, params) =>
      new Promise(resolve => {
        id++;
        waiting.set(id, resolve);
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    const call = async (name, args) => {
      const res = await request('tools/call', { name, arguments: args });
      return { text: res.result.content[0].text, isError: !!res.result.isError };
    };
    return { request, call };
  }

  it('lets an agent plan, claim, note and submit, but not accept', async () => {
    const { request, call } = connect();
    const init = await request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-code' },
      capabilities: {},
    });
    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'taskwerk' },
    });
    const tools = (await request('tools/list')).result.tools.map(t => t.name);
    expect(tools).toContain('taskwerk_submit');
    expect(tools.some(t => /accept/.test(t))).toBe(false);

    const root = await api.createTask({ name: 'Goal' });
    expect(
      (
        await call('taskwerk_plan', {
          parent: root.id,
          subtasks: [
            { key: 'a', name: 'A' },
            { key: 'b', name: 'B', depends_on: ['a'] },
          ],
        })
      ).text
    ).toContain('Created 2');
    expect((await call('taskwerk_ready', {})).text).toBe(`${root.id}.1 [medium] A`);

    // B is not ready yet; claiming it fails with the reason.
    const early = await call('taskwerk_claim', { id: `${root.id}.2` });
    expect(early).toMatchObject({ isError: true });
    expect(early.text).toContain('waiting on');

    expect((await call('taskwerk_claim', { id: `${root.id}.1` })).text).toContain('Claimed');
    expect(api.getTask(`${root.id}.1`).claimed_by).toBe('claude-code');
    // Another agent cannot take it.
    expect((await call('taskwerk_claim', { id: `${root.id}.1`, agent: 'pi' })).isError).toBe(true);

    await call('taskwerk_note', { id: `${root.id}.1`, note: 'chose sqlite' });
    expect((await call('taskwerk_show', { id: `${root.id}.1` })).text).toContain('chose sqlite');
    expect(
      (await call('taskwerk_submit', { id: `${root.id}.1`, summary: 'did A' })).text
    ).toContain('review');
    expect(api.getTask(`${root.id}.1`).status).toBe('review');

    const unknown = await request('nope/nope');
    expect(unknown.error.code).toBe(-32601);
  });
});
