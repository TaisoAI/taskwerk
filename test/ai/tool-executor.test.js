import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ToolExecutor } from '../../src/ai/tool-executor.js';
import { BaseTool } from '../../src/ai/tools/base-tool.js';

// Mock tools for testing
class MockReadTool extends BaseTool {
  constructor(config) {
    super({
      ...config,
      description: 'Mock read tool',
      permissions: ['read_files'],
    });
    this.delay = config.delay || 0;
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    };
  }

  async execute(params) {
    // Simulate async operation
    if (this.delay > 0) {
      await new Promise(resolve => setTimeout(resolve, this.delay));
    }
    return { content: `Content of ${params.path}` };
  }
}

class MockWriteTool extends BaseTool {
  constructor(config) {
    super({
      ...config,
      description: 'Mock write tool',
      permissions: ['write_files'],
    });
    this.delay = config.delay || 0;
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    };
  }

  async execute(params) {
    // Simulate async operation
    if (this.delay > 0) {
      await new Promise(resolve => setTimeout(resolve, this.delay));
    }
    return { written: params.path };
  }
}

class MockFailingTool extends BaseTool {
  constructor(config) {
    super({
      ...config,
      description: 'Mock failing tool',
      permissions: [],
    });
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        message: { type: 'string' },
      },
    };
  }

  async execute(params) {
    throw new Error(params.message || 'Tool execution failed');
  }
}

describe('ToolExecutor', () => {
  let executor;

  beforeEach(() => {
    executor = new ToolExecutor({
      mode: 'agent',
      verbose: false,
    });

    // Clear default tools and add mock tools
    executor.registry.clear();
  });

  describe('Tool Registration', () => {
    it('should register tools correctly', () => {
      const readTool = new MockReadTool({});
      executor.registry.register('read_file', readTool);

      expect(executor.registry.get('read_file')).toBe(readTool);
    });

    it('should get tool specs with correct permissions', () => {
      executor.registry.register('read_file', new MockReadTool({}));
      executor.registry.register('write_file', new MockWriteTool({}));

      const specs = executor.getToolSpecs();
      expect(specs).toHaveLength(2);
      expect(specs[0].function.name).toBe('read_file');
      expect(specs[1].function.name).toBe('write_file');
    });
  });

  describe('Sequential Execution', () => {
    beforeEach(() => {
      executor.registry.register('read_file', new MockReadTool({}));
      executor.registry.register('write_file', new MockWriteTool({}));
    });

    it('should execute single tool call', async () => {
      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ path: '/test.txt' }),
          },
        },
      ];

      const results = await executor.executeTools(toolCalls);

      expect(results).toHaveLength(1);
      expect(results[0].tool_call_id).toBe('call_1');

      const content = JSON.parse(results[0].content);
      expect(content.success).toBe(true);
      expect(content.result.content).toBe('Content of /test.txt');
    });

    it('should handle tool execution failure', async () => {
      executor.registry.register('fail_tool', new MockFailingTool({}));

      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'fail_tool',
            arguments: JSON.stringify({ message: 'Test error' }),
          },
        },
      ];

      const results = await executor.executeTools(toolCalls);

      expect(results).toHaveLength(1);
      const content = JSON.parse(results[0].content);
      expect(content.success).toBe(false);
      expect(content.error).toBe('Test error');
    });
  });

  describe('Batch Execution', () => {
    beforeEach(() => {
      // Use tools with delays to verify parallel execution
      executor.registry.register('read_file_1', new MockReadTool({ delay: 50 }));
      executor.registry.register('read_file_2', new MockReadTool({ delay: 50 }));
      executor.registry.register('write_file', new MockWriteTool({ delay: 50 }));
    });

    it('should execute multiple tools in parallel by default', async () => {
      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'read_file_1',
            arguments: JSON.stringify({ path: '/file1.txt' }),
          },
        },
        {
          id: 'call_2',
          function: {
            name: 'read_file_2',
            arguments: JSON.stringify({ path: '/file2.txt' }),
          },
        },
        {
          id: 'call_3',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: '/output.txt', content: 'test' }),
          },
        },
      ];

      const startTime = Date.now();
      const results = await executor.executeTools(toolCalls);
      const duration = Date.now() - startTime;

      // Parallel execution should take ~50ms, not ~150ms
      expect(duration).toBeLessThan(100);
      expect(results).toHaveLength(3);

      // Verify all results are successful
      results.forEach(result => {
        const content = JSON.parse(result.content);
        expect(content.success).toBe(true);
      });

      // Verify result order is preserved
      expect(results[0].tool_call_id).toBe('call_1');
      expect(results[1].tool_call_id).toBe('call_2');
      expect(results[2].tool_call_id).toBe('call_3');
    });

    it('should fall back to sequential execution when batching is disabled', async () => {
      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'read_file_1',
            arguments: JSON.stringify({ path: '/file1.txt' }),
          },
        },
        {
          id: 'call_2',
          function: {
            name: 'read_file_2',
            arguments: JSON.stringify({ path: '/file2.txt' }),
          },
        },
      ];

      const startTime = Date.now();
      const results = await executor.executeTools(toolCalls, { batching: false });
      const duration = Date.now() - startTime;

      // Sequential execution should take ~100ms
      expect(duration).toBeGreaterThan(90);
      expect(results).toHaveLength(2);
    });

    it('should handle mixed success and failure in batch', async () => {
      executor.registry.register('fail_tool', new MockFailingTool({}));

      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'read_file_1',
            arguments: JSON.stringify({ path: '/file1.txt' }),
          },
        },
        {
          id: 'call_2',
          function: {
            name: 'fail_tool',
            arguments: JSON.stringify({ message: 'Batch test error' }),
          },
        },
        {
          id: 'call_3',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: '/output.txt', content: 'test' }),
          },
        },
      ];

      const results = await executor.executeTools(toolCalls);

      expect(results).toHaveLength(3);

      // First tool should succeed
      const content1 = JSON.parse(results[0].content);
      expect(content1.success).toBe(true);

      // Second tool should fail
      const content2 = JSON.parse(results[1].content);
      expect(content2.success).toBe(false);
      expect(content2.error).toBe('Batch test error');

      // Third tool should succeed
      const content3 = JSON.parse(results[2].content);
      expect(content3.success).toBe(true);
    });
  });

  describe('Verbose Mode', () => {
    it('should log batch execution info in verbose mode', async () => {
      const verboseExecutor = new ToolExecutor({
        mode: 'agent',
        verbose: true,
      });

      verboseExecutor.registry.clear();
      verboseExecutor.registry.register('read_file', new MockReadTool({}));

      const logSpy = vi.spyOn(verboseExecutor.logger, 'info');

      const toolCalls = [
        {
          id: 'call_1',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ path: '/file1.txt' }),
          },
        },
        {
          id: 'call_2',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ path: '/file2.txt' }),
          },
        },
      ];

      await verboseExecutor.executeTools(toolCalls);

      expect(logSpy).toHaveBeenCalledWith('Executing 2 tools in parallel');
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('Batch execution complete: 2/2 successful')
      );
    });
  });
});
