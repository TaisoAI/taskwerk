# Intent Loop - Simple Implementation Design

## Core Concept
Intents are "things discussed with AI" that might become "real tasks" later.

## The 3-Table Design

```sql
-- 1. Intent extraction from each user message
CREATE TABLE intent_items (
  id TEXT PRIMARY KEY,        -- INT-001, INT-002
  context_id TEXT NOT NULL,   -- Which conversation
  description TEXT NOT NULL,  -- What user asked for
  type TEXT NOT NULL,         -- 'action' | 'question' | 'reference'
  status TEXT DEFAULT 'new',  -- 'new' | 'acknowledged' | 'resolved' | 'stale'
  commitment_level TEXT,      -- 'explicit' | 'implied' | 'casual'
  parent_intent_id TEXT,      -- For intent chains (one spawns another)
  metadata JSON,              -- Flexibility for evolution
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. Pronoun/reference resolution
CREATE TABLE intent_references (
  context_id TEXT NOT NULL,
  term TEXT NOT NULL,         -- 'it', 'that', 'the bug'
  resolves_to TEXT NOT NULL,  -- What it means
  confidence REAL,
  last_used TIMESTAMP,
  PRIMARY KEY (context_id, term)
);

-- 3. Conversion tracking
CREATE TABLE intent_conversions (
  intent_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  converted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (intent_id, task_id)
);
```

## The Flow (Simple Version)

### 1. Extract (Every Message)
```javascript
async function extractIntents(userMessage, context) {
  // Use LLM to extract ALL requests/questions/references
  const intents = await llm.extract(`
    Extract each distinct request from: "${userMessage}"
    
    Return JSON array:
    - description: what they're asking for
    - type: 'action' (do something) | 'question' (answer something) | 'reference' (contextual)
    - commitmentLevel: 'explicit' (direct request) | 'implied' (suggested) | 'casual' (mentioned)
    - pronouns: any pronouns that need resolution
    - confidence: 0-1 (how sure about this interpretation)
  `);
  
  // Save each intent
  for (const intent of intents) {
    await db.saveIntent({
      id: generateIntentId(), // INT-001
      context_id: context.id,
      ...intent
    });
  }
  
  return intents;
}
```

### 2. Show (Make Visible)
```bash
$ twrk ask "fix the login bug and make it fast"

📝 I understood these requests:
  INT-001: Fix the login bug (action)
  INT-002: Make it fast (action - need to clarify "it")

[... AI responds to the requests ...]

💡 Type "twrk intents" to see all discussed items
```

### 3. Convert (When Ready)
```bash
$ twrk intents convert INT-001

Converting: "Fix the login bug"
Create task with this description? [Y/n]: y
✅ Created TASK-042
```

## The Pronoun Problem (Simple Solution)

```javascript
async function updateReferences(message, context) {
  // Extract terms that need tracking
  const terms = extractPronouns(message); // ['it', 'that bug', 'the feature']
  
  // Update our reference table
  for (const term of terms) {
    const resolution = await resolveReference(term, context);
    await db.upsert('intent_references', {
      context_id: context.id,
      term: term,
      resolves_to: resolution,
      last_used: now()
    });
  }
}

// Later: "make it blue"
const 'it' = await db.getReference(context.id, 'it'); // → 'login button'
```

## Archival (Dead Simple)

```javascript
// Don't delete, just mark old intents as 'stale'
async function markStaleIntents() {
  await db.update('intent_items')
    .set({ status: 'stale' })
    .where('created_at < 7 days ago')
    .andWhere('status = "new"');
}

// Default: hide stale intents
// --all flag: show everything
```

## Why This Works

1. **Simple Mental Model**: Intents = AI's todo list, Tasks = Your todo list
2. **No Surprises**: Nothing becomes a task without your say-so
3. **Natural Workflow**: Extract → Show → Convert (when ready)
4. **Handles Messy Input**: Every request gets captured, sorted out later
5. **Pronoun Tracking**: Finally, "it" means something specific

## Implementation Priority

### Week 1: Core Loop
1. Intent extraction on every message
2. Basic `twrk intents` command  
3. Simple conversion workflow

### Week 2: Polish
1. Pronoun resolution
2. Better presentation
3. Bulk operations

