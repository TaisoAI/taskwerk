import { TaskwerkDatabase } from '../db/database.js';
import { ContextManager } from './context-manager.js';

let contextManagerInstance = null;

/**
 * Get a singleton instance of ContextManager
 * @returns {Promise<ContextManager>} The ContextManager instance
 */
export async function getContextManager() {
  if (!contextManagerInstance) {
    try {
      // Try project database first
      const db = new TaskwerkDatabase();
      await db.connect();
      contextManagerInstance = new ContextManager(db.getDB());
    } catch (error) {
      // Fall back to global database
      const globalDb = new TaskwerkDatabase({ isGlobal: true });
      await globalDb.connect();
      contextManagerInstance = new ContextManager(globalDb.getDB());
    }
  }
  return contextManagerInstance;
}
