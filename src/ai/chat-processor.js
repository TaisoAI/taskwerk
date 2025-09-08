import { LLMManager } from '../ai/llm-manager.js';
import { ToolExecutor } from '../ai/tool-executor.js';
import { Logger } from '../logging/logger.js';
import { CommandRegistry } from '../ai/command-registry.js';
import { IntentExtractor } from '../ai/intent-extractor.js';
import chalk from 'chalk';

/**
 * Process a chat message using the appropriate mode handler
 * @param {string} message - The user's message
 * @param {Object} options - Processing options
 * @param {string} options.mode - 'ask' or 'agent'
 * @param {Object} options.context - The current chat context
 * @param {string} options.model - Optional model override
 * @returns {Object} Response with content, created tasks, and tool calls
 */
export async function processChatMessage(message, options) {
  const { mode, context, model, contextManager } = options;
  const logger = new Logger('chat-processor');

  try {
    if (mode === 'agent') {
      return await processAgentMessage(message, context, model, contextManager, logger);
    } else {
      return await processAskMessage(message, context, model, contextManager, logger);
    }
  } catch (error) {
    logger.error('Chat processing failed:', error);
    return {
      content: chalk.red(`Error: ${error.message}`),
      createdTasks: [],
      toolCalls: [],
      error: true,
    };
  }
}

async function processAskMessage(message, context, modelOverride, contextManager, _logger) {
  const llmManager = new LLMManager();

  // Initialize tool executor in read-only mode
  const toolExecutor = new ToolExecutor({
    mode: 'ask',
    workDir: process.cwd(),
    verbose: false,
    confirmPermission: async () => true, // Always allow read-only operations
  });

  // Get history
  const history = await contextManager.getHistory(context.id, 10);

  // Load command metadata for context
  const commandRegistry = new CommandRegistry();
  await commandRegistry.loadCommands();

  // Extract intent
  const intentExtractor = new IntentExtractor(commandRegistry);
  const intent = await intentExtractor.extractIntent(message);

  // Build messages
  const messages = [
    {
      role: 'system',
      content: buildSystemPrompt('ask', commandRegistry, intentExtractor, intent),
    },
  ];

  // Add conversation history
  for (const turn of history) {
    messages.push({
      role: turn.role,
      content: turn.content,
    });
  }

  // Add current message
  messages.push({
    role: 'user',
    content: message,
  });

  // Prepare completion parameters
  const completionParams = {
    messages,
    temperature: 0.7,
    maxTokens: 8192,
    tools: toolExecutor.getToolSpecs(),
    verbose: false,
  };

  if (modelOverride) {
    completionParams.model = modelOverride;
  }

  // Execute completion
  const response = await llmManager.complete(completionParams);

  // Handle tool calls if present
  let finalContent = response.content;
  const toolCallResults = [];

  if (response.tool_calls && response.tool_calls.length > 0) {
    const toolResults = await toolExecutor.executeTools(response.tool_calls, {
      verbose: false,
    });

    toolCallResults.push(
      ...response.tool_calls.map((call, i) => ({
        tool: call.function.name,
        params: call.function.arguments,
        result: toolResults[i]?.content || 'No result',
      }))
    );

    // Add tool results to messages
    messages.push({
      role: 'assistant',
      content: response.content || '',
      tool_calls: response.tool_calls,
    });

    for (const result of toolResults) {
      messages.push({
        role: 'tool',
        tool_call_id: result.tool_call_id,
        content: result.content,
      });
    }

    // Get final response
    const finalResponse = await llmManager.complete({
      ...completionParams,
      messages,
      tools: undefined, // No more tools for final response
    });

    finalContent = finalResponse.content;
  }

  return {
    content: finalContent,
    createdTasks: [], // Ask mode doesn't create tasks
    toolCalls: toolCallResults,
  };
}

