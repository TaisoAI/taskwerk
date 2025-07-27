import { readFile, readdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { Logger } from '../logging/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Registry for all Taskwerk commands with rich metadata
 */
export class CommandRegistry {
  constructor() {
    this.commands = new Map();
    this.categories = new Map();
    this.aliases = new Map();
    this.logger = new Logger('command-registry');
  }

  /**
   * Load all command metadata from the filesystem
   */
  async loadCommands() {
    try {
      const commandsDir = join(__dirname, '..', 'commands');
      await this.scanDirectory(commandsDir);

      this.logger.info('Command registry loaded', {
        commands: this.commands.size,
        categories: this.categories.size,
      });
    } catch (error) {
      this.logger.error('Failed to load commands', { error: error.message });
    }
  }

  /**
   * Recursively scan directory for metadata.json files
   */
  async scanDirectory(dir) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = join(dir, entry.name);

        if (entry.isDirectory()) {
          // Recursively scan subdirectories
          await this.scanDirectory(fullPath);
        } else if (entry.name === 'metadata.json') {
          // Load metadata file
          try {
            const content = await readFile(fullPath, 'utf8');
            const metadata = JSON.parse(content);
            this.register(metadata);
            this.logger.debug('Loaded command metadata', { command: metadata.name });
          } catch (error) {
            this.logger.error('Failed to load metadata', { file: fullPath, error: error.message });
          }
        }
      }
    } catch (error) {
      this.logger.error('Failed to scan directory', { dir, error: error.message });
    }
  }

  /**
   * Register a command with its metadata
   */
  register(metadata) {
    // Register main command
    this.commands.set(metadata.name, metadata);

    // Register category
    if (metadata.category) {
      if (!this.categories.has(metadata.category)) {
        this.categories.set(metadata.category, []);
      }
      this.categories.get(metadata.category).push(metadata.name);
    }

    // Register aliases for subcommands
    if (metadata.subcommands) {
      for (const [subName, subData] of Object.entries(metadata.subcommands)) {
        const fullName = `${metadata.name} ${subName}`;

        if (subData.aliases) {
          for (const alias of subData.aliases) {
            this.aliases.set(`${metadata.name} ${alias}`, fullName);
          }
        }
      }
    }
  }

  /**
   * Get complete command context for AI
   */
  getCommandContext() {
    const context = {
      commands: {},
      categories: {},
      capabilities: [],
    };

    // Build command summaries
    for (const [name, metadata] of this.commands) {
      context.commands[name] = {
        description: metadata.description,
        category: metadata.category,
        purpose: metadata.aiContext?.purpose,
        subcommands: metadata.subcommands ? Object.keys(metadata.subcommands) : [],
      };

      // Collect capabilities
      if (metadata.aiContext?.capabilities) {
        context.capabilities.push(...metadata.aiContext.capabilities);
      }
    }

    // Build category map
    for (const [category, commands] of this.categories) {
      context.categories[category] = commands;
    }

    return context;
  }

  /**
   * Find commands that match a given intent
   */
  findCommandsForIntent(intent) {
    const matches = [];

    for (const [name, metadata] of this.commands) {
      const score = this.scoreCommandForIntent(metadata, intent);
      if (score > 0) {
        matches.push({
          command: name,
          metadata,
          score,
          subcommands: this.findSubcommandsForIntent(metadata, intent),
        });
      }
    }

    return matches.sort((a, b) => b.score - a.score);
  }

  /**
   * Score how well a command matches an intent
   */
  scoreCommandForIntent(metadata, intent) {
    let score = 0;

    // Check if command name matches key verbs in the query
    const queryLower = intent.original.toLowerCase();
    const commandName = metadata.name.toLowerCase();

    // Direct command name match in query
    if (queryLower.includes(commandName)) {
      // Check if it's a verb at the beginning (stronger signal)
      const words = queryLower.split(/\s+/);
      if (words[0] === commandName || words[1] === commandName) {
        score += 30; // Higher score for verb position
      } else {
        score += 15; // Lower score for non-verb position
      }
    }

    // Check action match
    if (intent.action && metadata.aiContext?.purpose) {
      const purpose = metadata.aiContext.purpose.toLowerCase();
      if (purpose.includes(intent.action)) {
        score += 10;
      }
    }

    // Check target match
    if (intent.target) {
      const target = intent.target.toLowerCase();
      if (metadata.name.includes(target)) {
        score += 10;
      }
      if (metadata.description.toLowerCase().includes(target)) {
        score += 5;
      }
    }

    // Check use cases
    if (metadata.aiContext?.commonUseCases) {
      for (const useCase of metadata.aiContext.commonUseCases) {
        if (this.matchesIntent(useCase.toLowerCase(), intent)) {
          score += 8;
        }
      }
    }

    // Check capabilities
    if (metadata.aiContext?.capabilities) {
      for (const capability of metadata.aiContext.capabilities) {
        if (this.matchesIntent(capability.toLowerCase(), intent)) {
          score += 5;
        }
      }
    }

    return score;
  }

  /**
   * Find subcommands that match intent
   */
  findSubcommandsForIntent(metadata, intent) {
    if (!metadata.subcommands) {
      return [];
    }

    const matches = [];

    for (const [name, subData] of Object.entries(metadata.subcommands)) {
      let score = 0;

      const purpose = subData.aiContext?.purpose?.toLowerCase() || '';
      const description = subData.description?.toLowerCase() || '';

      if (
        intent.action &&
        (purpose.includes(intent.action) || description.includes(intent.action))
      ) {
        score += 5;
      }

      if (score > 0) {
        matches.push({ name, score, data: subData });
      }
    }

    return matches.sort((a, b) => b.score - a.score);
  }

  /**
   * Check if text matches intent
   */
  matchesIntent(text, intent) {
    if (intent.action && text.includes(intent.action)) {
      return true;
    }
    if (intent.target && text.includes(intent.target)) {
      return true;
    }

    // Check filter keywords
    for (const [key, value] of Object.entries(intent.filters || {})) {
      if (text.includes(key) || text.includes(value)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Get examples for a command
   */
  getCommandExamples(commandPath) {
    const parts = commandPath.split(' ');
    const mainCommand = this.commands.get(parts[0]);

    if (!mainCommand) {
      return [];
    }

    if (parts.length === 1) {
      // Collect all examples from subcommands
      const examples = [];
      if (mainCommand.subcommands) {
        for (const subData of Object.values(mainCommand.subcommands)) {
          if (subData.aiContext?.examples) {
            examples.push(...subData.aiContext.examples);
          }
        }
      }
      return examples;
    }

    // Get specific subcommand examples
    const subCommand = mainCommand.subcommands?.[parts[1]];
    return subCommand?.aiContext?.examples || [];
  }

  /**
   * Get related commands
   */
  getRelatedCommands(commandName) {
    const metadata = this.commands.get(commandName);
    if (!metadata) {
      return [];
    }

    const related = new Set(metadata.aiContext?.relatedCommands || []);

    // Add commands from same category
    if (metadata.category) {
      const categoryCommands = this.categories.get(metadata.category) || [];
      for (const cmd of categoryCommands) {
        if (cmd !== commandName) {
          related.add(cmd);
        }
      }
    }

    return Array.from(related);
  }

  /**
   * Generate help text for AI
   */
  generateAIHelp(commandName) {
    const metadata = this.commands.get(commandName);
    if (!metadata) {
      return null;
    }

    let help = `# ${metadata.name} - ${metadata.description}\n\n`;

    if (metadata.aiContext?.purpose) {
      help += `**Purpose**: ${metadata.aiContext.purpose}\n\n`;
    }

    if (metadata.aiContext?.capabilities) {
      help += `**Capabilities**:\n`;
      for (const cap of metadata.aiContext.capabilities) {
        help += `- ${cap}\n`;
      }
      help += '\n';
    }

    if (metadata.subcommands) {
      help += `**Subcommands**:\n`;
      for (const [name, sub] of Object.entries(metadata.subcommands)) {
        help += `- \`${metadata.name} ${name}\`: ${sub.description}\n`;
      }
      help += '\n';
    }

    const examples = this.getCommandExamples(metadata.name);
    if (examples.length > 0) {
      help += `**Examples**:\n`;
      for (const example of examples) {
        help += `- \`${example}\`\n`;
      }
    }

    return help;
  }
}
