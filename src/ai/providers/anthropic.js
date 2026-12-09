import { BaseProvider } from './base-provider.js';

export class AnthropicProvider extends BaseProvider {
  constructor(config = {}) {
    super(config);
    this.baseUrl = 'https://api.anthropic.com/v1';
    this.fallbackModels = [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: 'Default: most capable Opus' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'Fast, strong at coding' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', description: 'Fastest and cheapest' },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', description: 'Most capable, premium' },
    ];
    this.cachedModels = null;
    this.cacheExpiry = null;
    this.cacheTimeout = 5 * 60 * 1000; // 5 minutes
  }

  isConfigured() {
    return !!this.config.api_key;
  }

  getRequiredConfig() {
    return [
      { key: 'api_key', description: 'Anthropic API key (starts with sk-ant-)', required: true },
    ];
  }

  async testConnection() {
    if (!this.isConfigured()) {
      return { success: false, message: 'API key not configured' };
    }

    try {
      const response = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'anthropic-version': '2023-06-01',
          'x-api-key': this.config.api_key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-haiku-5-5',
          messages: [{ role: 'user', content: 'Hi' }],
          max_tokens: 16,
        }),
      });

      if (response.ok) {
        return { success: true, message: 'Connection successful' };
      } else {
        const error = await response.json();
        return { success: false, message: error.error?.message || 'Connection failed' };
      }
    } catch (error) {
      return { success: false, message: `Connection error: ${error.message}` };
    }
  }

  async listModels() {
    if (!this.isConfigured()) {
      return [];
    }

    // Check cache first
    if (this.cachedModels && this.cacheExpiry && Date.now() < this.cacheExpiry) {
      return this.cachedModels;
    }

    try {
      const response = await fetch(`${this.baseUrl}/models?limit=100`, {
        headers: { 'anthropic-version': '2023-06-01', 'x-api-key': this.config.api_key },
      });
      if (!response.ok) {
        return this.fallbackModels;
      }
      const data = await response.json();
      const models = (data.data || []).map(m => ({
        id: m.id,
        name: m.display_name || m.id,
        description: m.max_input_tokens ? `${Math.round(m.max_input_tokens / 1000)}K context` : '',
      }));
      this.cachedModels = models.length > 0 ? models : this.fallbackModels;
      this.cacheExpiry = Date.now() + this.cacheTimeout;
      return this.cachedModels;
    } catch (error) {
      return this.fallbackModels;
    }
  }

  async complete({
    model,
    messages,
    temperature,
    maxTokens = 8192,
    stream = false,
    onChunk,
    tools,
  }) {
    if (!this.isConfigured()) {
      throw new Error('Anthropic provider not configured');
    }

    const system = messages
      .filter(m => m.role === 'system')
      .map(m => m.content)
      .join('\n\n');

    const body = {
      model,
      messages: this.formatMessages(messages.filter(m => m.role !== 'system')),
      max_tokens: maxTokens,
      stream,
    };
    if (system) {
      body.system = system;
    }
    // Current Claude models reject sampling parameters; only send one if a caller asks.
    if (temperature !== undefined && temperature !== null) {
      body.temperature = temperature;
    }

    // Accept OpenAI-style {type:'function', function:{...}} specs and convert them.
    if (tools && tools.length > 0) {
      body.tools = tools.map(t =>
        t.function
          ? {
              name: t.function.name,
              description: t.function.description,
              input_schema: t.function.parameters || { type: 'object', properties: {} },
            }
          : t
      );
    }

    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'anthropic-version': '2023-06-01',
        'x-api-key': this.config.api_key,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error?.message || 'Request failed');
    }

    if (stream && onChunk) {
      return this.handleStream(response, onChunk);
    }

    const data = await response.json();

    // Handle tool use
    const result = {
      content: '',
      tool_calls: [],
      stop_reason: data.stop_reason,
      // Native content blocks (incl. thinking) so callers can replay them unchanged.
      raw_content: data.content,
      usage: {
        prompt_tokens: data.usage.input_tokens,
        completion_tokens: data.usage.output_tokens,
      },
    };

    // Process content blocks
    for (const block of data.content) {
      if (block.type === 'text') {
        result.content += block.text;
      } else if (block.type === 'tool_use') {
        result.tool_calls.push({
          id: block.id,
          type: 'function',
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input),
          },
        });
      }
    }

    return result;
  }

  formatMessages(messages) {
    const formatted = [];
    const last = () => formatted[formatted.length - 1];

    for (const msg of messages) {
      if (msg.role === 'system') {
        // Callers should pass system prompts separately; keep legacy behaviour as a fallback.
        formatted.push({ role: 'user', content: `System: ${msg.content}` });
      } else if (msg.role === 'tool') {
        const block = { type: 'tool_result', tool_use_id: msg.tool_call_id, content: msg.content };
        if (typeof msg.content === 'string' && msg.content.startsWith('Error:')) {
          block.is_error = true;
        }
        // All results for one assistant turn go back in a single user message.
        const prev = last();
        if (
          prev &&
          prev.role === 'user' &&
          Array.isArray(prev.content) &&
          prev.content.every(b => b.type === 'tool_result')
        ) {
          prev.content.push(block);
        } else {
          formatted.push({ role: 'user', content: [block] });
        }
      } else if (
        msg.role === 'assistant' &&
        Array.isArray(msg.raw_content) &&
        msg.raw_content.length
      ) {
        // Replay the provider's own blocks verbatim (thinking blocks must not be edited).
        formatted.push({ role: 'assistant', content: msg.raw_content });
      } else if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length) {
        const content = [];
        if (msg.content) {
          content.push({ type: 'text', text: msg.content });
        }
        for (const toolCall of msg.tool_calls) {
          content.push({
            type: 'tool_use',
            id: toolCall.id,
            name: toolCall.function.name,
            input: JSON.parse(toolCall.function.arguments || '{}'),
          });
        }
        formatted.push({ role: 'assistant', content });
      } else if (msg.role === 'user' && last()?.role === 'user') {
        const prev = last();
        if (typeof prev.content === 'string') {
          prev.content += `\n\n${msg.content}`;
        } else {
          prev.content.push({ type: 'text', text: msg.content });
        }
      } else {
        formatted.push({ role: msg.role, content: msg.content || '(empty)' });
      }
    }

    // Ensure conversation starts with user
    if (formatted.length > 0 && formatted[0].role !== 'user') {
      formatted.unshift({ role: 'user', content: 'Continue the conversation' });
    }

    // Ensure conversation ends with user
    if (formatted.length > 0 && formatted[formatted.length - 1].role !== 'user') {
      formatted.push({ role: 'user', content: 'Please respond' });
    }

    return formatted;
  }

  async handleStream(response, onChunk) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let usage = null;

    let done = false;
    while (!done) {
      const result = await reader.read();
      done = result.done;
      if (done) {
        break;
      }
      const value = result.value;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const data = line.slice(6);
          if (data === '[DONE]') {
            continue;
          }

          try {
            const parsed = JSON.parse(data);

            if (parsed.type === 'content_block_delta') {
              const chunk = parsed.delta.text;
              fullContent += chunk;
              onChunk(chunk);
            } else if (parsed.type === 'message_delta' && parsed.usage) {
              usage = {
                prompt_tokens: parsed.usage.input_tokens,
                completion_tokens: parsed.usage.output_tokens,
              };
            }
          } catch (e) {
            // Ignore parsing errors
          }
        }
      }
    }

    return { content: fullContent, usage };
  }

  parseError(error) {
    // Handle specific error patterns
    if (error.message?.includes('invalid x-api-key')) {
      return 'Invalid Anthropic API key';
    }
    if (error.message?.includes('api_key')) {
      return 'Invalid API key. Please check your Anthropic API key.';
    }
    if (error.message?.includes('rate_limit')) {
      return 'Rate limit exceeded. Please try again later.';
    }
    if (error.message?.includes('model')) {
      return 'Invalid model selected. Please choose a valid Claude model.';
    }
    return error.message || 'Unknown error occurred';
  }
}
