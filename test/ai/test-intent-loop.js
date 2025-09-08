#!/usr/bin/env node

/**
 * Test script for intent loop integration
 */

import { IntentTaskExtractor } from '../../src/ai/intent-task-extractor.js';
import { IntentTaskManager } from '../../src/ai/intent-task-manager.js';
import { IntentProcessor } from '../../src/ai/intent-processor.js';
import { CommandRegistry } from '../../src/ai/command-registry.js';
import { getDatabase } from '../../src/db/database.js';
import { LLMManager } from '../../src/ai/llm-manager.js';
import { ContextManager } from '../../src/chat/context-manager.js';

console.log('Testing Intent Loop Integration\n');

// Initialize components
const db = getDatabase();
await db.connect();
const registry = new CommandRegistry();
await registry.loadCommands();
const llmManager = new LLMManager();

// Create test context
const contextManager = new ContextManager(db);
const projectId = 'test-project';
const contextId = await contextManager.generateContextId();
const context = await contextManager.createContext({
  id: contextId,
  name: 'Test Intent Loop',
  type: 'agent',
  project_id: projectId,
  first_prompt: 'Testing intent extraction',
  metadata: {
    currentTask: 'TASK-123',
    recentTasks: ['TASK-121', 'TASK-122', 'TASK-123'],
  },
});

// Test 1: Extract intents from complex prompt
console.log('Test 1: Extract multiple intents from complex prompt');
console.log('='.repeat(50));

const extractor = new IntentTaskExtractor(registry);
const prompt1 =
  'I need to fix the login bug that John reported, then update the documentation. Also, can you check if there are any similar issues? Maybe we should create a test for this.';

const intents1 = await extractor.extractIntents(prompt1, context);
console.log(`Extracted ${intents1.length} intents:`);
intents1.forEach((intent, i) => {
  console.log(`\n${i + 1}. "${intent.text}"`);
  console.log(`   Type: ${intent.type}, Commitment: ${intent.commitmentLevel}`);
  console.log(`   Command: ${intent.command || 'none'} ${intent.subcommand || ''}`);
});

// Test 2: Save intents to database
console.log('\n\nTest 2: Save intents to database');
console.log('='.repeat(50));

const manager = new IntentTaskManager(db);

// Clear any existing test intents
const existingIntents = await manager.getIntents({ context_id: context.id });
for (const intent of existingIntents) {
  await manager.updateIntentStatus(intent.id, 'stale');
}

// Save new intents
const savedIntents = [];
for (const intentData of intents1) {
  const saved = await manager.createIntent({
    context_id: context.id,
    description: intentData.text,
    type: intentData.type,
    commitment_level: intentData.commitmentLevel,
    metadata: {
      command: intentData.command,
      subcommand: intentData.subcommand,
      parameters: intentData.parameters,
    },
  });
  savedIntents.push(saved);
  console.log(`Saved: ${saved.id} - ${saved.description}`);
}

// Test 3: Process intents with IntentProcessor
console.log('\n\nTest 3: Process intents with IntentProcessor');
console.log('='.repeat(50));

const processor = new IntentProcessor(db, registry, llmManager, {
  interactive: false,
  verbose: true,
});

const result = await processor.processUserInput(prompt1, context);

console.log('\nProcessing Summary:');
console.log(result.summary);

console.log('\nExtracted Intents:');
result.intents.forEach(intent => {
  console.log(`- ${intent.id}: ${intent.description} [${intent.type}] (${intent.status})`);
});

if (result.formalizationSuggestions) {
  console.log('\nFormalization Suggestions:');
  console.log(result.formalizationSuggestions);
}

// Test 4: Pronoun resolution
console.log('\n\nTest 4: Test pronoun resolution');
console.log('='.repeat(50));

const prompt2 = 'Mark it as done and then archive it.';
const intents2 = await extractor.extractIntents(prompt2, context);

console.log(`Prompt: "${prompt2}"`);
console.log(`Context current task: ${context.currentTask}`);
console.log(`\nExtracted ${intents2.length} intents:`);
intents2.forEach((intent, i) => {
  console.log(`\n${i + 1}. "${intent.text}"`);
  if (intent.pronouns && intent.pronouns.length > 0) {
    console.log(`   Pronouns detected: ${intent.pronouns.join(', ')}`);
    if (intent.parameters && intent.parameters.id) {
      console.log(`   Resolved to: ${intent.parameters.id}`);
    }
  }
});

// Test 5: Intent statistics
console.log('\n\nTest 5: Intent statistics');
console.log('='.repeat(50));

const stats = await manager.getIntentStats(context.id);
console.log('Intent Statistics:');
console.log(`Total intents: ${stats.total}`);
console.log('\nBy Status:');
Object.entries(stats.byStatus).forEach(([status, count]) => {
  console.log(`  ${status}: ${count}`);
});
console.log('\nBy Type:');
Object.entries(stats.byType).forEach(([type, count]) => {
  console.log(`  ${type}: ${count}`);
});

// Cleanup
console.log('\n\nCleanup: Marking test intents as stale...');
const activeIntents = await manager.getActiveIntents(context.id);
for (const intent of activeIntents) {
  await manager.updateIntentStatus(intent.id, 'stale');
}

console.log('\nIntent loop test completed!');
await db.close();
process.exit(0);
