# AI Intent Planning for v0.7.14

## Overview

This document outlines the design for enhancing Taskwerk's intent loop to handle messy, multi-faceted user prompts by treating intents as a first-class workflow stage before creating formal tasks.

## Core Design Questions

### 1. Schema Design: Same Table vs Separate Table

#### Option A: Use Existing Tasks Table with Type Flag
```sql
-- Add to existing tasks table
ALTER TABLE tasks ADD COLUMN task_type TEXT DEFAULT 'formal'; -- 'formal' | 'intent'
ALTER TABLE tasks ADD COLUMN intent_status TEXT; -- 'pending' | 'clarifying' | 'ready' | 'converted'
ALTER TABLE tasks ADD COLUMN intent_metadata JSON; -- Store confidence, dependencies, etc.
ALTER TABLE tasks ADD COLUMN converted_to_ids JSON; -- Array of formal task IDs
```

**Pros:**
- Reuses existing API and infrastructure
- No duplicate schema maintenance
- Natural progression from intent → task
- Works with existing task commands

**Cons:**
- Pollutes task table with temporary items
- Intent tasks appear in regular task lists
- Different lifecycle than regular tasks
- Need to filter out intents in most queries

#### Option B: Separate Intent Tasks Table
```sql
CREATE TABLE intent_tasks (
  id TEXT PRIMARY KEY, -- INTENT-001 or reuse TASK-XXX?
  -- Mirror most task fields
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL, -- 'pending' | 'clarifying' | 'ready' | 'converted' | 'rejected'
  priority TEXT,
  assignee TEXT,
  
  -- Intent-specific fields
  intent_type TEXT NOT NULL, -- 'action' | 'question' | 'clarification_needed'
  confidence REAL,
  extracted_data JSON,
  dependencies JSON, -- References to other intent IDs
  resolution TEXT,
  converted_task_ids JSON, -- Formal tasks created from this intent
  
  -- Standard metadata
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  context_id TEXT,
  source TEXT DEFAULT 'ai'
);
```

**Pros:**
- Clean separation of concerns
- Different lifecycle management
- Can have different fields/constraints
- Doesn't pollute task queries

**Cons:**
- Duplicate schema to maintain
- Need separate API methods
- Can't reuse existing task tools directly

#### Option C: Hybrid - Intent Preview Table + Task Conversion
```sql
-- Lightweight intent preview table
CREATE TABLE intent_previews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  context_id TEXT NOT NULL,
  description TEXT NOT NULL,
  intent_type TEXT NOT NULL, -- 'action' | 'question' | 'clarification'
  confidence REAL,
  extracted_data JSON,
  status TEXT DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected' | 'converted'
  created_task_id TEXT, -- References tasks.id if converted
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Then create regular tasks when approved
```

**Pros:**
- Lightweight preview stage
- Clean conversion to real tasks
- Maintains task table integrity
- Clear workflow stages

**Cons:**
- Still need separate table
- Less feature-rich preview stage

### 2. Global vs Project Context

#### Current State
- Project DBs have tasks table
- Global DB only has contexts/config
- No tasks outside projects

#### Proposed Solution
```javascript
class IntentSystem {
  async initialize(context) {
    if (context.isProject) {
      // Use project DB with full task capabilities
      this.db = context.projectDb;
      this.canConvertToTasks = true;
    } else {
      // Use global DB with intent-only table
      this.db = context.globalDb;
      this.canConvertToTasks = false;
      
      // Ensure intent table exists in global DB
      await this.ensureGlobalIntentTable();
    }
  }
}
```

## Recommended Design: Clear Separation

### Core Principle: Intent Tasks are NOT Project Tasks

Intent tasks are conversational artifacts that MAY become real tasks if explicitly converted. They should be invisible to normal task operations.

### 1. Separate Intent Table (Everywhere)

```sql
-- Intent tasks table (in both project and global DBs)
CREATE TABLE intent_tasks (
  id TEXT PRIMARY KEY, -- INT-001, INT-002
  context_id TEXT NOT NULL, -- Links to chat context
  description TEXT NOT NULL,
  type TEXT NOT NULL, -- 'action' | 'question' | 'clarification'
  status TEXT DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected' | 'converted' | 'expired'
  confidence REAL,
  extracted_data JSON,
  dependencies JSON,
  resolution TEXT,
  converted_task_ids JSON, -- If converted to real tasks
  expires_at TIMESTAMP, -- Auto-cleanup
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for cleanup
CREATE INDEX idx_intent_expires ON intent_tasks(expires_at);
CREATE INDEX idx_intent_context ON intent_tasks(context_id);
```

