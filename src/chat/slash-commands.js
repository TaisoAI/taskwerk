import chalk from 'chalk';
import { getTaskwerkAPI } from '../api/get-taskwerk-api.js';
import { formatTask } from '../utils/formatting.js';

export class SlashCommandHandler {
  constructor(session) {
    this.session = session;
    this.commands = this.registerCommands();
  }

  registerCommands() {
    return {
      help: {
        description: 'Show available commands',
        handler: () => this.handleHelp(),
      },
      exit: {
        description: 'Exit chat session',
        aliases: ['quit', 'bye'],
        handler: () => this.handleExit(),
      },
      clear: {
        description: 'Clear screen',
        handler: () => this.handleClear(),
      },
      mode: {
        description: 'Switch between ask and agent modes',
        args: ['ask|agent'],
        handler: args => this.handleMode(args),
      },
      context: {
        description: 'Manage chat contexts',
        subcommands: ['list', 'show', 'new', 'switch'],
        handler: args => this.handleContext(args),
      },
      task: {
        description: 'Task management (project mode only)',
        subcommands: ['add', 'list', 'show'],
        requiresProject: true,
        handler: args => this.handleTask(args),
      },
      history: {
        description: 'Show conversation history',
        args: ['[n]'],
        handler: args => this.handleHistory(args),
      },
      model: {
        description: 'Show or change AI model',
        args: ['[model-name]'],
        handler: args => this.handleModel(args),
      },
      new: {
        description: 'Start a new conversation',
        handler: () => this.handleNew(),
      },
      save: {
        description: 'Force save current conversation',
        handler: () => this.handleSave(),
      },
    };
  }

  async handle(input) {
    const parts = input.slice(1).split(/\s+/);
    const cmdName = parts[0];
    const args = parts.slice(1);

    // Find command (check aliases too)
    let command = this.commands[cmdName];
    if (!command) {
      // Check aliases
      for (const [, cmd] of Object.entries(this.commands)) {
        if (cmd.aliases && cmd.aliases.includes(cmdName)) {
          command = cmd;
          break;
        }
      }
    }

    if (!command) {
      console.log(chalk.red(`Unknown command: /${cmdName}`));
      console.log(chalk.gray('Type /help for available commands'));
      return;
    }

    // Check project requirement
    if (command.requiresProject && this.session.context.project_id === 'GLOBAL') {
      console.log(chalk.yellow('This command requires a project context'));
      return;
    }

    // Execute handler
    await command.handler(args);
  }

  handleHelp() {
    console.log(chalk.bold('\nAvailable Commands:'));
    console.log();

    for (const [name, cmd] of Object.entries(this.commands)) {
      let usage = `/${name}`;
      if (cmd.args) {
        usage += ' ' + cmd.args.join(' ');
      }
      if (cmd.subcommands) {
        usage += ' <' + cmd.subcommands.join('|') + '>';
      }

      console.log(chalk.cyan(usage.padEnd(25)) + chalk.gray(cmd.description));

      if (cmd.aliases) {
        console.log(chalk.gray('  Aliases: ' + cmd.aliases.map(a => '/' + a).join(', ')));
      }
    }

    console.log();
    console.log(chalk.gray('Tips:'));
    console.log(chalk.gray('  • Type naturally to chat with the AI'));
    console.log(chalk.gray('  • Use TAB for command completion'));
    console.log(chalk.gray('  • Press Ctrl+C to exit anytime'));
    console.log();
  }

  handleExit() {
    this.session.handleExit();
  }

  handleClear() {
    console.clear();
    this.session.showWelcome();
  }

  async handleMode(args) {
    const newMode = args[0];

    if (!newMode) {
      console.log(chalk.gray(`Current mode: ${chalk.bold(this.session.mode)}`));
      return;
    }

    if (!['ask', 'agent'].includes(newMode)) {
      console.log(chalk.red('Invalid mode. Use: /mode ask or /mode agent'));
      return;
    }

    await this.session.switchMode(newMode);
  }

  async handleContext(args) {
    const subcommand = args[0];

    if (!subcommand || subcommand === 'list') {
      await this.listContexts();
    } else if (subcommand === 'show') {
      await this.showContext();
    } else if (subcommand === 'new') {
      await this.newContext(args.slice(1));
    } else if (subcommand === 'switch') {
      await this.switchContext(args.slice(1));
    } else {
      console.log(chalk.red(`Unknown context subcommand: ${subcommand}`));
    }
  }

  async listContexts() {
    const contexts = await this.session.contextManager.listContexts(
      this.session.context.project_id
    );

    if (contexts.length === 0) {
      console.log(chalk.gray('No contexts found'));
      return;
    }

    console.log(chalk.bold('\nAvailable Contexts:'));
    console.log();

    for (const ctx of contexts) {
      const isCurrent = ctx.id === this.session.context.id;
      const marker = isCurrent ? chalk.green('→') : ' ';
      const name = isCurrent ? chalk.green(ctx.name) : ctx.name;
      const info = `${ctx.turn_count} messages, ${ctx.type} mode`;

      console.log(`${marker} ${name.padEnd(25)} ${chalk.gray(info)}`);
    }
    console.log();
  }

