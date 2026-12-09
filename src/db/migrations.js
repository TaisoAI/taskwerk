import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Embedded migrations - used when running from bundled dist
const EMBEDDED_MIGRATIONS = {
  '001_add_chat_management.sql': `-- Chat Management Migration
-- This migration adds chat context support to taskwerk

-- Create chat contexts table
CREATE TABLE IF NOT EXISTS chat_contexts (
  id TEXT PRIMARY KEY CHECK(id GLOB 'CHAT-[0-9]*'),
  name TEXT NOT NULL,
  project_id TEXT NOT NULL, -- 'GLOBAL' for global contexts
  type TEXT NOT NULL CHECK(type IN ('ask', 'agent')),
  first_prompt TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_active DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME, -- NULL means no expiry
  turn_count INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active' CHECK(status IN ('active', 'completed', 'abandoned'))
);

-- Create chat turns table
CREATE TABLE IF NOT EXISTS chat_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  context_id TEXT NOT NULL REFERENCES chat_contexts(id) ON DELETE CASCADE,
  turn_number INTEGER NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  created_task_ids TEXT, -- JSON array of task IDs created
  tool_calls TEXT, -- JSON array of tool calls made
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_contexts_project ON chat_contexts(project_id);
CREATE INDEX IF NOT EXISTS idx_contexts_name ON chat_contexts(name);
CREATE INDEX IF NOT EXISTS idx_contexts_status ON chat_contexts(status);
CREATE INDEX IF NOT EXISTS idx_contexts_type ON chat_contexts(type);
CREATE INDEX IF NOT EXISTS idx_contexts_expires ON chat_contexts(expires_at);

CREATE INDEX IF NOT EXISTS idx_turns_context ON chat_turns(context_id);
CREATE INDEX IF NOT EXISTS idx_turns_number ON chat_turns(context_id, turn_number);

-- Triggers
-- Update last_active and turn_count when a turn is added
CREATE TRIGGER IF NOT EXISTS update_context_on_turn
AFTER INSERT ON chat_turns
FOR EACH ROW
BEGIN
  UPDATE chat_contexts 
  SET last_active = CURRENT_TIMESTAMP,
      turn_count = turn_count + 1
  WHERE id = NEW.context_id;
END;`,

  '002_add_task_chat_columns.sql': `-- Add chat management columns to tasks table
-- This migration adds chat-related columns to the existing tasks table

-- Add source column (tracks how task was created: cli, ask, agent)
-- Note: SQLite doesn't support IF NOT EXISTS for columns
-- The migration runner should handle errors gracefully

-- Add indexes after columns are added
CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks(source);
CREATE INDEX IF NOT EXISTS idx_tasks_context ON tasks(context_id);
CREATE INDEX IF NOT EXISTS idx_tasks_intent_group ON tasks(intent_group_id);

-- Add trigger to track task source in timeline for non-CLI tasks
CREATE TRIGGER IF NOT EXISTS track_task_source
AFTER INSERT ON tasks
FOR EACH ROW
WHEN NEW.source != 'cli' AND NEW.source IS NOT NULL
BEGIN
  INSERT INTO task_timeline (task_id, action, user, note, changes)
  VALUES (
    NEW.id, 
    'created',
    NEW.source,
    'Task created via ' || NEW.source || CASE 
      WHEN NEW.context_id IS NOT NULL THEN ' in context ' || NEW.context_id 
      ELSE '' 
    END,
    json_object(
      'source', NEW.source,
      'context_id', NEW.context_id,
      'intent_group_id', NEW.intent_group_id
    )
  );
END;`,

  '003_add_intent_items.sql': `-- Intent Items Migration
-- This migration adds intent tracking support to taskwerk

-- Create intent_items table
CREATE TABLE IF NOT EXISTS intent_items (
  id TEXT PRIMARY KEY CHECK(id GLOB 'INT-[0-9]*'),
  context_id TEXT NOT NULL,
  description TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('action', 'question', 'reference')),
  status TEXT DEFAULT 'new' CHECK(status IN ('new', 'acknowledged', 'resolved', 'stale')),
  commitment_level TEXT CHECK(commitment_level IN ('explicit', 'implied', 'casual')),
  parent_intent_id TEXT REFERENCES intent_items(id),
  metadata TEXT, -- JSON field for flexibility
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_intent_items_context ON intent_items(context_id);
CREATE INDEX IF NOT EXISTS idx_intent_items_status ON intent_items(status);
CREATE INDEX IF NOT EXISTS idx_intent_items_created_at ON intent_items(created_at);
CREATE INDEX IF NOT EXISTS idx_intent_items_type ON intent_items(type);
CREATE INDEX IF NOT EXISTS idx_intent_items_parent ON intent_items(parent_intent_id);

-- Trigger to update updated_at timestamp
CREATE TRIGGER IF NOT EXISTS update_intent_items_timestamp
AFTER UPDATE ON intent_items
FOR EACH ROW
BEGIN
  UPDATE intent_items 
  SET updated_at = CURRENT_TIMESTAMP
  WHERE id = NEW.id;
END;

-- Trigger to validate parent_intent_id references
CREATE TRIGGER IF NOT EXISTS validate_intent_parent
BEFORE INSERT ON intent_items
FOR EACH ROW
WHEN NEW.parent_intent_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM intent_items WHERE id = NEW.parent_intent_id) = 0
    THEN RAISE(ABORT, 'Parent intent does not exist')
  END;
END;

-- Trigger to prevent circular intent chains
CREATE TRIGGER IF NOT EXISTS prevent_circular_intents
BEFORE UPDATE ON intent_items
FOR EACH ROW
WHEN NEW.parent_intent_id IS NOT NULL AND NEW.parent_intent_id != OLD.parent_intent_id
BEGIN
  SELECT CASE
    WHEN NEW.parent_intent_id = NEW.id
    THEN RAISE(ABORT, 'Intent cannot be its own parent')
    WHEN EXISTS (
      WITH RECURSIVE intent_chain(id, parent_id) AS (
        SELECT id, parent_intent_id FROM intent_items WHERE id = NEW.parent_intent_id
        UNION ALL
        SELECT i.id, i.parent_intent_id 
        FROM intent_items i
        JOIN intent_chain c ON i.id = c.parent_id
      )
      SELECT 1 FROM intent_chain WHERE id = NEW.id
    )
    THEN RAISE(ABORT, 'Circular intent chain detected')
  END;
END;`,

  // Handled in code by upgradeTaskLedger(): adds the 'review' status (claimed done by an
  // agent, not yet verified) and claim columns so several agents can share one tree.
  '004_task_ledger.sql': `CREATE INDEX IF NOT EXISTS idx_tasks_claimed ON tasks(claimed_by);`,
};

