# Intent Capture REPL

A standalone tool for testing and evaluating intent extraction from natural language input.

## Purpose

This tool helps developers:
- Test intent extraction logic without running the full Taskwerk system
- Evaluate how well different LLMs capture intents from various inputs
- Debug intent parsing issues
- Experiment with different prompting strategies

## Setup

1. Copy the example environment file:
   ```bash
   cp dev/.env_intent.example dev/.env_intent
   ```

2. Edit `dev/.env_intent` and configure your LLM:
   - For Ollama (default): No API key needed, just ensure Ollama is running
   - For cloud providers: Add your API key
   - For LMStudio: Ensure it's running and configure the URL

3. Run the tool:
   ```bash
   node dev/intent_capture.js
   ```

## Usage

Once running, type any message to see extracted intents:

```
> implement user authentication with JWT tokens and refresh
```

The tool will display:
- Intent type (action, question, reference)
- Action verb
- Target of the action
- Confidence level
- Additional context (priority, dependencies, etc.)

## Example Output

```
━━━ Intent 1 ━━━
Type:     ACTION
Action:   implement
Target:   user authentication
Confidence: 90%
Context:
  • priority: high
  • technology: JWT
  • includes: login, logout, token refresh

━━━ Intent 2 ━━━
Type:     ACTION
Action:   add
Target:   refresh token functionality
Confidence: 85%
Context:
  • dependency: authentication system
  • technology: JWT

━━━ Summary ━━━
Found 2 intent(s):
  ● 2 action(s)
```

## Supported Providers

- **Ollama** (default) - Local LLM, no API key needed
- **Anthropic** - Claude models
- **OpenAI** - GPT models
- **Mistral** - Mistral models
- **LMStudio** - Local models via LMStudio

## Configuration

See `.env_intent.example` for all configuration options.

## Notes

- This is a development tool only
- No data is stored - each session is ephemeral
- Intent extraction quality depends on the LLM model used
- Smaller models (like llama3.2) work well for basic intent extraction