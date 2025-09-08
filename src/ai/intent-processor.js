import { Logger } from '../logging/logger.js';
import { IntentTaskExtractor } from './intent-task-extractor.js';
import { IntentTaskManager } from './intent-task-manager.js';
import { LLMManager } from './llm-manager.js';
import { ValidationError } from '../errors/base-error.js';
import chalk from 'chalk';
import inquirer from 'inquirer';

/**
 * IntentProcessor - Orchestrates the entire intent loop workflow
 *
 * This class coordinates the flow from user input to action execution:
 * 1. Extract intents from user input
 * 2. Save intents to database
 * 3. Process each intent (clarify, execute, etc.)
 * 4. Provide feedback and suggestions
 */
export class IntentProcessor {
  constructor(options = {}) {
    this.logger = new Logger('intent-processor');
    this.db = options.db;
    this.commandRegistry = options.commandRegistry;
    this.intentExtractor =
      options.intentExtractor || new IntentTaskExtractor(options.commandRegistry);
    this.intentManager = options.intentManager || new IntentTaskManager(this.db);
    this.llmManager = options.llmManager || new LLMManager();
    this.interactive = options.interactive !== false;
    this.verbose = options.verbose || false;

    // Configuration
    this.config = {
      maxClarificationRounds: 3,
      minConfidenceForExecution: 0.7,
      suggestFormalizationThreshold: 3, // Suggest task creation after 3 intents
      ...options.config,
    };
  }

  /**
   * Main entry point - process user input through the intent pipeline
   * @param {string} input - User input text
   * @param {Object} context - Context object containing session info
   * @returns {Promise<Object>} Processing results
   */
  async processUserInput(input, context = {}) {
    try {
      this.logger.info('Processing user input', {
        inputLength: input.length,
        contextId: context.id,
      });

      // Validate context
      if (!context.id) {
        throw new ValidationError('Context ID is required for intent processing');
      }

      // Archive any stale intents from previous interactions
      await this.intentManager.archiveStaleIntents(context.id);

      // Extract and save intents
      const intents = await this.extractAndSaveIntents(input, context);

      if (intents.length === 0) {
        return {
          success: false,
          message: 'No clear intents could be extracted from your input.',
          suggestions: ['Try being more specific about what you want to do.'],
        };
      }

      // Process each intent
      const results = [];
      for (const intent of intents) {
        const result = await this.processIntent(intent, context);
        results.push(result);

        // Stop processing if user cancels or critical error
        if (result.status === 'cancelled' || result.status === 'error') {
          break;
        }
      }

      // Generate summary and suggestions
      const summary = await this.generateSummary(intents, results);

      // Check if we should suggest task formalization
      const suggestions = await this.generateSuggestions(intents, results, context);

      return {
        success: true,
        intents: intents.map(i => ({
          id: i.id,
          type: i.type,
          description: i.description,
          status: i.status,
        })),
        results,
        summary,
        suggestions,
      };
    } catch (error) {
      this.logger.error('Failed to process user input', { error: error.message });
      throw error;
    }
  }

  /**
   * Extract intents from input and save them to the database
   * @param {string} input - User input
   * @param {Object} context - Context object
   * @returns {Promise<Array>} Array of saved intent objects
   */
  async extractAndSaveIntents(input, context) {
    try {
      // Extract intents using the extractor
      const extractedIntents = await this.intentExtractor.extractIntents(input, {
        currentTask: context.currentTask,
        recentTasks: context.recentTasks,
        projectId: context.projectId,
      });

      // Validate and enhance intents
      const validatedIntents = this.intentExtractor.validateIntents(extractedIntents);

      // Save each intent to the database
      const savedIntents = [];
      for (const intent of validatedIntents) {
        const intentData = {
          context_id: context.id,
          description: intent.text,
          type: intent.type,
          commitment_level: intent.commitment,
          metadata: {
            confidence: intent.confidence,
            action: intent.action,
            target: intent.target,
            entities: intent.entities,
            pronouns: intent.pronouns,
            resolvedReferences: intent.resolvedReferences,
            chainType: intent.chainType,
            parentPosition: intent.parentId
              ? validatedIntents.findIndex(i => i.id === intent.parentId)
              : null,
          },
        };

        // Handle parent-child relationships
        if (intent.parentId && savedIntents.length > 0) {
          const parentIntent = savedIntents.find(i => i.metadata?.tempId === intent.parentId);
          if (parentIntent) {
            intentData.parent_intent_id = parentIntent.id;
          }
        }

        const savedIntent = await this.intentManager.createIntent(intentData);

        // Store temp ID mapping for relationship resolution
        savedIntent.metadata.tempId = intent.id;
        savedIntents.push(savedIntent);
      }

      this.logger.info(`Saved ${savedIntents.length} intents to database`);
      return savedIntents;
    } catch (error) {
      this.logger.error('Failed to extract and save intents', { error: error.message });
      throw error;
    }
  }

