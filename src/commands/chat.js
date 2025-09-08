import { Command } from 'commander';
import { ChatSession } from '../chat/chat-session.js';
import chalk from 'chalk';

export function chatCommand() {
  const chat = new Command('chat');

  chat
    .description('Start interactive chat session with AI')
    .option('--agent', 'Start in agent mode (can modify files/tasks)')
    .option('--context <name>', 'Use specific named context')
    .option('--new', 'Start fresh conversation')
    .option('--continue', 'Continue most recent conversation')
    .option('--model <name>', 'Override AI model')
    .action(async options => {
      try {
        // Create and start the chat session
        const session = new ChatSession(options);
        await session.start();
      } catch (error) {
        console.error(chalk.red('Error starting chat session:'), error.message);
        process.exit(1);
      }
    });

  return chat;
}
