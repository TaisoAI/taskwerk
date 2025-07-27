import { BaseTool } from '../base-tool.js';
import { IntentTaskManager } from '../../intent-task-manager.js';

/**
 * Tool for listing intents in the taskwerk system
 */
export class ListIntentsTool extends BaseTool {
  constructor(config = {}) {
    super({
      ...config,
      description: 'List intents for a given context with optional filtering',
      permissions: ['read_files'],
    });

    // Override the name to use underscore format
    this.name = 'list_intents';
    this.db = config.db;
    this.intentManager = new IntentTaskManager(this.db);
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        context_id: {
          type: 'string',
          description: 'The context ID to list intents for',
        },
        status: {
          type: 'string',
          enum: ['new', 'acknowledged', 'resolved', 'stale'],
          description: 'Filter by intent status',
        },
        type: {
          type: 'string',
          enum: ['action', 'question', 'reference'],
          description: 'Filter by intent type',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of intents to return',
          default: 20,
        },
        include_archived: {
          type: 'boolean',
          description: 'Include archived intents in results',
          default: false,
        },
      },
      required: ['context_id'],
    };
  }

  async execute(params) {
    try {
      // Validate required parameters
      if (!params.context_id) {
        throw new Error('context_id is required');
      }
      
      // Build filter options
      const filters = {
        context_id: params.context_id,
      };

      if (params.status) {
        filters.status = params.status;
      }

      if (params.type) {
        filters.type = params.type;
      }

      // Get intents
      const intents = await this.intentManager.getIntents(filters);

      // Apply limit
      const limitedIntents = params.limit ? intents.slice(0, params.limit) : intents;

      // Filter out stale unless requested
      const finalIntents = params.include_archived
        ? limitedIntents
        : limitedIntents.filter(i => i.status !== 'stale');

      return {
        success: true,
        result: {
          count: finalIntents.length,
          intents: finalIntents.map(intent => ({
            id: intent.id,
            context_id: intent.context_id,
            description: intent.description,
            type: intent.type,
            commitment_level: intent.commitment_level,
            status: intent.status,
            parent_intent_id: intent.parent_intent_id,
            metadata: intent.metadata,
            created_at: intent.created_at,
            updated_at: intent.updated_at,
          })),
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
