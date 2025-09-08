import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { agentCommand } from '../../src/commands/agent.js';
import { LLMManager } from '../../src/ai/llm-manager.js';
import { ToolExecutor } from '../../src/ai/tool-executor.js';
import { Logger } from '../../src/logging/logger.js';
import { ContextManager } from '../../src/chat/context-manager.js';
import { TaskwerkDatabase } from '../../src/db/database.js';
import { IntentProcessor } from '../../src/ai/intent-processor.js';
import { CommandRegistry } from '../../src/ai/command-registry.js';
import { displayActiveContext } from '../../src/commands/context-display.js';
import inquirer from 'inquirer';

// Mock all dependencies
vi.mock('../../src/ai/llm-manager.js');
vi.mock('../../src/ai/tool-executor.js');
vi.mock('../../src/logging/logger.js');
vi.mock('../../src/chat/context-manager.js');
vi.mock('../../src/db/database.js');
vi.mock('../../src/ai/intent-processor.js');
vi.mock('../../src/ai/command-registry.js');
vi.mock('../../src/commands/context-display.js');
vi.mock('inquirer');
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

vi.mock('../../src/ai/tools/intents/create-intent.js', () => ({
  CreateIntentTool: vi.fn(),
}));

vi.mock('../../src/ai/tools/intents/list-intents.js', () => ({
  ListIntentsTool: vi.fn(),
}));

vi.mock('../../src/ai/tools/intents/update-intent.js', () => ({
  UpdateIntentTool: vi.fn(),
}));

vi.mock('../../src/ai/tools/intents/convert-to-task.js', () => ({
  ConvertIntentToTaskTool: vi.fn(),
}));

