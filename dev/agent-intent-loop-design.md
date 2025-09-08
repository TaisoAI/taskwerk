# Agent Intent Loop Design

## Overview

The intent loop for the agent command enhances the AI agent's ability to understand and execute complex instructions by providing an interactive clarification phase before execution begins.

## Key Differences from Ask Intent Loop

| Aspect | Ask Command | Agent Command |
|--------|-------------|---------------|
| Purpose | Find information and suggest commands | Execute actions and modify files/tasks |
| Scope | Read-only operations | Read/write operations |
| Risk Level | Low (no changes) | High (can modify data) |
| Iterations | Single response | Multi-iteration execution |
| User Interaction | Optional clarification | Critical safety checks |

## Design Goals

1. **Safety First**: Ensure users understand what actions will be taken
2. **Clear Planning**: Break down complex instructions into executable steps
3. **Scope Definition**: Establish boundaries for file and task operations
4. **Confidence Building**: Verify the agent understands the request correctly
5. **Efficiency**: Minimize unnecessary clarifications for simple tasks

## Intent Loop Flow

```
User Input → Intent Extraction → Risk Assessment → Clarification → Execution Plan → Confirmation → Agent Loop
```

### 1. Intent Extraction Phase

Extract key components from user instructions:

```javascript
{
  action: 'create|modify|organize|implement|analyze',
  targets: ['tasks', 'files', 'structure'],
  scope: {
    files: ['specific files', 'patterns', 'directories'],
    tasks: ['specific IDs', 'filters', 'categories']
  },
  constraints: ['safety limits', 'boundaries'],
  complexity: 'simple|moderate|complex'
}
```

### 2. Risk Assessment

Evaluate the potential impact of the requested actions:

```javascript
const riskLevels = {
  LOW: 'Read operations, task listing',
  MEDIUM: 'Creating new tasks, writing new files',
  HIGH: 'Bulk modifications, deleting files, overwriting content',
  CRITICAL: 'System-wide changes, large-scale reorganization'
};
```

### 3. Clarification Strategies

#### For Complex Instructions

```
User: "Reorganize my entire project"

Agent Intent Loop:
1. What aspects need reorganization?
   □ Task structure and priorities
   □ File organization
   □ Both tasks and files

2. What's your preferred organization method?
   □ By feature/component
   □ By priority/timeline
   □ By team/assignee
   □ Custom structure

3. Should I preserve existing structure?
   □ Create new structure alongside
   □ Move items to new structure
   □ Archive old structure first
```

#### For Ambiguous Scope

```
User: "Fix all the broken tests"

Agent Intent Loop:
1. How should I identify broken tests?
   □ Run test suite and check failures
   □ Look for test files with TODO comments
   □ You'll specify which tests

2. What kind of fixes are acceptable?
   □ Update test expectations
   □ Fix implementation code
   □ Skip/disable failing tests
   □ Suggest fixes without implementing
```

#### For High-Risk Operations

```
User: "Clean up old files"

Agent Intent Loop:
⚠️ This operation will modify/delete files

1. Define "old files":
   □ Not modified in 30 days
   □ Not modified in 90 days
   □ Matching pattern: *.backup, *.tmp
   □ Let me analyze and suggest

2. What action for old files?
   □ Move to archive/ directory
   □ Delete permanently
   □ List for review first

3. Exclude any paths?
   □ Yes, I'll specify
   □ No exclusions
```

### 4. Execution Plan Generation

Before starting the agent loop, generate a clear plan:

```javascript
class AgentExecutionPlan {
  constructor(intent) {
    this.steps = [];
    this.risks = [];
    this.boundaries = {};
    this.estimatedActions = 0;
  }

  addStep(description, actions, risk) {
    this.steps.push({
      description,
      actions,      // ['read_file', 'create_task', etc.]
      risk,
      requiresConfirmation: risk >= RiskLevel.MEDIUM
    });
  }

  present() {
    return `
