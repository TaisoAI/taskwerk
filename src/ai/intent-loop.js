import { Logger } from '../logging/logger.js';
import { IntentExtractor } from './intent-extractor.js';
import chalk from 'chalk';
import inquirer from 'inquirer';

/**
 * Intent Loop for interactive AI conversations
 * Allows the AI to clarify intent, ask follow-up questions, and iterate on solutions
 */
export class IntentLoop {
  constructor(options = {}) {
    this.logger = new Logger('intent-loop');
    this.maxIterations = options.maxIterations || 5;
    this.interactive = options.interactive !== false;
    this.context = options.context || {};
  }

  /**
   * Process a conversation turn with potential follow-ups
   */
  async processIntent(intent, options = {}) {
    const { commandRegistry, intentExtractor } = options;

    let iteration = 0;
    let continueLoop = true;
    let currentIntent = intent;
    const conversationContext = this.context;

    while (continueLoop && iteration < this.maxIterations) {
      iteration++;

      this.logger.debug('Processing intent iteration', {
        iteration,
        intent: currentIntent,
      });

      // Check if the intent needs clarification
      const clarification = await this.checkClarificationNeeded(currentIntent, commandRegistry);

      if (clarification.needed && this.interactive) {
        // Ask for clarification
        const clarifiedIntent = await this.requestClarification(
          clarification,
          currentIntent,
          options
        );

        if (!clarifiedIntent) {
          // User cancelled
          return {
            completed: false,
            reason: 'user_cancelled',
            iterations: iteration,
          };
        }

        currentIntent = clarifiedIntent;
        continue;
      }

      // Check if the AI wants to suggest actions
      const suggestions = await this.generateActionSuggestions(
        currentIntent,
        commandRegistry,
        conversationContext
      );

      if (suggestions.length > 0 && this.interactive) {
        const selectedAction = await this.presentActionChoices(suggestions);

        if (selectedAction) {
          // Update intent based on selection
          currentIntent = await this.refineIntentFromAction(
            currentIntent,
            selectedAction,
            intentExtractor
          );

          // Store the selection in context for future reference
          conversationContext.lastAction = selectedAction;
          conversationContext.actionHistory = [
            ...(conversationContext.actionHistory || []),
            selectedAction,
          ];
        }
      }

      // Check if we should continue the loop
      continueLoop = await this.shouldContinue(currentIntent, conversationContext, iteration);
    }

    return {
      completed: true,
      finalIntent: currentIntent,
      context: conversationContext,
      iterations: iteration,
    };
  }

  /**
   * Check if the intent needs clarification
   */
  async checkClarificationNeeded(intent, commandRegistry) {
    // Low confidence intents need clarification
    if (intent.confidence < 0.5) {
      return {
        needed: true,
        reason: 'low_confidence',
        message: "I'm not entirely sure what you're looking for.",
      };
    }

    // Ambiguous targets need clarification
    if (!intent.target && !intent.action) {
      return {
        needed: true,
        reason: 'no_target_or_action',
        message: 'Could you be more specific about what you want to do?',
      };
    }

    // Multiple possible commands need clarification
    const matchingCommands = commandRegistry.findCommandsForIntent(intent);
    if (matchingCommands.length > 3 && matchingCommands[0].score === matchingCommands[1].score) {
      return {
        needed: true,
        reason: 'ambiguous_commands',
        message: 'There are several ways to accomplish this.',
        options: matchingCommands.slice(0, 3),
      };
    }

    return { needed: false };
  }

  /**
   * Request clarification from the user
   */
  async requestClarification(clarification, currentIntent, options = {}) {
    console.log(chalk.yellow(`\n${clarification.message}`));

    if (clarification.reason === 'ambiguous_commands' && clarification.options) {
      // Present command options
      const choices = clarification.options.map((opt, idx) => ({
        name: `${idx + 1}. ${opt.command} - ${opt.metadata.description}`,
        value: opt.command,
        short: opt.command,
      }));

      choices.push({
        name: 'None of these - let me rephrase',
        value: 'rephrase',
        short: 'rephrase',
      });

      const { selection } = await inquirer.prompt([
        {
          type: 'list',
          name: 'selection',
          message: "Which of these matches what you're trying to do?",
          choices,
        },
      ]);

      if (selection === 'rephrase') {
        const { rephrased } = await inquirer.prompt([
          {
            type: 'input',
            name: 'rephrased',
            message: 'How would you like to rephrase your request?',
          },
        ]);

        // Re-extract intent from rephrased input
        const intentExtractor = options.intentExtractor || new IntentExtractor();
        return await intentExtractor.extractIntent(rephrased);
      }

      // Update intent to focus on selected command
      return {
        ...currentIntent,
        target: selection,
        confidence: 0.9,
      };
    }

    // General clarification prompt
    const questions = this.generateClarificationQuestions(clarification, currentIntent);
    const answers = await inquirer.prompt(questions);

    // Merge clarifications into intent
    return {
      ...currentIntent,
      ...answers,
      confidence: Math.min(currentIntent.confidence + 0.3, 1.0),
    };
  }

