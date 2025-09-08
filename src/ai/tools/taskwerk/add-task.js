import { BaseTool, ToolPermissions } from '../base-tool.js';
import { TaskwerkAPI } from '../../../api/taskwerk-api.js';

export class AddTaskTool extends BaseTool {
  constructor(config = {}) {
    super({
      ...config,
      description:
        'Create a comprehensive task with rich details, estimates, and acceptance criteria',
      permissions: [ToolPermissions.MODIFY_TASKS],
    });
    this.api = new TaskwerkAPI();
  }

  getParameters() {
    return {
      type: 'object',
      properties: {
        // Core fields
        name: {
          type: 'string',
          description: 'Clear, actionable task title',
        },
        description: {
          type: 'string',
          description: 'Detailed description explaining the context, problem, and desired outcome',
        },

        // Priority and effort
        priority: {
          type: 'string',
          enum: ['critical', 'high', 'medium', 'low'],
          description: 'Task priority based on impact and urgency',
          default: 'medium',
        },
        estimate: {
          type: 'string',
          description: 'Time estimate (e.g., "2h", "1-2d", "1w")',
        },

        // Organization
        category: {
          type: 'string',
          description: 'Task category (e.g., "bug", "feature", "refactor", "docs")',
        },
        assignee: {
          type: 'string',
          description: 'Person or team assigned to the task',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Relevant tags for categorization and search',
        },

        // Rich content
        acceptance_criteria: {
          type: 'array',
          items: { type: 'string' },
          description: 'Clear criteria that must be met for task completion',
        },
        technical_notes: {
          type: 'string',
          description: 'Technical details, implementation hints, or constraints',
        },

        // Relationships
        parent_id: {
          type: 'string',
          description: 'Parent task ID for subtasks',
        },
        dependencies: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task IDs or descriptions of tasks this depends on',
        },

        // Context
        context: {
          type: 'object',
          description: 'Additional context like related files, PRs, or discussions',
          properties: {
            files: { type: 'array', items: { type: 'string' } },
            urls: { type: 'array', items: { type: 'string' } },
            related_tasks: { type: 'array', items: { type: 'string' } },
          },
        },

        // Metadata
        due_date: {
          type: 'string',
          description: 'Due date in ISO format or relative (e.g., "2024-03-15", "next friday")',
        },
        notes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional notes or comments',
        },

        // Intent tracking
        intent_id: {
          type: 'string',
          description: 'ID of the intent this task was created from (e.g., "INT-001")',
        },
      },
      required: ['name'],
    };
  }

  async execute(params, context = {}) {
    // Determine source based on execution mode
    const source = context.mode === 'agent' ? 'agent' : 'ask';

    // Map priority if needed (critical -> high for database compatibility)
    const dbPriority = params.priority === 'critical' ? 'high' : params.priority || 'medium';

    // Create the base task with core fields
    const taskData = {
      name: params.name,
      description: params.description,
      priority: dbPriority,
      assignee: params.assignee,
      category: params.category,
      parent_id: params.parent_id,
      source: source,
    };

    // Add estimate if provided
    if (params.estimate) {
      taskData.estimated = params.estimate;
    }

    // Parse and add due date if provided
    if (params.due_date) {
      taskData.due_date = this.parseDueDate(params.due_date);
    }

    // Create rich content for the task
    const content = this.buildRichContent(params);
    if (content) {
      taskData.content = content;
    }

    // Store additional context and intent tracking in metadata
    const metadata = {};
    if (params.technical_notes) {
      metadata.technical_notes = params.technical_notes;
    }
    if (params.context) {
      metadata.context = params.context;
    }
    if (params.intent_id) {
      metadata.intent_id = params.intent_id;
    }

    if (Object.keys(metadata).length > 0) {
      taskData.metadata = JSON.stringify(metadata);
    }

    const task = await this.api.createTask(taskData);

    // Add tags if provided
    if (params.tags && params.tags.length > 0) {
      await this.api.addTaskTags(task.id, params.tags);
    }

    // Add acceptance criteria as special notes
    if (params.acceptance_criteria && params.acceptance_criteria.length > 0) {
      for (const criterion of params.acceptance_criteria) {
        await this.api.addTaskNote(task.id, `✓ ${criterion}`, 'acceptance_criteria');
      }
    }

    // Add regular notes
    if (params.notes && params.notes.length > 0) {
      for (const note of params.notes) {
        await this.api.addTaskNote(task.id, note);
      }
    }

    // Handle dependencies
    if (params.dependencies && params.dependencies.length > 0) {
      await this.handleDependencies(task.id, params.dependencies);
    }

    return {
      id: task.id,
      name: task.name,
      description: task.description,
      status: task.status,
      priority: task.priority,
      estimate: task.estimated,
      created: true,
      rich_content: !!content,
      criteria_count: params.acceptance_criteria?.length || 0,
    };
  }

  buildRichContent(params) {
    const sections = [];

    // Description section
    if (params.description) {
      sections.push(`## Description\n\n${params.description}`);
    }

    // Acceptance Criteria section
    if (params.acceptance_criteria && params.acceptance_criteria.length > 0) {
      sections.push('## Acceptance Criteria\n');
      params.acceptance_criteria.forEach(criterion => {
        sections.push(`- [ ] ${criterion}`);
      });
    }

    // Technical Notes section
    if (params.technical_notes) {
      sections.push(`## Technical Notes\n\n${params.technical_notes}`);
    }

    // Context section
    if (params.context) {
      const contextSections = [];

      if (params.context.files && params.context.files.length > 0) {
        contextSections.push(
          '### Related Files\n' + params.context.files.map(f => `- \`${f}\``).join('\n')
        );
      }

      if (params.context.urls && params.context.urls.length > 0) {
        contextSections.push(
          '### References\n' + params.context.urls.map(u => `- ${u}`).join('\n')
        );
      }

      if (params.context.related_tasks && params.context.related_tasks.length > 0) {
        contextSections.push(
          '### Related Tasks\n' + params.context.related_tasks.map(t => `- ${t}`).join('\n')
        );
      }

      if (contextSections.length > 0) {
        sections.push('## Context\n\n' + contextSections.join('\n\n'));
      }
    }

    return sections.length > 0 ? sections.join('\n\n') : null;
  }

  parseDueDate(dateStr) {
    // Handle relative dates
    const relatives = {
      'today': 0,
      'tomorrow': 1,
      'next week': 7,
      'next friday': this.daysUntilFriday(),
      'next monday': this.daysUntilMonday(),
    };

    const lowerDate = dateStr.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(relatives, lowerDate)) {
      const date = new Date();
      date.setDate(date.getDate() + relatives[lowerDate]);
      return date.toISOString();
    }

    // Try to parse as ISO date
    try {
      const date = new Date(dateStr);
      if (!isNaN(date.getTime())) {
        return date.toISOString();
      }
    } catch (e) {
      // Invalid date, return as-is and let the API handle it
    }

    return dateStr;
  }

  daysUntilFriday() {
    const today = new Date().getDay();
    const friday = 5;
    const daysUntil = (friday - today + 7) % 7;
    return daysUntil === 0 ? 7 : daysUntil;
  }

  daysUntilMonday() {
    const today = new Date().getDay();
    const monday = 1;
    const daysUntil = (monday - today + 7) % 7;
    return daysUntil === 0 ? 7 : daysUntil;
  }

  async handleDependencies(taskId, dependencies) {
    // For now, add dependencies as notes
    // In future, we'll create actual dependency links when task IDs are provided
    for (const dep of dependencies) {
      if (dep.startsWith('TASK-')) {
        // This looks like a task ID, try to create a dependency
        try {
          await this.api.addTaskDependency(taskId, dep);
        } catch (e) {
          // If it fails, add as a note instead
          await this.api.addTaskNote(taskId, `Depends on: ${dep}`, 'dependency');
        }
      } else {
        // This is a description, add as a note
        await this.api.addTaskNote(taskId, `Depends on: ${dep}`, 'dependency');
      }
    }
  }

  requiresPermission(params) {
    return `Create comprehensive task: "${params.name}"`;
  }
}
