import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CreateIntentTool } from '../../../../src/ai/tools/intents/create-intent.js';
import { createTestDatabase } from '../../../helpers/database-test-helper.js';

describe('CreateIntentTool', () => {
  let tool;
  let testDb;
  const testProjectId = 'TEST-PROJECT-1';
  const testContextId = 'CHAT-123';

  beforeEach(() => {
    testDb = createTestDatabase();
    
    // Create a test context (no projects table needed)
    testDb.db.prepare(`
      INSERT INTO chat_contexts (id, project_id, name, type, created_at) 
      VALUES (?, ?, ?, ?, ?)
    `).run(testContextId, testProjectId, 'Test Context', 'agent', new Date().toISOString());
    
    tool = new CreateIntentTool({ db: testDb.db });
  });

  afterEach(() => {
    testDb.cleanup();
  });

  describe('Tool Configuration', () => {
    it('should have correct tool properties', () => {
      expect(tool.name).toBe('create_intent');
      expect(tool.description).toBe('Create a new intent to track user goals and requests');
      expect(tool.permissions).toEqual(['modify_tasks']);
    });

    it('should have correct input schema', () => {
      const schema = tool.getParameters();
      expect(schema.type).toBe('object');
      expect(schema.required).toEqual(['context_id', 'description', 'type']);
      
      // Check property definitions
      expect(schema.properties.context_id.type).toBe('string');
      expect(schema.properties.description.type).toBe('string');
      expect(schema.properties.type.enum).toEqual(['action', 'question', 'reference']);
      expect(schema.properties.commitment_level.enum).toEqual(['explicit', 'implied', 'casual']);
      expect(schema.properties.commitment_level.default).toBe('implied');
    });
  });

  describe('Intent Creation', () => {
    it('should create a basic intent successfully', async () => {
      const params = {
        context_id: testContextId,
        description: 'Create a new task for the project',
        type: 'action',
      };

      const result = await tool.execute(params);
      
      if (!result.success) {
        console.error('Create intent failed:', result.error);
      }

      expect(result.success).toBe(true);
      expect(result.result).toMatchObject({
        context_id: testContextId,
        description: 'Create a new task for the project',
        type: 'action',
        commitment_level: 'implied',
        status: 'new',
      });
      expect(result.result.id).toBeDefined();
      expect(result.result.created_at).toBeDefined();
    });

    it('should create an intent with custom commitment level', async () => {
      const params = {
        context_id: testContextId,
        description: 'Maybe we should refactor this code',
        type: 'action',
        commitment_level: 'casual',
      };

      const result = await tool.execute(params);

      expect(result.success).toBe(true);
      expect(result.result.commitment_level).toBe('casual');
    });

    it('should create an intent with metadata', async () => {
      const params = {
        context_id: testContextId,
        description: 'Show me all tasks',
        type: 'question',
        metadata: {
          confidence: 0.85,
          action: 'list',
          target: 'tasks',
          entities: {
            filter: 'all',
          },
        },
      };

      const result = await tool.execute(params);

      expect(result.success).toBe(true);
      expect(result.result.type).toBe('question');
      
      // Verify the intent was stored with metadata
      const storedIntent = testDb.db.prepare('SELECT * FROM intent_items WHERE id = ?').get(result.result.id);
      const metadata = JSON.parse(storedIntent.metadata);
      expect(metadata.confidence).toBe(0.85);
      expect(metadata.action).toBe('list');
      expect(metadata.target).toBe('tasks');
      expect(metadata.entities.filter).toBe('all');
    });

    it('should create different types of intents', async () => {
      const types = ['action', 'question', 'reference'];
      
      for (const type of types) {
        const params = {
          context_id: testContextId,
          description: `Test ${type} intent`,
          type,
        };

        const result = await tool.execute(params);
        
        expect(result.success).toBe(true);
        expect(result.result.type).toBe(type);
      }
    });
  });

  describe('Error Handling', () => {
    it('should handle missing required fields', async () => {
      const params = {
        description: 'Missing context_id',
        type: 'action',
      };

      const result = await tool.execute(params);

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle invalid intent type', async () => {
      const params = {
        context_id: testContextId,
        description: 'Invalid type test',
        type: 'invalid_type',
      };

      // The schema validation should happen before execute
      // but let's test the execute method directly
      const result = await tool.execute(params);

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle database errors gracefully', async () => {
      // Close the database to simulate connection error
      testDb.db.close();

      const params = {
        context_id: testContextId,
        description: 'This should fail',
        type: 'action',
      };

      const result = await tool.execute(params);

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  describe('Intent Storage', () => {
    it('should store intent in database correctly', async () => {
      const params = {
        context_id: testContextId,
        description: 'Database storage test',
        type: 'action',
        commitment_level: 'explicit',
        metadata: {
          confidence: 0.95,
          source: 'test',
        },
      };

      const result = await tool.execute(params);
      
      expect(result.success).toBe(true);

      // Verify database storage
      const storedIntent = testDb.db.prepare('SELECT * FROM intent_items WHERE id = ?').get(result.result.id);
      
      expect(storedIntent).toBeDefined();
      expect(storedIntent.context_id).toBe(testContextId);
      expect(storedIntent.description).toBe('Database storage test');
      expect(storedIntent.type).toBe('action');
      expect(storedIntent.commitment_level).toBe('explicit');
      expect(storedIntent.status).toBe('new');
      
      const metadata = JSON.parse(storedIntent.metadata);
      expect(metadata.confidence).toBe(0.95);
      expect(metadata.source).toBe('test');
    });

    it('should generate unique IDs for intents', async () => {
      const ids = new Set();
      
      for (let i = 0; i < 5; i++) {
        const params = {
          context_id: testContextId,
          description: `Intent ${i}`,
          type: 'action',
        };

        const result = await tool.execute(params);
        
        expect(result.success).toBe(true);
        expect(ids.has(result.result.id)).toBe(false);
        ids.add(result.result.id);
      }
      
      expect(ids.size).toBe(5);
    });
  });

  describe('Integration with IntentTaskManager', () => {
    it('should use IntentTaskManager correctly', async () => {
      const params = {
        context_id: testContextId,
        description: 'Manager integration test',
        type: 'reference',
      };

      const result = await tool.execute(params);

      expect(result.success).toBe(true);

      // Verify we can retrieve the intent using manager methods
      const intents = await tool.intentManager.getIntents({ id: result.result.id });
      
      expect(intents).toHaveLength(1);
      expect(intents[0].description).toBe('Manager integration test');
    });
  });
});