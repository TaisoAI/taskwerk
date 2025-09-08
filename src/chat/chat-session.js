import readline from 'readline';
import chalk from 'chalk';
import { getContextManager } from './get-context-manager.js';
import { processChatMessage } from '../ai/chat-processor.js';
import { SlashCommandHandler } from './slash-commands.js';
import { getProjectInfo } from '../utils/context-utils.js';

export class ChatSession {
  constructor(options) {
    this.mode = options.agent ? 'agent' : 'ask';
    this.contextName = options.context;
    this.forceNew = options.new;
    this.forceContinue = options.continue;
    this.modelOverride = options.model;
    this.rl = null;
    this.context = null;
    this.contextManager = null;
    this.slashHandler = new SlashCommandHandler(this);
    this.isRunning = true;
  }

  async start() {
    // Initialize context manager
    this.contextManager = await getContextManager();

    // Initialize or get context
    await this.initializeContext();

    // Show welcome message
    this.showWelcome();

    // Start REPL
    await this.runREPL();
  }

  async initializeContext() {
    const projectInfo = await getProjectInfo();

    // Determine context options
    const contextOptions = {
      type: this.mode,
      forceNew: this.forceNew,
      contextName: this.contextName,
    };

    if (this.forceContinue) {
      // Get the most recent context
      this.context = await this.contextManager.getMostRecentContext(
        projectInfo.projectId,
        this.mode
      );

      if (!this.context) {
        throw new Error('No previous conversation to continue');
      }
    } else {
      // Get or create context
      this.context = await this.contextManager.getOrCreateContext(
        projectInfo.projectId,
        this.mode,
        contextOptions
      );
    }
  }

  showWelcome() {
    console.clear();

    // Show context header
    const header = this.buildHeader();
    console.log(chalk.gray('╭─' + '─'.repeat(header.length + 2) + '─╮'));
    console.log(chalk.gray('│ ') + header + chalk.gray(' │'));
    console.log(chalk.gray('╰─' + '─'.repeat(header.length + 2) + '─╯'));
    console.log();

    // Show help hint
    console.log(chalk.gray('Type /help for commands, /exit to quit'));
    console.log();
  }

  buildHeader() {
    const parts = [];

    // Project or Global
    if (this.context.project_id === 'GLOBAL') {
      parts.push(chalk.blue('Global: ') + chalk.cyan(this.context.name));
    } else {
      parts.push(chalk.blue('Project: ') + chalk.cyan(this.context.project_id));
    }

    // Mode
    parts.push(this.mode === 'agent' ? chalk.yellow('Agent Mode') : chalk.green('Ask Mode'));

    // Context info
    if (this.context.turn_count > 0) {
      parts.push(chalk.gray(`${this.context.turn_count} messages`));
    } else {
      parts.push(chalk.gray('New conversation'));
    }

    return parts.join(' | ');
  }

  async runREPL() {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: this.getPrompt(),
      completer: this.completer.bind(this),
    });

    this.rl.on('line', async line => {
      await this.handleInput(line.trim());

      if (this.isRunning) {
        this.rl.prompt();
      }
    });

    this.rl.on('close', () => {
      this.handleExit();
    });

    this.rl.prompt();
  }

  getPrompt() {
    const modeIcon = this.mode === 'agent' ? '🤖' : '🔍';
    const modeText = this.mode === 'agent' ? 'AGENT' : 'ASK';
    const color = this.mode === 'agent' ? chalk.yellow : chalk.cyan;

    return color(`[${modeText}] ${modeIcon} > `);
  }

  async handleInput(input) {
    if (!input) {
      return;
    }

    // Check for slash commands
    if (input.startsWith('/')) {
      await this.slashHandler.handle(input);
      return;
    }

    // Process as chat message
    await this.processChatMessage(input);
  }

  async processChatMessage(message) {
    try {
      // Add user turn to context
      await this.contextManager.addTurn(this.context.id, {
        role: 'user',
        content: message,
      });

      // Show thinking indicator
      console.log(chalk.gray('Thinking...'));

      // Process the message
      const response = await processChatMessage(message, {
        mode: this.mode,
        context: this.context,
        model: this.modelOverride,
        contextManager: this.contextManager,
      });

      // Clear thinking indicator
      process.stdout.moveCursor(0, -1);
      process.stdout.clearLine(1);

      // Display response
      console.log(response.content);
      console.log();

      // Add assistant turn to context
      await this.contextManager.addTurn(this.context.id, {
        role: 'assistant',
        content: response.content,
        created_task_ids: response.createdTasks,
        tool_calls: response.toolCalls,
      });

      // Update context in memory
      this.context = await this.contextManager.getContext(this.context.id);
    } catch (error) {
      console.error(chalk.red('Error:'), error.message);
    }
  }

  async switchMode(newMode) {
    if (newMode === this.mode) {
      console.log(chalk.gray(`Already in ${newMode} mode`));
      return;
    }

    // Confirm mode switch for agent mode
    if (newMode === 'agent') {
      console.log(
        chalk.yellow('⚠️  Switch to AGENT mode? This allows file and task modifications.')
      );
      console.log(chalk.gray('Type "y" to confirm, anything else to cancel'));

      const confirmation = await this.promptUser('Confirm (y/N): ');
      if (confirmation.toLowerCase() !== 'y') {
        console.log(chalk.gray('Mode switch cancelled'));
        return;
      }
    }

    this.mode = newMode;
    this.rl.setPrompt(this.getPrompt());
    console.log(chalk.green(`✅ Switched to ${newMode.toUpperCase()} mode`));
  }

  async promptUser(prompt) {
    return new Promise(resolve => {
      this.rl.question(prompt, answer => {
        resolve(answer);
      });
    });
  }

  completer(line) {
    // Basic slash command completion
    if (line.startsWith('/')) {
      const commands = [
        '/help',
        '/exit',
        '/clear',
        '/mode',
        '/context',
        '/task',
        '/history',
        '/model',
        '/new',
        '/save',
      ];

      const hits = commands.filter(c => c.startsWith(line));
      return [hits.length ? hits : commands, line];
    }

    return [[], line];
  }

  handleExit() {
    console.log();
    console.log(chalk.gray('Chat session ended.'));

    if (this.context && this.context.turn_count > 0) {
      console.log(chalk.gray(`Conversation saved: ${this.context.name} (${this.context.id})`));
    }

    this.isRunning = false;
    process.exit(0);
  }
}
