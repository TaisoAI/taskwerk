import { TaskwerkDatabase } from '../db/database.js';
import { TaskwerkAPI } from './taskwerk-api.js';

let apiInstance = null;

/**
 * Get a singleton instance of TaskwerkAPI
 * @returns {Promise<TaskwerkAPI>} The TaskwerkAPI instance
 */
export async function getTaskwerkAPI() {
  if (!apiInstance) {
    const db = new TaskwerkDatabase();
    await db.connect();
    apiInstance = new TaskwerkAPI(db.getDB());
  }
  return apiInstance;
}
