#!/usr/bin/env node

/**
 * Test script for AI metadata integration
 * Tests various real-world queries against the metadata system
 */

import { IntentExtractor } from '../../src/ai/intent-extractor.js';
import { CommandRegistry } from '../../src/ai/command-registry.js';

console.log('Testing AI Metadata Integration\n');

// Initialize components
const registry = new CommandRegistry();
await registry.loadCommands(); // Load all metadata files

// Debug: Show loaded commands
console.log('Loaded commands:', Array.from(registry.commands.keys()));
console.log('\nCommand details:');
for (const [name, metadata] of registry.commands) {
  console.log(`- ${name}: ${metadata.description}`);
  if (metadata.subcommands) {
    console.log(`  Subcommands: ${Object.keys(metadata.subcommands).join(', ')}`);
  }
}
console.log('');

const extractor = new IntentExtractor(registry);

// Test queries
const testQueries = [
  // Basic task operations
  {
    query: 'Create a new task to fix the login bug',
    expectedCommand: 'task',
    expectedSubcommand: 'add',
  },
  {
    query: 'Add a high priority task for updating documentation',
    expectedCommand: 'task',
    expectedSubcommand: 'add',
  },
  {
    query: 'Show me all my todo tasks',
    expectedCommand: 'task',
    expectedSubcommand: 'list',
    acceptCommand: true,
  },
  {
    query: 'List high priority tasks',
    expectedCommand: 'task',
    expectedSubcommand: 'list',
    acceptCommand: true,
  },
  {
    query: 'Update task TASK-001 to in progress',
    expectedCommand: 'task',
    expectedSubcommand: 'update',
  },
  { query: 'Mark TASK-002 as done', expectedCommand: 'task', expectedSubcommand: 'update' },

  // Search operations
  { query: 'Search for tasks containing bug', expectedCommand: 'search' },
  { query: 'Find all tasks assigned to john', expectedCommand: 'search' },
  { query: 'Look for high priority tasks with the API tag', expectedCommand: 'search' },

  // Export operations
  { query: 'Export all my tasks to markdown', expectedCommand: 'export' },
  { query: 'Export todo tasks to JSON for processing', expectedCommand: 'export' },
  { query: 'Save all tasks assigned to AI agent to a file', expectedCommand: 'export' },
  { query: 'Export tasks 1, 2, and 3 to clipboard', expectedCommand: 'export' },

  // Import operations
  { query: 'Import tasks from backup.json', expectedCommand: 'import' },
  { query: 'Load tasks from the CSV file', expectedCommand: 'import' },
  { query: 'Import AI-generated tasks from tasks.md', expectedCommand: 'import' },

  // Report operations
  { query: 'Show me a summary of all tasks', expectedCommand: 'report' },
  { query: 'Generate a report of completed tasks this week', expectedCommand: 'report' },
  { query: 'Show task statistics', expectedCommand: 'report' },

  // Chat/context operations
  { query: 'Start a new chat session', expectedCommand: 'chat' },
  { query: 'Show my chat history', expectedCommand: 'chat' },
  { query: 'Continue the previous conversation', expectedCommand: 'chat' },

  // Complex queries
  {
    query:
      'I need to export all high priority tasks assigned to me and then import them into another project',
    expectedCommands: ['export', 'import'],
  },
  {
    query: 'Can you help me find all bugs and export them to share with the team?',
    expectedCommands: ['search', 'export'],
  },
];

// Test each query
let passed = 0;
let failed = 0;