### 2. Intent Lifecycle Management

```javascript
class IntentLifecycle {
  constructor() {
    // Intent tasks expire after different periods based on type
    this.EXPIRY_PERIODS = {
      action: 7 * 24 * 60 * 60 * 1000,      // 7 days for actions
      question: 24 * 60 * 60 * 1000,        // 1 day for questions  
      clarification: 3 * 24 * 60 * 60 * 1000 // 3 days for clarifications
    };
  }
  
  async createIntent(data, contextId) {
    const expiresAt = new Date(
      Date.now() + this.EXPIRY_PERIODS[data.type]
    );
    
    return await db.insert('intent_tasks', {
      id: this.generateIntentId(), // INT-001, INT-002
      context_id: contextId,
      expires_at: expiresAt,
      ...data
    });
  }
  
  async cleanupExpired() {
    // Run periodically or on startup
    await db.delete('intent_tasks', {
      expires_at: { $lt: new Date() },
      status: { $in: ['pending', 'rejected'] }
    });
  }
}
```

### 3. Clear UX Separation

```javascript
class IntentCommands {
  // Intent tasks are NEVER shown in regular task commands
  // They have their own namespace
  
  async showIntents(options = {}) {
    console.log('\n📋 Conversation Intents (not in your task list):');
    console.log('─'.repeat(50));
    
    const intents = await db.query('intent_tasks', {
      status: { $ne: 'expired' },
      ...options.filters
    });
    
    if (intents.length === 0) {
      console.log('No pending intents');
      return;
    }
    
    for (const intent of intents) {
      const ageInHours = (Date.now() - intent.created_at) / (1000 * 60 * 60);
      const emoji = {
        action: '🔨',
        question: '❓',
        clarification: '🤔'
      }[intent.type];
      
      console.log(`${emoji} ${intent.id}: ${intent.description}`);
      console.log(`   Status: ${intent.status} | Age: ${ageInHours.toFixed(0)}h`);
      console.log(`   Expires: ${intent.expires_at}`);
      
      if (intent.converted_task_ids?.length > 0) {
        console.log(`   ✅ Converted to: ${intent.converted_task_ids.join(', ')}`);
      }
    }
  }
  
  async convertIntent(intentId, options = {}) {
    const intent = await db.get('intent_tasks', intentId);
    
    if (!intent) {
      throw new Error(`Intent ${intentId} not found`);
    }
    
    if (intent.status === 'converted') {
      console.log(`Already converted to: ${intent.converted_task_ids.join(', ')}`);
      return;
    }
    
    // Show what will be created
    console.log('\n🔄 Converting intent to task(s):');
    console.log(`Intent: ${intent.description}`);
    
    if (!options.yes) {
      const confirm = await prompt('\nCreate formal task(s)? [y/N]: ');
      if (confirm.toLowerCase() !== 'y') {
        console.log('Cancelled');
        return;
      }
    }
    
    // Create real tasks
    const tasks = await this.createTasksFromIntent(intent);
    
    // Update intent status
    await db.update('intent_tasks', intentId, {
      status: 'converted',
      converted_task_ids: tasks.map(t => t.id)
    });
    
    console.log(`✅ Created ${tasks.length} task(s)`);
    return tasks;
  }
}
```

### 4. User Control & Transparency

```javascript
class IntentWorkflow {
  async processUserRequest(input, context) {
    // Extract intents
    const intents = await this.extractIntents(input);
    
    // Always show what we understood
    console.log('\n🤖 I understood your request as:');
    for (const intent of intents) {
      console.log(`   ${intent.type}: ${intent.description}`);
    }
    
    // Different handling based on context
    if (context.isProject) {
      console.log(`\n📁 Project: ${context.projectName}`);
      console.log('These are conversational intents, not in your task list.');
      console.log('\nOptions:');
      console.log('1. Just answer/discuss (no tasks created)');
      console.log('2. Create formal project tasks');
      console.log('3. Save as intents for later');
      
      const choice = await prompt('Choice [1]: ');
      
      switch (choice) {
        case '2':
          // Explicit conversion to real tasks
          for (const intent of intents.filter(i => i.type === 'action')) {
            await this.convertToTask(intent);
          }
          break;
        case '3':
          // Save as intents
          await this.saveIntents(intents);
          console.log('✅ Saved as intents (use "twrk intents" to see them)');
          break;
        default:
          // Just process without creating anything
          await this.processWithoutSaving(intents);
      }
    } else {
      // Global context - only intents, no task conversion
      console.log('\n🌍 Global context (no project)');
      console.log('I can discuss these but cannot create project tasks.');
      await this.saveIntents(intents);
    }
  }
}
```

