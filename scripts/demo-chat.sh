#!/bin/bash

echo "=== Taskwerk Chat Mode Demo ==="
echo
echo "This demo shows the new interactive chat mode for Taskwerk."
echo "Chat mode allows you to have extended conversations with the AI"
echo "while maintaining context between messages."
echo
echo "Features:"
echo "  - Interactive REPL interface"
echo "  - Slash commands (/help, /mode, /task, etc.)"
echo "  - Context persistence"
echo "  - Mode switching (ask ↔ agent)"
echo
echo "To try it out:"
echo "  $ twrk chat              # Start in ask mode"
echo "  $ twrk chat --agent      # Start in agent mode"
echo "  $ twrk chat --continue   # Continue previous chat"
echo
echo "Once in chat mode:"
echo "  - Type messages naturally"
echo "  - Use /help to see commands"
echo "  - Use /mode to switch modes"
echo "  - Use /exit to quit"
echo
echo "Press Enter to start a chat session..."
read

# Start chat in ask mode
./dist/taskwerk.js chat