import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chatCommand } from '../../src/commands/chat.js';
import { ChatSession } from '../../src/chat/chat-session.js';

// Mock the ChatSession class
vi.mock('../../src/chat/chat-session.js', () => ({
  ChatSession: vi.fn().mockImplementation(() => ({
    start: vi.fn().mockResolvedValue(undefined),
  })),
}));

// Mock chalk to avoid ANSI codes in tests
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

describe('Chat Command', () => {
  let command;
  let consoleSpy;
  let exitSpy;

  beforeEach(() => {
    command = chatCommand();
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    vi.clearAllMocks();
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should create a command with correct name and description', () => {
    expect(command.name()).toBe('chat');
    expect(command.description()).toBe('Start interactive chat session with AI');
  });

  it('should have all expected options', () => {
    const options = command.options;

    expect(options).toHaveLength(5);
    expect(options.some(opt => opt.long === '--agent')).toBe(true);
    expect(options.some(opt => opt.long === '--context')).toBe(true);
    expect(options.some(opt => opt.long === '--new')).toBe(true);
    expect(options.some(opt => opt.long === '--continue')).toBe(true);
    expect(options.some(opt => opt.long === '--model')).toBe(true);
  });

  it('should create ChatSession with default options', async () => {
    const options = {};

    await command.parseAsync(['chat'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith(options);
    expect(ChatSession).toHaveBeenCalledTimes(1);
    // Verify start was called on the created instance
    const mockInstance = ChatSession.mock.results[0].value;
    expect(mockInstance.start).toHaveBeenCalled();
  });

  it('should create ChatSession with agent mode option', async () => {
    await command.parseAsync(['chat', '--agent'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith({ agent: true });
  });

  it('should create ChatSession with context option', async () => {
    await command.parseAsync(['chat', '--context', 'test-context'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith({ context: 'test-context' });
  });

  it('should create ChatSession with new option', async () => {
    await command.parseAsync(['chat', '--new'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith({ new: true });
  });

  it('should create ChatSession with continue option', async () => {
    await command.parseAsync(['chat', '--continue'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith({ continue: true });
  });

  it('should create ChatSession with model option', async () => {
    await command.parseAsync(['chat', '--model', 'gpt-4'], { from: 'user' });

    expect(ChatSession).toHaveBeenCalledWith({ model: 'gpt-4' });
  });

  it('should create ChatSession with multiple options', async () => {
    await command.parseAsync(['chat', '--agent', '--context', 'work', '--model', 'claude-3'], {
      from: 'user',
    });

    expect(ChatSession).toHaveBeenCalledWith({
      agent: true,
      context: 'work',
      model: 'claude-3',
    });
  });

  it('should handle ChatSession errors gracefully', async () => {
    const error = new Error('Chat session failed');
    ChatSession.mockImplementationOnce(() => ({
      start: vi.fn().mockRejectedValue(error),
    }));

    await command.parseAsync(['chat'], { from: 'user' });

    expect(consoleSpy).toHaveBeenCalledWith('Error starting chat session:', 'Chat session failed');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should handle ChatSession constructor errors', async () => {
    const error = new Error('Constructor failed');
    ChatSession.mockImplementationOnce(() => {
      throw error;
    });

    await command.parseAsync(['chat'], { from: 'user' });

    expect(consoleSpy).toHaveBeenCalledWith('Error starting chat session:', 'Constructor failed');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