## Revised Implementation Plan

### Phase 1: Project Context Intent System (Priority: High)

#### Week 1: Core Infrastructure
1. Create separate `intent_tasks` table in project DBs
2. Build `IntentTaskExtractor` for parsing multi-part requests
3. Implement `IntentProcessor` with conversion workflow
4. Add `twrk intents` command for viewing/managing

#### Week 2: Smart Integration
1. Add adaptive formalization suggestions
2. Implement user style detection
3. Build soft archival system (not hard deletion)
4. Integrate with ask/agent commands

#### Success Metrics
- Clean separation from task list
- No surprise task creation
- Adaptive to user style
- Clear conversion workflow

### Phase 2: Global Context (Defer)

**Rationale for Deferral:**
- Fundamentally different use case (knowledge base vs task tracking)
- Needs different UX metaphors (sessions/notes vs intents)
- Complex persistence requirements
- Better as a separate feature: "Taskwerk Notes"

**Future Vision:**
```bash
# Future global knowledge management
$ twrk notes add "OAuth implementation pattern"
$ twrk notes search "authentication"
$ twrk notes sessions --last-week
$ twrk notes export --format obsidian
```

### Implementation Priorities

1. **Must Have (Week 1)**
   - Separate intent table
   - Basic extraction and display
   - Explicit conversion workflow
   - No pollution of task list

2. **Should Have (Week 2)**
   - Adaptive formalization
   - User style detection
   - Soft archival
   - Bulk operations

3. **Nice to Have (Future)**
   - Intent templates
   - Learning system
   - Global context as "notes"
   - Export/import workflows

## Key Design Decisions

### 1. Complete Separation of Intents and Tasks

**Decision**: Intent tasks are NEVER shown in regular task commands
- `twrk task list` → Shows only real project tasks
- `twrk intents` → Shows only conversational intents
- No accidental pollution of project task list

**Rationale**: Users who are formal about task management shouldn't see conversational "what-ifs" mixed with committed work items.

### 2. Explicit Conversion Required

**Decision**: Creating real tasks from intents requires explicit user action
- Default: AI discusses/answers without creating tasks
- `--create-tasks` flag: Direct task creation with confirmation
- `twrk intents convert`: Convert saved intents to tasks

**Rationale**: Users should have full control over what becomes a "real" task. No surprises.

### 3. Automatic Expiration

**Decision**: Intent tasks auto-expire to prevent accumulation
- Actions: 7 days (might still be relevant)
- Clarifications: 3 days (context-dependent)
- Questions: 1 day (usually immediate)

**Rationale**: Prevents intent graveyard, especially in global context where there's no natural cleanup boundary.

### 4. Clear Visual Distinction

**Decision**: Different ID prefixes and visual indicators
- Tasks: `TASK-001` 📋
- Intents: `INT-001` 🤖
- Clear labeling in all outputs

**Rationale**: Users should immediately know what's a "real" task vs a conversational intent.

## Example Workflows

### Workflow 1: Project Context (Default Separation)

```bash
$ twrk ask "I need to fix the login bug, add auth feature, and update docs"

🤖 I understood your request as:
   action: Fix login bug  
   action: Add authentication feature
   action: Update documentation

📁 Project: webapp
These are conversational intents, not in your task list.

Options:
1. Just answer/discuss (no tasks created)
2. Create formal project tasks
3. Save as intents for later

Choice [1]: 1

Let me help you with these:

1. **Fix login bug**: I can see the login component at src/components/Login.js...
   [AI provides analysis and suggestions without creating tasks]

2. **Add authentication feature**: For implementing auth, you'll want to...
   [AI provides architectural guidance]

3. **Update documentation**: The README.md could use updates in...
   [AI suggests documentation improvements]

No tasks were created. Use "twrk ask --create-tasks" to create tasks directly.
```

### Workflow 2: Explicit Task Creation

```bash
$ twrk ask --create-tasks "Fix the login bug"

🤖 I understood your request as:
   action: Fix login bug

📁 Project: webapp
Would you like to create a formal task for this?

Task Preview:
- Name: Fix login bug  
- Description: Debug and fix the issue causing login screen to freeze
- Priority: high
- Estimated: 2-4 hours

Create this task? [Y/n]: y
✅ Created: TASK-042

$ twrk task list
ID       NAME            STATUS      PRIORITY
TASK-042 Fix login bug   todo        high
```

### Workflow 3: Intent Management

