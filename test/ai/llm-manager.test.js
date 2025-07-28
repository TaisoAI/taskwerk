import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LLMManager } from '../../src/ai/llm-manager.js';
import { ConfigManager } from '../../src/config/config-manager.js';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';

describe('LLMManager', () => {
  let llmManager;
  let tempDir;
  let originalHome;
  let configManager;

  // Note: These tests run in an isolated environment to ensure consistent results
  // regardless of the user's actual Taskwerk configuration or environment variables.
  // For integration tests with real API keys, see test/ai/test-ai-integration.js
  beforeEach(async () => {
    // Create temp directory for test config
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'taskwerk-test-'));
    originalHome = process.env.HOME;
    process.env.HOME = tempDir;

    // Create .taskwerk directory
    const taskwerkDir = path.join(tempDir, '.taskwerk');
    await fs.mkdir(taskwerkDir, { recursive: true });

    // Create fresh ConfigManager in isolated environment
    // This ensures tests don't pick up user's actual config
    configManager = new ConfigManager(path.join(taskwerkDir, 'config.json'));
    
    // Initialize with empty provider configs to ensure clean state
    configManager.config = {
      ai: {
        providers: {}
      }
    };
    
    llmManager = new LLMManager(configManager);
  });

  afterEach(async () => {
    // Restore HOME
    process.env.HOME = originalHome;

    // Clean up temp directory
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Provider Management', () => {
    it('should list available providers', () => {
      const providers = llmManager.listProviders();
      
      // Should list all 6 providers
      expect(providers).toHaveLength(6);
      
      // Find specific providers
      const anthropic = providers.find(p => p.name === 'anthropic');
      const openai = providers.find(p => p.name === 'openai');
      const ollama = providers.find(p => p.name === 'ollama');
      const lmstudio = providers.find(p => p.name === 'lmstudio');
      
      // Anthropic and OpenAI should not be configured (no API keys)
      expect(anthropic).toEqual({
        name: 'anthropic',
        configured: false,
        enabled: true,
      });
      
      expect(openai).toEqual({
        name: 'openai',
        configured: false,
        enabled: true,
      });
      
      // Ollama and LMStudio are always configured (no API keys needed)
      expect(ollama).toEqual({
        name: 'ollama',
        configured: true,
        enabled: true,
      });
      
      expect(lmstudio).toEqual({
        name: 'lmstudio',
        configured: true,
        enabled: true,
      });
    });

    it('should get provider instance', () => {
      const provider = llmManager.getProvider('anthropic');
      expect(provider.name).toBe('anthropic');
      expect(provider.isConfigured()).toBe(false);
    });

    it('should throw error for unknown provider', () => {
      expect(() => llmManager.getProvider('unknown')).toThrow('Unknown provider: unknown');
    });
  });

  describe('Configuration', () => {
    it('should configure provider API key', () => {
      llmManager.configureProvider('anthropic', 'api_key', 'sk-ant-test');

      const provider = llmManager.getProvider('anthropic');
      expect(provider.isConfigured()).toBe(true);
      expect(provider.config.api_key).toBe('sk-ant-test');
    });

    it('should set current provider and model', () => {
      llmManager.setCurrentProvider('anthropic', 'claude-3-opus-20240229');

      expect(llmManager.getCurrentProvider().name).toBe('anthropic');
      expect(llmManager.getCurrentModel()).toBe('claude-3-opus-20240229');
    });

    it('should throw error when no provider configured', () => {
      expect(() => llmManager.getCurrentProvider()).toThrow(
        'No AI provider configured. Run "taskwerk aiconfig --choose" to select one.'
      );
    });

    it('should mask sensitive data in config', () => {
      llmManager.configureProvider('openai', 'api_key', 'sk-1234567890abcdef');

      const config = llmManager.getProviderConfig('openai');
      expect(config.api_key).toBe('sk-12345...cdef');
    });
  });

  describe('Model Discovery', () => {
    it('should return models only for configured providers', async () => {
      // Configure only OpenAI
      llmManager.configureProvider('openai', 'api_key', 'sk-test-key');

      const models = await llmManager.discoverModels();

      // Anthropic should have no models (not configured)
      expect(models.has('anthropic')).toBe(false);

      // OpenAI should try to get models (configured) but may fail in test environment
      // The key point is it should be in the map
      expect(models.has('openai')).toBe(true);

      // Ollama and LMStudio should be in the map (always configured)
      expect(models.has('ollama')).toBe(true);
      expect(models.has('lmstudio')).toBe(true);
      
      // Unconfigured providers should not be in the map
      expect(models.has('grok')).toBe(false);
      expect(models.has('mistral')).toBe(false);
    });
  });

  describe('Configuration Summary', () => {
    it('should return complete configuration summary', () => {
      llmManager.configureProvider('anthropic', 'api_key', 'sk-ant-test');
      llmManager.setCurrentProvider('anthropic', 'claude-3-opus-20240229');

      const summary = llmManager.getConfigSummary();

      expect(summary.current_provider).toBe('anthropic');
      expect(summary.current_model).toBe('claude-3-opus-20240229');
      expect(summary.providers).toHaveLength(6); // anthropic, openai, grok, mistral, ollama, lmstudio

      const anthropicProvider = summary.providers.find(p => p.name === 'anthropic');
      expect(anthropicProvider.configured).toBe(true);
      expect(anthropicProvider.config.api_key).toContain('...');
    });
  });
});
