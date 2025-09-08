# Chat Mode Implementation Plan for v0.7.x

## Overview

This document outlines the implementation of interactive chat mode (`twrk chat`) for Taskwerk v0.7.x, building on the existing chat context infrastructure from Phase 1.

## Current State

### ✅ Already Implemented (Phase 1)
- Database schema (`chat_contexts`, `chat_turns`)
- `ContextManager` class for conversation persistence
- Context commands (`list`, `show`, `rename`, `delete`)
- Integration with `ask` and `agent` commands
- Project vs global context detection
- Auto-continuation within 1 hour

### ❌ To Be Implemented (This Plan)
- Interactive REPL-style chat interface
- Slash commands within chat
- Mode switching (ask ↔ agent)
- Multi-line input support
- Tab completion
- Rich terminal UI

## Design Goals

1. **Minimal Friction** - Start chatting immediately
2. **Safety First** - Default to ask mode (read-only)
3. **Clear Context** - Always show current mode/context
4. **Power When Needed** - Easy switch to agent mode
5. **Familiar UX** - Like ChatGPT but in terminal

## Implementation Architecture

### Core Components

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   ChatCommand   │────▶│   ChatSession    │────▶│ ContextManager  │
│  (Entry Point)  │     │  (REPL Handler)  │     │   (Existing)    │
└─────────────────┘     └──────────────────┘     └─────────────────┘
         │                       │                         │
         │                       ▼                         │
         │              ┌──────────────────┐              │
         │              │ SlashCommandHandler│             │
         │              └──────────────────┘              │
         │                       │                         │
         └───────────────────────┼─────────────────────────┘
                                │
                        ┌───────▼────────┐
                        │ Ask/Agent Mode │
                        │   Processors   │
                        └────────────────┘
```

### 1. Chat Command Entry Point

```javascript
// src/commands/chat.js
export function chatCommand() {
  const chat = new Command('chat');
  
  chat
    .description('Start interactive chat session with AI')
    .option('--agent', 'Start in agent mode (can modify files/tasks)')
    .option('--context <name>', 'Use specific named context')
    .option('--new', 'Start fresh conversation')
    .option('--continue', 'Continue most recent conversation')
    .option('--model <name>', 'Override AI model')
    .action(async (options) => {
      const session = new ChatSession(options);
      await session.start();
    });
    
  return chat;
}
```

### 2. Chat Session Manager

```javascript
// src/chat/chat-session.js
export class ChatSession {
  constructor(options) {
    this.mode = options.agent ? 'agent' : 'ask';
    this.contextName = options.context;
    this.forceNew = options.new;
    this.rl = null; // readline interface
  }
  
  async start() {
    // Initialize context
    await this.initializeContext();
    
    // Show welcome message
    this.showWelcome();
    
    // Start REPL
    await this.runREPL();
  }
  
  async runREPL() {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: this.getPrompt(),
      completer: this.completer.bind(this)
    });
    
    this.rl.on('line', async (line) => {
      await this.handleInput(line);
      this.rl.prompt();
    });
    
    this.rl.on('close', () => {
      this.handleExit();
    });
    
    this.rl.prompt();
  }
}
```

### 3. Slash Command System

```javascript
// src/chat/slash-commands.js
export class SlashCommandRegistry {
  constructor() {
    this.commands = new Map();
    this.registerCoreCommands();
  }
  
  registerCoreCommands() {
    // Mode switching
    this.register('/mode', {
      description: 'Switch between ask and agent modes',
      args: ['ask|agent'],
      handler: this.handleMode
    });
    
    // Context management
    this.register('/context', {
      description: 'Manage chat contexts',
      subcommands: {
        'list': 'List all contexts',
        'new': 'Create new context',
        'switch': 'Switch to different context'
      },
      handler: this.handleContext
    });
    
    // Task commands (project mode only)
    this.register('/task', {
      description: 'Task management',
      requiresProject: true,
      subcommands: {
        'add': 'Create new task',
        'list': 'List tasks',
        'show': 'Show task details'
      },
      handler: this.handleTask
    });
    
    // System commands
    this.register('/help', { handler: this.handleHelp });
    this.register('/exit', { handler: this.handleExit });
    this.register('/clear', { handler: this.handleClear });
  }
}
```

### 4. Input Handling

```javascript
class InputProcessor {
  async processInput(input, mode) {
    // Check for slash commands
    if (input.startsWith('/')) {
      return await this.handleSlashCommand(input);
    }
    
    // Check for multi-line input
    if (input === '```') {
      return await this.handleMultilineInput();
    }
    
    // Process as chat message
    return await this.processChatMessage(input, mode);
  }
  
  async handleMultilineInput() {
    const lines = [];
    console.log('(Enter ``` on a line by itself to finish)');
    
    // Switch to multi-line mode
    this.rl.setPrompt('... ');
    
    // Collect lines until closing ```
    // Return concatenated input
  }
}
```

## User Interface Design

### Visual Layout

```
╭─ Taskwerk Chat ─────────────────────────────────────╮
│ Project: webapp | Context: auth-discussion          │
│ Mode: ASK (read-only) | Model: claude-3-opus       │
╰─────────────────────────────────────────────────────╯

[ASK] 🔍 > What's the best way to implement JWT auth?

Based on your webapp project, here are my recommendations
for JWT authentication:

1. **Token Structure**: Use RS256 for production...