describe('Agent Command', () => {
  let command;
  let consoleSpy;
  let exitSpy;
  let mockDb;
  let mockContextManager;
  let mockLlmManager;
  let mockToolExecutor;
  let mockIntentProcessor;
  let mockCommandRegistry;

  beforeEach(() => {
    command = agentCommand();
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});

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
        register: vi.fn(),
        get: vi.fn().mockReturnValue({
          execute: vi.fn().mockResolvedValue({ content: 'Tool result' }),
        }),
      },
    };
    ToolExecutor.mockImplementation(() => mockToolExecutor);

    // Setup intent processor mocks
    mockIntentProcessor = {
      processUserInput: vi.fn().mockResolvedValue({
        intents: [],
        summary: '',
        results: [],
      }),
    };
    IntentProcessor.mockImplementation(() => mockIntentProcessor);

    // Setup command registry mocks
    mockCommandRegistry = {
      loadCommands: vi.fn().mockResolvedValue(undefined),
    };
    CommandRegistry.mockImplementation(() => mockCommandRegistry);

    // Setup inquirer mocks
    inquirer.prompt = vi.fn().mockResolvedValue({ confirm: true });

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
  });

  it('should create a command with correct name and description', () => {
    expect(command.name()).toBe('agent');
    expect(command.description()).toBe(
      'AI agent that can read, write files and manage tasks (maintains chat context)'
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
    expect(options.some(opt => opt.long === '--max-iterations')).toBe(true);
    expect(options.some(opt => opt.long === '--yolo')).toBe(true);
    expect(options.some(opt => opt.long === '--verbose')).toBe(true);
    expect(options.some(opt => opt.long === '--quiet')).toBe(true);
  });

  it('should exit with error if no instruction provided', async () => {
    await command.parseAsync([], { from: 'user' });

    expect(consoleSpy).toHaveBeenCalledWith('❌ Please provide an instruction for the agent');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should successfully initialize with basic instruction', async () => {
    await command.parseAsync(['node', 'twrk', 'create', 'a', 'task'], { from: 'user' });

    expect(TaskwerkDatabase).toHaveBeenCalled();
    expect(mockDb.connect).toHaveBeenCalled();
    expect(ContextManager).toHaveBeenCalledWith(mockDb.getDB(), { verbose: undefined });
    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('agent', {
      contextName: undefined,
      forceNew: undefined,
      firstPrompt: 'node twrk create a task',
    });
    expect(LLMManager).toHaveBeenCalled();
    expect(mockLlmManager.complete).toHaveBeenCalled();
  });

  it('should handle --yolo option correctly', async () => {
    await command.parseAsync(['node', 'twrk', '--yolo', 'create', 'task'], { from: 'user' });

    expect(ToolExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'yolo',
        workDir: process.cwd(),
        verbose: undefined,
      })
    );
  });

  it('should handle --verbose option correctly', async () => {
    await command.parseAsync(['node', 'twrk', '--verbose', 'create', 'task'], { from: 'user' });

    expect(ToolExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        verbose: true,
      })
    );
    expect(ContextManager).toHaveBeenCalledWith(mockDb.getDB(), { verbose: true });
  });

  it('should handle --quiet option and skip context display', async () => {
    await command.parseAsync(['node', 'twrk', '--quiet', 'create', 'task'], { from: 'user' });

    expect(displayActiveContext).not.toHaveBeenCalled();
  });

  it('should display context when not quiet', async () => {
    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    expect(displayActiveContext).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'context-1',
        name: 'Test Context',
      })
    );
  });

  it('should handle --context option', async () => {
    await command.parseAsync(['node', 'twrk', '--context', 'work', 'create', 'task'], {
      from: 'user',
    });

    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('agent', {
      contextName: 'work',
      forceNew: undefined,
      firstPrompt: 'node twrk create task',
    });
  });

  it('should handle --new option', async () => {
    await command.parseAsync(['node', 'twrk', '--new', 'create', 'task'], { from: 'user' });

    expect(mockContextManager.getOrCreateContext).toHaveBeenCalledWith('agent', {
      contextName: undefined,
      forceNew: true,
      firstPrompt: 'node twrk create task',
    });
  });

  it('should handle provider and model overrides', async () => {
    await command.parseAsync(
      ['node', 'twrk', '--provider', 'anthropic', '--model', 'claude-3', 'create', 'task'],
      { from: 'user' }
    );

    expect(mockLlmManager.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'anthropic',
        model: 'claude-3',
      })
    );
  });

  it('should handle --max-iterations option', async () => {
    // Mock a response with no tool calls to trigger completion
    mockLlmManager.complete.mockResolvedValue({
      content: 'Task completed successfully',
      tool_calls: null,
    });

    await command.parseAsync(['node', 'twrk', '--max-iterations', '5', 'create', 'task'], {
      from: 'user',
    });

    // Should complete after one iteration since no tool calls
    expect(mockLlmManager.complete).toHaveBeenCalledTimes(1);
  });

  it('should handle tool calls execution', async () => {
    mockLlmManager.complete
      .mockResolvedValueOnce({
        content: 'I need to create a task',
        tool_calls: [
          {
            id: 'tool-1',
            function: {
              name: 'add_task',
              arguments: '{"title": "Test Task"}',
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: 'Task created successfully',
        tool_calls: null,
      });

    mockToolExecutor.executeTools.mockResolvedValue([
      {
        tool_call_id: 'tool-1',
        content: '{"success": true}',
      },
    ]);

    await command.parseAsync(['node', 'twrk', 'create', 'a', 'task'], { from: 'user' });

    expect(mockToolExecutor.executeTools).toHaveBeenCalledWith(
      [
        {
          id: 'tool-1',
          function: {
            name: 'add_task',
            arguments: '{"title": "Test Task"}',
          },
        },
      ],
      { verbose: undefined }
    );
    // Should execute tools and complete the conversation
    expect(mockLlmManager.complete).toHaveBeenCalled();
    expect(mockToolExecutor.executeTools).toHaveBeenCalled();
  });

  it('should save conversation turns', async () => {
    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'user',
      'node twrk create task'
    );
    expect(mockContextManager.addTurn).toHaveBeenCalledWith(
      'context-1',
      'assistant',
      expect.stringContaining('Test response')
    );
  });

  it('should handle intent processing errors gracefully', async () => {
    mockIntentProcessor.processUserInput.mockRejectedValue(new Error('Intent processing failed'));

    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    // Should continue despite intent error
    expect(mockLlmManager.complete).toHaveBeenCalled();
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

    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    expect(TaskwerkDatabase).toHaveBeenCalledTimes(2);
    expect(TaskwerkDatabase).toHaveBeenNthCalledWith(1);
    expect(TaskwerkDatabase).toHaveBeenNthCalledWith(2, { isGlobal: true });
    expect(mockGlobalDb.connect).toHaveBeenCalled();
  });

  it('should handle permission confirmation in non-yolo mode', async () => {
    mockLlmManager.complete.mockResolvedValue({
      content: 'I need to create a file',
      tool_calls: [
        {
          id: 'tool-1',
          function: {
            name: 'write_file',
            arguments: '{"path": "test.txt", "content": "test"}',
          },
        },
      ],
    });

    inquirer.prompt.mockResolvedValue({ confirm: true });

    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    // Check that permission callback was properly configured
    const toolExecutorConfig = ToolExecutor.mock.calls[0][0];
    expect(typeof toolExecutorConfig.confirmPermission).toBe('function');

    // Test the permission callback
    const result = await toolExecutorConfig.confirmPermission('write_file', 'create', {});
    expect(result).toBe(true);
    expect(inquirer.prompt).toHaveBeenCalled();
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
    await command.parseAsync(['node', 'twrk', 'create', 'task'], { from: 'user' });

    expect(mockDb.close).toHaveBeenCalled();
  });

  it('should close database connection on error', async () => {
    mockLlmManager.complete.mockRejectedValue(new Error('LLM failed'));

    await command.parseAsync(['node', 'twrk', 'test'], { from: 'user' });

    expect(mockDb.close).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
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

    await command.parseAsync(['node', 'twrk', '--tasks', 'analyze', 'my', 'work'], {
      from: 'user',
    });

    expect(mockToolExecutor.registry.get).toHaveBeenCalledWith('list_tasks');
    expect(mockListTool.execute).toHaveBeenCalledWith({ limit: 20 });
  });
});
