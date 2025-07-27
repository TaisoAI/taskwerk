import { BaseTool } from '../base-tool.js';
import { IntentTaskManager } from '../../intent-task-manager.js';

/**
 * Tool for creating intents in the taskwerk system
 */
export class CreateIntentTool extends BaseTool {
  constructor(config = {}) {
    super({
      name: 'create_intent',
      description: 'Create a new intent to track user goals and requests',
      inputSchema: {
        type: 'object',
        properties: {
          context_id: {
            type: 'string',
            description: 'The context ID this intent belongs to',
          },
          description: {
            type: 'string',
            description: 'Description of the intent',
          },
          type: {
            type: 'string',
            enum: ['action', 'question', 'reference'],
            description: 'Type of intent',
          },
          commitment_level: {
            type: 'string',
            enum: ['casual', 'moderate', 'strong'],
            description: 'How committed the user seems to this intent',
            default: 'moderate',
          },
          metadata: {
            type: 'object',
            description: 'Additional metadata for the intent',
            properties: {
              confidence: {
                type: 'number',
                minimum: 0,
                maximum: 1,
                description: 'Confidence level in intent extraction',
              },
              action: {
                type: 'string',
                description: 'The action to be performed',
              },
              target: {
                type: 'string',
                description: 'The target of the action',
              },
              entities: {
                type: 'object',
                description: 'Extracted entities from the intent',
              },
            },
          },
        },
        required: ['context_id', 'description', 'type'],
      },
      permissions: ['modify_tasks'],
    });

    this.db = config.db;
    this.intentManager = new IntentTaskManager(this.db);
  }

  async execute(params) {
    try {
      const intentData = {
        context_id: params.context_id,
        description: params.description,
        type: params.type,
        commitment_level: params.commitment_level || 'moderate',
        metadata: params.metadata || {},
      };

      const intent = await this.intentManager.createIntent(intentData);

      return {
        success: true,
        result: {
          id: intent.id,
          context_id: intent.context_id,
          description: intent.description,
          type: intent.type,
          commitment_level: intent.commitment_level,
          status: intent.status,
          created_at: intent.created_at,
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
