import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { askCommand } from '../../src/commands/ask.js';
import { LLMManager } from '../../src/ai/llm-manager.js';
import { ToolExecutor } from '../../src/ai/tool-executor.js';
import { Logger } from '../../src/logging/logger.js';
import { ContextManager } from '../../src/chat/context-manager.js';
import { TaskwerkDatabase } from '../../src/db/database.js';
import { CommandRegistry } from '../../src/ai/command-registry.js';
import { IntentExtractor } from '../../src/ai/intent-extractor.js';
import { IntentLoop } from '../../src/ai/intent-loop.js';
import { displayActiveContext } from '../../src/commands/context-display.js';

// Mock all dependencies
vi.mock('../../src/ai/llm-manager.js');
vi.mock('../../src/ai/tool-executor.js');
vi.mock('../../src/logging/logger.js');
vi.mock('../../src/chat/context-manager.js');
vi.mock('../../src/db/database.js');
vi.mock('../../src/ai/command-registry.js');
vi.mock('../../src/ai/intent-extractor.js');
vi.mock('../../src/ai/intent-loop.js');
vi.mock('../../src/commands/context-display.js');
vi.mock('chalk', () => ({
  default: {
    red: vi.fn(text => text),
    green: vi.fn(text => text),
    yellow: vi.fn(text => text),
    blue: vi.fn(text => text),
    gray: vi.fn(text => text),
    cyan: vi.fn(text => text),
    bold: vi.fn(text => text),
  },
}));

// Mock various utility functions
vi.mock('../../src/utils/command-reference.js', () => ({
  generateCommandReference: vi.fn(() => 'Command reference'),
  generateToolReference: vi.fn(() => 'Tool reference'),
  getStandardTaskCommands: vi.fn(() => []),
}));

