import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { UpdateIntentTool } from '../../../../src/ai/tools/intents/update-intent.js';
import { CreateIntentTool } from '../../../../src/ai/tools/intents/create-intent.js';
import { createTestDatabase } from '../../../helpers/database-test-helper.js';

describe('UpdateIntentTool', () => {
  let updateTool;
  let createTool;
  let testDb;
  let testIntentId;
  const testProjectId = 'TEST-PROJECT-UPDATE';
  const testContextId = 'CHAT-789';

  beforeEach(async () => {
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
        'Test Context for Update',
        'agent',
        new Date().toISOString()
      );

    updateTool = new UpdateIntentTool({ db: testDb.db });
    createTool = new CreateIntentTool({ db: testDb.db });

    // Create a test intent to update
    const createResult = await createTool.execute({
      context_id: testContextId,
      description: 'Original description',
      type: 'action',
      commitment_level: 'implied',
      metadata: {
        original: 'metadata',
        confidence: 0.5,
      },
    });

    testIntentId = createResult.result.id;
  });

  afterEach(() => {
    testDb.cleanup();
  });

  describe('Tool Configuration', () => {
    it('should have correct tool properties', () => {
      expect(updateTool.name).toBe('update_intent');
      expect(updateTool.description).toBe('Update an existing intent status or metadata');
      expect(updateTool.permissions).toEqual(['modify_tasks']);
    });

    it('should have correct input schema', () => {
      const schema = updateTool.getParameters();
      expect(schema.type).toBe('object');
      expect(schema.required).toEqual(['intent_id']);

      // Check property definitions
      expect(schema.properties.intent_id.type).toBe('string');
      expect(schema.properties.status.enum).toEqual(['new', 'acknowledged', 'resolved', 'stale']);
      expect(schema.properties.commitment_level.enum).toEqual(['explicit', 'implied', 'casual']);
      expect(schema.properties.metadata.type).toBe('object');
      expect(schema.properties.description.type).toBe('string');
    });
  });

  describe('Status Updates', () => {
    it('should update intent status successfully', async () => {
      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'acknowledged',
      });

      expect(result.success).toBe(true);
      expect(result.result.status).toBe('acknowledged');
      expect(result.result.id).toBe(testIntentId);
    });

    it('should update status through lifecycle', async () => {
      const statuses = ['acknowledged', 'resolved', 'stale'];

      for (const status of statuses) {
        const result = await updateTool.execute({
          intent_id: testIntentId,
          status,
        });

        expect(result.success).toBe(true);
        expect(result.result.status).toBe(status);

        // Verify in database
        const stored = testDb.db
          .prepare('SELECT status FROM intent_items WHERE id = ?')
          .get(testIntentId);
        expect(stored.status).toBe(status);
      }
    });
  });

  describe('Metadata Updates', () => {
    it('should update metadata successfully', async () => {
      const newMetadata = {
        confidence: 0.9,
        updated: true,
        notes: 'Updated metadata',
      };

      const result = await updateTool.execute({
        intent_id: testIntentId,
        metadata: newMetadata,
      });

      expect(result.success).toBe(true);
      expect(result.result.metadata).toMatchObject(newMetadata);
    });

    it('should merge metadata updates', async () => {
      // First update
      await updateTool.execute({
        intent_id: testIntentId,
        metadata: {
          newField: 'value',
          confidence: 0.7,
        },
      });

      // Second update
      const result = await updateTool.execute({
        intent_id: testIntentId,
        metadata: {
          anotherField: 'another value',
          confidence: 0.8,
        },
      });

      expect(result.success).toBe(true);
      expect(result.result.metadata).toMatchObject({
        original: 'metadata', // Original preserved
        newField: 'value', // From first update
        anotherField: 'another value', // From second update
        confidence: 0.8, // Updated value
      });
    });
  });

  describe('Field Updates', () => {
    it('should update description', async () => {
      const result = await updateTool.execute({
        intent_id: testIntentId,
        description: 'Updated description',
      });

      expect(result.success).toBe(true);
      expect(result.result.description).toBe('Updated description');
    });

    it('should update commitment level', async () => {
      const result = await updateTool.execute({
        intent_id: testIntentId,
        commitment_level: 'explicit',
      });

      expect(result.success).toBe(true);
      expect(result.result.commitment_level).toBe('explicit');
    });

    it('should update multiple fields at once', async () => {
      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'resolved',
        description: 'Completely updated',
        commitment_level: 'casual',
        metadata: {
          resolution: 'completed successfully',
        },
      });

      expect(result.success).toBe(true);
      expect(result.result).toMatchObject({
        status: 'resolved',
        description: 'Completely updated',
        commitment_level: 'casual',
      });
      expect(result.result.metadata.resolution).toBe('completed successfully');
    });
  });

  describe('Error Handling', () => {
    it('should handle missing intent_id', async () => {
      const result = await updateTool.execute({
        status: 'acknowledged',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle non-existent intent', async () => {
      const result = await updateTool.execute({
        intent_id: 'non-existent-id',
        status: 'resolved',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle database errors gracefully', async () => {
      // Close the database to simulate connection error
      testDb.db.close();

      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'resolved',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle invalid status values', async () => {
      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'invalid_status',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  describe('Update Validation', () => {
    it('should preserve unchanged fields', async () => {
      const originalIntent = await updateTool.intentManager.getIntents({ id: testIntentId });
      const original = originalIntent[0];

      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'acknowledged',
      });

      expect(result.success).toBe(true);
      expect(result.result.description).toBe(original.description);
      expect(result.result.type).toBe(original.type);
      expect(result.result.context_id).toBe(original.context_id);
    });

    it('should update timestamp on changes', async () => {
      const originalIntent = await updateTool.intentManager.getIntents({ id: testIntentId });
      const originalUpdatedAt = originalIntent[0].updated_at;

      // Wait to ensure timestamp difference (SQLite timestamp resolution)
      await new Promise(resolve => setTimeout(resolve, 1100));

      const result = await updateTool.execute({
        intent_id: testIntentId,
        status: 'acknowledged',
      });

      expect(result.success).toBe(true);
      expect(result.result.updated_at).not.toBe(originalUpdatedAt);
    });
  });

  describe('Integration Tests', () => {
    it('should work with intent workflow', async () => {
      // Create workflow test context
      const workflowContextId = 'CHAT-1000';
      testDb.db
        .prepare(
          `
        INSERT INTO chat_contexts (id, project_id, name, type, created_at) 
        VALUES (?, ?, ?, ?, ?)
      `
        )
        .run(
          workflowContextId,
          testProjectId,
          'Workflow Test Context',
          'agent',
          new Date().toISOString()
        );

      // Create multiple related intents
      const parentResult = await createTool.execute({
        context_id: workflowContextId,
        description: 'Parent intent',
        type: 'action',
      });

      const childResult = await createTool.execute({
        context_id: workflowContextId,
        description: 'Child intent',
        type: 'action',
        metadata: {
          parent_intent_id: parentResult.result.id,
        },
      });

      // Update parent to resolved
      await updateTool.execute({
        intent_id: parentResult.result.id,
        status: 'resolved',
      });

      // Update child with reference to parent resolution
      const result = await updateTool.execute({
        intent_id: childResult.result.id,
        status: 'resolved',
        metadata: {
          resolved_with_parent: true,
          parent_id: parentResult.result.id,
        },
      });

      expect(result.success).toBe(true);
      expect(result.result.metadata.resolved_with_parent).toBe(true);
    });

    it('should handle concurrent updates', async () => {
      // Simulate concurrent updates
      const updates = [
        updateTool.execute({
          intent_id: testIntentId,
          metadata: { field1: 'value1' },
        }),
        updateTool.execute({
          intent_id: testIntentId,
          metadata: { field2: 'value2' },
        }),
      ];

      const results = await Promise.all(updates);

      // Both should succeed
      expect(results[0].success).toBe(true);
      expect(results[1].success).toBe(true);

      // Final state should have both updates
      const finalIntent = await updateTool.intentManager.getIntents({ id: testIntentId });
      expect(finalIntent[0].metadata.field1).toBeDefined();
      expect(finalIntent[0].metadata.field2).toBeDefined();
    });
  });
});
