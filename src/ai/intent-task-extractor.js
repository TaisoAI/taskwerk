import { Logger } from '../logging/logger.js';
import { IntentExtractor } from './intent-extractor.js';

/**
 * Advanced intent extraction for parsing multiple intents from messy user prompts
 * Extends IntentExtractor to handle complex scenarios with multiple tasks
 */
export class IntentTaskExtractor extends IntentExtractor {
  constructor(commandRegistry) {
    super(commandRegistry);
    this.logger = new Logger('intent-task-extractor');

    // Intent type patterns
    this.intentTypePatterns = {
      action: [
        /\b(create|add|update|delete|remove|complete|finish|start|stop|pause|resume)\b/i,
        /\b(build|deploy|test|run|execute|implement|fix|resolve)\b/i,
        /\b(assign|move|copy|clone|duplicate|merge|split)\b/i,
      ],
      question: [
        /^(what|where|when|why|how|who|which|is|are|can|could|should|would|will|do|does|did)\b/i,
        /\?$/,
        /\b(tell me|show me|explain|describe|find out)\b/i,
      ],
      reference: [
        /\b(see|refer|check|look at|as mentioned|like|similar to|same as)\b/i,
        /\b(the one|that one|this one|those|these)\b/i,
      ],
    };

    // Commitment level patterns
    this.commitmentPatterns = {
      explicit: [
        /\b(must|need to|have to|required|critical|urgent|immediately|asap)\b/i,
        /\b(definitely|absolutely|for sure|certainly)\b/i,
        /!/,
      ],
      implied: [
        /\b(should|would like|want to|plan to|going to|will)\b/i,
        /\b(please|kindly|if possible)\b/i,
      ],
      casual: [
        /\b(maybe|perhaps|might|could|possibly|sometime|eventually)\b/i,
        /\b(thinking about|considering|wondering)\b/i,
      ],
    };

    // Pronoun patterns for resolution
    this.pronounPatterns = {
      it: /\b(it|its|it's)\b/i,
      that: /\b(that|those)\b/i,
      this: /\b(this|these)\b/i,
      them: /\b(them|they|their)\b/i,
      previous: /\b(the previous|the last|the former)\b/i,
      same: /\b(the same|same)\b/i,
    };

    // Intent separator patterns
    this.separatorPatterns = [
      /\band\b/i,
      /\balso\b/i,
      /\bthen\b/i,
      /\bafter that\b/i,
      /\bnext\b/i,
      /\bplus\b/i,
      /\badditionally\b/i,
      /\bfurthermore\b/i,
      /[,;]/,
    ];

    // Chain indicator patterns
    this.chainPatterns = [
      { pattern: /\bafter\s+(?:that|this|completing|finishing)\b/i, type: 'sequential' },
      { pattern: /\bthen\b/i, type: 'sequential' },
      { pattern: /\bonce\s+(?:that's|it's|we've|I've)\s+done\b/i, type: 'sequential' },
      { pattern: /\bbefore\b/i, type: 'prerequisite' },
      { pattern: /\bfirst\b.*\bthen\b/i, type: 'sequential' },
      { pattern: /\bwhile\b/i, type: 'parallel' },
      { pattern: /\bat the same time\b/i, type: 'parallel' },
    ];
  }

  /**
   * Extract multiple intents from a user prompt
   * @param {string} prompt - The user's input
   * @param {Object} context - Context for pronoun resolution and understanding
   * @returns {Array} Array of intent objects
   */
  async extractIntents(prompt, context = {}) {
    try {
      this.logger.debug('Extracting intents from prompt', { prompt, context });

      // Split prompt into potential intent segments
      const segments = this.splitIntoSegments(prompt);
      const intents = [];

      // Process each segment
      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const segmentContext = {
          ...context,
          previousSegments: segments.slice(0, i),
          previousIntents: intents,
          position: i,
        };

        // Extract base intent using parent class
        const baseIntent = await super.extractIntent(segment.text);

        // Enhance with additional analysis
        const enhancedIntent = {
          ...baseIntent,
          id: `intent_${Date.now()}_${i}`,
          text: segment.text,
          type: this.classifyIntentType(segment.text),
          commitment: this.assessCommitmentLevel(segment.text, segmentContext),
          position: i,
          separator: segment.separator,
          pronouns: this.detectPronouns(segment.text),
          resolvedReferences: {},
        };

        // Resolve pronouns if any
        if (enhancedIntent.pronouns.length > 0) {
          enhancedIntent.resolvedReferences = this.resolvePronouns(
            enhancedIntent.pronouns,
            segmentContext
          );
        }

        intents.push(enhancedIntent);
      }

      // Detect intent chains and relationships
      const chainedIntents = this.detectIntentChains(intents, prompt);

      this.logger.info('Extracted intents', {
        count: chainedIntents.length,
        types: chainedIntents.map(i => i.type),
      });

      return chainedIntents;
    } catch (error) {
      this.logger.error('Failed to extract intents', { error: error.message });
      throw error;
    }
  }