describe('Ask Command', () => {
  let command;
  let consoleSpy;
  let exitSpy;
  let stdoutSpy;
  let mockDb;
  let mockContextManager;
  let mockLlmManager;
  let mockToolExecutor;
  let mockCommandRegistry;
  let mockIntentExtractor;
  let mockIntentLoop;

  beforeEach(() => {
    command = askCommand();
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => {});

    // Setup database mocks
    mockDb = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      getDB: vi.fn().mockReturnValue({}),
      projectId: 'test-project',
    };
    TaskwerkDatabase.mockImplementation(() => mockDb);

    // Setup context manager mocks
    mockContextManager = {
      getOrCreateContext: vi.fn().mockResolvedValue({
        id: 'context-1',
        name: 'Test Context',
        turn_count: 0,
        project_id: 'test-project',
      }),
      getHistory: vi.fn().mockResolvedValue([]),
      addTurn: vi.fn().mockResolvedValue(undefined),
    };
    ContextManager.mockImplementation(() => mockContextManager);

    // Setup LLM manager mocks
    mockLlmManager = {
      complete: vi.fn().mockResolvedValue({
        content: 'Test response',
        tool_calls: null,
        usage: { prompt_tokens: 10, completion_tokens: 20 },
      }),
      configManager: {
        get: vi.fn().mockReturnValue('openai'),
      },
    };
    LLMManager.mockImplementation(() => mockLlmManager);

    // Setup tool executor mocks
    mockToolExecutor = {
      getToolSpecs: vi.fn().mockReturnValue([]),
      executeTools: vi.fn().mockResolvedValue([]),
      registry: {
        get: vi.fn().mockReturnValue({
          execute: vi.fn().mockResolvedValue({ content: 'Tool result' }),
        }),
      },
    };
    ToolExecutor.mockImplementation(() => mockToolExecutor);

    // Setup command registry mocks
    mockCommandRegistry = {
      loadCommands: vi.fn().mockResolvedValue(undefined),
      findCommandsForIntent: vi.fn().mockReturnValue([]),
      getCommandContext: vi.fn().mockReturnValue({
        capabilities: ['task management', 'file operations'],
      }),
      getCommandExamples: vi.fn().mockReturnValue(['twrk list', 'twrk add "task"']),
      generateAIHelp: vi.fn().mockReturnValue('Help for command'),
    };
    CommandRegistry.mockImplementation(() => mockCommandRegistry);

    // Setup intent extractor mocks
    mockIntentExtractor = {
      extractIntent: vi.fn().mockResolvedValue({
        type: 'question',
        description: 'Test intent',
        confidence: 0.8,
      }),
      describeIntent: vi.fn().mockReturnValue('User wants to know about tasks'),
    };
    IntentExtractor.mockImplementation(() => mockIntentExtractor);

    // Setup intent loop mocks
    mockIntentLoop = {
      processIntent: vi.fn().mockResolvedValue({
        completed: true,
        finalIntent: {
          type: 'question',
          description: 'Test intent',
          selectedCommand: null,
        },
      }),
    };
    IntentLoop.mockImplementation(() => mockIntentLoop);

    // Mock display function
    displayActiveContext.mockImplementation(() => {});

    // Mock logger
    Logger.mockImplementation(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    }));

    vi.clearAllMocks();
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    exitSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it('should create a command with correct name and description', () => {
    expect(command.name()).toBe('ask');
    expect(command.description()).toBe(
      'Ask AI assistant about tasks and files (read-only, maintains chat context)'
    );
  });

  it('should have all expected options', () => {
    const options = command.options;

    expect(options.some(opt => opt.long === '--file')).toBe(true);
    expect(options.some(opt => opt.long === '--tasks')).toBe(true);
    expect(options.some(opt => opt.long === '--context')).toBe(true);
    expect(options.some(opt => opt.long === '--new')).toBe(true);
    expect(options.some(opt => opt.long === '--provider')).toBe(true);
    expect(options.some(opt => opt.long === '--model')).toBe(true);
    expect(options.some(opt => opt.long === '--no-tools')).toBe(true);
    expect(options.some(opt => opt.long === '--verbose')).toBe(true);
    expect(options.some(opt => opt.long === '--quiet')).toBe(true);
    expect(options.some(opt => opt.long === '--interactive')).toBe(true);
  });

  it('should exit with error if no question provided', async () => {
    await command.parseAsync([], { from: 'user' });

    expect(consoleSpy).toHaveBeenCalledWith('❌ Please provide a question');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should successfully initialize with basic question', async () => {
    await command.parseAsync(['node', 'twrk', 'what', 'are', 'my', 'tasks'], { from: 'user' });

    expect(TaskwerkDatabase).toHaveBeenCalled();
    expect(mockDb.connect).toHaveBeenCalled();
    expect(ContextManager).toHaveBeenCalledWith(mockDb.getDB(), { verbose: undefined });
    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('ask', {
      contextName: undefined,
      forceNew: undefined,
      firstPrompt: 'node twrk what are my tasks',
    });
    expect(LLMManager).toHaveBeenCalled();
    expect(mockLlmManager.complete).toHaveBeenCalled();
    expect(stdoutSpy).toHaveBeenCalledWith('Test response');
  });

  it('should handle --verbose option correctly', async () => {
    await command.parseAsync(['node', 'twrk', '--verbose', 'test', 'question'], { from: 'user' });

    expect(ToolExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        verbose: true,
      })
    );
    expect(ContextManager).toHaveBeenCalledWith(mockDb.getDB(), { verbose: true });
  });

  it('should handle --quiet option and skip context display', async () => {
    await command.parseAsync(['node', 'twrk', '--quiet', 'test', 'question'], { from: 'user' });

    expect(displayActiveContext).not.toHaveBeenCalled();
  });

  it('should display context when not quiet', async () => {
    await command.parseAsync(['node', 'twrk', 'test', 'question'], { from: 'user' });

    expect(displayActiveContext).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'context-1',
        name: 'Test Context',
      })
    );
  });

  it('should handle --context option', async () => {
    await command.parseAsync(['node', 'twrk', '--context', 'work', 'test', 'question'], {
      from: 'user',
    });

    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('ask', {
      contextName: 'work',
      forceNew: undefined,
      firstPrompt: 'node twrk test question',
    });
  });

  it('should handle --new option', async () => {
    await command.parseAsync(['node', 'twrk', '--new', 'test', 'question'], { from: 'user' });

    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('ask', {
      contextName: undefined,
      forceNew: true,
      firstPrompt: 'node twrk test question',
    });
  });

  it('should handle provider and model overrides', async () => {
    await command.parseAsync(
      ['node', 'twrk', '--provider', 'anthropic', '--model', 'claude-3', 'test'],
      {
        from: 'user',
      }
    );

    expect(mockLlmManager.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'anthropic',
        model: 'claude-3',
      })
    );
  });

  it('should handle --no-tools option', async () => {
    await command.parseAsync(['node', 'twrk', '--no-tools', 'test', 'question'], { from: 'user' });

    expect(mockLlmManager.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: undefined,
      })
    );
  });

  it('should include tools by default', async () => {
    await command.parseAsync(['node', 'twrk', 'test', 'question'], { from: 'user' });

    expect(mockLlmManager.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [],
      })
    );
  });

  it('should handle tool calls execution', async () => {
    mockLlmManager.complete
      .mockResolvedValueOnce({
        content: 'Let me check your tasks',
        tool_calls: [
          {
            id: 'tool-1',
            function: {
              name: 'list_tasks',
              arguments: '{}',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: 'You have 3 tasks pending',
        tool_calls: null,
      });

    mockToolExecutor.executeTools.mockResolvedValue([
      {
        tool_call_id: 'tool-1',
        content: '[{"id": 1, "title": "Task 1"}]',
      },
    ]);

    await command.parseAsync(['node', 'twrk', 'what', 'are', 'my', 'tasks'], { from: 'user' });

    expect(mockToolExecutor.executeTools).toHaveBeenCalledWith(
      [
        {
          id: 'tool-1',
          function: {
            name: 'list_tasks',
            arguments: '{}',
          },
        },
      ],
      { verbose: undefined }
    );
    expect(mockLlmManager.complete).toHaveBeenCalledTimes(2);
    expect(stdoutSpy).toHaveBeenCalledWith('You have 3 tasks pending');
  });

  it('should save conversation turns', async () => {
    await command.parseAsync(['node', 'twrk', 'test', 'question'], { from: 'user' });

    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'user',
      'node twrk test question'
    );
    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'assistant',
      'Test response'
    );
  });

  it('should save conversation turns with tool calls', async () => {
    mockLlmManager.complete
      .mockResolvedValueOnce({
        content: 'Using tool',
        tool_calls: [{ id: 'tool-1', function: { name: 'test', arguments: '{}' } }],
      })
      .mockResolvedValueOnce({
        content: 'Final response',
        tool_calls: null,
      });

    mockToolExecutor.executeTools.mockResolvedValue([
      { tool_call_id: 'tool-1', content: 'tool result' },
    ]);

    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(mockContextManager.addTurn).toHaveBeenCalledWith('context-1', 'user', 'node twrk test');
    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'assistant',
      'Final response',
      { toolCalls: [{ id: 'tool-1', function: { name: 'test', arguments: '{}' } }] }
    );
  });

  it('should fall back to global database on project database failure', async () => {
    const projectDbError = new Error('Project DB connection failed');
    mockDb.connect.mockRejectedValueOnce(projectDbError);

    // Create separate mock for global database
    const mockGlobalDb = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      getDB: vi.fn().mockReturnValue({}),
      projectId: 'GLOBAL',
    };

    TaskwerkDatabase.mockImplementationOnce(() => mockDb) // First call fails
      .mockImplementationOnce(() => mockGlobalDb); // Second call succeeds

    await command.parseAsync(['node', 'twrk', 'test', 'question'], { from: 'user' });

    expect(TaskwerkDatabase).toHaveBeenCalledTimes(2);
    expect(TaskwerkDatabase).toHaveBeenNthCalledWith(1);
    expect(TaskwerkDatabase).toHaveBeenNthCalledWith(2, { isGlobal: true });
    expect(mockGlobalDb.connect).toHaveBeenCalled();
  });

  it('should handle --interactive option with intent loop', async () => {
    await command.parseAsync(['node', 'twrk', '--interactive', 'help', 'me'], { from: 'user' });

    expect(IntentLoop).toHaveBeenCalledWith({
      interactive: true,
      context: { conversationId: 'context-1' },
    });
    expect(mockIntentLoop.processIntent).toHaveBeenCalled();
  });

  it('should handle intent loop cancellation', async () => {
    mockIntentLoop.processIntent.mockResolvedValue({
      completed: false,
      finalIntent: null,
    });

    await command.parseAsync(['node', 'twrk', '--interactive', 'help'], { from: 'user' });

    // Should not proceed to LLM completion
    expect(mockLlmManager.complete).not.toHaveBeenCalled();
  });

  it('should handle intent loop with selected command', async () => {
    mockIntentLoop.processIntent.mockResolvedValue({
      completed: true,
      finalIntent: {
        selectedCommand: 'list',
      },
    });

    await command.parseAsync(['node', 'twrk', '--interactive', 'help'], { from: 'user' });

    expect(mockCommandRegistry.generateAIHelp).toHaveBeenCalledWith('list');
    expect(mockContextManager.addTurn).toHaveBeenCalledWith('context-1', 'user', 'node twrk help');
    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'assistant',
      'Provided help for list command:\n\nHelp for command'
    );
  });

  it('should handle --file option correctly', async () => {
    const mockReadTool = {
      execute: vi.fn().mockResolvedValue({ content: 'File content here' }),
    };
    mockToolExecutor.registry.get.mockReturnValue(mockReadTool);

    await command.parseAsync(['node', 'twrk', '--file', 'test.txt', 'analyze', 'this'], {
      from: 'user',
    });

    expect(mockToolExecutor.registry.get).toHaveBeenCalledWith('read_file');
    expect(mockReadTool.execute).toHaveBeenCalledWith({ path: 'test.txt' });
  });

  it('should handle --tasks option correctly', async () => {
    const mockListTool = {
      execute: vi.fn().mockResolvedValue([{ id: 1, title: 'Test Task' }]),
    };
    mockToolExecutor.registry.get.mockReturnValue(mockListTool);

    await command.parseAsync(['node', 'twrk', '--tasks', 'what', 'should', 'I', 'work', 'on'], {
      from: 'user',
    });

    expect(mockToolExecutor.registry.get).toHaveBeenCalledWith('list_tasks');
    expect(mockListTool.execute).toHaveBeenCalledWith({ limit: 20 });
  });

  it('should handle conversation history', async () => {
    const mockHistory = [
      { role: 'user', content: 'Previous question' },
      { role: 'assistant', content: 'Previous answer' },
    ];
    mockContextManager.getHistory.mockResolvedValue(mockHistory);

    await command.parseAsync(['node', 'twrk', 'follow', 'up', 'question'], { from: 'user' });

    expect(mockContextManager.getHistory).toHaveBeenCalledWith('context-1', 10);

    const messages = mockLlmManager.complete.mock.calls[0][0].messages;
    expect(messages).toContainEqual({ role: 'user', content: 'Previous question' });
    expect(messages).toContainEqual({ role: 'assistant', content: 'Previous answer' });
    expect(messages).toContainEqual({ role: 'user', content: 'node twrk follow up question' });
  });

  it('should handle common LLM errors with helpful messages', async () => {
    const testCases = [
      {
        error: new Error('No AI provider configured'),
        expectedMessage: '❌ No AI provider configured',
      },
      {
        error: new Error('Invalid API key'),
        expectedMessage: '❌ Invalid API key',
      },
      {
        error: new Error('No model selected'),
        expectedMessage: '❌ No AI model selected',
      },
      {
        error: new Error('rate_limit exceeded'),
        expectedMessage: '❌ Rate limit exceeded',
      },
      {
        error: new Error('Invalid model selected'),
        expectedMessage: '❌ Invalid model selected',
      },
    ];

    for (const testCase of testCases) {
      vi.clearAllMocks();
      mockDb.connect.mockRejectedValue(testCase.error);

      await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

      expect(consoleSpy).toHaveBeenCalledWith(testCase.expectedMessage);
      expect(exitSpy).toHaveBeenCalledWith(1);
    }
  });

  it('should close database connection on completion', async () => {
    await command.parseAsync(['node', 'twrk', 'test', 'question'], { from: 'user' });

    expect(mockDb.close).toHaveBeenCalled();
  });

  it('should close database connection on error', async () => {
    mockLlmManager.complete.mockRejectedValue(new Error('LLM failed'));

    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(mockDb.close).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should configure tool executor in ask mode', async () => {
    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(ToolExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'ask',
        workDir: process.cwd(),
      })
    );

    // Check that permission callback always returns true for read-only operations
    const toolExecutorConfig = ToolExecutor.mock.calls[0][0];
    expect(typeof toolExecutorConfig.confirmPermission).toBe('function');

    const result = await toolExecutorConfig.confirmPermission('read_file', 'read', {});
    expect(result).toBe(true);
  });

  it('should show token usage in verbose mode', async () => {
    await command.parseAsync(['node', 'twrk', '--verbose', 'test'], { from: 'user' });

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('📊 Tokens used: 30'));
  });

  it('should handle newlines correctly in output', async () => {
    mockLlmManager.complete.mockResolvedValue({
      content: 'Response without newline',
      tool_calls: null,
    });

    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(stdoutSpy).toHaveBeenCalledWith('Response without newline');
    expect(stdoutSpy).toHaveBeenCalledWith('\n');
  });

  it('should not add extra newline if response already ends with one', async () => {
    mockLlmManager.complete.mockResolvedValue({
      content: 'Response with newline\n',
      tool_calls: null,
    });

    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(stdoutSpy).toHaveBeenCalledWith('Response with newline\n');
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
  });
});
