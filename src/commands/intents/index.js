import { Command } from 'commander';
import { TaskwerkAPI } from '../../api/taskwerk-api.js';
import { Logger } from '../../logging/logger.js';
import { IntentTaskManager } from '../../ai/intent-task-manager.js';

// Status emoji mapping
const statusEmoji = {
  new: '🆕 New',
  acknowledged: '👁️ Ack',
  resolved: '✅ Done',
  stale: '🕰️ Stale',
};

// Type emoji mapping
const typeEmoji = {
  action: '⚡ Action',
  question: '❓ Question',
  reference: '📎 Reference',
};

// Format a single intent for display
function formatIntent(intent, verbose = false) {
  const status = statusEmoji[intent.status] || intent.status;
  const type = typeEmoji[intent.type] || intent.type;
  const created = new Date(intent.created_at).toLocaleString();

  let output = `\n${intent.id} - ${status} - ${type}`;
  output += `\n📝 ${intent.description}`;
  output += `\n⏰ Created: ${created}`;

  if (intent.commitment_level) {
    output += `\n💪 Commitment: ${intent.commitment_level}`;
  }

  if (verbose && intent.metadata && Object.keys(intent.metadata).length > 0) {
    output += `\n📊 Metadata: ${JSON.stringify(intent.metadata, null, 2)}`;
  }

  return output;
}

