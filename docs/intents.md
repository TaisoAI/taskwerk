# Intent Management System

## Overview

Taskwerk's Intent Management System is a sophisticated natural language processing feature that automatically extracts, tracks, and manages actionable items from your conversations with AI agents. When you interact with Taskwerk using natural language, the system identifies your intentions and helps you organize them into concrete tasks.

## What are Intents?

Intents are structured representations of actions, questions, or references extracted from natural language. They serve as an intermediate layer between your informal requests and formal task management.

### Intent Types

1. **Action Intents** (⚡): Things you want to do or accomplish
   - "Fix the login bug"
   - "Add dark mode to settings"
   - "Update the documentation"

2. **Question Intents** (❓): Information you're seeking
   - "What is the test coverage?"
   - "How do I deploy to production?"
   - "Which files contain the auth logic?"

3. **Reference Intents** (📎): Things to remember or review later
   - "Remember to check the security audit"
   - "Keep in mind the deadline is Friday"
   - "Note that the API has rate limits"

## How Intent Capture Works

### 1. Natural Language Processing

When you use the `agent` or `ask` commands, Taskwerk analyzes your input to identify multiple intents:

```bash
taskwerk agent "I need to fix the login bug, add dark mode to the settings page, and check why tests are slow"
```

This extracts three separate intents:
- Fix the login bug (Action)
- Add dark mode to the settings page (Action)
- Check why tests are slow (Action)

### 2. Intent Extraction Features

- **Multi-intent Detection**: Extracts multiple intents from a single request
- **Context Preservation**: Maintains relationships between related intents
- **Pronoun Resolution**: Handles references like "it", "this", "that"
- **Implicit Intent Recognition**: Identifies implied actions from context
- **Commitment Level Detection**: Distinguishes between definite plans and casual mentions

### 3. Intent Lifecycle

```
Created (New) → Acknowledged → Resolved/Converted
                           ↘
                             Stale (auto-archived)
```

## Using the Intents Command

### Listing Intents

```bash
# List all active intents
taskwerk intents

# Show all intents including resolved/stale
taskwerk intents --all

# Filter by status
taskwerk intents --status new
taskwerk intents --status acknowledged

# Filter by type
taskwerk intents --type action
taskwerk intents --type question
```

### Managing Individual Intents

```bash
# View detailed information
taskwerk intents show INT-001

# Mark as resolved (completed without creating a task)
taskwerk intents resolve INT-001

# Mark as stale (no longer relevant)
taskwerk intents stale INT-001

# Convert to a task
taskwerk intents convert INT-001 --name "Fix authentication bug" --priority high
```

### Intent Statistics

```bash
# View overall statistics
taskwerk intents stats

# Stats for specific context
taskwerk intents stats --context CHAT-001
```

## Intent to Task Workflow

### Automatic Conversion

Intents can be converted to formal tasks with additional metadata:

```bash
# Simple conversion (uses intent description as task name)
taskwerk intents convert INT-001

# Conversion with custom properties
taskwerk intents convert INT-001 \
  --name "Implement dark mode feature" \
  --priority high \
  --assignee @frontend-team \
  --description "Add theme toggle to settings page with persistence"
```

### Bulk Operations

You can process multiple intents efficiently:

```bash
# Convert all action intents to tasks
for id in $(taskwerk intents --type action --format json | jq -r '.[].id'); do
  taskwerk intents convert $id
done
```

## Advanced Features

### Intent Metadata

Each intent captures rich metadata:
- **Context ID**: Links to the chat session where it was created
- **Timestamp**: When the intent was identified
- **Source**: Whether from 'ask' or 'agent' command
- **Commitment Level**: How definitive the request was
- **Parent Intent**: For sub-intents or related items

### Intent Relationships

Intents can have hierarchical relationships:

```
INT-001: Refactor authentication system
  └── INT-002: Update login component
  └── INT-003: Migrate user sessions
  └── INT-004: Update documentation
```

### Auto-archival

Intents are automatically marked as stale after a configurable period (default: 7 days) to keep your list focused on current priorities.

## Configuration

Intent behavior can be configured in your Taskwerk settings:

```json
{
  "intents": {
    "autoArchiveDays": 7,
    "captureQuestions": true,
    "captureReferences": true,
    "minConfidence": 0.7
  }
}
```

## Best Practices

### 1. Regular Review
- Review new intents daily
- Convert actionable intents to tasks promptly
- Mark irrelevant intents as stale

### 2. Clear Communication
- Use clear, action-oriented language
- Separate complex requests into distinct sentences
- Be explicit about priorities and deadlines

### 3. Workflow Integration
- Use intents as a planning stage before task creation
- Leverage intent types to organize different kinds of work
- Use the stats command to track intent resolution rates

## Examples

### Development Workflow

```bash
# Morning planning
taskwerk agent "Today I need to review PRs, fix the payment bug, and prepare for the sprint demo"

# Review captured intents
taskwerk intents

# Convert high-priority items
taskwerk intents convert INT-002 --name "Fix payment processing bug" --priority high

# Mark completed items
taskwerk intents resolve INT-001  # After reviewing PRs
```

### Research and Learning

```bash
# Capture learning goals
taskwerk agent "I want to learn about WebAssembly, explore the new React features, and understand how our caching works"

# Filter questions
taskwerk intents --type question

# Convert to learning tasks
taskwerk intents convert INT-001 --name "Research WebAssembly basics" --tags learning
```

### Project Planning

```bash
# Brain dump
taskwerk agent "For the new feature we need to: design the UI, implement the backend API, write tests, update docs, and plan the rollout strategy"

# View all captured intents
taskwerk intents

# Organize into tasks with relationships
taskwerk intents convert INT-001 --name "Design feature UI" --priority high
taskwerk intents convert INT-002 --name "Implement backend API" --priority high
# ... etc
```

## Troubleshooting

### Missing Intents
- Ensure your request contains clear action words
- Check if intent capture is enabled in settings
- Use more explicit language if intents aren't detected

### Too Many Intents
- Break complex requests into separate commands
- Use the stale command to archive old intents
- Adjust the confidence threshold in settings

### Integration Issues
- Verify database migrations have run
- Check that the AI provider is configured
- Ensure sufficient context length for complex requests

## Related Documentation

- [CLI Reference](./cli-reference.md) - Full command documentation
- [AI Integration](./llm-examples.md) - AI provider setup
- [Chat Contexts](./chat-contexts.md) - Understanding conversation sessions