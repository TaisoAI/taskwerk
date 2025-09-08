# AI Metadata System Design

## Overview

The AI metadata system ensures AI commands (ask, agent, etc.) stay aware of Taskwerk's capabilities and changes by providing rich, hierarchical metadata about all commands and features.

## Problem Statement

- AI commands need to understand what Taskwerk can do
- As new features are added, AI should automatically know about them
- AI should understand command relationships and contexts
- AI needs to suggest appropriate commands based on user intent

## Proposed Solution

### 1. Hierarchical Command Metadata Structure

```javascript
{
  "command": "task",
  "description": "Manage tasks",
  "category": "core",
  "aiContext": {
    "purpose": "Create, update, delete, and query tasks",
    "capabilities": [
      "CRUD operations on tasks",
      "Task filtering and searching",
      "Bulk operations",
      "Task archiving"
    ],
    "relatedCommands": ["search", "export", "import"],
    "commonUseCases": [
      "Creating new tasks",
      "Updating task status",
      "Finding tasks by criteria"
    ]
  },
  "subcommands": {
    "add": {
      "description": "Create a new task",
      "aiContext": {
        "purpose": "Add new tasks to the system",
        "parameters": {
          "title": {
            "type": "string",
            "required": true,
            "aiHint": "Brief description of what needs to be done"
          },
          "priority": {
            "type": "enum",
            "values": ["low", "medium", "high"],
            "default": "medium",
            "aiHint": "Importance level of the task"
          }
        },
        "examples": [
          "task add 'Fix login bug' --priority high",
          "task add 'Update documentation'"
        ]
      }
    },
    "list": {
      "description": "List tasks",
      "aiContext": {
        "purpose": "View and filter tasks",
        "capabilities": [
          "Filter by status, priority, assignee",
          "Sort by various fields",
          "Limit results",
          "Show archived tasks"
        ]
      }
    }
  }
}
```

### 2. Dynamic Command Discovery

```javascript
// src/ai/command-registry.js
export class CommandRegistry {
  constructor() {
    this.commands = new Map();
    this.categories = new Map();
  }

  register(command) {
    this.commands.set(command.name, command);
    if (command.category) {
      if (!this.categories.has(command.category)) {
        this.categories.set(command.category, []);
      }
      this.categories.get(command.category).push(command);
    }
  }

  getCommandContext() {
    return {
      commands: Array.from(this.commands.values()),
      categories: Object.fromEntries(this.categories),
      capabilities: this.extractCapabilities()
    };
  }

  findCommandsForIntent(intent) {
    // Match intent to commands based on metadata
    const matches = [];
    for (const [name, command] of this.commands) {
      const score = this.scoreCommandForIntent(command, intent);
      if (score > 0) {
        matches.push({ command, score });
      }
    }
    return matches.sort((a, b) => b.score - a.score);
  }
}
```

### 3. Intent Extraction

```javascript
// src/ai/intent-extractor.js
export class IntentExtractor {
  async extractIntent(userInput) {
    // Parse user input to understand intent
    const intent = {
      action: null,      // create, read, update, delete, analyze
      target: null,      // task, context, config
      filters: {},       // status:todo, priority:high
      modifiers: []      // bulk, recursive, interactive
    };

    // Use patterns and NLP to extract intent
    const patterns = [
      { regex: /show me all (.*) tasks/i, action: 'read', target: 'task' },
      { regex: /create a? ?(?:new)? (.*)/i, action: 'create' },
      { regex: /update (.*) to (.*)/i, action: 'update' },
      // ... more patterns
    ];

    return intent;
  }
}
```

### 4. AI Command Enhancement

```javascript
// src/commands/ask.js
import { CommandRegistry } from '../ai/command-registry.js';
import { IntentExtractor } from '../ai/intent-extractor.js';

export async function askCommand(question, options) {
  const registry = new CommandRegistry();
  const extractor = new IntentExtractor();
  
  // Load all command metadata
  await registry.loadCommands();
  
  // Extract intent from question
  const intent = await extractor.extractIntent(question);
  
  // Find relevant commands
  const relevantCommands = registry.findCommandsForIntent(intent);
  
  // Include command context in AI prompt
  const context = {
    availableCommands: registry.getCommandContext(),
    suggestedCommands: relevantCommands,
    intent: intent
  };
  
  // Send to AI with rich context
  const response = await ai.chat({
    messages: [
      {
        role: 'system',
        content: `You are Taskwerk AI assistant. Here's what I can do:\n${JSON.stringify(context, null, 2)}`
      },
      {
        role: 'user',
        content: question
      }
    ]
  });
  
  return response;
}
```

### 5. Command Metadata Files

Store metadata alongside commands:

```
src/commands/
├── task/
│   ├── index.js
│   ├── metadata.json    # Task command metadata
│   ├── add.js
│   ├── list.js
│   └── ...
├── context/
│   ├── index.js
│   ├── metadata.json    # Context command metadata
│   └── ...
```

### 6. Auto-generated Documentation

```javascript
// src/ai/doc-generator.js
export class DocGenerator {
  generateAIReference(registry) {
    const docs = {
      commands: {},
      capabilities: [],
      examples: []
    };
    
    for (const [name, command] of registry.commands) {
      docs.commands[name] = {
        description: command.description,
        usage: command.aiContext?.examples || [],
        relatedCommands: command.aiContext?.relatedCommands || []
      };
    }
    
    return docs;
  }
}
```

## Implementation Plan

1. **Phase 1: Metadata Structure**
   - Define metadata schema
   - Add metadata to existing commands
   - Create command registry

2. **Phase 2: Dynamic Discovery**
   - Implement command scanner
   - Build intent matching
   - Create AI context builder

3. **Phase 3: Integration**
   - Update ask/agent commands
   - Add metadata to prompts
   - Implement suggestion system

4. **Phase 4: Intelligence**
   - Add learning from usage
   - Improve intent extraction
   - Build command recommendation

## Benefits

1. **Automatic Awareness**: AI knows about new features immediately
2. **Better Suggestions**: AI can recommend appropriate commands
3. **Contextual Help**: AI understands command relationships
4. **Consistent Updates**: Metadata lives with code
5. **Extensible**: Plugins can add their own metadata

## Example Usage

```bash
$ taskwerk ask "how do I find all high priority tasks assigned to me?"

Based on your question, I can help you find high priority tasks. Here's the command:

  taskwerk task list --priority high --assignee @me

This uses the 'task list' command with filters for:
- priority: high
- assignee: @me (your username)

You can also add more filters:
- --status todo  (only show todo tasks)
- --project myproject  (filter by project)
- --limit 10  (show only first 10)

Related commands you might find useful:
- taskwerk search "high priority" (full-text search)
- taskwerk task export --priority high (export to file)
```

## Next Steps

1. Review and refine the metadata schema
2. Start with core commands (task, context, ask, agent)
3. Build the registry and discovery system
4. Test with real-world queries
5. Iterate based on usage patterns