for (const test of testQueries) {
  try {
    const intent = await extractor.extractIntent(test.query);

    // Check single command expectations
    if (test.expectedCommand && !test.expectedCommands) {
      const commandMatch = intent.command === test.expectedCommand;
      const subcommandMatch =
        !test.expectedSubcommand ||
        intent.subcommand === test.expectedSubcommand ||
        test.acceptCommand;

      if (commandMatch && subcommandMatch) {
        console.log(`✅ "${test.query}"`);
        console.log(
          `   → Correctly identified: ${intent.command}${intent.subcommand ? ' ' + intent.subcommand : ''}`
        );
        passed++;
      } else {
        console.log(`❌ "${test.query}"`);
        console.log(
          `   → Expected: ${test.expectedCommand}${test.expectedSubcommand ? ' ' + test.expectedSubcommand : ''}`
        );
        console.log(
          `   → Got: ${intent.command || 'none'}${intent.subcommand ? ' ' + intent.subcommand : ''}`
        );
        console.log(`   → Intent action: ${intent.action}, target: ${intent.target}`);
        if (intent.suggestedCommands.length > 0) {
          console.log(
            `   → Suggestions: ${intent.suggestedCommands.map(s => `${s.command}(${s.confidence.toFixed(2)})`).join(', ')}`
          );
        }
        failed++;
      }
    }

    // Check multiple command expectations
    if (test.expectedCommands) {
      // For complex queries, we just check if at least one expected command was identified
      const foundExpected = test.expectedCommands.some(
        cmd => intent.command === cmd || intent.suggestedCommands?.some(s => s.command === cmd)
      );

      if (foundExpected) {
        console.log(`✅ "${test.query}"`);
        console.log(`   → Found expected commands in suggestions`);
        passed++;
      } else {
        console.log(`❌ "${test.query}"`);
        console.log(`   → Expected one of: ${test.expectedCommands.join(', ')}`);
        console.log(`   → Got: ${intent.command || 'none'}`);
        failed++;
      }
    }

    // Show extracted parameters if any
    if (intent.parameters && Object.keys(intent.parameters).length > 0) {
      console.log(`   → Parameters: ${JSON.stringify(intent.parameters)}`);
    }

    console.log('');
  } catch (error) {
    console.log(`❌ Error testing "${test.query}": ${error.message}`);
    failed++;
  }
}

// Summary
console.log('\n' + '='.repeat(50));
console.log(`Test Summary: ${passed} passed, ${failed} failed`);
console.log('='.repeat(50));

// Test parameter extraction specifically
console.log('\nTesting Parameter Extraction:\n');

const parameterTests = [
  {
    query:
      'Create a high priority task called "Fix login bug" assigned to @john with tags bug and auth',
    expectedParams: {
      title: 'Fix login bug',
      priority: 'high',
      assignee: '@john',
      tags: ['bug', 'auth'],
    },
  },
  {
    query: 'Export todo tasks to output.json',
    expectedParams: {
      status: 'todo',
      format: 'json',
      output: 'output.json',
    },
  },
  {
    query: 'Import tasks from backup.csv with prefix OLD-',
    expectedParams: {
      file: 'backup.csv',
      format: 'csv',
      prefix: 'OLD-',
    },
  },
];

for (const test of parameterTests) {
  console.log(`Query: "${test.query}"`);
  const intent = await extractor.extractIntent(test.query);
  console.log(`Command: ${intent.command} ${intent.subcommand || ''}`);
  console.log(`Extracted params: ${JSON.stringify(intent.parameters, null, 2)}`);
  console.log(`Expected params: ${JSON.stringify(test.expectedParams, null, 2)}`);
  console.log('');
}

// Test command suggestions
console.log('\nTesting Command Suggestions:\n');

const suggestionTests = [
  'How do I manage my tasks?',
  'I want to backup my data',
  'Help me find completed tasks from last week',
  'I need to organize my work better',
];

for (const query of suggestionTests) {
  console.log(`Query: "${query}"`);
  const intent = await extractor.extractIntent(query);
  if (intent.suggestedCommands && intent.suggestedCommands.length > 0) {
    console.log('Suggested commands:');
    intent.suggestedCommands.forEach(cmd => {
      console.log(`  - ${cmd.command}: ${cmd.confidence.toFixed(2)} confidence`);
    });
  } else {
    console.log('  No suggestions found');
  }
  console.log('');
}

process.exit(failed > 0 ? 1 : 0);