  /**
   * Process a single intent through clarification and execution
   * @param {Object} intent - Intent object from database
   * @param {Object} context - Context object
   * @returns {Promise<Object>} Processing result
   */
  async processIntent(intent, context) {
    try {
      this.logger.debug('Processing intent', {
        id: intent.id,
        type: intent.type,
        description: intent.description,
      });

      // Update intent status to acknowledged
      await this.intentManager.updateIntentStatus(intent.id, 'acknowledged');

      // Handle different intent types
      switch (intent.type) {
        case 'question':
          return await this.processQuestionIntent(intent, context);

        case 'action':
          return await this.processActionIntent(intent, context);

        case 'reference':
          return await this.processReferenceIntent(intent, context);

        default:
          this.logger.warn('Unknown intent type', { type: intent.type });
          return {
            intentId: intent.id,
            status: 'error',
            message: `Unknown intent type: ${intent.type}`,
          };
      }
    } catch (error) {
      this.logger.error('Failed to process intent', {
        intentId: intent.id,
        error: error.message,
      });

      return {
        intentId: intent.id,
        status: 'error',
        error: error.message,
      };
    }
  }

  /**
   * Process a question intent
   * @private
   */
  async processQuestionIntent(intent, context) {
    // Questions typically need AI response generation
    const response = await this.generateAIResponse(intent, context, 'question');

    if (this.interactive) {
      console.log(chalk.cyan('\n📋 Answer:'));
      console.log(response.content);
    }

    // Mark as resolved
    await this.intentManager.updateIntentStatus(intent.id, 'resolved');

    return {
      intentId: intent.id,
      status: 'completed',
      type: 'question',
      response: response.content,
    };
  }

  /**
   * Process an action intent
   * @private
   */
  async processActionIntent(intent, context) {
    const metadata = intent.metadata || {};

    // Check if confidence is high enough for direct execution
    if (metadata.confidence >= this.config.minConfidenceForExecution) {
      // Try to execute directly
      const executionResult = await this.executeIntent(intent, context);

      if (executionResult.success) {
        await this.intentManager.updateIntentStatus(intent.id, 'resolved');
        return {
          intentId: intent.id,
          status: 'completed',
          type: 'action',
          result: executionResult,
        };
      }
    }

    // Need clarification
    if (this.interactive) {
      const clarificationResult = await this.clarifyIntent(intent, context);

      if (clarificationResult.cancelled) {
        return {
          intentId: intent.id,
          status: 'cancelled',
          type: 'action',
        };
      }

      // Try execution with clarified intent
      const executionResult = await this.executeIntent(clarificationResult.intent, context);

      if (executionResult.success) {
        await this.intentManager.updateIntentStatus(intent.id, 'resolved');
        return {
          intentId: intent.id,
          status: 'completed',
          type: 'action',
          result: executionResult,
        };
      }
    }

    // Generate AI suggestion if execution failed
    const suggestion = await this.generateAIResponse(intent, context, 'action_suggestion');

    return {
      intentId: intent.id,
      status: 'needs_clarification',
      type: 'action',
      suggestion: suggestion.content,
    };
  }