### Week 3: Intelligence
1. Pattern detection
2. Smart suggestions
3. User style adaptation

## The Key Insight

Don't overthink it. Users ask for many things in each message. Capture them all, let users decide what's real work later. Make the AI's understanding visible and controllable.

## Additional Insights from Experience

### 1. Commitment Gradient
Not all intents are equal:
- "Fix the login bug" → Explicit commitment
- "We should probably update docs" → Implied
- "Wonder if Redis would help" → Casual exploration

### 2. Intent Chains
One intent often spawns others:
```
INT-001: "Build auth system"
  └→ INT-002: "Research JWT libraries" (spawned from INT-001)
     └→ INT-003: "Implement JWT auth" (spawned from INT-002)
```

### 3. Adaptive Formalization
Based on user behavior:
- **Task-formal users**: Proactively suggest task creation
- **Intent-heavy users**: Let them work through AI, bulk convert later
- **Hybrid users**: Adapt to their pattern

### 4. The Procrastination Problem
Track intents that keep coming up but never convert:
```javascript
if (intent.mentionCount > 3 && intent.neverConverted) {
  // "You've mentioned updating docs 4 times. Ready to schedule it?"
}
```

## What Makes This Different

1. **Visible intent tracking** - Users see INT-001, INT-002 (not hidden in AI brain)
2. **Pronoun resolution** - Finally handle "it", "that", "the thing"  
3. **No forced workflow** - Support both formal task users and AI-first users
4. **Soft archival** - Never lose context, just deprioritize old stuff

## Complete Flow: Step by Step

### 1. System Initialization
```
// Time context for all prompts
timeContext = {
  now: new Date().toISOString(),          // 2024-01-15T10:30:00Z
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  formatted: new Date().toLocaleString()  // "1/15/2024, 10:30:00 AM"
}

systemPrompt = `
You are Taskwerk AI. Current time: ${timeContext.formatted} (${timeContext.timezone})

When users send messages:
1. Extract ALL distinct intents (requests, questions, references)
2. Track pronouns that need resolution
3. Process each intent appropriately
4. Never create tasks without explicit permission
`

context = loadConversationContext(contextId)
references = loadPronounReferences(contextId)
```

### 2. User Input
```
User: "Fix the login bug we discussed yesterday and make it faster. 
       Should we use Redis for this? Also update the docs when done."
```

### 3. Intent Extraction Phase
```
PROMPT_TO_LLM = `
Current time: ${timeContext.formatted}

Extract all distinct intents from: "${userInput}"

Previous context:
- Recent references: ${references} 
- Last discussed: ${context.lastTopics}
- Time context: User mentions of "yesterday", "last week", etc. are relative to ${timeContext.formatted}

Return JSON array where each intent has:
{
  description: "what they want",
  type: "action" | "question" | "clarification",
  commitmentLevel: "explicit" | "implied" | "casual",
  pronouns: ["it", "this", etc],
  confidence: 0.0-1.0,
  dependencies: ["other intent descriptions"]
}
`

// LLM returns:
extractedIntents = [
  {
    description: "Fix the login bug",
    type: "action",
    commitmentLevel: "explicit",
    pronouns: ["the login bug"],
    confidence: 0.95,
    dependencies: []
  },
  {
    description: "Make it faster",
    type: "action", 
    commitmentLevel: "explicit",
    pronouns: ["it"],
    confidence: 0.85,
    dependencies: ["Fix the login bug"]
  },
  {
    description: "Should we use Redis",
    type: "question",
    commitmentLevel: "casual",
    pronouns: ["this"],
    confidence: 0.90,
    dependencies: []
  },
  {
    description: "Update the docs",
    type: "action",
    commitmentLevel: "implied",
    pronouns: [],
    confidence: 0.88,
    dependencies: ["Fix the login bug", "Make it faster"]
  }
]
```

### 4. Save Intents & Resolve Pronouns
```
for each intent in extractedIntents:
  // Tool call: SaveIntent
  intent.id = generateId() // INT-001, INT-002, etc
  intent.contextId = context.id
  intent.status = "new"
  
  db.saveIntent(intent)
  
  // Tool call: UpdateReferences
  for each pronoun in intent.pronouns:
    resolution = resolvePronoun(pronoun, context)
    db.updateReference(contextId, pronoun, resolution)

// After resolution:
references = {
  "it": "login flow",
  "the login bug": "authentication freeze issue from yesterday",
  "this": "caching layer"
}
```