Execution Plan:
${this.steps.map((s, i) => `${i+1}. ${s.description}`).join('\n')}

Estimated actions: ${this.estimatedActions}
Risk level: ${this.overallRisk}
${this.boundaries.files ? `File scope: ${this.boundaries.files}` : ''}
${this.boundaries.tasks ? `Task scope: ${this.boundaries.tasks}` : ''}
    `;
  }
}
```

### 5. Integration with Agent Command

```javascript
// In agent.js, before the main agent loop:

if (!options.skipIntent && isComplexInstruction(instruction)) {
  const intentLoop = new AgentIntentLoop({
    riskThreshold: options.yolo ? RiskLevel.CRITICAL : RiskLevel.MEDIUM,
    interactive: !options.yolo
  });

  const clarifiedIntent = await intentLoop.clarify(instruction, {
    commandRegistry,
    currentContext: additionalContext,
    safetyMode: !options.yolo
  });

  if (!clarifiedIntent.confirmed) {
    console.log(chalk.yellow('Operation cancelled by user.'));
    return;
  }

  // Show execution plan
  console.log(chalk.cyan('\n📋 Execution Plan:'));
  console.log(clarifiedIntent.plan.present());
  
  // Update instruction with clarified intent
  instruction = clarifiedIntent.enhancedInstruction;
  
  // Add boundaries to system message
  systemMessage += `\nExecution boundaries:\n${JSON.stringify(clarifiedIntent.boundaries)}`;
}
```

## Example Interactions

### Simple Task (No Clarification Needed)

```bash
$ twrk agent "Create a task for updating the README"
# Intent: Simple, low-risk, clear scope
# → Proceeds directly to execution
```

### Moderate Complexity (Quick Clarification)

```bash
$ twrk agent "Organize my authentication tasks"

🤔 Let me clarify your request:

How would you like to organize the authentication tasks?
1. Group by component (frontend/backend)
2. Order by implementation priority
3. Create subtasks for complex items
4. All of the above

Your choice: 4

📋 Execution Plan:
1. List all authentication-related tasks
2. Create subtasks for complex tasks
3. Group tasks by component using tags
4. Set priorities based on dependencies

Proceed? (Y/n): y
```

### Complex Operation (Detailed Clarification)

```bash
$ twrk agent "Refactor the project structure to match our new architecture"

⚠️ This is a complex operation that will modify multiple files.

Let me understand your requirements:

1. What does the new architecture look like?
   □ Microservices
   □ Monorepo with packages
   □ Feature-based modules
   □ I'll describe it

2. Which parts should be refactored?
   □ Source code organization
   □ Task structure
   □ Documentation
   □ Everything

3. How should I handle existing structure?
   □ Preserve with .old suffix
   □ Move to archive/
   □ Delete after migration
   □ Keep parallel structures

[Interactive planning continues...]
```

## Implementation Notes

1. **Reuse Intent Infrastructure**: Leverage existing IntentExtractor and IntentLoop classes
2. **Risk Scoring**: Implement risk assessment based on tool combinations and scope
3. **Plan Serialization**: Store execution plans in context for review
4. **Confirmation UX**: Use clear, visual confirmation for high-risk operations
5. **Escape Hatches**: Always provide cancel/modify options
6. **Learning**: Track which clarifications were helpful for future improvements

## Benefits

1. **User Confidence**: Users understand what will happen before it happens
2. **Error Prevention**: Catch misunderstandings before execution
3. **Complex Task Support**: Break down elaborate instructions effectively
4. **Safety**: Reduce risk of unintended modifications
5. **Efficiency**: Skip clarification for simple, clear tasks

## Future Enhancements

1. **Plan Templates**: Save common execution patterns
2. **Undo Support**: Generate rollback plans for complex operations
3. **Progress Tracking**: Show execution progress against the plan
4. **Learning Mode**: Remember user preferences for similar tasks
5. **Batch Operations**: Queue multiple agent tasks with shared context