[ASK] 🔍 > /mode agent
⚠️  Switch to AGENT mode? This allows file and task 
modifications. (y/N) y

✅ Switched to AGENT mode

[AGENT] 🤖 > Create the auth middleware

Creating authentication middleware...

✅ Created: src/middleware/auth.js
✅ Created task TASK-123: Implement JWT validation

[AGENT] 🤖 > /task list

📋 Your tasks:
• TASK-123: Implement JWT validation (new)
• TASK-045: Set up user model (todo)
• TASK-032: Configure database (done)

[AGENT] 🤖 > _
```

### Mode Indicators

- **ASK Mode**: `[ASK] 🔍 >` - Blue/cyan colors
- **AGENT Mode**: `[AGENT] 🤖 >` - Yellow/amber colors
- **ERROR State**: `[ERROR] ❌ >` - Red colors
- **PROCESSING**: Spinner or progress bar

### Color Scheme

```javascript
const COLORS = {
  ask: {
    prompt: chalk.cyan,
    mode: chalk.blue,
    icon: '🔍'
  },
  agent: {
    prompt: chalk.yellow,
    mode: chalk.bold.yellow,
    icon: '🤖'
  },
  system: chalk.gray,
  error: chalk.red,
  success: chalk.green,
  warning: chalk.yellow
};
```

## Key Features

### 1. Smart Defaults

```javascript
// Start in ask mode (safe)
$ twrk chat

// Remember last context in project
$ cd my-project
$ twrk chat  // Continues project conversation

// Global context when outside project
$ cd ~
$ twrk chat  // Uses global context
```

### 2. Tab Completion

```javascript
class ChatCompleter {
  complete(line) {
    // Slash commands
    if (line.startsWith('/')) {
      return this.completeCommand(line);
    }
    
    // Task IDs
    if (line.match(/TASK-\d*/)) {
      return this.completeTaskId(line);
    }
    
    // File paths
    if (line.includes('./') || line.includes('../')) {
      return this.completeFilePath(line);
    }
  }
}
```

### 3. Context Awareness

```javascript
class ContextDisplay {
  getStatusBar() {
    return `
╭─ Taskwerk Chat ─────────────────────────────────────╮
│ ${this.getProjectInfo()} | ${this.getContextInfo()}
│ Mode: ${this.getModeInfo()} | Model: ${this.getModelInfo()}
╰─────────────────────────────────────────────────────╯
    `;
  }
}
```

### 4. Intent Processing

Chat mode should leverage the existing intent system:

```javascript
async processChatMessage(message, mode) {
  // Extract intents
  const intents = await this.intentProcessor.extract(message);
  
  // In agent mode, auto-convert action intents to tasks
  if (mode === 'agent') {
    for (const intent of intents) {
      if (intent.type === 'action') {
        await this.convertIntentToTask(intent);
      }
    }
  }
  
  // Process with appropriate handler
  const handler = mode === 'agent' ? this.agentHandler : this.askHandler;
  return await handler.process(message, intents);
}
```

## Implementation Phases

### Phase 1: Basic REPL (Week 1)
- [ ] Create `chat` command
- [ ] Basic readline interface
- [ ] Mode switching (/mode)
- [ ] Exit handling (/exit)
- [ ] Context persistence

### Phase 2: Slash Commands (Week 2)
- [ ] Command registry
- [ ] Command parser
- [ ] /help system
- [ ] /task commands
- [ ] /context commands

### Phase 3: UI Enhancement (Week 3)
- [ ] Status bar
- [ ] Color coding
- [ ] Progress indicators
- [ ] Multi-line input
- [ ] Error handling

### Phase 4: Advanced Features (Week 4)
- [ ] Tab completion
- [ ] Command history
- [ ] Markdown rendering
- [ ] Code syntax highlighting
- [ ] Undo capability

### Phase 5: Testing & Polish (Week 5)
- [ ] Integration tests
- [ ] Performance optimization
- [ ] Documentation
- [ ] Edge case handling

## Testing Strategy

### Unit Tests
- Command parsing
- Input processing
- Mode switching
- Context management

### Integration Tests
- Full chat sessions
- Mode transitions
- Context persistence
- Error recovery

### E2E Tests
- Real AI interactions
- File operations
- Task creation
- Multi-turn conversations

## Success Metrics

1. **Usability**
   - Time to start chatting < 2 seconds
   - Mode switching < 1 second
   - Clear visual feedback always

2. **Functionality**
   - All CLI commands accessible via slash
   - Seamless context switching
   - No data loss on exit

3. **Safety**
   - Default to read-only mode
   - Clear mode indicators
   - Confirmation for destructive actions

## Open Questions

1. **Markdown Rendering**: Full rendering or simplified?
2. **History**: How many turns to keep in memory?
3. **Shortcuts**: Single-letter commands (/a for agent)?
4. **Streaming**: Show AI responses as they stream?
5. **Plugins**: Allow custom slash commands?

## Next Steps

1. Review and refine this plan
2. Set up basic REPL infrastructure
3. Implement core slash commands
4. Add UI enhancements iteratively
5. Test with real users

## Dependencies

- `readline` or `inquirer` for REPL
- `chalk` for colors (already in use)
- `ora` for spinners
- `marked-terminal` for markdown (optional)

## Notes

- Keep Phase 1 context system intact
- Ensure backward compatibility
- Focus on developer experience
- Make it feel "magical" but predictable