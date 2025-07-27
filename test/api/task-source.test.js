import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TaskwerkAPI } from '../../src/api/taskwerk-api.js';
import { TaskwerkDatabase } from '../../src/db/database.js';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MigrationRunner } from '../../src/db/migrations.js';
import { applySchema } from '../../src/db/schema.js';

describe('Task Source Tracking', () => {
  let api;
  let tempDir;
  let db;

  beforeEach(() => {
    // Create temporary directory for test database
    tempDir = mkdtempSync(join(tmpdir(), 'taskwerk-test-'));
    const dbPath = join(tempDir, 'test.db');

    // Create and initialize database
    db = new Database(dbPath);

    // First apply base schema
    applySchema(db);

    // Then run migrations
    const migrationRunner = new MigrationRunner(db);
    migrationRunner.runPendingMigrations();

    // Create API instance - need to use a proper database wrapper
    const database = new TaskwerkDatabase(dbPath);
    database.db = db; // Use our already created db
    api = new TaskwerkAPI(database);
  });

  afterEach(() => {
    // Clean up
    if (db) {
      db.close();
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('Source Field in Task Creation', () => {
    it('should default to "cli" when source is not specified', async () => {
      const task = await api.createTask({
        name: 'Test task without source',
      });

      expect(task.source).toBe('cli');

      // Verify in database
      const dbTask = db.prepare('SELECT source FROM tasks WHERE id = ?').get(task.id);
      expect(dbTask.source).toBe('cli');
    });

    it('should set source to "import" when specified', async () => {
      const task = await api.createTask({
        name: 'Imported task',
        source: 'import',
      });

      expect(task.source).toBe('import');

      // Verify in database
      const dbTask = db.prepare('SELECT source FROM tasks WHERE id = ?').get(task.id);
      expect(dbTask.source).toBe('import');
    });

    it('should set source to "agent" when specified', async () => {
      const task = await api.createTask({
        name: 'Agent-created task',
        source: 'agent',
      });

      expect(task.source).toBe('agent');

      // Verify in database
      const dbTask = db.prepare('SELECT source FROM tasks WHERE id = ?').get(task.id);
      expect(dbTask.source).toBe('agent');
    });

    it('should set source to "ask" when specified', async () => {
      const task = await api.createTask({
        name: 'Ask-created task',
        source: 'ask',
      });

      expect(task.source).toBe('ask');

      // Verify in database
      const dbTask = db.prepare('SELECT source FROM tasks WHERE id = ?').get(task.id);
      expect(dbTask.source).toBe('ask');
    });
  });

  describe('Source Tracking in Timeline', () => {
    it('should not add timeline entry for CLI-created tasks', async () => {
      const task = await api.createTask({
        name: 'CLI task',
        source: 'cli',
      });

      // Check timeline - should only have the default created entry
      const timeline = db.prepare('SELECT * FROM task_timeline WHERE task_id = ?').all(task.id);
      expect(timeline).toHaveLength(1);
      expect(timeline[0].action).toBe('created');
      expect(timeline[0].user).toBe('system'); // Default created_by
    });

    it('should add special timeline entry for non-CLI tasks', async () => {
      const task = await api.createTask({
        name: 'Agent task',
        source: 'agent',
        created_by: 'test-user',
      });

      // Check timeline - should have two entries
      const timeline = db
        .prepare('SELECT * FROM task_timeline WHERE task_id = ? ORDER BY created_at')
        .all(task.id);
      expect(timeline).toHaveLength(2);

      // First entry from the trigger
      expect(timeline[0].action).toBe('created');
      expect(timeline[0].user).toBe('agent');
      expect(timeline[0].note).toContain('Task created via agent');

      // Second entry from the API
      expect(timeline[1].action).toBe('created');
      expect(timeline[1].user).toBe('test-user');
    });

    it('should track import source in timeline', async () => {
      const task = await api.createTask({
        name: 'Imported task',
        source: 'import',
        created_by: 'import',
      });

      // Check timeline
      const timeline = db
        .prepare('SELECT * FROM task_timeline WHERE task_id = ? ORDER BY created_at')
        .all(task.id);
      expect(timeline).toHaveLength(2);

      // Trigger entry
      expect(timeline[0].user).toBe('import');
      expect(timeline[0].note).toContain('Task created via import');
    });
  });

  describe('Task Listing with Source', () => {
    beforeEach(async () => {
      // Create tasks with different sources
      await api.createTask({ name: 'CLI Task 1', source: 'cli' });
      await api.createTask({ name: 'CLI Task 2', source: 'cli' });
      await api.createTask({ name: 'Agent Task', source: 'agent' });
      await api.createTask({ name: 'Import Task', source: 'import' });
      await api.createTask({ name: 'Ask Task', source: 'ask' });
    });

    it('should include source field when listing tasks', async () => {
      const tasks = await api.listTasks();

      expect(tasks).toHaveLength(5);

      const sources = tasks.map(t => t.source).sort();
      expect(sources).toEqual(['agent', 'ask', 'cli', 'cli', 'import']);
    });

    it('should be able to filter tasks by source', async () => {
      // This would require adding source filtering to the API
      // For now, we can query directly
      const cliTasks = db.prepare('SELECT * FROM tasks WHERE source = ?').all('cli');
      expect(cliTasks).toHaveLength(2);

      const aiTasks = db.prepare('SELECT * FROM tasks WHERE source IN (?, ?)').all('agent', 'ask');
      expect(aiTasks).toHaveLength(2);
    });
  });
});
