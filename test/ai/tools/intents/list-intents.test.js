import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ListIntentsTool } from '../../../../src/ai/tools/intents/list-intents.js';
import { CreateIntentTool } from '../../../../src/ai/tools/intents/create-intent.js';
import { createTestDatabase } from '../../../helpers/database-test-helper.js';

describe('ListIntentsTool', () => {
  let listTool;
  let createTool;
  let testDb;
  const testProjectId = 'TEST-PROJECT-LIST';
  const testContextId = 'CHAT-456';

  beforeEach(() => {
    testDb = createTestDatabase();

    // Create a test context
    testDb.db
      .prepare(
        `
      INSERT INTO chat_contexts (id, project_id, name, type, created_at) 
      VALUES (?, ?, ?, ?, ?)
    `
      )
      .run(
        testContextId,
        testProjectId,
        'Test Context for List',
        'agent',
        new Date().toISOString()
      );

    listTool = new ListIntentsTool({ db: testDb.db });
    createTool = new CreateIntentTool({ db: testDb.db });
  });

  afterEach(() => {
    testDb.cleanup();
  });

  describe('Tool Configuration', () => {
    it('should have correct tool properties', () => {
      expect(listTool.name).toBe('list_intents');
      expect(listTool.description).toBe('List intents for a given context with optional filtering');
      expect(listTool.permissions).toEqual(['read_files']);
    });

    it('should have correct input schema', () => {
      const schema = listTool.getParameters();
      expect(schema.type).toBe('object');
      expect(schema.required).toEqual(['context_id']);

      // Check property definitions
      expect(schema.properties.context_id.type).toBe('string');
      expect(schema.properties.status.enum).toEqual(['new', 'acknowledged', 'resolved', 'stale']);
      expect(schema.properties.type.enum).toEqual(['action', 'question', 'reference']);
      expect(schema.properties.limit.default).toBe(20);
      expect(schema.properties.include_archived.default).toBe(false);
    });
  });

  describe('Basic Listing', () => {
    beforeEach(async () => {
      // Create test intents
      await createTool.execute({
        context_id: testContextId,
        description: 'First intent',
        type: 'action',
      });

      await createTool.execute({
        context_id: testContextId,
        description: 'Second intent',
        type: 'question',
      });

      await createTool.execute({
        context_id: testContextId,
        description: 'Third intent',
        type: 'reference',
      });

      // Create a different context first
      const differentContextId = 'CHAT-999';
      testDb.db
        .prepare(
          `
        INSERT INTO chat_contexts (id, project_id, name, type, created_at) 
        VALUES (?, ?, ?, ?, ?)
      `
        )
        .run(
          differentContextId,
          testProjectId,
          'Different Context',
          'agent',
          new Date().toISOString()
        );

      // Create intent for different context
      await createTool.execute({
        context_id: differentContextId,
        description: 'Different context intent',
        type: 'action',
      });
    });

    it('should list all intents for a context', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(true);
      expect(result.result.count).toBe(3);
      expect(result.result.intents).toHaveLength(3);

      // Verify all intents belong to the correct context
      result.result.intents.forEach(intent => {
        expect(intent.context_id).toBe(testContextId);
      });
    });

    it('should not include intents from other contexts', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(true);
      expect(result.result.intents.every(i => i.context_id === testContextId)).toBe(true);
      expect(result.result.intents.some(i => i.description === 'Different context intent')).toBe(
        false
      );
    });

    it('should return empty list for non-existent context', async () => {
      const result = await listTool.execute({
        context_id: 'non-existent-context',
      });

      expect(result.success).toBe(true);
      expect(result.result.count).toBe(0);
      expect(result.result.intents).toHaveLength(0);
    });
  });

  describe('Filtering', () => {
    beforeEach(async () => {
      // Create various intents for filtering tests
      await createTool.execute({
        context_id: testContextId,
        description: 'Action intent 1',
        type: 'action',
      });

      await createTool.execute({
        context_id: testContextId,
        description: 'Action intent 2',
        type: 'action',
      });

      await createTool.execute({
        context_id: testContextId,
        description: 'Question intent',
        type: 'question',
      });

      await createTool.execute({
        context_id: testContextId,
        description: 'Reference intent',
        type: 'reference',
      });

      // Update one intent to resolved status
      const intents = await listTool.intentManager.getIntents({ context_id: testContextId });
      await listTool.intentManager.updateIntentStatus(intents[0].id, 'resolved');

      // Archive one intent
      await listTool.intentManager.updateIntentStatus(intents[1].id, 'stale');
    });

    it('should filter by type', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        type: 'action',
      });

      expect(result.success).toBe(true);
      expect(result.result.intents.every(i => i.type === 'action')).toBe(true);
    });

    it('should filter by status', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        status: 'resolved',
      });

      expect(result.success).toBe(true);
      expect(result.result.count).toBe(1);
      expect(result.result.intents[0].status).toBe('resolved');
    });

    it('should exclude archived intents by default', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(true);
      expect(result.result.intents.every(i => i.status !== 'stale')).toBe(true);
    });

    it('should include archived intents when requested', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        include_archived: true,
      });

      expect(result.success).toBe(true);
      expect(result.result.intents.some(i => i.status === 'stale')).toBe(true);
    });

    it('should respect limit parameter', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        limit: 2,
      });

      expect(result.success).toBe(true);
      expect(result.result.intents.length).toBeLessThanOrEqual(2);
    });

    it('should combine multiple filters', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        type: 'action',
        status: 'new',
        limit: 10,
      });

      expect(result.success).toBe(true);
      expect(
        result.result.intents.every(
          i => i.type === 'action' && i.status === 'new' && i.context_id === testContextId
        )
      ).toBe(true);
    });
  });

  describe('Return Format', () => {
    beforeEach(async () => {
      await createTool.execute({
        context_id: testContextId,
        description: 'Test intent with metadata',
        type: 'action',
        commitment_level: 'explicit',
        metadata: {
          confidence: 0.9,
          source: 'test',
        },
      });
    });

    it('should return all required intent fields', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(true);
      expect(result.result.intents).toHaveLength(1);

      const intent = result.result.intents[0];
      expect(intent).toHaveProperty('id');
      expect(intent).toHaveProperty('context_id');
      expect(intent).toHaveProperty('description');
      expect(intent).toHaveProperty('type');
      expect(intent).toHaveProperty('commitment_level');
      expect(intent).toHaveProperty('status');
      expect(intent).toHaveProperty('parent_intent_id');
      expect(intent).toHaveProperty('metadata');
      expect(intent).toHaveProperty('created_at');
      expect(intent).toHaveProperty('updated_at');
    });

    it('should preserve metadata in results', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(true);
      const intent = result.result.intents[0];
      expect(intent.metadata.confidence).toBe(0.9);
      expect(intent.metadata.source).toBe('test');
    });
  });

  describe('Error Handling', () => {
    it('should handle missing context_id', async () => {
      const result = await listTool.execute({});

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle database errors gracefully', async () => {
      // Close the database to simulate connection error
      testDb.db.close();

      const result = await listTool.execute({
        context_id: testContextId,
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle invalid filter values gracefully', async () => {
      const result = await listTool.execute({
        context_id: testContextId,
        status: 'invalid_status',
      });

      // Should still work but filter won't match anything
      expect(result.success).toBe(true);
      expect(result.result.count).toBe(0);
    });
  });

  describe('Performance', () => {
    it('should handle large numbers of intents efficiently', async () => {
      // Create many intents sequentially to avoid ID conflicts
      for (let i = 0; i < 50; i++) {
        await createTool.execute({
          context_id: testContextId,
          description: `Performance test intent ${i}`,
          type: i % 3 === 0 ? 'action' : i % 3 === 1 ? 'question' : 'reference',
        });
      }

      const startTime = Date.now();
      const result = await listTool.execute({
        context_id: testContextId,
        limit: 20,
      });
      const duration = Date.now() - startTime;

      expect(result.success).toBe(true);
      expect(result.result.intents).toHaveLength(20);
      expect(duration).toBeLessThan(100); // Should be fast
    });
  });
});
