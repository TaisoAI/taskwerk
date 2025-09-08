# Intent Loop - Visual Concept

## The Problem
```
User says: "Fix the login bug, make it faster, and oh, 
           should we use Redis? The current approach 
           is too slow. Also update the docs."
```

## Traditional Approach (Messy)
```
AI Brain: 🤯 
- Is this 1 task or 5?
- What's "it"? 
- Is Redis question part of the fix?
- Do they want docs now or later?
```

## Intent Loop Approach (Clean)

### Step 1: Capture Everything
```
┌─────────────────────────────────────┐
│ User Input                          │
│ "Fix the login bug, make it        │
│  faster, should we use Redis?..."   │
└────────────┬────────────────────────┘
             │
             ▼
┌─────────────────────────────────────┐
│ Intent Extraction                   │
├─────────────────────────────────────┤
│ INT-001: Fix the login bug         │
│ INT-002: Make it faster            │
│ INT-003: Evaluate Redis option     │
│ INT-004: Update documentation      │
└─────────────────────────────────────┘
```

### Step 2: AI Works Through Them
```
INT-001 [action] ──→ "I see the bug in auth.js..."
INT-002 [action] ──→ "The slowness is from N+1 queries..."
INT-003 [question] ─→ "Redis would help with session storage..."
INT-004 [action] ──→ "Docs need updates in README.md..."
```

### Step 3: User Controls What Becomes Real
```
$ twrk intents

📋 From our conversation:
✓ INT-001: Fix the login bug (answered)
✓ INT-002: Make it faster (answered)  
✓ INT-003: Evaluate Redis option (answered)
○ INT-004: Update documentation (pending)

Convert to tasks? Select:
[1] INT-001 - Create bug fix task
[2] INT-002 - Create performance task
[3] INT-004 - Create docs task
[4] All of them
[5] None - just exploring

> 1,2

✅ Created TASK-042: Fix the login bug
✅ Created TASK-043: Improve login performance
```

## The Magic: Pronoun Resolution

```
┌──────────────────────┐     ┌─────────────────────┐
│ "Make it faster"     │────▶│ Reference Table     │
└──────────────────────┘     ├─────────────────────┤
                             │ "it" = "login flow" │
                             │ "the bug" = "freeze"│
                             │ "that" = "Redis"    │
                             └─────────────────────┘
```

## Why Users Love This

### Before (Confusing)
```
User: "Fix the login bug and make it faster"
AI: [Creates 2 tasks automatically]
User: "Wait, I was just discussing, not committing!"
```

### After (Clear)
```
User: "Fix the login bug and make it faster"
AI: "I understood 2 requests. Here's my analysis..."
    "Want me to create tasks? (y/N)"
User: "Just the bug fix for now"
AI: "✅ Created TASK-042 for the bug fix"
```

## The Mental Model

```
        Conversation Space          │      Project Space
                                   │
    ┌──────────────────────┐       │    ┌──────────────┐
    │   Intent Items       │       │    │ Real Tasks   │
    │   (AI's List)        │       │    │ (Your List)  │
    ├──────────────────────┤       │    ├──────────────┤
    │ INT-001: Fix bug     │──────▶│    │ TASK-042     │
    │ INT-002: Make fast   │       │    │ TASK-043     │
    │ INT-003: Use Redis?  │   ✓   │    │              │
    │ INT-004: Update docs │──────▶│    │              │
    └──────────────────────┘  convert   └──────────────┘
                              when ready
```

## Implementation: Just 3 Things

1. **Extract** - Pull out each request from messy input
2. **Track** - Give each an ID, show them to user  
3. **Convert** - Let user decide what becomes a real task

That's it. Everything else is polish.