  /**
   * Process a reference intent
   * @private
   */
  async processReferenceIntent(intent, context) {
    const metadata = intent.metadata || {};

    // Try to resolve references
    if (metadata.resolvedReferences && Object.keys(metadata.resolvedReferences).length > 0) {
      const resolution = await this.generateAIResponse(intent, context, 'reference_resolution');

      if (this.interactive) {
        console.log(chalk.blue('\n🔗 Reference Resolution:'));
        console.log(resolution.content);
      }

      await this.intentManager.updateIntentStatus(intent.id, 'resolved');

      return {
        intentId: intent.id,
        status: 'completed',
        type: 'reference',
        resolution: resolution.content,
      };
    }

    // Ambiguous reference
    return {
      intentId: intent.id,
      status: 'ambiguous',
      type: 'reference',
      message: 'Could not resolve the reference. Please be more specific.',
    };
  }

  /**
   * Clarify an ambiguous intent through user interaction
   * @private
   */
  async clarifyIntent(intent, context) {
    let clarificationRound = 0;
    let currentIntent = { ...intent };

    while (clarificationRound < this.config.maxClarificationRounds) {
      clarificationRound++;

      const prompt = await this.generateClarificationPrompt(currentIntent, context);

      console.log(chalk.yellow(`\n❓ ${prompt.message}`));

      if (prompt.options && prompt.options.length > 0) {
        // Multiple choice clarification
        const choices = prompt.options.map((opt, idx) => ({
          name: `${idx + 1}. ${opt.label}`,
          value: opt.value,
          short: opt.short || opt.value,
        }));

        choices.push({
          name: 'None of these - let me rephrase',
          value: '__rephrase__',
          short: 'rephrase',
        });

        const { selection } = await inquirer.prompt([
          {
            type: 'list',
            name: 'selection',
            message: prompt.question || 'Please select an option:',
            choices,
          },
        ]);

        if (selection === '__rephrase__') {
          const { rephrased } = await inquirer.prompt([
            {
              type: 'input',
              name: 'rephrased',
              message: 'Please rephrase your request:',
            },
          ]);

          // Re-extract intent from rephrased input
          const newIntents = await this.intentExtractor.extractIntents(rephrased, context);
          if (newIntents.length > 0) {
            currentIntent = {
              ...currentIntent,
              ...newIntents[0],
              description: rephrased,
            };
          }
        } else {
          // Apply the selection
          currentIntent = await this.applyIntentClarification(currentIntent, {
            type: 'selection',
            value: selection,
            field: prompt.field,
          });
        }
      } else {
        // Open-ended clarification
        const { answer } = await inquirer.prompt([
          {
            type: 'input',
            name: 'answer',
            message: prompt.question || 'Please provide more details:',
          },
        ]);

        currentIntent = await this.applyIntentClarification(currentIntent, {
          type: 'detail',
          value: answer,
          field: prompt.field,
        });
      }

      // Check if intent is now clear enough
      if (await this.isIntentClear(currentIntent)) {
        return { intent: currentIntent, cancelled: false };
      }
    }

    // Max rounds reached
    const { continueAnyway } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'continueAnyway',
        message: 'Still unclear after clarification. Continue with best guess?',
        default: false,
      },
    ]);

    return {
      intent: currentIntent,
      cancelled: !continueAnyway,
    };
  }

  /**
   * Generate a clarification prompt for an intent
   * @param {Object} intent - Intent to clarify
   * @param {Object} context - Context
   * @returns {Promise<Object>} Clarification prompt
   */
  async generateClarificationPrompt(intent, context) {
    const metadata = intent.metadata || {};

    // Determine what needs clarification
    if (!metadata.action || metadata.action === 'unknown') {
      return {
        message: "I'm not sure what action you want to take.",
        question: 'What would you like to do?',
        field: 'action',
        options: [
          { label: 'Create something new', value: 'create', short: 'create' },
          { label: 'View or list items', value: 'view', short: 'view' },
          { label: 'Update or modify something', value: 'update', short: 'update' },
          { label: 'Delete or remove something', value: 'delete', short: 'delete' },
          { label: 'Analyze or report on data', value: 'analyze', short: 'analyze' },
        ],
      };
    }

    if (!metadata.target || metadata.target === 'unknown') {
      // Use AI to suggest possible targets based on intent
      const suggestions = await this.generateAIResponse(intent, context, 'target_suggestions');
      const targets = this.parseTargetSuggestions(suggestions.content);

      return {
        message: "I need to know what you're working with.",
        question: 'What are you trying to ' + metadata.action + '?',
        field: 'target',
        options: targets.map(t => ({
          label: t.label,
          value: t.value,
          short: t.value,
        })),
      };
    }

    // For low confidence, ask for confirmation
    if (metadata.confidence < this.config.minConfidenceForExecution) {
      const commands = this.commandRegistry.findCommandsForIntent({
        action: metadata.action,
        target: metadata.target,
        confidence: metadata.confidence,
      });

      if (commands.length > 0) {
        return {
          message: "I found a few options that might match what you're looking for.",
          question: 'Which command would you like to use?',
          field: 'command',
          options: commands.slice(0, 5).map(cmd => ({
            label: `${cmd.command} - ${cmd.metadata.description}`,
            value: cmd.command,
            short: cmd.command,
          })),
        };
      }
    }

    // Generic clarification
    return {
      message: 'I need more information to help you.',
      question: 'Could you provide more details about what you want to do?',
      field: 'details',
    };
  }

  /**
   * Apply clarification to an intent
   * @private
   */
  async applyIntentClarification(intent, clarification) {
    const updatedIntent = { ...intent };
    const metadata = { ...(intent.metadata || {}) };

    switch (clarification.field) {
      case 'action':
        metadata.action = clarification.value;
        metadata.confidence = Math.min(metadata.confidence + 0.2, 1.0);
        break;

      case 'target':
        metadata.target = clarification.value;
        metadata.confidence = Math.min(metadata.confidence + 0.2, 1.0);
        break;

      case 'command':
        metadata.selectedCommand = clarification.value;
        metadata.confidence = 0.9; // High confidence when user selects
        break;

      case 'details':
        updatedIntent.description += ` ${clarification.value}`;
        metadata.additionalDetails = clarification.value;
        metadata.confidence = Math.min(metadata.confidence + 0.1, 1.0);
        break;
    }

    // Update metadata in database
    await this.intentManager.updateIntentMetadata(intent.id, metadata);

    updatedIntent.metadata = metadata;
    return updatedIntent;
  }

  /**
   * Check if an intent is clear enough for execution
   * @private
   */
  async isIntentClear(intent) {
    const metadata = intent.metadata || {};

    // High confidence is always clear
    if (metadata.confidence >= this.config.minConfidenceForExecution) {
      return true;
    }

    // Must have action and target
    if (!metadata.action || !metadata.target) {
      return false;
    }

    // If user selected a specific command, it's clear
    if (metadata.selectedCommand) {
      return true;
    }

    // Check if we can find a matching command
    const commands = this.commandRegistry.findCommandsForIntent({
      action: metadata.action,
      target: metadata.target,
    });

    return commands.length === 1 && commands[0].score > 5;
  }

  /**
   * Execute a clear action intent
   * @param {Object} intent - Intent to execute
   * @param {Object} context - Context
   * @returns {Promise<Object>} Execution result
   */
  async executeIntent(intent, context) {
    try {
      const metadata = intent.metadata || {};

      // Find the command to execute
      let command;
      if (metadata.selectedCommand) {
        command = metadata.selectedCommand;
      } else {
        const commands = this.commandRegistry.findCommandsForIntent({
          action: metadata.action,
          target: metadata.target,
          confidence: metadata.confidence,
        });

        if (commands.length === 0) {
          return {
            success: false,
            error: 'No matching command found',
          };
        }

        command = commands[0].command;
      }

      // Get command metadata
      const commandMeta = this.commandRegistry.commands.get(command);
      if (!commandMeta) {
        return {
          success: false,
          error: `Command not found: ${command}`,
        };
      }

      // Build command arguments from intent
      const args = await this.buildCommandArgs(intent, commandMeta, context);

      // Execute through command registry
      const result = await this.commandRegistry.executeCommand(command, args, {
        context,
        intent: intent.id,
      });

      return {
        success: true,
        command,
        result,
      };
    } catch (error) {
      this.logger.error('Failed to execute intent', {
        intentId: intent.id,
        error: error.message,
      });

      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Build command arguments from intent
   * @private
   */
  async buildCommandArgs(intent, commandMeta, context) {
    const metadata = intent.metadata || {};
    const args = {};

    // Extract entities and parameters from intent
    if (metadata.entities) {
      // Map common entities to command args
      if (metadata.entities.taskIds && commandMeta.args?.includes('taskId')) {
        args.taskId = metadata.entities.taskIds[0];
      }

      if (metadata.entities.status && commandMeta.args?.includes('status')) {
        args.status = metadata.entities.status;
      }

      if (metadata.entities.priority && commandMeta.args?.includes('priority')) {
        args.priority = metadata.entities.priority;
      }
    }

    // Add context-based defaults
    if (commandMeta.args?.includes('projectId') && !args.projectId) {
      args.projectId = context.projectId;
    }

    return args;
  }

  /**
   * Generate summary of intent processing
   * @param {Array} intents - Array of intents
   * @param {Array} results - Array of results
   * @returns {Promise<string>} Summary text
   */
  async generateSummary(intents, results) {
    const summary = [];

    // Count by status
    const statusCounts = results.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    // Overall summary
    if (statusCounts.completed === results.length) {
      summary.push(`✅ Successfully processed all ${results.length} intent(s).`);
    } else if (statusCounts.completed > 0) {
      summary.push(`✅ Completed ${statusCounts.completed} of ${results.length} intent(s).`);
    }

    if (statusCounts.needs_clarification > 0) {
      summary.push(`❓ ${statusCounts.needs_clarification} intent(s) need clarification.`);
    }

    if (statusCounts.error > 0) {
      summary.push(`❌ ${statusCounts.error} intent(s) encountered errors.`);
    }

    // Specific results
    for (let i = 0; i < results.length; i++) {
      const intent = intents[i];
      const result = results[i];

      if (result.status === 'completed') {
        switch (result.type) {
          case 'action':
            if (result.result?.command) {
              summary.push(`  • Executed: ${result.result.command}`);
            }
            break;
          case 'question':
            summary.push(
              `  • Answered question about ${intent.metadata?.target || 'general topic'}`
            );
            break;
          case 'reference':
            summary.push(`  • Resolved reference`);
            break;
        }
      }
    }

    return summary.join('\n');
  }

  /**
   * Generate suggestions based on processing results
   * @private
   */
  async generateSuggestions(intents, results, context) {
    const suggestions = [];

    // Count unresolved intents
    const unresolvedCount = await this.intentManager
      .getIntents({
        context_id: context.id,
        status: ['new', 'acknowledged'],
      })
      .then(intents => intents.length);

    // Suggest task formalization if many intents
    if (unresolvedCount >= this.config.suggestFormalizationThreshold) {
      const formalizationSuggestion = await this.suggestTaskFormalization(intents);
      if (formalizationSuggestion) {
        suggestions.push(formalizationSuggestion);
      }
    }

    // Suggest related commands based on executed ones
    const executedCommands = results
      .filter(r => r.status === 'completed' && r.result?.command)
      .map(r => r.result.command);

    if (executedCommands.length > 0) {
      const relatedCommands = new Set();
      for (const cmd of executedCommands) {
        const related = this.commandRegistry.getRelatedCommands(cmd);
        related.forEach(r => relatedCommands.add(r));
      }

      if (relatedCommands.size > 0) {
        suggestions.push({
          type: 'related_commands',
          message: 'You might also want to try:',
          commands: Array.from(relatedCommands).slice(0, 3),
        });
      }
    }

    // Context-specific suggestions
    if (context.inTaskCreation && !executedCommands.includes('task:create')) {
      suggestions.push({
        type: 'context_action',
        message: 'Ready to create the task? Use "task:create" or type your task details.',
      });
    }

    return suggestions;
  }

  /**
   * Suggest converting intents to formal tasks
   * @param {Array} intents - Recent intents
   * @returns {Promise<Object>} Task formalization suggestion
   */
  async suggestTaskFormalization(intents) {
    // Filter action intents that could become tasks
    const actionIntents = intents.filter(
      i => i.type === 'action' && i.metadata?.commitment !== 'casual'
    );

    if (actionIntents.length === 0) {
      return null;
    }

    // Generate task suggestions using AI
    const taskSuggestions = await this.generateAIResponse(
      { intents: actionIntents },
      null,
      'task_suggestions'
    );

    return {
      type: 'task_formalization',
      message: 'Consider creating formal tasks for better tracking:',
      suggestions: this.parseTaskSuggestions(taskSuggestions.content),
      command: 'task:create',
    };
  }

  /**
   * Generate AI response for various intent processing needs
   * @private
   */
  async generateAIResponse(intent, context, responseType) {
    const prompts = {
      question: `Answer this question based on the context: "${intent.description}"`,

      action_suggestion: `The user wants to: "${intent.description}". 
        They're trying to ${intent.metadata?.action || 'perform an action'} on ${intent.metadata?.target || 'something'}.
        Suggest how they could accomplish this.`,

      reference_resolution: `Resolve this reference: "${intent.description}"
        References found: ${JSON.stringify(intent.metadata?.resolvedReferences || {})}`,

      target_suggestions: `The user wants to ${intent.metadata?.action} something.
        Based on their request: "${intent.description}"
        Suggest 3-5 possible targets they might be referring to.
        Format: One target per line, like "tasks - Work with task items"`,

      task_suggestions: `Convert these action intents into formal task suggestions:
        ${intent.intents?.map(i => `- ${i.description}`).join('\n')}
        Format: One task per line with a clear action verb.`,
    };

    const prompt = prompts[responseType] || prompts.action_suggestion;

    try {
      const response = await this.llmManager.complete({
        messages: [
          {
            role: 'system',
            content:
              'You are a helpful assistant for a task management system. Be concise and practical.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        temperature: 0.7,
        maxTokens: 500,
      });

      return response;
    } catch (error) {
      this.logger.error('AI response generation failed', { error: error.message });
      return { content: 'Unable to generate AI response at this time.' };
    }
  }

  /**
   * Parse target suggestions from AI response
   * @private
   */
  parseTargetSuggestions(content) {
    const lines = content.split('\n').filter(line => line.trim());
    const targets = [];

    for (const line of lines) {
      const match = line.match(/^(.+?)\s*[-–]\s*(.+)$/);
      if (match) {
        targets.push({
          value: match[1].trim().toLowerCase(),
          label: match[2].trim(),
        });
      } else if (line.trim()) {
        // Fallback for simple lists
        const value = line
          .trim()
          .toLowerCase()
          .replace(/[^\w\s]/g, '');
        targets.push({
          value,
          label: line.trim(),
        });
      }
    }

    // Add defaults if no targets found
    if (targets.length === 0) {
      targets.push(
        { value: 'task', label: 'Tasks' },
        { value: 'project', label: 'Projects' },
        { value: 'context', label: 'Contexts' }
      );
    }

    return targets;
  }

  /**
   * Parse task suggestions from AI response
   * @private
   */
  parseTaskSuggestions(content) {
    const lines = content.split('\n').filter(line => line.trim());
    return lines
      .map(line => ({
        description: line.replace(/^[-*•]\s*/, '').trim(),
      }))
      .filter(task => task.description.length > 0);
  }

  /**
   * Get intent processing statistics
   * @param {string} contextId - Context ID
   * @returns {Promise<Object>} Statistics
   */
  async getIntentStats(contextId) {
    return await this.intentManager.getIntentStats(contextId);
  }

  /**
   * Find similar intents for grouping
   * @param {string} contextId - Context ID
   * @returns {Promise<Array>} Groups of similar intents
   */
  async findSimilarIntents(contextId) {
    return await this.intentManager.findSimilarIntents(contextId);
  }
}