```bash
$ twrk intents

📋 Conversation Intents (not in your task list):
──────────────────────────────────────────────────
🔨 INT-001: Add authentication feature
   Status: pending | Age: 2h
   Expires: 2024-01-14 10:30:00
   
🔨 INT-002: Update documentation
   Status: pending | Age: 2h  
   Expires: 2024-01-14 10:30:00

$ twrk intents convert INT-001

🔄 Converting intent to task(s):
Intent: Add authentication feature

This looks like a complex feature. I suggest creating these tasks:
1. Design auth system architecture
2. Implement user model  
3. Create login/logout endpoints
4. Add JWT token handling

Create formal task(s)? [y/N]: y
✅ Created 4 task(s): TASK-043, TASK-044, TASK-045, TASK-046
```

### Workflow 4: Global Context (No Project)

```bash
$ cd ~
$ twrk ask "How do I implement OAuth?"

🤖 I understood your request as:
   question: How to implement OAuth

🌍 Global context (no project)
I can discuss these but cannot create project tasks.

OAuth implementation typically involves...
[AI provides detailed answer]

💡 This conversation has been saved. Use "twrk intents" to see saved items.

$ twrk intents
📋 Conversation Intents:
──────────────────────────────────────────────────
❓ INT-003: How to implement OAuth
   Status: answered | Age: 0h
   Expires: Tomorrow
   Resolution: Provided OAuth implementation guide
```

## Benefits of This Approach

1. **Minimal Changes** - Works with existing system
2. **Progressive Enhancement** - Can roll out gradually
3. **Flexible** - Handles both project and global contexts
4. **Traceable** - Clear intent → task lineage
5. **Learnable** - Can track success patterns

## Design Decisions Made

1. ✅ **Intent Visibility**: Intents are NEVER shown in regular task commands
   - Separate `twrk intents` command for viewing
   - Keeps task list clean and focused

2. ✅ **Expiration**: Yes, intents auto-expire based on type
   - Actions: 7 days
   - Questions: 1 day  
   - Clarifications: 3 days

3. ✅ **Manual Creation**: No, intents are AI-generated only
   - Users create real tasks with `twrk task add`
   - Intents represent AI's understanding of conversations

4. ✅ **Dependencies**: Handled within conversation context
   - Intent dependencies are ephemeral
   - Only matter during conversion to real tasks

## Advanced Considerations

### 1. Adaptive Task Formalization (Project Context)

The AI should recognize patterns and proactively suggest formalization:

```javascript
class AdaptiveFormalization {
  async checkFormalizationNeeded(context, intent) {
    // Track user behavior patterns
    const patterns = {
      intentCount: context.intents.length,
      formalTaskCount: context.tasks.length,
      conversionRate: context.conversions / context.intents.length,
      intentAge: context.oldestUnconvertedIntent,
      userStyle: this.detectUserStyle(context)
    };
    
    // Different strategies based on user style
    if (patterns.userStyle === 'intent-heavy') {
      // User prefers working through AI
      if (patterns.intentCount > 10 && patterns.conversionRate < 0.1) {
        return {
          suggest: true,
          message: "I notice you have several pending actions. Would you like me to organize these into tracked tasks?",
          bulk: true
        };
      }
    } else if (patterns.userStyle === 'task-formal') {
      // User typically tracks tasks
      if (intent.type === 'action' && intent.confidence > 0.8) {
        return {
          suggest: true,
          message: "This seems important. Should I create a tracked task for this?",
          immediate: true
        };
      }
    }
  }
}

// Example interaction
$ twrk agent "implement the caching layer we discussed"

🤖 I'll implement the caching layer.

[After starting work...]
💡 This seems like a significant feature. Would you like me to create a tracked task for this work?
   This would help you:
   - Track progress formally
   - Set priorities and deadlines
   - Share status with team

Create task? [y/N]:
```

### 2. User Style Recognition

```javascript
class UserStyleDetector {
  detectStyle(userHistory) {
    const styles = {
      'task-formal': {
        // Traditional Taskwerk user
        indicators: [
          'high task creation rate',
          'uses task commands directly',
          'regularly converts intents'
        ]
      },
      'intent-heavy': {
        // Prefers AI-driven workflow
        indicators: [
          'mostly uses ask/agent',
          'rarely converts intents',
          'long conversation chains'
        ]
      },
      'hybrid': {
        // Uses both approaches
        indicators: [
          'converts important intents',
          'uses AI for exploration',
          'creates tasks for commitments'
        ]
      }
    };
    
    return this.matchPattern(userHistory, styles);
  }
}
```

### 3. Intent Lifecycle Refinement

Instead of hard deletion, implement soft archival:

```sql
-- Modified intent_tasks table
CREATE TABLE intent_tasks (
  -- ... existing fields ...
  status TEXT DEFAULT 'active', -- 'active' | 'archived' | 'converted' | 'expired'
  archived_at TIMESTAMP,
  archive_reason TEXT, -- 'age' | 'converted' | 'manual' | 'context_closed'
  -- Remove hard expires_at, use soft archival instead
);

-- Archive old intents instead of deleting
UPDATE intent_tasks 
SET status = 'archived',
    archived_at = CURRENT_TIMESTAMP,
    archive_reason = 'age'
WHERE created_at < datetime('now', '-7 days')
  AND status = 'active'
  AND type = 'action';
```

### 4. Global Context Challenges

You're right - global context intents need special handling:

```javascript
class GlobalIntentManager {
  // Group intents by "session" or "topic"
  async organizeIntents() {
    // Natural grouping by time gaps
    const sessions = this.groupByTimeSessions(intents, {
      sessionGap: 4 * 60 * 60 * 1000 // 4 hour gap = new session
    });
    
    // Show organized view
    return sessions.map(session => ({
      id: `SESSION-${session.date}`,
      theme: this.extractTheme(session.intents),
      intents: session.intents,
      lastActive: session.lastActive
    }));
  }
}

// Example view
$ twrk intents --global

📋 Global Conversation History:
──────────────────────────────────────────────────
📅 Session: 2024-01-07 Morning (OAuth Implementation)
   🔨 INT-001: How to implement OAuth
   🔨 INT-002: Set up OAuth provider
   ❓ INT-003: Best practices for token storage
   Last active: 2 days ago

📅 Session: 2024-01-05 (Database Design)
   🔨 INT-004: Design user schema
   ❓ INT-005: PostgreSQL vs SQLite tradeoffs
   Last active: 4 days ago

💡 Tip: Older sessions are archived but still searchable with --all
```

## Phase 2: Global Intent Management (Separate Feature)

Given the complexity, let's defer global intent management:

### Why Defer?
1. **Different mental model** - Global intents are more like "notes" than tasks
2. **No natural boundaries** - No project context for organization
3. **Persistence expectations** - Users expect indefinite retention
4. **Search needs** - Need full-text search across sessions

### Future Approach:
```bash
# Future global intent features
$ twrk notes search "oauth"        # Search across all global intents
$ twrk notes sessions              # Browse by session/topic
$ twrk notes export                # Export knowledge base
```

## Summary: Clear Mental Model for Users

### What Users See

1. **Regular Task Commands** = Your real work
   - `twrk task list` → Only shows committed project tasks
   - `twrk task add` → Creates real tasks
   - No intents ever appear here

2. **AI Conversations** = Exploration and help
   - `twrk ask` → Discusses without creating tasks (default)
   - `twrk ask --create-tasks` → Explicitly create tasks with confirmation
   - `twrk agent` → Same separation, but can modify files

3. **Intent Management** = Conversation memory
   - `twrk intents` → See what AI understood from conversations
   - `twrk intents convert INT-001` → Turn an intent into real task(s)
   - Auto-expires old intents to keep it clean

### User Guarantees

1. **No Surprise Tasks**: AI never creates tasks without explicit permission
2. **Clean Task List**: Project tasks remain unpolluted by conversations  
3. **Full Control**: You decide what becomes a "real" task
4. **No Accumulation**: Old intents auto-expire
5. **Clear Distinction**: Different IDs, commands, and visual indicators

### Example Mental Model

```
Project Tasks (TASK-XXX)          Intent Tasks (INT-XXX)
├── Real work items               ├── AI's understanding
├── Tracked in project            ├── Temporary conversation artifacts  
├── Show in task list             ├── Hidden from task list
├── Persist forever               ├── Auto-expire
└── Your commitment               └── AI's interpretation
```

## Key Insights from Design Discussion

### 1. Users Will Use AI Their Way
- Some users will treat AI intents as their primary task system
- We should detect and adapt to user style, not force our workflow
- "Intent-heavy" users are valid users

### 2. Deletion Anxiety is Real
- Hard deletion of intents feels like losing work
- Soft archival with search maintains trust
- "Your conversation history is always there" is important

### 3. Project vs Global are Different Beasts
- Project intents can convert to tasks (same context)
- Global intents are more like a knowledge base
- Don't force the same solution on both

### 4. Explicit is Better than Implicit
- Never create tasks without permission
- Always show what AI understood
- Make conversion a deliberate act

## Next Steps

1. ✅ Focus on project context intent system first
2. ✅ Implement soft archival, not deletion
3. ✅ Build adaptive formalization
4. ✅ Defer global context to Phase 2
5. ✅ Create clear mental model documentation