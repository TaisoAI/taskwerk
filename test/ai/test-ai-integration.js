#!/usr/bin/env node

/**
 * Integration test for AI metadata system
 * Tests the full flow of intent extraction, command matching, and parameter extraction
 */

import { CommandRegistry } from '../../src/ai/command-registry.js';
import { IntentExtractor } from '../../src/ai/intent-extractor.js';

console.log('Testing AI Metadata Integration - Practical Tests\n');

// Initialize components
const registry = new CommandRegistry();
await registry.loadCommands();
const extractor = new IntentExtractor(registry);

// Practical test scenarios
const scenarios = [
  {
    name: 'Task Creation',
    queries: [
      'Create a task to fix the login bug',
      'Add a new high priority feature request',
      'Make a task for updating the documentation',
    ],
    validate: intent => {
      return (
        intent.suggestedCommands.some(c => c.command === 'task') &&
        (intent.command === 'task' || intent.subcommand === 'add')
      );
    },
  },
  {
    name: 'Search Operations',
    queries: ['Search for all bugs', 'Find tasks assigned to john', 'Look for high priority items'],
    validate: intent => {
      // Either search command or task list with filters
      return intent.suggestedCommands.some(c => c.command === 'search' || c.command === 'task');
    },
  },
  {
    name: 'Export Operations',
    queries: ['Export my tasks', 'Save all tasks to a file', 'Backup my data'],
    validate: intent => {
      return intent.suggestedCommands.some(c => c.command === 'export');
    },
  },
  {
    name: 'Import Operations',
    queries: ['Import from backup.json', 'Load tasks from file', 'Restore my data'],
    validate: intent => {
      return intent.suggestedCommands.some(c => c.command === 'import');
    },
  },
  {
    name: 'Parameter Extraction',
    queries: [
      'Create a high priority task called "Fix bug #123"',
      'Export tasks to output.json',
      'Search for tasks with tag bug',
    ],
    validate: intent => {
      // Should extract some parameters
      return Object.keys(intent.parameters).length > 0;
    },
  },
];

// Run scenarios
let totalPassed = 0;
let totalFailed = 0;

for (const scenario of scenarios) {
  console.log(`\n${scenario.name}:`);
  let scenarioPassed = 0;
  let scenarioFailed = 0;

  for (const query of scenario.queries) {
    const intent = await extractor.extractIntent(query);
    const passed = scenario.validate(intent);

    if (passed) {
      console.log(`  ✅ "${query}"`);
      if (intent.command) {
        console.log(
          `     → Command: ${intent.command}${intent.subcommand ? ' ' + intent.subcommand : ''}`
        );
      }
      if (intent.suggestedCommands.length > 0) {
        console.log(
          `     → Top suggestions: ${intent.suggestedCommands
            .slice(0, 3)
            .map(s => s.command)
            .join(', ')}`
        );
      }
      if (Object.keys(intent.parameters).length > 0) {
        console.log(`     → Parameters: ${JSON.stringify(intent.parameters)}`);
      }
      scenarioPassed++;
    } else {
      console.log(`  ❌ "${query}"`);
      console.log(`     → Command: ${intent.command || 'none'}`);
      console.log(`     → Suggestions: ${intent.suggestedCommands.map(s => s.command).join(', ')}`);
      scenarioFailed++;
    }
  }

  console.log(`  Scenario result: ${scenarioPassed}/${scenario.queries.length} passed`);
  totalPassed += scenarioPassed;
  totalFailed += scenarioFailed;
}

// Test command help generation
console.log('\n\nCommand Help Generation:');
const helpCommands = ['task', 'export', 'search'];
for (const cmd of helpCommands) {
  const help = registry.generateAIHelp(cmd);
  if (help) {
    console.log(`✅ Generated help for ${cmd} (${help.split('\n').length} lines)`);
  } else {
    console.log(`❌ Failed to generate help for ${cmd}`);
  }
}

// Test related commands
console.log('\n\nRelated Commands:');
const testCommands = ['task', 'export', 'import'];
for (const cmd of testCommands) {
  const related = registry.getRelatedCommands(cmd);
  console.log(`${cmd} → Related: ${related.join(', ') || 'none'}`);
}

// Summary
console.log('\n' + '='.repeat(50));
console.log(`Overall Results: ${totalPassed} passed, ${totalFailed} failed`);
console.log(`Success rate: ${((totalPassed / (totalPassed + totalFailed)) * 100).toFixed(1)}%`);
console.log('='.repeat(50));

// Exit with appropriate code
process.exit(totalFailed > 0 ? 1 : 0);