  async showContext() {
    const ctx = this.session.context;

    console.log(chalk.bold('\nCurrent Context:'));
    console.log(`  ID: ${chalk.cyan(ctx.id)}`);
    console.log(`  Name: ${chalk.cyan(ctx.name)}`);
    console.log(`  Type: ${chalk.cyan(ctx.type)}`);
    console.log(`  Messages: ${chalk.cyan(ctx.turn_count)}`);
    console.log(`  Created: ${chalk.cyan(new Date(ctx.created_at).toLocaleString())}`);
    console.log(`  Last Active: ${chalk.cyan(new Date(ctx.last_active).toLocaleString())}`);
    console.log();
  }

  async newContext(args) {
    const name = args.join(' ');

    if (!name) {
      console.log(chalk.red('Please provide a name for the new context'));
      return;
    }

    console.log(chalk.yellow('Starting new conversation. Current conversation will be saved.'));

    // Create new context
    const newContext = await this.session.contextManager.createContext(
      this.session.context.project_id,
      this.session.mode,
      { name }
    );

    this.session.context = newContext;
    console.log(chalk.green(`✅ Created new context: ${name}`));

    // Update prompt
    this.session.rl.setPrompt(this.session.getPrompt());
  }

  async switchContext(args) {
    const name = args.join(' ');

    if (!name) {
      console.log(chalk.red('Please provide a context name to switch to'));
      return;
    }

    const contexts = await this.session.contextManager.listContexts(
      this.session.context.project_id
    );

    const target = contexts.find(c => c.name === name);

    if (!target) {
      console.log(chalk.red(`Context not found: ${name}`));
      return;
    }

    this.session.context = target;
    console.log(chalk.green(`✅ Switched to context: ${name}`));

    // Update mode if different
    if (target.type !== this.session.mode) {
      this.session.mode = target.type;
      this.session.rl.setPrompt(this.session.getPrompt());
    }
  }

  async handleTask(args) {
    const subcommand = args[0];

    if (!subcommand || subcommand === 'list') {
      await this.listTasks();
    } else if (subcommand === 'show') {
      await this.showTask(args[1]);
    } else if (subcommand === 'add') {
      await this.addTask(args.slice(1));
    } else {
      console.log(chalk.red(`Unknown task subcommand: ${subcommand}`));
    }
  }

  async listTasks() {
    const api = await getTaskwerkAPI();
    const tasks = await api.getTasks({ limit: 10, status: 'todo,in-progress' });

    if (tasks.length === 0) {
      console.log(chalk.gray('No active tasks'));
      return;
    }

    console.log(chalk.bold('\nActive Tasks:'));
    console.log();

    for (const task of tasks) {
      const status = task.status === 'in-progress' ? chalk.yellow('●') : chalk.gray('○');
      console.log(`${status} ${chalk.cyan(task.id)}: ${task.name}`);
    }
    console.log();
  }

  async showTask(taskId) {
    if (!taskId) {
      console.log(chalk.red('Please provide a task ID'));
      return;
    }

    const api = await getTaskwerkAPI();
    const task = await api.getTask(taskId);

    if (!task) {
      console.log(chalk.red(`Task not found: ${taskId}`));
      return;
    }

    console.log(formatTask(task));
  }

  async addTask(args) {
    const description = args.join(' ');

    if (!description) {
      console.log(chalk.red('Please provide a task description'));
      return;
    }

    // This will trigger the intent loop through the agent
    await this.session.processChatMessage(`Create a task: ${description}`);
  }

  async handleHistory(args) {
    const limit = parseInt(args[0]) || 10;
    const turns = await this.session.contextManager.getRecentTurns(this.session.context.id, limit);

    console.log(chalk.bold(`\nLast ${limit} messages:`));
    console.log();

    for (const turn of turns) {
      const roleColor = turn.role === 'user' ? chalk.cyan : chalk.green;
      const role = turn.role === 'user' ? 'You' : 'AI';

      console.log(roleColor(`${role}:`));
      console.log(turn.content);
      console.log();
    }
  }

  async handleModel(args) {
    if (!args[0]) {
      const model = this.session.modelOverride || 'default';
      console.log(chalk.gray(`Current model: ${chalk.bold(model)}`));
      return;
    }

    // Model switching would be implemented here
    console.log(chalk.yellow('Model switching not yet implemented'));
  }

  async handleNew() {
    console.log(chalk.yellow('Starting new conversation. Current conversation will be saved.'));

    const newContext = await this.session.contextManager.createContext(
      this.session.context.project_id,
      this.session.mode
    );

    this.session.context = newContext;
    console.log(chalk.green('✅ Started new conversation'));

    // Clear and show new welcome
    console.clear();
    this.session.showWelcome();
  }

  async handleSave() {
    // Context is automatically saved with each turn
    console.log(chalk.green('✅ Conversation is automatically saved'));
    console.log(chalk.gray(`Context ID: ${this.session.context.id}`));
  }
}
