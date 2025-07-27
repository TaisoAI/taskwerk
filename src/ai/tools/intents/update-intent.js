import { BaseTool } from '../base-tool.js';
import { IntentTaskManager } from '../../intent-task-manager.js';

/**
 * Tool for updating intents in the taskwerk system
 */
export class UpdateIntentTool extends BaseTool {
  constructor(config = {}) {
    super({
      ...config,
      description: 'Update an existing intent status or metadata',
      permissions: ['modify_tasks'],
    });

    // Override the name to use underscore format
    this.name = 'update_intent';
    this.db = config.db;
    this.intentManager = new IntentTaskManager(this.db);
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        intent_id: {
          type: 'string',
          description: 'The ID of the intent to update',
        },
        status: {
          type: 'string',
          enum: ['new', 'acknowledged', 'resolved', 'stale'],
          description: 'New status for the intent',
        },
        metadata: {
          type: 'object',
          description: 'Updated metadata for the intent',
        },
        description: {
          type: 'string',
          description: 'Updated description for the intent',
        },
        commitment_level: {
          type: 'string',
          enum: ['explicit', 'implied', 'casual'],
          description: 'Updated commitment level',
        },
      },
      required: ['intent_id'],
    };
  }

  async execute(params) {
    try {
      const { intent_id, ...updates } = params;

      // Update status if provided
      if (updates.status) {
        await this.intentManager.updateIntentStatus(intent_id, updates.status);
      }

      // Update metadata if provided
      if (updates.metadata) {
        await this.intentManager.updateIntentMetadata(intent_id, updates.metadata);
      }

      // Update other fields if provided
      if (updates.description || updates.commitment_level) {
        const updateData = {};
        if (updates.description) {
          updateData.description = updates.description;
        }
        if (updates.commitment_level) {
          updateData.commitment_level = updates.commitment_level;
        }

        // Use a generic update method if available, otherwise update via metadata
        if (this.intentManager.updateIntent) {
          await this.intentManager.updateIntent(intent_id, updateData);
        } else {
          // Fallback: merge into metadata
          const currentIntent = await this.intentManager.getIntents({ id: intent_id });
          if (currentIntent.length > 0) {
            const mergedData = {
              ...currentIntent[0].metadata,
              ...updateData,
            };
            await this.intentManager.updateIntentMetadata(intent_id, mergedData);
          }
        }
      }

      // Get updated intent
      const updatedIntents = await this.intentManager.getIntents({ id: intent_id });
      const updatedIntent = updatedIntents[0];

      return {
        success: true,
        result: {
          id: updatedIntent.id,
          context_id: updatedIntent.context_id,
          description: updatedIntent.description,
          type: updatedIntent.type,
          commitment_level: updatedIntent.commitment_level,
          status: updatedIntent.status,
          metadata: updatedIntent.metadata,
          updated_at: updatedIntent.updated_at,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error.message,
      };
    }
  }
}
