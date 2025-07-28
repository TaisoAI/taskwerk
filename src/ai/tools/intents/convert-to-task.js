import { BaseTool, ToolPermissions } from '../base-tool.js';
import { TaskwerkAPI } from '../../../api/taskwerk-api.js';
import { IntentTaskManager } from '../../intent-task-manager.js';
import { TaskEnricher } from '../../task-enricher.js';
import { Logger } from '../../../logging/logger.js';

export class ConvertIntentToTaskTool extends BaseTool {
  constructor(config = {}) {
    super({
      ...config,
      description: 'Convert an intent into a rich, actionable task with full context',
      permissions: [ToolPermissions.MODIFY_TASKS],
    });
    this.api = new TaskwerkAPI();
    this.logger = new Logger('convert-intent-tool');
    this.enricher = new TaskEnricher();
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        intent_id: {
          type: 'string',
          description: 'ID of the intent to convert (e.g., "INT-001")',
        },
        enrich: {
          type: 'boolean',
          description: 'Whether to automatically enrich the task with inferred details',
          default: true,
        },
        context: {
          type: 'object',
          description: 'Additional context for task enrichment',
          properties: {
            current_file: { type: 'string' },
            recent_files: { type: 'array', items: { type: 'string' } },
            current_task: { type: 'string' },
            related_tasks: { type: 'array', items: { type: 'string' } },
            current_branch: { type: 'string' },
          },
        },
        overrides: {
          type: 'object',
          description: 'Manual overrides for task fields',
          properties: {
            name: { type: 'string' },
            description: { type: 'string' },
            priority: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
            assignee: { type: 'string' },
            category: { type: 'string' },
            due_date: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      required: ['intent_id'],
    };
  }

  async execute(params, context = {}) {
    // Get the intent
    const db = this.config?.db || context.db;
    if (!db) {
      throw new Error('Database connection required for intent operations');
    }

    const intentManager = new IntentTaskManager(db);
    const intent = await intentManager.getIntent(params.intent_id);

    if (!intent) {
      throw new Error(`Intent ${params.intent_id} not found`);
    }

    if (intent.status === 'resolved') {
      throw new Error(`Intent ${params.intent_id} has already been resolved`);
    }

    // Check if it's an action intent
    if (intent.type !== 'action') {
      throw new Error(
        `Intent ${params.intent_id} is a ${intent.type} intent, not an action. Only action intents can be converted to tasks.`
      );
    }

    let taskParams = {};

    // If enrichment is enabled, use TaskEnricher
    if (params.enrich !== false) {
      this.logger.info(`Enriching task from intent ${params.intent_id}`);
      taskParams = await this.enricher.enrichTask(intent, params.context || {});
    } else {
      // Basic conversion without enrichment
      taskParams = {
        name: intent.description || intent.original,
        description: intent.original,
        priority: 'medium',
      };
    }

    // Apply any manual overrides
    if (params.overrides) {
      Object.assign(taskParams, params.overrides);
    }

    // Always include the intent_id
    taskParams.intent_id = params.intent_id;

    // Use AddTaskTool to create the task
    const AddTaskTool = (await import('../taskwerk/add-task.js')).AddTaskTool;
    const addTaskTool = new AddTaskTool({ workDir: context.workDir });

    const result = await addTaskTool.execute(taskParams, context);

    // Update the intent to mark it as resolved
    await intentManager.updateIntent(params.intent_id, {
      status: 'resolved',
      metadata: {
        ...intent.metadata,
        task_id: result.id,
        converted_at: new Date().toISOString(),
      },
    });

    this.logger.info(`Converted intent ${params.intent_id} to task ${result.id}`);

    return {
      task_id: result.id,
      intent_id: params.intent_id,
      task_name: result.name,
      enriched: params.enrich !== false,
      message: `Successfully converted intent to task ${result.id}`,
    };
  }

  requiresPermission(params) {
    return `Convert intent ${params.intent_id} to a task`;
  }
}