export function intentsCommand() {
  const intents = new Command('intents');

  intents
    .description('Manage intent items - track and convert user requests')
    .option('-c, --context <id>', 'Filter by context ID')
    .option('-s, --status <status>', 'Filter by status (new, acknowledged, resolved, stale)')
    .option('-t, --type <type>', 'Filter by type (action, question, reference)')
    .option('--limit <number>', 'Limit number of results', '20')
    .option('--all', 'Show all intents including stale ones')
    .option('--format <format>', 'Output format (table, json)', 'table')
    .addHelpText(
      'after',
      `
Examples:
  $ twrk intents                      # List active intents
  $ twrk intents --all                # List all intents including stale
  $ twrk intents --status new         # List only new intents
  $ twrk intents --type action        # List only action intents

Subcommands:
  $ twrk intents list                 # List intents (default)
  $ twrk intents show <id>            # Show intent details
  $ twrk intents resolve <id>         # Mark intent as resolved
  $ twrk intents stale <id>           # Mark intent as stale
  $ twrk intents convert <id>         # Convert intent to task
  $ twrk intents stats                # Show intent statistics`
    )
    .action(async options => {
      // Default action is to list intents
      await listIntents(options);
    });

  // List subcommand
  intents
    .command('list')
    .description('List intent items')
    .option('-c, --context <id>', 'Filter by context ID')
    .option('-s, --status <status>', 'Filter by status')
    .option('-t, --type <type>', 'Filter by type')
    .option('--limit <number>', 'Limit number of results', '20')
    .option('--all', 'Show all intents including stale ones')
    .option('--format <format>', 'Output format (table, json)', 'table')
    .action(listIntents);

  // Show subcommand
  intents
    .command('show <id>')
    .description('Show detailed information about an intent')
    .option('-v, --verbose', 'Show additional details including metadata')
    .action(async (id, options) => {
      const logger = new Logger('intents-show');

      try {
        const api = new TaskwerkAPI();
        const db = api.getDatabase();
        const intentManager = new IntentTaskManager(db);

        const intent = intentManager.getIntent(id);
        console.log(formatIntent(intent, options.verbose));

        // Show parent chain if exists
        if (intent.parent_intent_id) {
          console.log('\n📍 Intent Chain:');
          const chain = await intentManager.getIntentChain(id);
          chain.forEach((item, idx) => {
            const prefix = idx === chain.length - 1 ? '└─' : '├─';
            console.log(`  ${prefix} ${item.id}: ${item.description}`);
          });
        }

        // Show related task if converted
        if (intent.status === 'resolved') {
          const tasks = db.prepare('SELECT id, name FROM tasks WHERE intent_group_id = ?').all(id);

          if (tasks.length > 0) {
            console.log('\n✅ Converted to tasks:');
            tasks.forEach(task => {
              console.log(`  └─ ${task.id}: ${task.name}`);
            });
          }
        }
      } catch (error) {
        logger.error('Failed to show intent', error);
        console.error('❌ Failed to show intent:', error.message);
        process.exit(1);
      }
    });

  // Resolve subcommand
  intents
    .command('resolve <id>')
    .description('Mark an intent as resolved')
    .action(async id => {
      const logger = new Logger('intents-resolve');

      try {
        const api = new TaskwerkAPI();
        const db = api.getDatabase();
        const intentManager = new IntentTaskManager(db);

        const intent = await intentManager.updateIntentStatus(id, 'resolved');
        console.log(`✅ Intent ${id} marked as resolved`);
        console.log(formatIntent(intent));
      } catch (error) {
        logger.error('Failed to resolve intent', error);
        console.error('❌ Failed to resolve intent:', error.message);
        process.exit(1);
      }
    });

  // Stale subcommand
  intents
    .command('stale <id>')
    .description('Mark an intent as stale (soft archive)')
    .action(async id => {
      const logger = new Logger('intents-stale');

      try {
        const api = new TaskwerkAPI();
        const db = api.getDatabase();
        const intentManager = new IntentTaskManager(db);

        const intent = await intentManager.updateIntentStatus(id, 'stale');
        console.log(`🕰️ Intent ${id} marked as stale`);
        console.log(formatIntent(intent));
      } catch (error) {
        logger.error('Failed to mark intent as stale', error);
        console.error('❌ Failed to mark intent as stale:', error.message);
        process.exit(1);
      }
    });

  // Convert subcommand
  intents
    .command('convert <id>')
    .description('Convert an intent to a task')
    .option('-n, --name <name>', 'Task name (defaults to intent description)')
    .option('-d, --description <desc>', 'Task description')
    .option('-p, --priority <level>', 'Task priority (low, medium, high)', 'medium')
    .option('-a, --assignee <name>', 'Assign task to user')
    .action(async (id, options) => {
      const logger = new Logger('intents-convert');

      try {
        const api = new TaskwerkAPI();
        const db = api.getDatabase();
        const intentManager = new IntentTaskManager(db);

        const taskData = {
          name: options.name,
          description: options.description,
          priority: options.priority,
          assignee: options.assignee,
        };

        const task = await intentManager.convertToTask(id, taskData);
        console.log(`✅ Intent ${id} converted to task ${task.id}`);
        console.log(`\n📋 Task: ${task.name}`);
        console.log(`   Status: ${task.status}`);
        console.log(`   Priority: ${task.priority}`);
        if (task.assignee) {
          console.log(`   Assignee: ${task.assignee}`);
        }
      } catch (error) {
        logger.error('Failed to convert intent', error);
        console.error('❌ Failed to convert intent:', error.message);
        process.exit(1);
      }
    });

  // Stats subcommand
  intents
    .command('stats')
    .description('Show intent statistics')
    .option('-c, --context <id>', 'Show stats for specific context')
    .action(async options => {
      const logger = new Logger('intents-stats');

      try {
        const api = new TaskwerkAPI();
        const db = api.getDatabase();
        const intentManager = new IntentTaskManager(db);

        // Get all contexts or specific one
        let contexts;
        if (options.context) {
          contexts = [{ id: options.context }];
        } else {
          contexts = db.prepare('SELECT DISTINCT context_id as id FROM intent_items').all();
        }

        console.log('📊 Intent Statistics\n');

        const totalStats = {
          total: 0,
          new_count: 0,
          acknowledged_count: 0,
          resolved_count: 0,
          stale_count: 0,
          action_count: 0,
          question_count: 0,
          reference_count: 0,
        };

        for (const context of contexts) {
          const stats = await intentManager.getIntentStats(context.id);

          // Aggregate totals
          totalStats.total += stats.total;
          totalStats.new_count += stats.new_count;
          totalStats.acknowledged_count += stats.acknowledged_count;
          totalStats.resolved_count += stats.resolved_count;
          totalStats.stale_count += stats.stale_count;
          totalStats.action_count += stats.action_count;
          totalStats.question_count += stats.question_count;
          totalStats.reference_count += stats.reference_count;

          if (!options.context) {
            console.log(`Context: ${context.id}`);
            displayStats(stats);
            console.log('');
          }
        }

        if (options.context) {
          console.log(`Context: ${options.context}`);
          displayStats(totalStats);
        } else {
          console.log('─'.repeat(40));
          console.log('Total across all contexts:');
          displayStats(totalStats);
        }
      } catch (error) {
        logger.error('Failed to get intent stats', error);
        console.error('❌ Failed to get intent stats:', error.message);
        process.exit(1);
      }
    });

  return intents;
}

