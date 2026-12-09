import { describe, it, expect, vi, afterEach } from 'vitest';
import { AnthropicProvider } from '../../src/ai/providers/anthropic.js';
import { OpenAIProvider } from '../../src/ai/providers/openai.js';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(responseBody) {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => responseBody }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const spec = {
  type: 'function',
  function: {
    name: 'read',
    description: 'Read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
  },
};

describe('AnthropicProvider tool calling', () => {
  it('sends system top-level, converts tool specs, omits temperature, returns tool calls', async () => {
    const fetchMock = stubFetch({
      stop_reason: 'tool_use',
      content: [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'tool_use', id: 'tu_1', name: 'read', input: { path: 'a.js' } },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    const p = new AnthropicProvider({ api_key: 'k' });
    const res = await p.complete({
      model: 'claude-opus-5-5',
      messages: [
        { role: 'system', content: 'be good' },
        { role: 'user', content: 'go' },
      ],
      tools: [spec],
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.system).toBe('be good');
    expect(body.messages).toEqual([{ role: 'user', content: 'go' }]);
    expect(body.tools[0]).toEqual({
      name: 'read',
      description: 'Read a file',
      input_schema: spec.function.parameters,
    });
    expect(body).not.toHaveProperty('temperature');
    expect(res.tool_calls[0]).toMatchObject({ id: 'tu_1', function: { name: 'read' } });
    expect(res.stop_reason).toBe('tool_use');
    expect(res.raw_content).toHaveLength(2);
  });

  it('replays raw assistant blocks and batches tool results into one user message', () => {
    const p = new AnthropicProvider({ api_key: 'k' });
    const raw = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 'a', name: 'read', input: {} },
      { type: 'tool_use', id: 'b', name: 'read', input: {} },
    ];
    const out = p.formatMessages([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: '', tool_calls: [], raw_content: raw },
      { role: 'tool', tool_call_id: 'a', content: 'one' },
      { role: 'tool', tool_call_id: 'b', content: 'Error: two' },
    ]);
    expect(out[1]).toEqual({ role: 'assistant', content: raw });
    expect(out[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'a', content: 'one' },
      { type: 'tool_result', tool_use_id: 'b', content: 'Error: two', is_error: true },
    ]);
    expect(out).toHaveLength(3);
  });
});

describe('OpenAIProvider tool calling', () => {
  it('passes tools through and returns tool_calls', async () => {
    const fetchMock = stubFetch({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const p = new OpenAIProvider({ api_key: 'k' });
    const res = await p.complete({
      model: 'gpt-x',
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: 'x', raw_content: [1] },
      ],
      tools: [spec],
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([spec]);
    expect(body.max_completion_tokens).toBe(8192);
    expect(body).not.toHaveProperty('temperature');
    expect(body.messages[1]).not.toHaveProperty('raw_content');
    expect(res.content).toBe('');
    expect(res.tool_calls[0].id).toBe('c1');
  });
});