  /**
   * Split prompt into segments that might contain separate intents
   * @private
   */
  splitIntoSegments(prompt) {
    const segments = [];
    let currentSegment = '';
    let lastSeparatorIndex = 0;

    // Find all separator matches
    const separatorMatches = [];
    for (const pattern of this.separatorPatterns) {
      let match;
      const regex = new RegExp(pattern, 'gi');
      while ((match = regex.exec(prompt)) !== null) {
        separatorMatches.push({
          index: match.index,
          length: match[0].length,
          separator: match[0],
        });
      }
    }

    // Sort by index
    separatorMatches.sort((a, b) => a.index - b.index);

    // Split at separators, being careful about quoted strings
    let inQuotes = false;
    let quoteChar = null;

    for (let i = 0; i < prompt.length; i++) {
      const char = prompt[i];

      // Track quote state
      if ((char === '"' || char === "'") && (i === 0 || prompt[i - 1] !== '\\')) {
        if (!inQuotes) {
          inQuotes = true;
          quoteChar = char;
        } else if (char === quoteChar) {
          inQuotes = false;
          quoteChar = null;
        }
      }

      // Check if we're at a separator
      if (!inQuotes) {
        const matchAtPosition = separatorMatches.find(m => m.index === i);
        if (matchAtPosition) {
          if (currentSegment.trim()) {
            segments.push({
              text: currentSegment.trim(),
              separator: matchAtPosition.separator,
              start: lastSeparatorIndex,
              end: i,
            });
          }
          i += matchAtPosition.length - 1;
          lastSeparatorIndex = i + 1;
          currentSegment = '';
          continue;
        }
      }

      currentSegment += char;
    }

    // Add remaining segment
    if (currentSegment.trim()) {
      segments.push({
        text: currentSegment.trim(),
        separator: null,
        start: lastSeparatorIndex,
        end: prompt.length,
      });
    }

    // If no segments found, treat entire prompt as one segment
    if (segments.length === 0) {
      segments.push({
        text: prompt.trim(),
        separator: null,
        start: 0,
        end: prompt.length,
      });
    }

    return segments;
  }

  /**
   * Classify the type of intent (action, question, reference)
   * @param {string} intentText - The intent text to classify
   * @returns {string} The intent type
   */
  classifyIntentType(intentText) {
    // Check for question patterns first (highest priority)
    for (const pattern of this.intentTypePatterns.question) {
      if (pattern.test(intentText)) {
        return 'question';
      }
    }

    // Check for reference patterns
    for (const pattern of this.intentTypePatterns.reference) {
      if (pattern.test(intentText)) {
        return 'reference';
      }
    }

    // Check for action patterns
    for (const pattern of this.intentTypePatterns.action) {
      if (pattern.test(intentText)) {
        return 'action';
      }
    }

    // Default to action if no clear type
    return 'action';
  }