// Helper function to list intents
async function listIntents(options) {
  const logger = new Logger('intents-list');

  try {
    const api = new TaskwerkAPI();
    const db = api.getDatabase();
    const intentManager = new IntentTaskManager(db);

    // Build filters
    const filters = {
      limit: parseInt(options.limit) || 20,
    };

    if (options.context) {
      filters.context_id = options.context;
    }

    if (options.status) {
      filters.status = options.status;
    } else if (!options.all) {
      // By default, exclude stale intents
      filters.status = ['new', 'acknowledged'];
    }

    if (options.type) {
      filters.type = options.type;
    }

    const intents = await intentManager.getIntents(filters);

    if (intents.length === 0) {
      console.log('📭 No intents found');
      return;
    }

    // Handle different output formats
    if (options.format === 'json') {
      console.log(JSON.stringify(intents, null, 2));
      return;
    }

    // Table format
    console.log(`📋 Intents${options.all ? ' (including stale)' : ''}\n`);

    // Group by context if not filtered
    if (!options.context) {
      const byContext = {};
      intents.forEach(intent => {
        if (!byContext[intent.context_id]) {
          byContext[intent.context_id] = [];
        }
        byContext[intent.context_id].push(intent);
      });

      Object.entries(byContext).forEach(([contextId, contextIntents]) => {
        console.log(`\nContext: ${contextId}`);
        console.log('─'.repeat(60));
        displayIntentTable(contextIntents);
      });
    } else {
      displayIntentTable(intents);
    }

    console.log(`\n📊 Showing ${intents.length} intent${intents.length !== 1 ? 's' : ''}`);

    if (!options.all && intents.length >= parseInt(options.limit)) {
      console.log(`💡 Use --all to see all intents or --limit <number> to see more`);
    }
  } catch (error) {
    logger.error('Failed to list intents', error);
    console.error('❌ Failed to list intents:', error.message);
    process.exit(1);
  }
}

// Helper function to display intent table
function displayIntentTable(intents) {
  // Calculate column widths
  const widths = {
    id: 10,
    status: 10,
    type: 12,
    description: 40,
    created: 19,
  };

  // Adjust description width based on terminal
  const terminalWidth = process.stdout.columns || 80;
  const fixedWidth = widths.id + widths.status + widths.type + widths.created + 4;
  const availableWidth = terminalWidth - fixedWidth;
  widths.description = Math.max(20, Math.min(60, availableWidth));

  // Header
  const header = [
    'ID'.padEnd(widths.id),
    'Status'.padEnd(widths.status),
    'Type'.padEnd(widths.type),
    'Description'.padEnd(widths.description),
    'Created'.padEnd(widths.created),
  ].join(' ');

  console.log(header);
  console.log('─'.repeat(header.length));

  // Rows
  intents.forEach(intent => {
    const row = [
      intent.id.padEnd(widths.id),
      (statusEmoji[intent.status] || intent.status).padEnd(widths.status),
      (typeEmoji[intent.type] || intent.type).padEnd(widths.type),
      intent.description.slice(0, widths.description - 3).padEnd(widths.description),
      new Date(intent.created_at).toLocaleString().padEnd(widths.created),
    ].join(' ');

    console.log(row);
  });
}

// Helper function to display stats
function displayStats(stats) {
  console.log(`  Total intents: ${stats.total}`);
  console.log(`  By Status:`);
  console.log(`    🆕 New: ${stats.new_count}`);
  console.log(`    👁️ Acknowledged: ${stats.acknowledged_count}`);
  console.log(`    ✅ Resolved: ${stats.resolved_count}`);
  console.log(`    🕰️ Stale: ${stats.stale_count}`);
  console.log(`  By Type:`);
  console.log(`    ⚡ Action: ${stats.action_count}`);
  console.log(`    ❓ Question: ${stats.question_count}`);
  console.log(`    📎 Reference: ${stats.reference_count}`);
}
