#!/bin/bash

# Quick Intent Test Script for Taskwerk
# A faster version without delays for testing

set -e

TWRK="./dist/taskwerk.js"

# Check if taskwerk is built
if [ ! -f "$TWRK" ]; then
    echo "❌ Error: taskwerk.js not found in ./dist/"
    echo "Please run 'npm run build' first"
    exit 1
fi

echo "🚀 Quick Intent Test"
echo "===================="
echo ""

# Create intents
echo "Creating test intents..."
$TWRK agent "Fix the login bug, add dark mode, and update docs" 2>/dev/null || true
echo ""

# List intents
echo "Current intents:"
$TWRK intents
echo ""

# Show stats
echo "Intent statistics:"
$TWRK intents stats