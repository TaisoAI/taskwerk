import { Logger } from '../logging/logger.js';
import { generateTaskId } from '../db/task-id.js';
import { ValidationError } from '../errors/base-error.js';

/**
 * Manages intent items in the database
 * Intents are user requests/needs that may eventually become tasks
 */
export class IntentTaskManager {
  constructor(db, config = {}) {
    this.db = db;
    this.logger = new Logger('intent-task-manager');
    this.config = {
      staleAgeMinutes: 30,
      ...config,
    };
  }

  /**
   * Create a new intent with generated ID
   * @param {Object} intentData - Intent data
   * @returns {Promise<Object>} Created intent
   */
  async createIntent(intentData) {
    // Validate required fields
    if (!intentData.context_id) {
      throw new ValidationError('context_id is required');
    }
    if (!intentData.description) {
      throw new ValidationError('description is required');
    }
    if (!intentData.type || !['action', 'question', 'reference'].includes(intentData.type)) {
      throw new ValidationError('type must be one of: action, question, reference');
    }

    // Generate intent ID
    const intentId = await this.generateIntentId(intentData.context_id);

    // Prepare intent data with defaults
    const intent = {
      id: intentId,
      context_id: intentData.context_id,
      description: intentData.description,
      type: intentData.type,
      status: intentData.status || 'new',
      commitment_level: intentData.commitment_level || null,
      parent_intent_id: intentData.parent_intent_id || null,
      metadata: intentData.metadata ? JSON.stringify(intentData.metadata) : null,
    };

    try {
      const stmt = this.db.prepare(`
        INSERT INTO intent_items (
          id, context_id, description, type, status, 
          commitment_level, parent_intent_id, metadata
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        intent.id,
        intent.context_id,
        intent.description,
        intent.type,
        intent.status,
        intent.commitment_level,
        intent.parent_intent_id,
        intent.metadata
      );

      this.logger.info(`Created intent ${intent.id}: ${intent.description}`);
      return this.getIntent(intent.id);
    } catch (error) {
      this.logger.error(`Failed to create intent: ${error.message}`);
      throw error;
    }
  }

  /**
   * Generate unique intent ID scoped to project/context
   * @param {string} contextId - Context ID for scoping
   * @returns {Promise<string>} Generated intent ID like INT-001
   */
  async generateIntentId(contextId) {
    // Extract project scope from context_id
    const context = this.db
      .prepare('SELECT project_id FROM chat_contexts WHERE id = ?')
      .get(contextId);

    if (!context) {
      throw new ValidationError(`Context not found: ${contextId}`);
    }

    // Find the highest existing INT-XXX id for this project
    const result = this.db
      .prepare(
        `
        SELECT MAX(CAST(SUBSTR(i.id, 5) AS INTEGER)) as max_id 
        FROM intent_items i
        JOIN chat_contexts c ON i.context_id = c.id
        WHERE i.id GLOB 'INT-[0-9]*'
        AND c.project_id = ?
      `
      )
      .get(context.project_id);

    const nextId = (result?.max_id || 0) + 1;
    return `INT-${String(nextId).padStart(3, '0')}`;
  }

  /**
   * Get a single intent by ID
   * @param {string} intentId - Intent ID
   * @returns {Object} Intent data
   */
  getIntent(intentId) {
    const stmt = this.db.prepare(`
      SELECT * FROM intent_items WHERE id = ?
    `);

    const intent = stmt.get(intentId);
    if (!intent) {
      throw new ValidationError(`Intent not found: ${intentId}`);
    }

    // Parse metadata JSON
    if (intent.metadata) {
      try {
        intent.metadata = JSON.parse(intent.metadata);
      } catch (error) {
        this.logger.warn(`Failed to parse intent metadata: ${error.message}`);
        intent.metadata = {};
      }
    }

    return intent;
  }

  /**
   * Get intents with various filters
   * @param {Object} filters - Filter options
   * @returns {Promise<Array>} Array of intents
   */
  async getIntents(filters = {}) {
    let query = 'SELECT * FROM intent_items WHERE 1=1';
    const params = [];

    // Add filters
    if (filters.context_id) {
      query += ' AND context_id = ?';
      params.push(filters.context_id);
    }

    if (filters.status) {
      if (Array.isArray(filters.status)) {
        query += ` AND status IN (${filters.status.map(() => '?').join(',')})`;
        params.push(...filters.status);
      } else {
        query += ' AND status = ?';
        params.push(filters.status);
      }
    }

    if (filters.type) {
      query += ' AND type = ?';
      params.push(filters.type);
    }

    if (filters.parent_intent_id !== undefined) {
      if (filters.parent_intent_id === null) {
        query += ' AND parent_intent_id IS NULL';
      } else {
        query += ' AND parent_intent_id = ?';
        params.push(filters.parent_intent_id);
      }
    }

    if (filters.since) {
      query += ' AND created_at >= ?';
      params.push(filters.since);
    }

    if (filters.until) {
      query += ' AND created_at <= ?';
      params.push(filters.until);
    }

    // Add ordering
    query += ' ORDER BY created_at DESC';

    if (filters.limit) {
      query += ' LIMIT ?';
      params.push(filters.limit);
    }

    const stmt = this.db.prepare(query);
    const intents = stmt.all(...params);

    // Parse metadata for each intent
    return intents.map(intent => {
      if (intent.metadata) {
        try {
          intent.metadata = JSON.parse(intent.metadata);
        } catch (error) {
          intent.metadata = {};
        }
      }
      return intent;
    });
  }

  /**
   * Update intent status
   * @param {string} intentId - Intent ID
   * @param {string} status - New status
   * @returns {Promise<Object>} Updated intent
   */
  async updateIntentStatus(intentId, status) {
    const validStatuses = ['new', 'acknowledged', 'resolved', 'stale'];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(
        `Invalid status: ${status}. Must be one of: ${validStatuses.join(', ')}`
      );
    }

    const stmt = this.db.prepare(`
      UPDATE intent_items SET status = ? WHERE id = ?
    `);

    const result = stmt.run(status, intentId);
    if (result.changes === 0) {
      throw new ValidationError(`Intent not found: ${intentId}`);
    }

    this.logger.info(`Updated intent ${intentId} status to ${status}`);
    return this.getIntent(intentId);
  }

  /**
   * Soft archive old intents by marking them as stale
   * @param {string} contextId - Context ID
   * @param {number} ageMinutes - Age in minutes to consider stale
   * @returns {Promise<number>} Number of intents archived
   */
  async archiveStaleIntents(contextId, ageMinutes = null) {
    const age = ageMinutes || this.config.staleAgeMinutes;
    const cutoff = new Date(Date.now() - age * 60 * 1000).toISOString();

    const stmt = this.db.prepare(`
      UPDATE intent_items 
      SET status = 'stale' 
      WHERE context_id = ? 
      AND status IN ('new', 'acknowledged')
      AND created_at < ?
    `);

    const result = stmt.run(contextId, cutoff);

    if (result.changes > 0) {
      this.logger.info(`Archived ${result.changes} stale intents for context ${contextId}`);
    }

    return result.changes;
  }

  /**
   * Convert an intent to a task
   * @param {string} intentId - Intent ID to convert
   * @param {Object} taskData - Additional task data
   * @returns {Promise<Object>} Created task
   */
  async convertToTask(intentId, taskData = {}) {
    const intent = this.getIntent(intentId);

    if (intent.status === 'resolved') {
      throw new ValidationError('Intent already resolved');
    }

    // Get context for metadata
    // const context = this.db
    //   .prepare('SELECT * FROM chat_contexts WHERE id = ?')
    //   .get(intent.context_id);

    // Generate task ID
    const taskId = await generateTaskId('TASK', this.db);

    // Prepare task data
    const task = {
      id: taskId,
      name: taskData.name || intent.description,
      description: taskData.description || `Created from intent: ${intent.description}`,
      status: taskData.status || 'todo',
      priority: taskData.priority || 'medium',
      assignee: taskData.assignee || null,
      source: 'intent',
      context_id: intent.context_id,
      intent_group_id: intentId,
      metadata: JSON.stringify({
        ...intent.metadata,
        intent_id: intentId,
        intent_type: intent.type,
        ...(taskData.metadata || {}),
      }),
    };

    // Create the task
    const createStmt = this.db.prepare(`
      INSERT INTO tasks (
        id, name, description, status, priority, source,
        context_id, intent_group_id, metadata, assignee
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const transaction = this.db.transaction(() => {
      // Create task
      createStmt.run(
        task.id,
        task.name,
        task.description,
        task.status,
        task.priority,
        task.source,
        task.context_id,
        task.intent_group_id,
        task.metadata,
        task.assignee || null
      );

      // Update intent status to resolved
      this.updateIntentStatus(intentId, 'resolved');
    });

    transaction();

    this.logger.info(`Converted intent ${intentId} to task ${taskId}`);

    // Return the created task
    const createdTask = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);

    return createdTask;
  }

  /**
   * Get full chain of related intents
   * @param {string} intentId - Intent ID
   * @returns {Promise<Array>} Chain of intents from root to leaf
   */
  async getIntentChain(intentId) {
    // Recursive CTE to traverse the intent chain
    const stmt = this.db.prepare(`
      WITH RECURSIVE intent_chain AS (
        -- Start with the given intent
        SELECT * FROM intent_items WHERE id = ?
        
        UNION ALL
        
        -- Find all ancestors
        SELECT i.* 
        FROM intent_items i
        JOIN intent_chain c ON i.id = c.parent_intent_id
      )
      SELECT * FROM intent_chain
      ORDER BY created_at ASC
    `);

    const chain = stmt.all(intentId);

    // Parse metadata for each intent
    return chain.map(intent => {
      if (intent.metadata) {
        try {
          intent.metadata = JSON.parse(intent.metadata);
        } catch (error) {
          intent.metadata = {};
        }
      }
      return intent;
    });
  }

  /**
   * Get all active (non-stale) intents for a context
   * @param {string} contextId - Context ID
   * @returns {Promise<Array>} Array of active intents
   */
  async getActiveIntents(contextId) {
    return this.getIntents({
      context_id: contextId,
      status: ['new', 'acknowledged'],
    });
  }

  /**
   * Get intent statistics for a context
   * @param {string} contextId - Context ID
   * @returns {Promise<Object>} Statistics object
   */
  async getIntentStats(contextId) {
    const stmt = this.db.prepare(`
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) as new_count,
        SUM(CASE WHEN status = 'acknowledged' THEN 1 ELSE 0 END) as acknowledged_count,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) as resolved_count,
        SUM(CASE WHEN status = 'stale' THEN 1 ELSE 0 END) as stale_count,
        SUM(CASE WHEN type = 'action' THEN 1 ELSE 0 END) as action_count,
        SUM(CASE WHEN type = 'question' THEN 1 ELSE 0 END) as question_count,
        SUM(CASE WHEN type = 'reference' THEN 1 ELSE 0 END) as reference_count
      FROM intent_items
      WHERE context_id = ?
    `);

    return stmt.get(contextId);
  }

  /**
   * Find intents that could be grouped together
   * @param {string} contextId - Context ID
   * @param {number} similarityThreshold - Minimum similarity score (0-1)
   * @returns {Promise<Array>} Groups of similar intents
   */
  async findSimilarIntents(contextId) {
    // const similarityThreshold = 0.7; // How similar intents need to be to group
    // Get all active intents
    const intents = await this.getActiveIntents(contextId);

    // Group by type first
    const groups = {};

    for (const intent of intents) {
      if (!groups[intent.type]) {
        groups[intent.type] = [];
      }
      groups[intent.type].push(intent);
    }

    // TODO: Implement more sophisticated similarity detection
    // For now, just return groups by type
    return Object.values(groups).filter(group => group.length > 1);
  }

  /**
   * Update intent metadata
   * @param {string} intentId - Intent ID
   * @param {Object} metadata - Metadata to merge
   * @returns {Promise<Object>} Updated intent
   */
  async updateIntentMetadata(intentId, metadata) {
    const intent = this.getIntent(intentId);

    const updatedMetadata = {
      ...(intent.metadata || {}),
      ...metadata,
    };

    const stmt = this.db.prepare(`
      UPDATE intent_items SET metadata = ? WHERE id = ?
    `);

    stmt.run(JSON.stringify(updatedMetadata), intentId);

    this.logger.info(`Updated intent ${intentId} metadata`);
    return this.getIntent(intentId);
  }

  /**
   * Update intent fields
   * @param {string} intentId - Intent ID
   * @param {Object} updates - Fields to update (description, commitment_level)
   * @returns {Promise<Object>} Updated intent
   */
  async updateIntent(intentId, updates) {
    // Verify intent exists
    const intent = this.getIntent(intentId);
    
    // Build dynamic update query
    const fields = [];
    const values = [];
    
    if (updates.description !== undefined) {
      fields.push('description = ?');
      values.push(updates.description);
    }
    
    if (updates.commitment_level !== undefined) {
      const validLevels = ['explicit', 'implied', 'casual'];
      if (!validLevels.includes(updates.commitment_level)) {
        throw new ValidationError(
          `Invalid commitment_level: ${updates.commitment_level}. Must be one of: ${validLevels.join(', ')}`
        );
      }
      fields.push('commitment_level = ?');
      values.push(updates.commitment_level);
    }
    
    if (fields.length === 0) {
      return intent; // Nothing to update
    }
    
    // Add intent ID as last parameter
    values.push(intentId);
    
    const stmt = this.db.prepare(`
      UPDATE intent_items SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `);
    
    const result = stmt.run(...values);
    if (result.changes === 0) {
      throw new ValidationError(`Intent not found: ${intentId}`);
    }
    
    this.logger.info(`Updated intent ${intentId} fields: ${Object.keys(updates).join(', ')}`);
    return this.getIntent(intentId);
  }
}
