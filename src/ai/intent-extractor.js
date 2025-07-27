import { Logger } from '../logging/logger.js';

/**
 * Extracts intent from user input to help AI understand what the user wants
 */
export class IntentExtractor {
  constructor(commandRegistry) {
    this.logger = new Logger('intent-extractor');
    this.commandRegistry = commandRegistry;

    // Action patterns
    this.actionPatterns = [
      // Create actions
      { pattern: /\b(create|add|new|make)\b/i, action: 'create' },
      { pattern: /\b(start|begin|initiate)\b/i, action: 'create' },

      // Read actions
      { pattern: /\b(show|list|find|search|get|display|view)\b/i, action: 'read' },
      { pattern: /\b(what|which|where|how many)\b/i, action: 'read' },

      // Update actions
      { pattern: /\b(update|change|modify|edit|set|mark|move)\b/i, action: 'update' },
      { pattern: /\b(assign|reassign|complete|finish|done)\b/i, action: 'update' },

      // Delete actions
      { pattern: /\b(delete|remove|destroy|clear|archive)\b/i, action: 'delete' },

      // Analyze actions
      { pattern: /\b(analyze|report|summarize|count|statistics)\b/i, action: 'analyze' },
      { pattern: /\b(how much|how long|progress)\b/i, action: 'analyze' },
    ];

    // Target patterns
    this.targetPatterns = [
      { pattern: /\b(task|tasks|todo|todos|item|items)\b/i, target: 'task' },
      { pattern: /\b(bug|bugs|issue|issues|problem|problems)\b/i, target: 'task', modifier: 'bug' },
      {
        pattern: /\b(feature|features|enhancement|enhancements)\b/i,
        target: 'task',
        modifier: 'feature',
      },
      {
        pattern: /\b(context|contexts|conversation|conversations|chat|chats)\b/i,
        target: 'context',
      },
      { pattern: /\b(config|configuration|settings|preferences)\b/i, target: 'config' },
      { pattern: /\b(project|projects)\b/i, target: 'project' },
      { pattern: /\b(tag|tags|label|labels)\b/i, target: 'tag' },
      { pattern: /\b(comment|comments|note|notes)\b/i, target: 'comment' },
    ];

    // Filter patterns
    this.filterPatterns = [
      // Status filters
      { pattern: /\b(todo|pending|not started)\b/i, filter: { status: 'todo' } },
      { pattern: /\b(in[- ]progress|working on|active)\b/i, filter: { status: 'in_progress' } },
      { pattern: /\b(done|completed|finished|closed)\b/i, filter: { status: 'done' } },
      { pattern: /\b(archived)\b/i, filter: { status: 'archived' } },

      // Priority filters
      {
        pattern: /\b(high[- ]priority|urgent|critical|important)\b/i,
        filter: { priority: 'high' },
      },
      { pattern: /\b(medium[- ]priority|normal)\b/i, filter: { priority: 'medium' } },
      { pattern: /\b(low[- ]priority|minor)\b/i, filter: { priority: 'low' } },

      // Assignment filters
      { pattern: /\b(my|mine|assigned to me|I'm working on)\b/i, filter: { assignee: '@me' } },
      { pattern: /\b(unassigned|no one|nobody)\b/i, filter: { assignee: 'unassigned' } },
      { pattern: /assigned to (\w+)/i, filter: { assignee: '$1' }, capture: true },

      // Time filters
      { pattern: /\b(today|todays)\b/i, filter: { time: 'today' } },
      { pattern: /\b(yesterday|yesterdays)\b/i, filter: { time: 'yesterday' } },
      { pattern: /\b(this week|current week)\b/i, filter: { time: 'this_week' } },
      { pattern: /\b(last week|previous week)\b/i, filter: { time: 'last_week' } },
      { pattern: /\b(overdue|late|past due)\b/i, filter: { time: 'overdue' } },
    ];

    // Modifier patterns
    this.modifierPatterns = [
      { pattern: /\b(all|every|each)\b/i, modifier: 'all' },
      { pattern: /\b(bulk|multiple|batch)\b/i, modifier: 'bulk' },
      { pattern: /\b(recursive|recursively|nested)\b/i, modifier: 'recursive' },
      { pattern: /\b(interactive|interactively)\b/i, modifier: 'interactive' },
      { pattern: /\b(force|forced|skip confirmation)\b/i, modifier: 'force' },
    ];
  }

  /**
   * Extract intent from user input
   */
  async extractIntent(input) {
    const intent = {
      original: input,
      action: null,
      target: null,
      filters: {},
      modifiers: [],
      entities: {},
      confidence: 0,
      command: null,
      subcommand: null,
      parameters: {},
      suggestedCommands: [],
    };

    // Extract action
    for (const { pattern, action } of this.actionPatterns) {
      if (pattern.test(input)) {
        intent.action = action;
        intent.confidence += 0.3;
        break;
      }
    }

    // Extract target
    for (const { pattern, target, modifier } of this.targetPatterns) {
      if (pattern.test(input)) {
        intent.target = target;
        if (modifier) {
          intent.filters.type = modifier;
        }
        intent.confidence += 0.3;
        break;
      }
    }

    // Extract filters
    for (const { pattern, filter, capture } of this.filterPatterns) {
      const match = input.match(pattern);
      if (match) {
        if (capture && match[1]) {
          // Handle captured groups
          const key = Object.keys(filter)[0];
          intent.filters[key] = match[1];
        } else {
          Object.assign(intent.filters, filter);
        }
        intent.confidence += 0.1;
      }
    }

    // Extract modifiers
    for (const { pattern, modifier } of this.modifierPatterns) {
      if (pattern.test(input)) {
        intent.modifiers.push(modifier);
        intent.confidence += 0.05;
      }
    }

    // Extract specific entities
    this.extractEntities(input, intent);

    // Infer missing parts
    this.inferIntent(intent);

    // Cap confidence at 1.0
    intent.confidence = Math.min(intent.confidence, 1.0);

    // Map intent to commands if registry is available
    if (this.commandRegistry) {
      this.mapIntentToCommands(intent);
    }

    this.logger.debug('Extracted intent', {
      input: input.substring(0, 50) + '...',
      intent,
    });

    return intent;
  }

  /**
   * Extract specific entities like IDs, dates, etc.
   */
  extractEntities(input, intent) {
    // Extract task IDs
    const taskIdPattern = /\b(TASK-\d+)\b/g;
    const taskIds = input.match(taskIdPattern);
    if (taskIds) {
      intent.entities.taskIds = taskIds;
      intent.confidence += 0.1;
    }

    // Extract quoted strings (titles, descriptions)
    const quotedPattern = /["']([^"']+)["']/g;
    const quoted = [];
    let match;
    while ((match = quotedPattern.exec(input)) !== null) {
      quoted.push(match[1]);
    }
    if (quoted.length > 0) {
      intent.entities.quoted = quoted;
      intent.confidence += 0.1;
    }

    // Extract tags (words starting with # or after --tags)
    const tagPattern = /#(\w+)|--tags?\s+([^\s]+)/g;
    const tags = [];
    while ((match = tagPattern.exec(input)) !== null) {
      const tag = match[1] || match[2];
      if (tag) {
        tags.push(...tag.split(','));
      }
    }
    if (tags.length > 0) {
      intent.entities.tags = tags;
      intent.filters.tags = tags;
    }

    // Extract numbers
    const numberPattern = /\b(\d+)\b/g;
    const numbers = input.match(numberPattern);
    if (numbers) {
      intent.entities.numbers = numbers.map(n => parseInt(n));
    }
  }

  /**
   * Infer missing intent parts based on what we found
   */
  inferIntent(intent) {
    // If we have a target but no action, infer action
    if (intent.target && !intent.action) {
      if (intent.filters.status || intent.filters.priority || intent.filters.assignee) {
        intent.action = 'read';
        intent.confidence += 0.2;
      } else if (intent.entities.quoted && intent.entities.quoted.length > 0) {
        intent.action = 'create';
        intent.confidence += 0.2;
      }
    }

    // If we have task IDs, likely a specific operation
    if (intent.entities.taskIds && intent.entities.taskIds.length > 0) {
      if (!intent.action) {
        intent.action = 'read';
      }
      if (!intent.target) {
        intent.target = 'task';
        intent.confidence += 0.1;
      }
    }

    // Default target to task if we have an action but no target
    if (intent.action && !intent.target) {
      intent.target = 'task';
      intent.confidence += 0.1;
    }
  }

  /**
   * Generate example queries for testing
   */
  getExampleQueries() {
    return [
      'Show me all my high priority tasks',
      "Create a new task 'Fix login bug' with high priority",
      'List tasks assigned to john',
      'Update TASK-001 to done',
      'Find all bugs in progress',
      'Archive completed tasks from last week',
      "Add a comment to TASK-005 'Started working on this'",
      'Delete all archived tasks',
      'How many tasks are overdue?',
      "Show me today's completed tasks",
    ];
  }

  /**
   * Map intent to specific commands using the registry
   */
  mapIntentToCommands(intent) {
    if (!this.commandRegistry) {
      return;
    }

    // Find matching commands
    const matches = this.commandRegistry.findCommandsForIntent(intent);

    if (matches.length > 0) {
      const bestMatch = matches[0];
      intent.command = bestMatch.command;

      // Find best subcommand if available
      if (bestMatch.subcommands && bestMatch.subcommands.length > 0) {
        intent.subcommand = bestMatch.subcommands[0].name;
      }

      // Map extracted entities to command parameters
      this.mapEntitiesToParameters(intent, bestMatch);

      // Add suggested commands
      intent.suggestedCommands = matches.slice(0, 3).map(m => ({
        command: m.command,
        confidence: m.score / 50, // Normalize score to 0-1
      }));
    }
  }

  /**
   * Map extracted entities to command parameters
   */
  mapEntitiesToParameters(intent) {
    // const metadata = commandMatch.metadata;

    // Map common patterns
    if (intent.entities.quoted && intent.entities.quoted.length > 0) {
      // First quoted string is often the title/name
      intent.parameters.title = intent.entities.quoted[0];
      intent.parameters.name = intent.entities.quoted[0];
    }

    // Map filters to parameters
    if (intent.filters.priority) {
      intent.parameters.priority = intent.filters.priority;
    }
    if (intent.filters.status) {
      intent.parameters.status = intent.filters.status;
    }
    if (intent.filters.assignee) {
      intent.parameters.assignee = intent.filters.assignee;
    }
    if (intent.filters.tags) {
      intent.parameters.tags = intent.filters.tags;
    }

    // Map task IDs
    if (intent.entities.taskIds && intent.entities.taskIds.length > 0) {
      intent.parameters.id = intent.entities.taskIds[0];
      intent.parameters.tasks = intent.entities.taskIds;
    }

    // Extract format from keywords
    if (/\b(json|JSON)\b/.test(intent.original)) {
      intent.parameters.format = 'json';
    } else if (/\b(csv|CSV)\b/.test(intent.original)) {
      intent.parameters.format = 'csv';
    } else if (/\b(markdown|md)\b/.test(intent.original)) {
      intent.parameters.format = 'markdown';
    }

    // Extract file names
    const filePattern = /\b([\w-]+\.(json|csv|md|txt))\b/i;
    const fileMatch = intent.original.match(filePattern);
    if (fileMatch) {
      intent.parameters.file = fileMatch[1];
      intent.parameters.output = fileMatch[1];
    }

    // Extract prefix patterns
    const prefixPattern = /\bprefix\s+([\w-]+)\b/i;
    const prefixMatch = intent.original.match(prefixPattern);
    if (prefixMatch) {
      intent.parameters.prefix = prefixMatch[1];
    }
  }

  /**
   * Convert intent to natural language description
   */
  describeIntent(intent) {
    const parts = [];

    if (intent.action) {
      parts.push(`${intent.action} operation`);
    }

    if (intent.target) {
      parts.push(`on ${intent.target}(s)`);
    }

    const filters = [];
    for (const [key, value] of Object.entries(intent.filters)) {
      filters.push(`${key}: ${value}`);
    }
    if (filters.length > 0) {
      parts.push(`with filters: ${filters.join(', ')}`);
    }

    if (intent.modifiers.length > 0) {
      parts.push(`(${intent.modifiers.join(', ')})`);
    }

    return parts.join(' ') || 'No clear intent detected';
  }
}
