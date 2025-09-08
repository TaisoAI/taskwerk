import { Logger } from '../logging/logger.js';

export class TaskEnricher {
  constructor() {
    this.logger = new Logger('task-enricher');
  }

  /**
   * Enrich a task from an intent with full context
   * @param {Object} intent - The parsed intent
   * @param {Object} context - Additional context (files, current task, etc.)
   * @returns {Object} Enriched task parameters
   */
  async enrichTask(intent, context = {}) {
    const enriched = {
      // Core fields from intent
      name: this.generateTitle(intent),
      description: this.generateDescription(intent, context),

      // Inferred fields
      priority: this.inferPriority(intent, context),
      estimate: this.inferEstimate(intent),
      category: this.inferCategory(intent),

      // Rich content
      acceptance_criteria: this.generateCriteria(intent),
      technical_notes: this.extractTechnicalDetails(intent, context),

      // Metadata
      tags: this.extractTags(intent),
      assignee: this.suggestAssignee(intent, context),
    };

    // Add dependencies if identified
    const dependencies = this.identifyDependencies(intent, context);
    if (dependencies.length > 0) {
      enriched.dependencies = dependencies;
    }

    // Add context if relevant
    const taskContext = this.buildContext(intent, context);
    if (taskContext && Object.keys(taskContext).length > 0) {
      enriched.context = taskContext;
    }

    // Add due date if mentioned
    const dueDate = this.extractDueDate(intent);
    if (dueDate) {
      enriched.due_date = dueDate;
    }

    return enriched;
  }

  generateTitle(intent) {
    // Start with the subject
    let title = intent.svo?.subject || intent.description || intent.original;

    // Capitalize first letter
    title = title.charAt(0).toUpperCase() + title.slice(1);

    // Add verb context if it improves clarity
    if (intent.svo?.verb && !title.toLowerCase().includes(intent.svo.verb)) {
      const verb = this.capitalizeVerb(intent.svo.verb);
      title = `${verb} ${title}`;
    }

    // Clean up
    title = title.replace(/\s+/g, ' ').trim();

    // Limit length
    if (title.length > 100) {
      title = title.substring(0, 97) + '...';
    }

    return title;
  }

  generateDescription(intent, context) {
    const parts = [];

    // Original request
    if (intent.original) {
      parts.push(`**Original request:** "${intent.original}"`);
    }

    // Expanded description
    if (intent.description && intent.description !== intent.original) {
      parts.push(intent.description);
    }

    // Add context about why this is needed
    if (intent.type === 'action' && intent.svo?.verb) {
      const reason = this.inferReason(intent, context);
      if (reason) {
        parts.push(`\n**Why:** ${reason}`);
      }
    }

    // Add current context
    if (context.current_file) {
      parts.push(`\n**Current context:** Working in \`${context.current_file}\``);
    }

    return parts.join('\n\n');
  }

  inferPriority(intent, _context) {
    const text = (intent.original || intent.description || '').toLowerCase();

    // Critical keywords
    if (text.match(/\b(critical|urgent|asap|emergency|broken|down|crash)\b/)) {
      return 'high';
    }

    // High priority keywords
    if (text.match(/\b(bug|fix|error|issue|failing|important|blocker)\b/)) {
      return 'high';
    }

    // Low priority keywords
    if (text.match(/\b(maybe|sometime|eventually|nice to have|could|might)\b/)) {
      return 'low';
    }

    // Check commitment level
    if (intent.commitment_level === 'explicit') {
      return 'high';
    } else if (intent.commitment_level === 'casual') {
      return 'low';
    }

    // Default to medium
    return 'medium';
  }

  inferEstimate(intent) {
    const text = (intent.original || intent.description || '').toLowerCase();

    // Look for explicit time mentions
    const timeMatch = text.match(/\b(\d+)\s*(hours?|hrs?|days?|d|weeks?|w)\b/);
    if (timeMatch) {
      const amount = parseInt(timeMatch[1]);
      const unit = timeMatch[2];

      if (unit.startsWith('h')) {
        return `${amount}h`;
      }
      if (unit.startsWith('d')) {
        return `${amount}d`;
      }
      if (unit.startsWith('w')) {
        return `${amount}w`;
      }
    }

    // Infer from task type
    if (intent.svo?.verb) {
      const estimates = {
        fix: '2-4h',
        implement: '1-2d',
        refactor: '2-3d',
        create: '4-8h',
        update: '1-2h',
        review: '1h',
        document: '2-4h',
        test: '2-4h',
        debug: '2-8h',
        optimize: '4-8h',
        research: '2-4h',
      };

      const verb = intent.svo.verb.toLowerCase();
      if (estimates[verb]) {
        return estimates[verb];
      }
    }

    // Check complexity hints
    if (text.match(/\b(simple|quick|small|tiny|minor)\b/)) {
      return '1-2h';
    }
    if (text.match(/\b(complex|large|big|major|complete|entire)\b/)) {
      return '2-3d';
    }

    // Default estimate
    return '4h';
  }