async function processAgentMessage(message, context, modelOverride, contextManager, _logger) {
  const llmManager = new LLMManager();

  // Initialize tool executor in agent mode
  const toolExecutor = new ToolExecutor({
    mode: 'agent',
    workDir: process.cwd(),
    verbose: false,
    confirmPermission: async (_tool, _action) => {
      // In chat mode, we auto-confirm for better UX
      // But we could add a confirmation prompt here if needed
      return true;
    },
  });

  // Get history
  const history = await contextManager.getHistory(context.id, 10);

  // Load command metadata for context
  const commandRegistry = new CommandRegistry();
  await commandRegistry.loadCommands();

  // Extract intent
  const intentExtractor = new IntentExtractor(commandRegistry);
  const intent = await intentExtractor.extractIntent(message);

  // Build messages
  const messages = [
    {
      role: 'system',
      content: buildSystemPrompt('agent', commandRegistry, intentExtractor, intent),
    },
  ];

  // Add conversation history
  for (const turn of history) {
    messages.push({
      role: turn.role,
      content: turn.content,
    });
  }

  // Add current message
  messages.push({
    role: 'user',
    content: message,
  });

  // Prepare completion parameters
  const completionParams = {
    messages,
    temperature: 0.7,
    maxTokens: 8192,
    tools: toolExecutor.getToolSpecs(),
    verbose: false,
  };

  if (modelOverride) {
    completionParams.model = modelOverride;
  }

  // Execute completion
  const response = await llmManager.complete(completionParams);

  // Handle tool calls if present
  let finalContent = response.content;
  const toolCallResults = [];
  const createdTasks = [];

  if (response.tool_calls && response.tool_calls.length > 0) {
    const toolResults = await toolExecutor.executeTools(response.tool_calls, {
      verbose: false,
    });

    // Track tool calls and created tasks
    for (let i = 0; i < response.tool_calls.length; i++) {
      const call = response.tool_calls[i];
      const result = toolResults[i];

      toolCallResults.push({
        tool: call.function.name,
        params: call.function.arguments,
        result: result?.content || 'No result',
      });

      // Track created tasks
      if (call.function.name === 'add_task' && result?.content) {
        try {
          const taskData = JSON.parse(result.content);
          if (taskData.id) {
            createdTasks.push(taskData.id);
          }
        } catch (e) {
          // Ignore parse errors
        }
      }
    }

    // Add tool results to messages
    messages.push({
      role: 'assistant',
      content: response.content || '',
      tool_calls: response.tool_calls,
    });

    for (const result of toolResults) {
      messages.push({
        role: 'tool',
        tool_call_id: result.tool_call_id,
        content: result.content,
      });
    }

    // Get final response
    const finalResponse = await llmManager.complete({
      ...completionParams,
      messages,
      tools: undefined, // No more tools for final response
    });

    finalContent = finalResponse.content;
  }

  return {
    content: finalContent,
    createdTasks,
    toolCalls: toolCallResults,
  };
}

function buildSystemPrompt(mode, commandRegistry, intentExtractor, intent) {
  const basePrompt =
    mode === 'agent'
      ? `You are an AI agent for Taskwerk (twrk), a powerful command-line task management system.
You can create and modify tasks, read and write files, and help manage projects.`
      : `You are an AI assistant for Taskwerk (twrk), a powerful command-line task management system.
You have read-only access and can help users understand their tasks and suggest commands.`;

  const intentDescription = intentExtractor.describeIntent(intent);
  const relevantCommands = commandRegistry.findCommandsForIntent(intent);

  let relevantExamples = '';
  if (relevantCommands.length > 0) {
    relevantExamples = '\n\nRelevant commands for this request:\n';
    for (const match of relevantCommands.slice(0, 3)) {
      const examples = commandRegistry.getCommandExamples(match.command);
      if (examples.length > 0) {
        relevantExamples += `\n${match.command}:\n`;
        relevantExamples +=
          examples
            .slice(0, 2)
            .map(ex => `  ${ex}`)
            .join('\n') + '\n';
      }
    }
  }

  return `${basePrompt}

USER'S INTENT: ${intentDescription}
${relevantExamples}

Key principles:
1. Be conversational and helpful
2. Use tools when appropriate to fulfill requests
3. In ask mode: Suggest commands and explain, but don't modify
4. In agent mode: Take action to complete tasks
5. Always provide clear feedback about what you're doing

Current working directory: ${process.cwd()}
Mode: ${mode}`;
}