  /**
   * Assess the commitment level of an intent
   * @param {string} intentText - The intent text
   * @param {Object} context - Context for assessment
   * @returns {string} Commitment level (explicit, implied, casual)
   */
  assessCommitmentLevel(intentText, context) {
    // Check explicit patterns
    for (const pattern of this.commitmentPatterns.explicit) {
      if (pattern.test(intentText)) {
        return 'explicit';
      }
    }

    // Check casual patterns
    for (const pattern of this.commitmentPatterns.casual) {
      if (pattern.test(intentText)) {
        return 'casual';
      }
    }

    // Check implied patterns
    for (const pattern of this.commitmentPatterns.implied) {
      if (pattern.test(intentText)) {
        return 'implied';
      }
    }

    // Default based on intent type and context
    if (context.position === 0) {
      // First intent is usually more committed
      return 'implied';
    }

    return 'implied';
  }

  /**
   * Detect pronouns in the text
   * @private
   */
  detectPronouns(text) {
    const foundPronouns = [];

    for (const [type, pattern] of Object.entries(this.pronounPatterns)) {
      const matches = text.match(new RegExp(pattern, 'gi'));
      if (matches) {
        matches.forEach(match => {
          const index = text.indexOf(match);
          foundPronouns.push({
            type,
            text: match,
            index,
          });
        });
      }
    }

    return foundPronouns.sort((a, b) => a.index - b.index);
  }

  /**
   * Resolve pronouns to their references
   * @param {Array} pronouns - Array of detected pronouns
   * @param {Object} context - Context for resolution
   * @returns {Object} Resolved references
   */
  resolvePronouns(pronouns, context) {
    const resolved = {};

    for (const pronoun of pronouns) {
      const resolution = this.resolvePronoun(pronoun, context);
      if (resolution) {
        resolved[pronoun.text] = resolution;
      }
    }

    return resolved;
  }

  /**
   * Resolve a single pronoun reference
   * @param {Object} pronoun - The pronoun to resolve
   * @param {Object} context - Context for resolution
   * @returns {Object|null} Resolved reference or null
   */
  resolvePronoun(pronoun, context) {
    this.logger.debug('Resolving pronoun', { pronoun, contextKeys: Object.keys(context) });

    // Look at previous intents
    if (context.previousIntents && context.previousIntents.length > 0) {
      const previousIntent = context.previousIntents[context.previousIntents.length - 1];

      switch (pronoun.type) {
        case 'it':
        case 'that':
          // Resolve to the target of the previous intent
          if (previousIntent.target) {
            return {
              type: 'target',
              value: previousIntent.target,
              source: 'previous_intent',
              confidence: 0.8,
            };
          }
          // Or to a mentioned entity
          if (previousIntent.entities && previousIntent.entities.taskIds) {
            return {
              type: 'task',
              value: previousIntent.entities.taskIds[0],
              source: 'previous_intent',
              confidence: 0.9,
            };
          }
          break;

        case 'them':
        case 'they':
          // Resolve to multiple entities
          if (previousIntent.entities && previousIntent.entities.taskIds) {
            return {
              type: 'tasks',
              value: previousIntent.entities.taskIds,
              source: 'previous_intent',
              confidence: 0.8,
            };
          }
          break;

        case 'previous':
        case 'same':
          // Resolve to the entire previous context
          return {
            type: 'intent',
            value: previousIntent,
            source: 'previous_intent',
            confidence: 0.7,
          };
      }
    }

    // Look at global context
    if (context.currentTask) {
      if (pronoun.type === 'it' || pronoun.type === 'this') {
        return {
          type: 'task',
          value: context.currentTask,
          source: 'global_context',
          confidence: 0.6,
        };
      }
    }

    if (context.recentTasks && pronoun.type === 'them') {
      return {
        type: 'tasks',
        value: context.recentTasks,
        source: 'global_context',
        confidence: 0.5,
      };
    }

    return null;
  }

