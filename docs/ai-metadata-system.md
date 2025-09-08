# AI Metadata System

Taskwerk's AI assistants (ask, agent) use a sophisticated metadata system to understand and suggest appropriate commands based on user intent.

## Overview

The AI metadata system provides:
- **Dynamic Command Discovery**: Automatically discovers available commands and their capabilities
- **Intent Understanding**: Extracts user intent from natural language queries
- **Smart Suggestions**: Recommends relevant commands based on what users are trying to accomplish
- **Self-Updating**: As new commands are added, the AI automatically learns about them

## How It Works

### 1. Command Metadata

Each command has a `metadata.json` file that describes:

```json
{
  "name": "task",
  "description": "Manage tasks",
  "category": "core",
  "aiContext": {
    "purpose": "Complete task management",
    "capabilities": [
      "Create new tasks",
      "Update task properties",
      "List and filter tasks"
    ],
    "relatedCommands": ["search", "export"],
    "commonUseCases": [
      "Creating a bug report task",
      "Finding high priority tasks",
      "Updating task status"
    ]
  },
  "subcommands": {
    "add": {
      "description": "Create a new task",
      "examples": [
        "task add 'Fix login bug' --priority high",
        "task add 'Update docs' --tags documentation"
      ]
    }
  }
}
```

### 2. Intent Extraction

When you ask a question, the system extracts:
- **Action**: What you want to do (create, read, update, delete)
- **Target**: What you want to work with (task, context, etc.)
- **Filters**: Any criteria (priority, status, assignee)
- **Modifiers**: Special behaviors (bulk, force, etc.)

Example:
```
User: "How do I find all my high priority tasks?"

Extracted Intent:
- Action: read
- Target: task
- Filters: {priority: high, assignee: @me}
```

### 3. Command Matching

The system finds commands that match your intent and provides relevant examples:

```
Based on your question, these commands might be helpful:

task:
  task list --priority high --assignee @me
  task list --status todo --priority high

search:
  search 'high priority' --assignee @me
```

## For Command Developers

### Adding Metadata to Your Command

1. Create a `metadata.json` file in your command directory:

```
src/commands/mycommand/
├── index.js
├── metadata.json   # Add this
└── subcommands/
```

2. Follow the metadata schema:

```json
{
  "name": "mycommand",
  "description": "Brief description",
  "category": "core|ai|utility|export",
  "aiContext": {
    "purpose": "What this command accomplishes",
    "capabilities": ["List of things it can do"],
    "relatedCommands": ["other", "commands"],
    "commonUseCases": ["Example use cases"]
  }
}
```

3. The AI will automatically discover and use your metadata!

## Benefits

1. **Better Help**: AI provides context-aware command suggestions
2. **Discoverability**: Users can describe what they want in natural language
3. **Consistency**: Standardized way to document command capabilities
4. **Maintenance**: Metadata lives with the code, ensuring it stays updated

## Examples

### Finding Commands

```bash
# Ask about specific tasks
twrk ask "how do I see what tasks are overdue?"

# The AI understands your intent and suggests:
# - task list --overdue
# - search 'due < today' --status todo
```

### Learning Features

```bash
# Discover command capabilities
twrk ask "what can I do with contexts?"

# The AI explains context features and provides examples:
# - context list (see all conversations)
# - context new project-planning (create topic-specific chat)
# - context clean --days 30 (remove old conversations)
```

### Complex Queries

```bash
# Natural language for complex operations
twrk ask "I need to find all bugs assigned to john that are high priority"

# The AI suggests:
# - task list --tags bug --assignee john --priority high
# - search 'bug' --assignee john --priority high
```

## Technical Details

The system consists of:

1. **CommandRegistry** (`src/ai/command-registry.js`)
   - Loads metadata from all commands
   - Maintains command relationships
   - Scores commands against intents

2. **IntentExtractor** (`src/ai/intent-extractor.js`)
   - Pattern-based NLP for understanding queries
   - Extracts entities (task IDs, dates, etc.)
   - Infers missing information

3. **Integration** (in ask/agent commands)
   - Loads metadata on startup
   - Analyzes user queries
   - Provides contextual suggestions

## Tool Batching

The AI system includes an advanced performance optimization called **tool batching** that executes multiple tool calls in parallel when possible.

### How It Works

When the AI needs to perform multiple operations (like reading several files or checking multiple tasks), it can execute these operations simultaneously rather than sequentially:

```bash
# Example: AI needs to read 3 files and list tasks
# Sequential execution would take: 50ms + 50ms + 50ms + 100ms = 250ms
# Parallel execution takes: max(50ms, 50ms, 50ms, 100ms) = 100ms
```

### Benefits

1. **Faster Responses**: Multiple operations complete in the time of the slowest operation
2. **Better UX**: Users get results quicker, especially for complex queries
3. **Resource Efficient**: Better utilization of system resources

### Technical Implementation

The ToolExecutor automatically batches tool calls:

```javascript
// Tools are executed in parallel by default
const results = await Promise.all(toolCalls.map(tool => execute(tool)));

// Falls back to sequential for:
// - Single tool calls
// - When batching is explicitly disabled
// - Operations that require specific ordering
```

### Monitoring

In verbose mode, you can see batching in action:

```bash
twrk ask --verbose "analyze all my task files"
# Output: Executing 4 tools in parallel
# Output: Batch execution complete: 4/4 successful
```

## Future Enhancements

- Learning from usage patterns
- Command recommendation based on history
- Multi-language support
- Plugin metadata support
- Intelligent tool dependency analysis for optimal batching