  /**
   * Generate clarification questions based on what's missing
   */
  generateClarificationQuestions(clarification, intent) {
    const questions = [];

    if (!intent.action) {
      questions.push({
        type: 'list',
        name: 'action',
        message: 'What would you like to do?',
        choices: [
          { name: 'View/List items', value: 'read' },
          { name: 'Create something new', value: 'create' },
          { name: 'Update/Change something', value: 'update' },
          { name: 'Delete/Remove something', value: 'delete' },
          { name: 'Analyze/Report on data', value: 'analyze' },
        ],
      });
    }

    if (!intent.target) {
      questions.push({
        type: 'list',
        name: 'target',
        message: 'What are you working with?',
        choices: [
          { name: 'Tasks', value: 'task' },
          { name: 'Conversations/Contexts', value: 'context' },
          { name: 'Configuration/Settings', value: 'config' },
          { name: 'Projects', value: 'project' },
          { name: 'Other', value: 'other' },
        ],
      });
    }

    return questions;
  }

  /**
   * Generate action suggestions based on intent
   */
  async generateActionSuggestions(intent, commandRegistry, context) {
    const suggestions = [];

    // Get matching commands
    const commands = commandRegistry.findCommandsForIntent(intent);

    // Convert high-scoring commands to action suggestions
    for (const cmd of commands.slice(0, 3)) {
      if (cmd.score > 5) {
        const examples = commandRegistry.getCommandExamples(cmd.command);
        suggestions.push({
          command: cmd.command,
          description: cmd.metadata.description,
          examples: examples.slice(0, 2),
          score: cmd.score,
        });
      }
    }

    // Add contextual suggestions based on history
    if (context.actionHistory && context.actionHistory.length > 0) {
      const lastAction = context.actionHistory[context.actionHistory.length - 1];
      const relatedCommands = commandRegistry.getRelatedCommands(lastAction.command);

      for (const relCmd of relatedCommands) {
        if (!suggestions.find(s => s.command === relCmd)) {
          const metadata = commandRegistry.commands.get(relCmd);
          if (metadata) {
            suggestions.push({
              command: relCmd,
              description: metadata.description,
              examples: commandRegistry.getCommandExamples(relCmd).slice(0, 2),
              score: 3,
              reason: 'related_to_previous',
            });
          }
        }
      }
    }

    return suggestions.sort((a, b) => b.score - a.score);
  }

  /**
   * Present action choices to the user
   */
  async presentActionChoices(suggestions) {
    console.log(chalk.cyan('\nBased on your request, here are some options:\n'));

    const choices = suggestions.map((sugg, idx) => {
      const example = sugg.examples[0] || `${sugg.command} ...`;
      return {
        name: `${idx + 1}. ${sugg.command} - ${sugg.description}\n      Example: ${example}`,
        value: sugg,
        short: sugg.command,
      };
    });

    choices.push({
      name: 'None of these - continue with general response',
      value: null,
      short: 'none',
    });

    const { selection } = await inquirer.prompt([
      {
        type: 'list',
        name: 'selection',
        message: 'Would you like me to help with any of these?',
        choices,
        pageSize: 10,
      },
    ]);

    return selection;
  }

  /**
   * Refine intent based on selected action
   */
  async refineIntentFromAction(intent, action, _intentExtractor) {
    // If user selected a specific command, focus the intent on that
    if (action && action.command) {
      return {
        ...intent,
        selectedCommand: action.command,
        examples: action.examples,
        confidence: 1.0,
      };
    }

    return intent;
  }

  /**
   * Determine if we should continue the loop
   */
  async shouldContinue(intent, context, iteration) {
    // Stop if we've reached max iterations
    if (iteration >= this.maxIterations) {
      return false;
    }

    // Stop if intent is clear and confident
    if (intent.confidence >= 0.8 && intent.selectedCommand) {
      return false;
    }

    // Stop if user explicitly ended the conversation
    if (context.userEnded) {
      return false;
    }

    // Continue if we're building a multi-step workflow
    if (context.buildingWorkflow) {
      return true;
    }

    return false;
  }

  /**
   * Create a workflow from multiple actions
   */
  async buildWorkflow(actions) {
    const workflow = {
      steps: [],
      description: '',
    };

    for (const action of actions) {
      workflow.steps.push({
        command: action.command,
        description: action.description,
        examples: action.examples,
      });
    }

    return workflow;
  }
}