  inferCategory(intent) {
    const text = (intent.original || intent.description || '').toLowerCase();

    // Bug detection
    if (text.match(/\b(bug|fix|error|issue|broken|failing|crash|wrong)\b/)) {
      return 'bug';
    }

    // Feature detection
    if (text.match(/\b(feature|add|new|implement|create|build)\b/)) {
      return 'feature';
    }

    // Refactor detection
    if (text.match(/\b(refactor|clean|improve|optimize|restructure)\b/)) {
      return 'refactor';
    }

    // Documentation
    if (text.match(/\b(document|docs|readme|guide|tutorial)\b/)) {
      return 'docs';
    }

    // Testing
    if (text.match(/\b(test|testing|coverage|spec)\b/)) {
      return 'test';
    }

    // Research
    if (text.match(/\b(research|investigate|explore|analyze|study)\b/)) {
      return 'research';
    }

    // Default based on intent type
    if (intent.type === 'question') {
      return 'research';
    }

    return 'task';
  }

  generateCriteria(intent) {
    const criteria = [];
    const text = (intent.original || intent.description || '').toLowerCase();

    // Extract explicit criteria
    const mustMatch = text.match(/must\s+([^,.]+)/g);
    if (mustMatch) {
      mustMatch.forEach(match => {
        criteria.push(match.replace('must ', '').trim());
      });
    }

    // Generate criteria based on verb
    if (intent.svo?.verb) {
      const verb = intent.svo.verb.toLowerCase();
      const subject = intent.svo.subject;

      switch (verb) {
        case 'fix':
          criteria.push(`${subject} no longer occurs`);
          criteria.push('Related tests pass');
          criteria.push('No regression in other features');
          break;

        case 'implement':
        case 'create':
          criteria.push(`${subject} is fully functional`);
          criteria.push('Unit tests are written and passing');
          criteria.push('Code follows project conventions');
          break;

        case 'refactor':
          criteria.push('All existing tests still pass');
          criteria.push('Code is cleaner and more maintainable');
          criteria.push('No change in external behavior');
          break;

        case 'document':
          criteria.push('Documentation is clear and complete');
          criteria.push('Examples are provided where relevant');
          criteria.push('Documentation is accessible to target audience');
          break;

        case 'optimize':
          criteria.push('Performance improvement is measurable');
          criteria.push('No functionality is broken');
          criteria.push('Optimization is documented');
          break;
      }
    }

    // Add test-related criteria if mentioned
    if (text.includes('test')) {
      criteria.push('Tests are comprehensive and passing');
    }

    // Add documentation criteria if mentioned
    if (text.includes('document')) {
      criteria.push('Changes are documented');
    }

    return [...new Set(criteria)]; // Remove duplicates
  }

  extractTechnicalDetails(intent, context) {
    const details = [];
    const text = intent.original || intent.description || '';

    // Extract file mentions
    const fileMatches = text.match(
      /\b[\w/\-.]+\.(js|ts|jsx|tsx|py|go|java|rb|php|css|html|json|yaml|yml|md)\b/g
    );
    if (fileMatches) {
      details.push(`Files mentioned: ${fileMatches.join(', ')}`);
    }

    // Extract function/class mentions
    const codeMatches = text.match(/\b(function|class|method|component|module|package)\s+(\w+)/g);
    if (codeMatches) {
      details.push(`Code elements: ${codeMatches.join(', ')}`);
    }

    // Extract technology mentions
    const techMatches = text.match(
      /\b(react|vue|angular|node|python|django|rails|spring|express|mongodb|postgres|mysql|redis|docker|kubernetes|aws|gcp|azure)\b/gi
    );
    if (techMatches) {
      details.push(`Technologies: ${[...new Set(techMatches)].join(', ')}`);
    }

    // Add current context
    if (
      context.current_branch &&
      context.current_branch !== 'main' &&
      context.current_branch !== 'master'
    ) {
      details.push(`Current branch: ${context.current_branch}`);
    }

    return details.join('\n');
  }

