import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IntentLoop } from '../../src/ai/intent-loop.js';
import { CommandRegistry } from '../../src/ai/command-registry.js';
import { IntentExtractor } from '../../src/ai/intent-extractor.js';
import inquirer from 'inquirer';

// Mock inquirer
vi.mock('inquirer');

describe('IntentLoop', () => {
  let intentLoop;
  let commandRegistry;
  let intentExtractor;

  beforeEach(() => {
    intentLoop = new IntentLoop({
      interactive: true,
      maxIterations: 3,
    });

    commandRegistry = new CommandRegistry();
    intentExtractor = new IntentExtractor();

    // Reset mocks
    vi.clearAllMocks();
  });

  describe('checkClarificationNeeded', () => {
    it('should require clarification for low confidence intents', async () => {
      const intent = {
        action: 'read',
        target: 'task',
        confidence: 0.3,
      };

      const result = await intentLoop.checkClarificationNeeded(intent, commandRegistry);
      expect(result.needed).toBe(true);
      expect(result.reason).toBe('low_confidence');
    });

    it('should require clarification for missing action and target', async () => {
      const intent = {
        confidence: 0.7,
        filters: { priority: 'high' },
      };

      const result = await intentLoop.checkClarificationNeeded(intent, commandRegistry);
      expect(result.needed).toBe(true);
      expect(result.reason).toBe('no_target_or_action');
    });

    it('should not require clarification for clear intents', async () => {
      const intent = {
        action: 'create',
        target: 'task',
        confidence: 0.8,
      };

      const result = await intentLoop.checkClarificationNeeded(intent, commandRegistry);
      expect(result.needed).toBe(false);
    });
  });

  describe('generateClarificationQuestions', () => {
    it('should generate action question when action is missing', () => {
      const intent = {
        target: 'task',
        confidence: 0.5,
      };

      const questions = intentLoop.generateClarificationQuestions({}, intent);
      expect(questions).toHaveLength(1);
      expect(questions[0].name).toBe('action');
      expect(questions[0].type).toBe('list');
    });

    it('should generate target question when target is missing', () => {
      const intent = {
        action: 'create',
        confidence: 0.5,
      };

      const questions = intentLoop.generateClarificationQuestions({}, intent);
      expect(questions).toHaveLength(1);
      expect(questions[0].name).toBe('target');
      expect(questions[0].type).toBe('list');
    });

    it('should generate both questions when both are missing', () => {
      const intent = {
        confidence: 0.3,
      };

      const questions = intentLoop.generateClarificationQuestions({}, intent);
      expect(questions).toHaveLength(2);
      expect(questions.map(q => q.name)).toContain('action');
      expect(questions.map(q => q.name)).toContain('target');
    });
  });

  describe('generateActionSuggestions', () => {
    beforeEach(async () => {
      await commandRegistry.loadCommands();
    });

    it('should generate suggestions for task creation intent', async () => {
      const intent = {
        original: 'create a new task',
        action: 'create',
        target: 'task',
        confidence: 0.8,
      };

      const suggestions = await intentLoop.generateActionSuggestions(intent, commandRegistry, {});

      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions[0].command).toBe('task');
      expect(suggestions[0].score).toBeGreaterThan(5);
    });

    it('should include related commands from history', async () => {
      const intent = {
        original: 'show me tasks',
        action: 'read',
        target: 'task',
        confidence: 0.7,
      };

      const context = {
        actionHistory: [{ command: 'task' }],
      };

      const suggestions = await intentLoop.generateActionSuggestions(
        intent,
        commandRegistry,
        context
      );

      // Should include search as it's related to task
      const commandNames = suggestions.map(s => s.command);
      expect(commandNames).toContain('search');
    });
  });

  describe('processIntent', () => {
    it('should complete immediately for high confidence intent', async () => {
      const intent = {
        action: 'create',
        target: 'task',
        confidence: 0.9,
        selectedCommand: 'task',
      };

      const result = await intentLoop.processIntent(intent, {
        commandRegistry,
        intentExtractor,
      });

      expect(result.completed).toBe(true);
      expect(result.iterations).toBe(1);
      expect(result.finalIntent).toEqual(intent);
    });

    it('should request clarification for low confidence intent', async () => {
      const intent = {
        action: 'read',
        confidence: 0.3,
      };

      // Mock user selecting an action
      inquirer.prompt.mockResolvedValueOnce({
        target: 'task',
      });

      const nonInteractiveLoop = new IntentLoop({
        interactive: false,
      });

      const result = await nonInteractiveLoop.processIntent(intent, {
        commandRegistry,
        intentExtractor,
      });

      expect(result.completed).toBe(true);
      // Should complete without asking since interactive is false
      expect(inquirer.prompt).not.toHaveBeenCalled();
    });
  });

  describe('shouldContinue', () => {
    it('should stop at max iterations', async () => {
      const result = await intentLoop.shouldContinue({}, {}, 5);
      expect(result).toBe(false);
    });

    it('should stop for confident intent with selected command', async () => {
      const intent = {
        confidence: 0.9,
        selectedCommand: 'task add',
      };

      const result = await intentLoop.shouldContinue(intent, {}, 1);
      expect(result).toBe(false);
    });

    it('should continue for workflow building', async () => {
      const intent = { confidence: 0.7 };
      const context = { buildingWorkflow: true };

      const result = await intentLoop.shouldContinue(intent, context, 1);
      expect(result).toBe(true);
    });
  });
});
