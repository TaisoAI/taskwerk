# Intent Feature Demo Scripts

This directory contains demo and test scripts for Taskwerk's intent capture and management features.

## Scripts

### intent-test-and-demo.sh
A comprehensive demo that walks through all intent features with explanations and pauses between steps. Great for:
- Learning how the intent system works
- Demonstrating features to others
- Testing the full intent workflow

```bash
./scripts/intent-test-and-demo.sh
```

### intent-quick-test.sh
A minimal test script that quickly creates and lists intents without delays. Useful for:
- Quick testing after changes
- Verifying the intent system is working
- Getting a fast overview of captured intents

```bash
./scripts/intent-quick-test.sh
```

## Prerequisites

Make sure you've built the project first:
```bash
npm run build
```

## What These Scripts Demonstrate

1. **Natural Language Processing**: How Taskwerk extracts multiple intents from a single request
2. **Intent Management**: Listing, viewing, and filtering captured intents
3. **Task Conversion**: Converting intents into actionable tasks
4. **Intent Resolution**: Marking intents as resolved or stale
5. **Intent Types**: Different categories (action, question, reference)
6. **Statistics**: Overview of intent counts and statuses

## Manual Commands

After running the demo, you can manually explore with commands like:
```bash
./dist/taskwerk.js intents                    # List active intents
./dist/taskwerk.js intents --all              # Include resolved/stale
./dist/taskwerk.js intents --type action      # Filter by type
./dist/taskwerk.js intents show INT-001       # View details
./dist/taskwerk.js intents convert INT-001    # Convert to task
./dist/taskwerk.js intents stats              # View statistics
```