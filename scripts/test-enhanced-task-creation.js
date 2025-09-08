#!/usr/bin/env node

import { TaskwerkDatabase } from '../src/db/database.js';
import { ToolExecutor } from '../src/ai/tool-executor.js';
import { TaskEnricher } from '../src/ai/task-enricher.js';
import { ConvertIntentToTaskTool } from '../src/ai/tools/intents/convert-to-task.js';

async function testEnhancedTaskCreation() {
  console.log('🧪 Testing Enhanced Task Creation Tool\n');

  // Initialize database
  const db = new TaskwerkDatabase();
  await db.connect();

  // Initialize tool executor
  const toolExecutor = new ToolExecutor({
    mode: 'agent',
    workDir: process.cwd(),
  });
  
  // Add the intent conversion tool
  toolExecutor.registry.register('convert_intent_to_task', new ConvertIntentToTaskTool({ 
    db: db.getDB(), 
    workDir: process.cwd() 
  }));

  // Get the unified add task tool (always creates rich tasks)
  const addTask = toolExecutor.registry.get('add_task');
  
  // Test 1: Rich task with all fields
  console.log('📝 Test 1: Creating a rich task with all fields...');
  try {
    const result1 = await addTask.execute({
      name: 'Fix authentication bug in login component',
      description: 'Users report being logged out unexpectedly when refreshing the page. This appears to be related to session token handling in the login component.',
      priority: 'high',
      category: 'bug',
      estimate: '2-4h',
      assignee: '@frontend-team',
      tags: ['authentication', 'frontend', 'bug', 'urgent'],
      acceptance_criteria: [
        'Users remain logged in after page refresh',
        'Session tokens properly persist',
        'Add test coverage for session persistence',
        'No regression in other auth features'
      ],
      technical_notes: 'Check JWT token expiry and refresh logic. The issue might be in src/auth/session.js around line 45.',
      dependencies: ['TASK-001', 'Review current auth flow'],
      due_date: 'next friday',
      notes: ['Customer reported this is blocking their workflow', 'Similar issue was fixed in v2.1.0'],
      context: {
        files: ['src/auth/login.js', 'src/auth/session.js'],
        urls: ['https://github.com/project/issues/123'],
        related_tasks: ['TASK-456', 'TASK-789']
      }
    });
    
    console.log('✅ Task created:', JSON.stringify(result1, null, 2));
  } catch (error) {
    console.error('❌ Error:', error.message);
  }

  // Test 2: Task enrichment from intent
  console.log('\n📝 Test 2: Testing task enrichment from intent...');
  const enricher = new TaskEnricher();
  
  const mockIntent = {
    original: 'I need to fix the login bug where users get logged out, it\'s urgent',
    description: 'Fix the login bug where users get logged out',
    type: 'action',
    svo: {
      subject: 'login bug where users get logged out',
      verb: 'fix',
      object: 'task'
    },
    commitment_level: 'explicit'
  };
  
  const mockContext = {
    current_file: 'src/auth/login.js',
    recent_files: ['src/auth/login.js', 'src/auth/session.js', 'src/api/auth.js'],
    current_branch: 'feature/auth-improvements',
    related_tasks: ['TASK-100', 'TASK-101']
  };
  
  const enrichedParams = await enricher.enrichTask(mockIntent, mockContext);
  console.log('📊 Enriched task parameters:', JSON.stringify(enrichedParams, null, 2));
  
  // Test 3: Create task from enriched params
  console.log('\n📝 Test 3: Creating task from enriched parameters...');
  try {
    const result2 = await addTask.execute(enrichedParams);
    console.log('✅ Enriched task created:', JSON.stringify(result2, null, 2));
  } catch (error) {
    console.error('❌ Error:', error.message);
  }

  // Test 4: Test intent to task conversion
  console.log('\n📝 Test 4: Testing intent to task conversion...');
  
  // First create an intent
  const IntentTaskManager = (await import('../src/ai/intent-task-manager.js')).IntentTaskManager;
  const intentManager = new IntentTaskManager(db.getDB());
  
  // Create a chat context first
  const contextId = `CHAT-${Date.now()}`;
  db.getDB().prepare('INSERT INTO chat_contexts (id, type, name, project_id) VALUES (?, ?, ?, ?)').run(
    contextId, 'agent', 'test-context', 'test-project'
  );
  
  const intent = await intentManager.createIntent({
    original: 'I need to implement user authentication with JWT tokens',
    type: 'action',
    description: 'Implement user authentication with JWT tokens',
    commitment_level: 'explicit',
    context_id: contextId,
  });
  
  console.log('📋 Created intent:', intent.id);
  
  // Now convert it to a task
  const convertTool = toolExecutor.registry.get('convert_intent_to_task');
  if (convertTool) {
    try {
      const result4 = await convertTool.execute({
        intent_id: intent.id,
        context: {
          current_file: 'src/auth/index.js',
          current_branch: 'feature/auth',
        }
      }, { db: db.getDB() });
      console.log('✅ Intent converted to task:', JSON.stringify(result4, null, 2));
    } catch (error) {
      console.error('❌ Error converting intent:', error.message);
    }
  } else {
    console.log('⚠️  Convert intent tool not available in test mode');
  }

  // Close database
  await db.close();
  console.log('\n✨ Test complete!');
}

// Run the test
testEnhancedTaskCreation().catch(console.error);