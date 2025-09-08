# Intent System v2 Design

## Overview

This document outlines the next evolution of Taskwerk's Intent Management System, incorporating lessons learned from v1 and addressing critical architectural improvements.

## Core Improvements

### 1. Subject-Verb-Object (SVO) Architecture

Every intent must be parsed into a complete SVO structure:

```
Subject: The content/topic (what the intent is about)
Verb: The action (create, update, delete, analyze, etc.)
Object: The target system (task manager, file system, chat response, etc.)
```

#### Examples:
- "Write a function to parse JSON"
  - Subject: "function to parse JSON"
  - Verb: "write"
  - Object: Ambiguous - could be task system OR code editor

- "Fix the authentication bug in the login component"
  - Subject: "authentication bug in the login component"
  - Verb: "fix"
  - Object: Task system (implicit from context)

### 2. Intent Routing and Disambiguation

#### Target Systems
- **task**: Task management system
- **file**: File system operations
- **chat**: Information/response only
- **code**: Direct code generation
- **analyze**: Analysis without action
- **compound**: Multiple targets

#### Disambiguation Rules
1. Explicit routing: "create a task to..." → target: task
2. Context-based: In agent mode, prefer task creation
3. Verb-based: "write" → code/file, "plan" → task
4. User preference: Learn from user's typical patterns

### 3. Rich Task Generation

Current state creates minimal tasks:
```javascript
// Current (inadequate)
{
  name: "Fix login bug",
  priority: "medium"
}
```

v2 must generate comprehensive tasks:
```javascript
// v2 (rich context)
{
  name: "Fix authentication bug in login component",
  description: "Users report being logged out unexpectedly when refreshing the page. This appears to be related to session token handling in the login component.",
  priority: "high",
  category: "bug",
  tags: ["authentication", "frontend", "bug"],
  estimate: "2-4h",
  acceptance_criteria: [
    "Users remain logged in after page refresh",
    "Session tokens properly persist",
    "Add test coverage for session persistence"
  ],
  technical_notes: "Check JWT token expiry and refresh logic",
  dependencies: ["Review current auth flow", "Check session storage implementation"],
  assignee: "@frontend-team"
}
```

### 4. Intent Context Preservation

#### Intent Metadata Structure
```javascript
{
  id: "INT-001",
  svo: {
    subject: "authentication bug in login component",
    verb: "fix",
    object: "task",
    confidence: 0.85
  },
  context: {
    source_text: "I need to fix the auth bug where users get logged out",
    surrounding_intents: ["INT-000", "INT-002"],
    conversation_context: "CHAT-123",
    domain_context: "frontend development",
    user_context: {
      recent_files: ["src/auth/login.js"],
      current_task: "TASK-456",
      working_directory: "/src/auth"
    }
  },
  enrichment: {
    inferred_priority: "high",
    suggested_estimate: "2-4h",
    related_tasks: ["TASK-123", "TASK-456"],
    potential_files: ["src/auth/login.js", "src/auth/session.js"]
  }
}
```

### 5. Multi-Step Intent Processing

For complex requests, break down into workflow:

Input: "I need to refactor the auth system, update all tests, and document the changes"

```javascript
{
  id: "INT-001",
  type: "workflow",
  steps: [
    {
      id: "INT-001.1",
      svo: { subject: "auth system", verb: "refactor", object: "task" },
      dependencies: []
    },
    {
      id: "INT-001.2", 
      svo: { subject: "tests for auth system", verb: "update", object: "task" },
      dependencies: ["INT-001.1"]
    },
    {
      id: "INT-001.3",
      svo: { subject: "auth system changes", verb: "document", object: "task" },
      dependencies: ["INT-001.1", "INT-001.2"]
    }
  ]
}
```

### 6. Intent Resolution Strategies

#### Fast Path (Simple Intents)
- Single action, clear target
- No ambiguity
- Direct execution

#### Deliberative Path (Complex Intents)
- Multiple actions or ambiguous targets
- Requires clarification
- May need user confirmation

#### Learning Path
- Track user corrections
- Build preference model
- Improve future routing

## Implementation Phases

### Phase 1: Enhanced Parser (Current Priority)
1. Implement SVO parser
2. Add disambiguation logic
3. Create intent router

### Phase 2: Rich Task Generation
1. Enhance AddTaskTool with full schema support
2. Implement context extraction
3. Add acceptance criteria generation

### Phase 3: Workflow Support
1. Multi-step intent detection
2. Dependency tracking
3. Workflow visualization

### Phase 4: Learning System
1. User preference tracking
2. Pattern recognition
3. Adaptive routing

## Data Schema Updates

### intent_items table (enhanced)
```sql
-- Add new columns
ALTER TABLE intent_items ADD COLUMN subject TEXT;
ALTER TABLE intent_items ADD COLUMN verb TEXT;
ALTER TABLE intent_items ADD COLUMN object TEXT;
ALTER TABLE intent_items ADD COLUMN routing_confidence REAL;
ALTER TABLE intent_items ADD COLUMN enrichment_data TEXT; -- JSON
ALTER TABLE intent_items ADD COLUMN workflow_data TEXT; -- JSON
```

### intent_routing_history table (new)
```sql
CREATE TABLE intent_routing_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT REFERENCES intent_items(id),
  predicted_target TEXT,
  actual_target TEXT,
  user_correction BOOLEAN,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

## API Changes

### Enhanced Intent Extraction
```javascript
class IntentExtractorV2 {
  async extract(text, context) {
    const intents = await this.parseIntents(text);
    
    return intents.map(intent => ({
      ...intent,
      svo: this.extractSVO(intent),
      routing: this.determineRouting(intent, context),
      enrichment: this.enrichIntent(intent, context)
    }));
  }
}
```

### Rich Task Creation
```javascript
class TaskEnricher {
  async enrichTask(intent, context) {
    return {
      // Core fields from intent
      name: this.generateTitle(intent),
      description: this.generateDescription(intent, context),
      
      // Inferred fields
      priority: this.inferPriority(intent, context),
      estimate: this.inferEstimate(intent),
      category: this.inferCategory(intent),
      
      // Rich content
      acceptance_criteria: this.generateCriteria(intent),
      technical_notes: this.extractTechnicalDetails(intent, context),
      dependencies: this.identifyDependencies(intent, context),
      
      // Metadata
      tags: this.extractTags(intent),
      assignee: this.suggestAssignee(intent, context)
    };
  }
}
```

## Success Metrics

1. **Task Quality**: Average fields populated per task (target: >8)
2. **Routing Accuracy**: Correct target selection (target: >90%)
3. **User Corrections**: Reduction in manual fixes (target: <10%)
4. **Intent Capture**: Percentage of intents successfully extracted (target: >95%)
5. **Task Actionability**: Tasks requiring no additional clarification (target: >80%)

## Open Questions

1. Should we support explicit routing hints? (e.g., "@task fix the bug")
2. How much context should we preserve for future learning?
3. Should intent routing be synchronous or allow async enrichment?
4. What's the right balance between automation and user control?
5. How do we handle cross-system intents? (e.g., "create task and write code")

## Next Steps

1. Review and refine this design
2. Implement SVO parser
3. Create intent router
4. Enhance task creation tool
5. Add comprehensive tests
6. Deploy incrementally with feature flags