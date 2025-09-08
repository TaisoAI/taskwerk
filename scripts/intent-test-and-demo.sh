#!/bin/bash

# Intent Feature Test and Demo Script for Taskwerk
# This script demonstrates the intent capture and management features

set -e

echo "🚀 Taskwerk Intent Feature Demo"
echo "================================"
echo ""

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check if taskwerk is built
if [ ! -f "./dist/taskwerk.js" ]; then
    echo "❌ Error: taskwerk.js not found in ./dist/"
    echo "Please run 'npm run build' first"
    exit 1
fi

TWRK="./dist/taskwerk.js"

echo -e "${BLUE}Step 1: Creating intents using natural language${NC}"
echo "Sending a complex request to the agent..."
echo ""

# Create some intents
$TWRK agent "I need to fix the login bug that's affecting users, add dark mode to the settings page, update the README with the new API endpoints, and investigate why the tests are running slowly"

echo ""
echo -e "${GREEN}✓ Intents captured!${NC}"
echo ""
sleep 2

echo -e "${BLUE}Step 2: Listing all captured intents${NC}"
$TWRK intents
echo ""
sleep 2

echo -e "${BLUE}Step 3: Showing intent statistics${NC}"
$TWRK intents stats
echo ""
sleep 2

echo -e "${BLUE}Step 4: Viewing detailed information for a specific intent${NC}"
echo "Showing details for INT-001..."
$TWRK intents show INT-001
echo ""
sleep 2

echo -e "${BLUE}Step 5: Converting an intent to a task${NC}"
echo "Converting INT-001 to a high-priority task..."
$TWRK intents convert INT-001 --name "Fix critical login authentication bug" --priority high --assignee "@developer"
echo ""
sleep 2

echo -e "${BLUE}Step 6: Marking an intent as resolved${NC}"
echo "Resolving INT-002..."
$TWRK intents resolve INT-002
echo ""
sleep 2

echo -e "${BLUE}Step 7: Creating more intents with different types${NC}"
$TWRK agent "What is the current test coverage? How do I deploy to production? Remember to review the security audit report"
echo ""
sleep 2

echo -e "${BLUE}Step 8: Filtering intents by type${NC}"
echo "Showing only action intents..."
$TWRK intents --type action
echo ""
sleep 1

echo "Showing only question intents..."
$TWRK intents --type question
echo ""
sleep 2

echo -e "${BLUE}Step 9: Viewing all intents including resolved ones${NC}"
$TWRK intents --all
echo ""
sleep 2

echo -e "${BLUE}Step 10: Final statistics${NC}"
$TWRK intents stats
echo ""

echo -e "${GREEN}✨ Demo completed!${NC}"
echo ""
echo "You can now use these commands to manage intents:"
echo "  - $TWRK intents                    # List active intents"
echo "  - $TWRK intents show <id>          # Show intent details"
echo "  - $TWRK intents convert <id>       # Convert to task"
echo "  - $TWRK intents resolve <id>       # Mark as resolved"
echo "  - $TWRK intents stale <id>         # Mark as stale"
echo "  - $TWRK intents stats              # Show statistics"
echo ""
echo "For more options, run: $TWRK intents --help"