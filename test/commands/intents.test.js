import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IntentTaskManager } from '../../src/ai/intent-task-manager.js';
import { intentsCommand } from '../../src/commands/intents/index.js';
import { setupCommandTest } from '../helpers/command-test-helper.js';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';

describe('intents command', () => {
  let testSetup;
  let intentManager;
  let contextId;
  let api;

  beforeEach(async () => {
    testSetup = setupCommandTest(true); // Enable database
    api = new TaskwerkAPI();
    const db = api.getDatabase();
    intentManager = new IntentTaskManager(db);

    // Create a test context
    const stmt = db.prepare(`
      INSERT INTO chat_contexts (id, name, project_id, type, first_prompt, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    contextId = 'CHAT-001';
    stmt.run(contextId, 'Test Context', 'test-project', 'agent', 'Test intent loop', 'active');
  });

  afterEach(() => {
    testSetup.cleanup();
  });

  describe('list', () => {
    it('should show message when no intents exist', async () => {
      const command = intentsCommand();

      try {
        await command.parseAsync(['intents', 'list'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
        // This is OK as long as it logged the expected output
      }

      expect(testSetup.consoleLogSpy).toHaveBeenCalledWith('📭 No intents found');
    });

    it('should list active intents', async () => {
      // Create test intents
      await intentManager.createIntent({
        context_id: contextId,
        description: 'Test intent 1',
        type: 'action',
        commitment_level: 'explicit',
      });

      await intentManager.createIntent({
        context_id: contextId,
        description: 'Test intent 2',
        type: 'question',
        commitment_level: 'implied',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      try {
        await command.parseAsync(['intents', 'list'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('INT-001');
      expect(output).toContain('Test intent 1');
      expect(output).toContain('INT-002');
      expect(output).toContain('Test intent 2');
    });

    it('should show all intents with --all flag', async () => {
      // Create active and stale intents
      await intentManager.createIntent({
        context_id: contextId,
        description: 'Active intent',
        type: 'action',
      });

      const staleIntent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Stale intent',
        type: 'action',
      });

      await intentManager.updateIntentStatus(staleIntent.id, 'stale');

      // Without --all, should only show active
      testSetup.consoleLogSpy.mockClear();
      const command1 = intentsCommand();
      try {
        await command1.parseAsync(['intents', 'list'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }
      let output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('Active intent');
      expect(output).not.toContain('Stale intent');

      // With --all, should show both
      testSetup.consoleLogSpy.mockClear();
      const command2 = intentsCommand();
      try {
        await command2.parseAsync(['intents', 'list', '--all'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }
      output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('Active intent');
      expect(output).toContain('Stale intent');
    });

    it('should filter by status', async () => {
      await intentManager.createIntent({
        context_id: contextId,
        description: 'New intent',
        type: 'action',
        status: 'new',
      });

      const ackIntent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Acknowledged intent',
        type: 'action',
      });
      await intentManager.updateIntentStatus(ackIntent.id, 'acknowledged');

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      try {
        await command.parseAsync(['intents', 'list', '--status', 'acknowledged'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).not.toContain('New intent');
      expect(output).toContain('Acknowledged intent');
    });

    it('should output JSON format', async () => {
      await intentManager.createIntent({
        context_id: contextId,
        description: 'JSON test intent',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      try {
        await command.parseAsync(['intents', 'list', '--format', 'json'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      const data = JSON.parse(output);
      expect(Array.isArray(data)).toBe(true);
      expect(data[0]).toHaveProperty('id');
      expect(data[0]).toHaveProperty('description', 'JSON test intent');
    });
  });

  describe('show', () => {
    it('should show intent details', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Test intent for show',
        type: 'action',
        commitment_level: 'explicit',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const showCommand = command.commands.find(cmd => cmd.name() === 'show');
      try {
        await showCommand.parseAsync([intent.id], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain(intent.id);
      expect(output).toContain('Test intent for show');
      expect(output).toContain('⚡ Action');
      expect(output).toContain('explicit');
    });

    it('should show metadata with verbose flag', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Test intent with metadata',
        type: 'action',
        metadata: { foo: 'bar' },
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const showCommand = command.commands.find(cmd => cmd.name() === 'show');
      try {
        await showCommand.parseAsync([intent.id, '--verbose'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('Metadata');
      expect(output).toContain('foo');
      expect(output).toContain('bar');
    });

    it('should show error for non-existent intent', async () => {
      testSetup.consoleErrorSpy.mockClear();

      const command = intentsCommand();
      const showCommand = command.commands.find(cmd => cmd.name() === 'show');
      try {
        await showCommand.parseAsync(['INT-999'], { from: 'user' });
      } catch (e) {
        // Expected to throw
      }

      expect(testSetup.consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Intent not found')
      );
    });
  });

  describe('resolve', () => {
    it('should mark intent as resolved', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Intent to resolve',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const resolveCommand = command.commands.find(cmd => cmd.name() === 'resolve');
      try {
        await resolveCommand.parseAsync([intent.id], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      expect(testSetup.consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('marked as resolved')
      );

      const updated = await intentManager.getIntent(intent.id);
      expect(updated.status).toBe('resolved');
    });
  });

  describe('stale', () => {
    it('should mark intent as stale', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Intent to archive',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const staleCommand = command.commands.find(cmd => cmd.name() === 'stale');
      try {
        await staleCommand.parseAsync([intent.id], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      expect(testSetup.consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('marked as stale')
      );

      const updated = await intentManager.getIntent(intent.id);
      expect(updated.status).toBe('stale');
    });
  });

  describe('convert', () => {
    it('should convert intent to task', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Convert to task',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      testSetup.consoleErrorSpy.mockClear();
      const command = intentsCommand();
      const convertCommand = command.commands.find(cmd => cmd.name() === 'convert');
      try {
        await convertCommand.parseAsync([intent.id], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      // Check if there were any errors
      if (testSetup.consoleErrorSpy.mock.calls.length > 0) {
        console.error('Convert errors:', testSetup.consoleErrorSpy.mock.calls);
      }
      if (testSetup.consoleLogSpy.mock.calls.length === 0) {
        console.error('No console.log output captured');
        console.error('Process exit calls:', testSetup.processExitSpy.mock.calls);
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('converted to task');
      expect(output).toContain('TASK-');

      const updated = await intentManager.getIntent(intent.id);
      expect(updated.status).toBe('resolved');
    });

    it('should convert with custom properties', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Convert with options',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const convertCommand = command.commands.find(cmd => cmd.name() === 'convert');
      try {
        await convertCommand.parseAsync(
          [intent.id, '--name', 'Custom task name', '--priority', 'high', '--assignee', '@john'],
          { from: 'user' }
        );
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('converted to task');

      // Check the created task
      const tasks = api.listTasks({});
      const createdTask = tasks.find(t => t.name === 'Custom task name');
      expect(createdTask).toBeTruthy();
      expect(createdTask.priority).toBe('high');
      expect(createdTask.assignee).toBe('@john');
    });

    it('should fail for already resolved intent', async () => {
      const intent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Already resolved',
        type: 'action',
      });

      await intentManager.updateIntentStatus(intent.id, 'resolved');

      testSetup.consoleErrorSpy.mockClear();

      const command = intentsCommand();
      const convertCommand = command.commands.find(cmd => cmd.name() === 'convert');
      try {
        await convertCommand.parseAsync([intent.id], { from: 'user' });
      } catch (e) {
        // Expected to throw
      }

      expect(testSetup.consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('already resolved')
      );
    });
  });

  describe('stats', () => {
    it('should show intent statistics', async () => {
      // Create intents with different statuses
      await intentManager.createIntent({
        context_id: contextId,
        description: 'New intent',
        type: 'action',
      });

      const ackIntent = await intentManager.createIntent({
        context_id: contextId,
        description: 'Ack intent',
        type: 'question',
      });
      await intentManager.updateIntentStatus(ackIntent.id, 'acknowledged');

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const statsCommand = command.commands.find(cmd => cmd.name() === 'stats');
      try {
        await statsCommand.parseAsync([], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('Total intents');
      expect(output).toContain('By Status');
      expect(output).toContain('By Type');
    });

    it('should filter stats by context', async () => {
      await intentManager.createIntent({
        context_id: contextId,
        description: 'Context intent',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      const statsCommand = command.commands.find(cmd => cmd.name() === 'stats');
      try {
        await statsCommand.parseAsync(['--context', contextId], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('Context: ' + contextId);
      expect(output).toContain('Total intents: 1');
    });
  });

  describe('default action', () => {
    it('should list intents when no subcommand provided', async () => {
      await intentManager.createIntent({
        context_id: contextId,
        description: 'Default test',
        type: 'action',
      });

      testSetup.consoleLogSpy.mockClear();
      const command = intentsCommand();
      try {
        await command.parseAsync(['intents'], { from: 'user' });
      } catch (error) {
        // Command might exit(0) which throws in test environment
      }

      const output = testSetup.consoleLogSpy.mock.calls.map(call => call.join(' ')).join('\n');
      expect(output).toContain('INT-001');
      expect(output).toContain('Default test');
    });
  });
});
