import { Command } from 'commander';
import { McpServer } from '../mcp/server.js';
import { openApi } from './doer-cli.js';

export function mcpCommand() {
  return new Command('mcp')
    .description(
      'Serve the task ledger over MCP (stdio) so any agent can plan, claim and submit tasks'
    )
    .addHelpText(
      'after',
      `
Tools: taskwerk_tree, taskwerk_ready, taskwerk_show, taskwerk_claim, taskwerk_note,
       taskwerk_submit, taskwerk_release, taskwerk_plan
Agents can submit work for review but cannot accept it; use "twrk review" / "twrk accept".

Claude Code (run in the project directory):
  $ claude mcp add taskwerk -- twrk mcp

Other clients: command "twrk", args ["mcp"], working directory = your project.`
    )
    .action(async () => {
      // stdout carries the protocol; anything else (logger, warnings) goes to stderr.
      console.log = (...args) => console.error(...args);
      console.info = (...args) => console.error(...args);
      const api = openApi();
      await new McpServer(api).start();
    });
}