  /**
   * Detect chains and relationships between intents
   * @param {Array} intents - Array of intents
   * @param {string} fullPrompt - The original full prompt
   * @returns {Array} Intents with chain relationships
   */
  detectIntentChains(intents, fullPrompt) {
    // Check for chain patterns in the full prompt
    const chains = [];
    for (const { pattern, type } of this.chainPatterns) {
      if (pattern.test(fullPrompt)) {
        chains.push({ pattern: pattern.source, type });
      }
    }

    // Analyze relationships between consecutive intents
    for (let i = 0; i < intents.length; i++) {
      const current = intents[i];

      // Check if this intent references previous ones
      if (i > 0) {
        const previous = intents[i - 1];

        // Sequential relationship detection
        if (
          current.separator === 'then' ||
          current.separator === 'after that' ||
          /^(then|next|after)/i.test(current.text)
        ) {
          current.chainType = 'sequential';
          current.parentId = previous.id;
          current.waitFor = [previous.id];
        }

        // Parallel relationship detection
        if (
          current.separator === 'while' ||
          /^(while|at the same time|simultaneously)/i.test(current.text)
        ) {
          current.chainType = 'parallel';
          current.siblingId = previous.id;
        }

        // Dependency detection through pronoun resolution
        if (current.resolvedReferences && Object.keys(current.resolvedReferences).length > 0) {
          for (const [pronoun, resolution] of Object.entries(current.resolvedReferences)) {
            if (resolution.source === 'previous_intent') {
              current.dependsOn = current.dependsOn || [];
              current.dependsOn.push({
                intentId: previous.id,
                type: 'reference',
                pronoun,
              });
            }
          }
        }
      }

      // Check for explicit ordering
      const orderMatch = current.text.match(/^(\d+)[.)\s]/);
      if (orderMatch) {
        current.explicitOrder = parseInt(orderMatch[1]);
      }
    }

    // Detect nested intents (intents that spawn sub-intents)
    for (let i = 0; i < intents.length; i++) {
      const current = intents[i];

      // Look for patterns that indicate sub-tasks
      if (/\b(including|with|containing|having)\b/i.test(current.text)) {
        // Check if next intents are sub-tasks
        for (let j = i + 1; j < intents.length && j < i + 3; j++) {
          const potential = intents[j];
          if (potential.commitment === 'casual' || potential.separator === 'and') {
            potential.parentId = current.id;
            potential.chainType = 'subtask';
          } else {
            break; // Stop if we hit a non-subtask
          }
        }
      }
    }

    return intents;
  }

  /**
   * Get a human-readable summary of extracted intents
   * @param {Array} intents - Array of extracted intents
   * @returns {string} Summary description
   */
  summarizeIntents(intents) {
    const summary = [];

    summary.push(`Found ${intents.length} intent(s):`);

    intents.forEach((intent, index) => {
      const parts = [`${index + 1}. ${intent.type.toUpperCase()}`];

      if (intent.action && intent.target) {
        parts.push(`- ${intent.action} ${intent.target}`);
      }

      parts.push(`(${intent.commitment})`);

      if (intent.chainType) {
        parts.push(`[${intent.chainType}]`);
      }

      if (intent.dependsOn) {
        parts.push(`depends on: ${intent.dependsOn.map(d => d.intentId).join(', ')}`);
      }

      summary.push(parts.join(' '));
    });

    return summary.join('\n');
  }

  /**
   * Validate and clean extracted intents
   * @param {Array} intents - Raw extracted intents
   * @returns {Array} Cleaned and validated intents
   */
  validateIntents(intents) {
    const validated = [];

    for (const intent of intents) {
      // Skip empty or invalid intents
      if (!intent.text || intent.text.length < 3) {
        this.logger.warn('Skipping invalid intent', { intent });
        continue;
      }

      // Ensure required fields
      const validatedIntent = {
        ...intent,
        id: intent.id || `intent_${Date.now()}_${validated.length}`,
        type: intent.type || 'action',
        commitment: intent.commitment || 'implied',
        confidence: Math.max(0, Math.min(1, intent.confidence || 0.5)),
      };

      // Validate chain relationships
      if (validatedIntent.parentId) {
        const parentExists = intents.some(i => i.id === validatedIntent.parentId);
        if (!parentExists) {
          this.logger.warn('Invalid parent reference, removing', {
            intentId: validatedIntent.id,
            parentId: validatedIntent.parentId,
          });
          delete validatedIntent.parentId;
        }
      }

      validated.push(validatedIntent);
    }

    return validated;
  }
}