export class MigrationRunner {
  constructor(db) {
    this.db = db;
    this.migrationsPath = join(__dirname, 'migrations');
  }

  createMigrationsTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL UNIQUE,
        applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
  }

  getAppliedMigrations() {
    const rows = this.db.prepare('SELECT filename FROM migrations ORDER BY id').all();
    return new Set(rows.map(row => row.filename));
  }

  getMigrationFiles() {
    const files = new Set();

    // Add embedded migrations first
    Object.keys(EMBEDDED_MIGRATIONS).forEach(file => files.add(file));

    // Add filesystem migrations if directory exists
    if (existsSync(this.migrationsPath)) {
      readdirSync(this.migrationsPath)
        .filter(file => file.endsWith('.sql'))
        .forEach(file => files.add(file));
    }

    // Return sorted array
    return Array.from(files).sort();
  }

  runMigration(filename) {
    let sql;

    // Try to read from filesystem first, fall back to embedded
    const filepath = join(this.migrationsPath, filename);
    if (existsSync(filepath)) {
      sql = readFileSync(filepath, 'utf8');
    } else {
      // Use embedded migration
      sql = EMBEDDED_MIGRATIONS[filename];
      if (!sql) {
        throw new Error(`Migration ${filename} not found in embedded migrations`);
      }
    }

    if (filename === '004_task_ledger.sql') {
      // Rebuilds the tasks table, which needs foreign keys off outside a transaction.
      this.upgradeTaskLedger(sql);
      this.db.prepare('INSERT INTO migrations (filename) VALUES (?)').run(filename);
      return true;
    }

    this.db.transaction(() => {
      // Handle special migrations that need column additions
      if (filename === '002_add_task_chat_columns.sql') {
        this.addTaskChatColumns();
      } else {
        this.db.exec(sql);
      }
      this.db.prepare('INSERT INTO migrations (filename) VALUES (?)').run(filename);
    })();

    return true;
  }

  addTaskChatColumns() {
    // Check which columns exist and add missing ones
    const tableInfo = this.db.prepare('PRAGMA table_info(tasks)').all();
    const existingColumns = new Set(tableInfo.map(col => col.name));

    // Add missing columns one by one
    const columnsToAdd = [
      { name: 'source', sql: "ALTER TABLE tasks ADD COLUMN source TEXT DEFAULT 'cli'" },
      { name: 'context_id', sql: 'ALTER TABLE tasks ADD COLUMN context_id TEXT' },
      { name: 'intent_group_id', sql: 'ALTER TABLE tasks ADD COLUMN intent_group_id TEXT' },
      { name: 'correlation_id', sql: 'ALTER TABLE tasks ADD COLUMN correlation_id INTEGER' },
    ];

    for (const column of columnsToAdd) {
      if (!existingColumns.has(column.name)) {
        try {
          this.db.exec(column.sql);
        } catch (error) {
          // Column might already exist from a previous failed run
          if (!error.message.includes('duplicate column name')) {
            throw error;
          }
        }
      }
    }

    // Run the rest of the migration (indexes and triggers)
    let sql;
    const filepath = join(this.migrationsPath, '002_add_task_chat_columns.sql');
    if (existsSync(filepath)) {
      sql = readFileSync(filepath, 'utf8');
    } else {
      sql = EMBEDDED_MIGRATIONS['002_add_task_chat_columns.sql'];
    }
    this.db.exec(sql);
  }

  /**
   * Add claim columns and the 'review' status. SQLite cannot change a CHECK
   * constraint in place, so the tasks table is rebuilt with the standard
   * create-copy-drop-rename procedure, keeping its indexes and triggers.
   */
  upgradeTaskLedger(sql) {
    const db = this.db;
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(tasks)')
        .all()
        .map(c => c.name)
    );
    if (columns.size === 0) {
      return; // no tasks table yet; the base schema will include everything
    }
    for (const [name, type] of [
      ['claimed_by', 'TEXT'],
      ['claimed_at', 'DATETIME'],
    ]) {
      if (!columns.has(name)) {
        db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`);
      }
    }

    const table = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'")
      .get();
    if (!/'review'/.test(table.sql)) {
      const fkWasOn = db.pragma('foreign_keys', { simple: true });
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          const dependents = db
            .prepare(
              "SELECT sql FROM sqlite_master WHERE tbl_name='tasks' AND type IN ('index','trigger') AND sql IS NOT NULL"
            )
            .all();
          const createSql = table.sql
            .replace(/CREATE TABLE\s+("?)tasks\1/i, 'CREATE TABLE tasks_new')
            .replace(/status IN \(([^)]*)\)/, (_, list) => `status IN (${list}, 'review')`);
          db.exec(createSql);
          // Generated columns (hidden 2 or 3) are recomputed, not copied.
          const copy = db
            .prepare('PRAGMA table_xinfo(tasks)')
            .all()
            .filter(c => c.hidden === 0)
            .map(c => `"${c.name}"`)
            .join(', ');
          db.exec(`INSERT INTO tasks_new (${copy}) SELECT ${copy} FROM tasks`);
          db.exec('DROP TABLE tasks');
          db.exec('ALTER TABLE tasks_new RENAME TO tasks');
          for (const d of dependents) {
            db.exec(d.sql);
          }
          const broken = db.pragma('foreign_key_check');
          if (broken.length) {
            throw new Error(`foreign key check failed after rebuild (${broken.length} rows)`);
          }
        })();
      } finally {
        db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
      }
    }
    db.exec(sql);
  }

  runPendingMigrations() {
    this.createMigrationsTable();

    const applied = this.getAppliedMigrations();
    const files = this.getMigrationFiles();
    const pending = files.filter(file => !applied.has(file));

    if (pending.length === 0) {
      return { count: 0, migrations: [] };
    }

    const results = [];
    for (const filename of pending) {
      try {
        this.runMigration(filename);
        results.push({ filename, status: 'success' });
      } catch (error) {
        results.push({ filename, status: 'error', error: error.message });
        throw error;
      }
    }

    return { count: results.length, migrations: results };
  }

  getMigrationStatus() {
    this.createMigrationsTable();

    const applied = this.getAppliedMigrations();
    const files = this.getMigrationFiles();

    return {
      applied: Array.from(applied),
      pending: files.filter(file => !applied.has(file)),
      total: files.length,
    };
  }
}