  extractTags(intent) {
    const tags = new Set();
    const text = (intent.original || intent.description || '').toLowerCase();

    // Category-based tags
    const category = this.inferCategory(intent);
    if (category && category !== 'task') {
      tags.add(category);
    }

    // Technology tags
    const techTags = {
      frontend: /\b(react|vue|angular|css|html|ui|ux|component|style)\b/,
      backend: /\b(api|server|database|endpoint|service|rest|graphql)\b/,
      database: /\b(sql|query|table|migration|schema|index)\b/,
      testing: /\b(test|spec|coverage|unit|integration|e2e)\b/,
      devops: /\b(deploy|ci|cd|docker|kubernetes|pipeline)\b/,
      security: /\b(security|auth|authentication|authorization|encrypt|token|jwt)\b/,
      performance: /\b(performance|optimize|speed|slow|cache|memory)\b/,
    };

    for (const [tag, pattern] of Object.entries(techTags)) {
      if (pattern.test(text)) {
        tags.add(tag);
      }
    }

    // Language-specific tags
    const langTags = {
      javascript: /\b(javascript|js|node|npm)\b/,
      typescript: /\b(typescript|ts|type|interface)\b/,
      python: /\b(python|py|pip|django|flask)\b/,
      java: /\b(java|spring|maven|gradle)\b/,
      go: /\b(golang|go)\b/,
    };

    for (const [tag, pattern] of Object.entries(langTags)) {
      if (pattern.test(text)) {
        tags.add(tag);
      }
    }

    // Priority tag
    const priority = this.inferPriority(intent);
    if (priority === 'high') {
      tags.add('urgent');
    }

    return Array.from(tags);
  }

  suggestAssignee(intent, context) {
    // If context has current user, default to them
    if (context.current_user) {
      return context.current_user;
    }

    const text = (intent.original || intent.description || '').toLowerCase();

    // Look for explicit mentions
    const mentionMatch = text.match(/@(\w+)/);
    if (mentionMatch) {
      return mentionMatch[1];
    }

    // Look for team mentions
    if (text.match(/\b(frontend|ui|ux)\b/)) {
      return '@frontend-team';
    }
    if (text.match(/\b(backend|api|server)\b/)) {
      return '@backend-team';
    }
    if (text.match(/\b(devops|deploy|infrastructure)\b/)) {
      return '@devops-team';
    }

    return null;
  }

  identifyDependencies(intent, context) {
    const dependencies = [];
    const text = (intent.original || intent.description || '').toLowerCase();

    // Look for explicit dependencies
    const afterMatch = text.match(/after\s+([^,.]+)/g);
    if (afterMatch) {
      afterMatch.forEach(match => {
        dependencies.push(match.replace('after ', '').trim());
      });
    }

    // Look for "first" pattern
    const firstMatch = text.match(/first\s+([^,.]+)/g);
    if (firstMatch) {
      firstMatch.forEach(match => {
        dependencies.push(match.replace('first ', '').trim());
      });
    }

    // Look for task IDs
    const taskIdMatch = text.match(/TASK-\d+/g);
    if (taskIdMatch) {
      dependencies.push(...taskIdMatch);
    }

    // Add parent task if this is a subtask
    if (context.parent_task_id) {
      dependencies.push(context.parent_task_id);
    }

    return [...new Set(dependencies)];
  }

  buildContext(intent, context) {
    const taskContext = {};

    // Add related files from context
    if (context.recent_files && context.recent_files.length > 0) {
      taskContext.files = context.recent_files.slice(0, 5); // Limit to 5 most recent
    }

    // Extract URLs from intent
    const urlMatch = (intent.original || '').match(/https?:\/\/[^\s]+/g);
    if (urlMatch) {
      taskContext.urls = urlMatch;
    }

    // Add related tasks
    if (context.related_tasks && context.related_tasks.length > 0) {
      taskContext.related_tasks = context.related_tasks;
    }

    return taskContext;
  }

  extractDueDate(intent) {
    const text = (intent.original || intent.description || '').toLowerCase();

    // Look for explicit date patterns
    const patterns = [
      /by\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/,
      /by\s+(tomorrow|today|next\s+week)/,
      /by\s+(\d{1,2}\/\d{1,2})/,
      /deadline\s+(\w+\s+\d{1,2})/,
      /due\s+(\w+\s+\d{1,2})/,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        return match[1];
      }
    }

    // Check for urgency implying today
    if (text.match(/\b(urgent|asap|immediately|now)\b/)) {
      return 'today';
    }

    return null;
  }

  capitalizeVerb(verb) {
    const capitalizations = {
      fix: 'Fix',
      implement: 'Implement',
      create: 'Create',
      update: 'Update',
      refactor: 'Refactor',
      document: 'Document',
      test: 'Test',
      review: 'Review',
      optimize: 'Optimize',
      debug: 'Debug',
      research: 'Research',
      analyze: 'Analyze',
    };

    return capitalizations[verb.toLowerCase()] || verb.charAt(0).toUpperCase() + verb.slice(1);
  }

  inferReason(intent, _context) {
    const verb = intent.svo?.verb?.toLowerCase();

    const reasons = {
      fix: 'This issue is impacting functionality',
      implement: 'This feature will improve user experience',
      refactor: 'This will improve code maintainability',
      optimize: 'This will improve performance',
      document: 'This will help other developers understand the system',
      test: 'This will improve code reliability',
    };

    return reasons[verb] || null;
  }
}