### 5. Process Each Intent
```
for each intent in savedIntents:
  log(`Processing ${intent.id}: ${intent.description}`)
  
  switch(intent.type):
    case "action":
      // Tool calls based on action
      response = await processAction(intent)
      intent.status = "acknowledged"
      
    case "question":
      // Tool call: AnswerQuestion
      answer = await answerQuestion(intent)
      intent.status = "resolved"
      intent.resolution = answer
      
    case "clarification":
      // Tool call: RequestClarification
      clarification = await getClarification(intent)
      intent.status = "clarified"
  
  db.updateIntent(intent)
```

### 6. Present Summary to User
```
// After processing all intents
output = `
📝 I understood these requests:
  ✓ INT-001: Fix the login bug (working on it...)
  ✓ INT-002: Make login faster (will address after bug fix)
  ✓ INT-003: Redis evaluation (answered below)
  ○ INT-004: Update docs (pending - will do after implementation)

Here's what I'm doing:

1. **Fixing the login bug** [INT-001]
   Found the issue in auth.js line 234...
   ${actionResponse1}

2. **Performance improvement** [INT-002]  
   The slowness is from N+1 queries...
   ${actionResponse2}

3. **Redis question** [INT-003]
   Yes, Redis would help with session caching...
   ${questionAnswer}

4. **Documentation** [INT-004]
   I'll update the docs after the fixes are complete.

💡 To convert any of these to tracked tasks, use:
   twrk intents convert INT-001
`
```

### 7. Tool Execution Details
```
// Example: ProcessAction for "Fix the login bug"
function processAction(intent):
  if intent.description.contains("fix"):
    // Tool call: SearchCode
    files = searchCode("login bug authentication")
    
    // Tool call: ReadFile  
    code = readFile("src/auth.js")
    
    // Tool call: AnalyzeCode
    analysis = analyzeIssue(code, intent.description)
    
    if userMode == "agent":
      // Tool call: EditFile
      fixCode(analysis.file, analysis.fix)
      return "Fixed the bug in auth.js"
    else:
      return "Found the issue: ${analysis.explanation}"
```

### 8. Conversion Flow (When User Requests)
```
User: "twrk intents convert INT-001"

// Or during conversation:
if shouldSuggestFormalization(intent, userStyle):
  prompt = "This looks important. Create a tracked task? [y/N]"
  if getUserConfirmation(prompt):
    // Tool call: ConvertToTask
    task = createTask({
      name: intent.description,
      description: intent.fullContext,
      priority: inferPriority(intent),
      source: "intent-conversion",
      parentIntentId: intent.id
    })
    
    // Tool call: UpdateIntent
    intent.status = "converted"
    intent.convertedTaskId = task.id
    db.updateIntent(intent)
```

### 9. Return Control
```
// Save conversation state
context.lastIntents = savedIntents
context.lastReferences = references
db.saveContext(context)

// Return to user for next input
showPrompt()
```

## Data Flow Summary
```
User Input 
  → Extract Intents (LLM)
  → Save Intents (DB)
  → Resolve Pronouns (DB)
  → Process Each Intent (Tools)
  → Update Intent Status (DB)
  → Summarize Results
  → (Optional) Convert to Tasks
  → Save Context
  → Return to User
```

## Time Context Benefits

By injecting current time into all prompts:

1. **Relative Time Resolution**: "yesterday" → specific date
2. **Task Age Understanding**: Can properly interpret "the task from last week"
3. **Deadline Awareness**: "needs to be done by Friday" → correct date
4. **Historical Context**: "we discussed this 3 days ago" → accurate lookup

Example:
```
Current time: Monday, Jan 15, 2024, 10:30 AM

User: "Follow up on the bug we discussed last Thursday"
LLM understands: "last Thursday" = Jan 11, 2024

User: "This needs to be done by end of week"  
LLM understands: "end of week" = Jan 19, 2024
```