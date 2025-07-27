import { describe, it, expect, beforeEach } from 'vitest';
import { CommandRegistry } from '../../src/ai/command-registry.js';
import { IntentExtractor } from '../../src/ai/intent-extractor.js';

describe('CommandRegistry', () => {
  let registry;

  beforeEach(() => {
    registry = new CommandRegistry();
  });

  describe('loadCommands', () => {
    it('should load command metadata from filesystem', async () => {
      await registry.loadCommands();

      // Should have loaded at least task command
      expect(registry.commands.has('task')).toBe(true);
      expect(registry.commands.has('context')).toBe(true);
      expect(registry.commands.has('search')).toBe(true);
      expect(registry.commands.has('ask')).toBe(true);
    });

    it('should organize commands by category', async () => {
      await registry.loadCommands();

      expect(registry.categories.has('core')).toBe(true);
      expect(registry.categories.has('ai')).toBe(true);

      const coreCommands = registry.categories.get('core');
      expect(coreCommands).toContain('task');
      expect(coreCommands).toContain('search');
    });
  });

  describe('findCommandsForIntent', () => {
    beforeEach(async () => {
      await registry.loadCommands();
    });

    it('should find task commands for task-related intents', () => {
      const intent = {
        original: 'create a new task',
        action: 'create',
        target: 'task',
        filters: {},
        modifiers: [],
      };

      const matches = registry.findCommandsForIntent(intent);
      expect(matches.length).toBeGreaterThan(0);
      expect(matches[0].command).toBe('task');
    });

    it('should find search command for search intents', () => {
      const intent = {
        original: 'show me high priority tasks',
        action: 'read',
        target: 'task',
        filters: { priority: 'high' },
        modifiers: [],
      };

      const matches = registry.findCommandsForIntent(intent);
      const commandNames = matches.map(m => m.command);
      expect(commandNames).toContain('task');
      expect(commandNames).toContain('search');
    });
  });

  describe('getCommandExamples', () => {
    beforeEach(async () => {
      await registry.loadCommands();
    });

    it('should return examples for a command', () => {
      const examples = registry.getCommandExamples('task');
      expect(Array.isArray(examples)).toBe(true);
      expect(examples.length).toBeGreaterThan(0);
      expect(examples[0]).toContain('task');
    });

    it('should return examples for specific subcommand', () => {
      const examples = registry.getCommandExamples('task add');
      expect(Array.isArray(examples)).toBe(true);
      expect(examples.length).toBeGreaterThan(0);
      expect(examples[0]).toContain('task add');
    });
  });

  describe('generateAIHelp', () => {
    beforeEach(async () => {
      await registry.loadCommands();
    });

    it('should generate help text for a command', () => {
      const help = registry.generateAIHelp('task');
      expect(help).toContain('task');
      expect(help).toContain('Purpose');
      expect(help).toContain('Capabilities');
      expect(help).toContain('Subcommands');
      expect(help).toContain('Examples');
    });
  });
});

describe('IntentExtractor', () => {
  let extractor;

  beforeEach(() => {
    extractor = new IntentExtractor();
  });

  describe('extractIntent', () => {
    it('should extract create intent', async () => {
      const intent = await extractor.extractIntent('create a new task for fixing the login bug');
      expect(intent.action).toBe('create');
      expect(intent.target).toBe('task');
    });

    it('should extract read intent with filters', async () => {
      const intent = await extractor.extractIntent('show me all my high priority tasks');
      expect(intent.action).toBe('read');
      expect(intent.target).toBe('task');
      expect(intent.filters.priority).toBe('high');
      expect(intent.filters.assignee).toBe('@me');
    });

    it('should extract update intent', async () => {
      const intent = await extractor.extractIntent('mark TASK-001 as done');
      expect(intent.action).toBe('update');
      expect(intent.entities.taskIds).toContain('TASK-001');
      expect(intent.filters.status).toBe('done');
    });

    it('should extract quoted strings', async () => {
      const intent = await extractor.extractIntent(
        'create task "Fix the login bug" with high priority'
      );
      expect(intent.entities.quoted).toContain('Fix the login bug');
      expect(intent.filters.priority).toBe('high');
    });

    it('should handle context-related queries', async () => {
      const intent = await extractor.extractIntent('show me my chat conversations');
      expect(intent.action).toBe('read');
      expect(intent.target).toBe('context');
    });
  });

  describe('describeIntent', () => {
    it('should describe intent in natural language', () => {
      const intent = {
        action: 'create',
        target: 'task',
        filters: { priority: 'high' },
        modifiers: ['bulk'],
      };

      const description = extractor.describeIntent(intent);
      expect(description).toContain('create');
      expect(description).toContain('task');
      expect(description).toContain('priority: high');
      expect(description).toContain('bulk');
    });
  });
});
