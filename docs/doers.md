# Agents, doers and the ledger

Taskwerk is not the agent. It is the **ledger and the supervisor** that agents are bad at being for themselves:

- it remembers the plan (a tree of tasks with dependencies) across sessions and across agents,
- it decides what each agent may do, and checks what it actually did,
- it does not let an agent mark its own work done: work is *submitted*, taskwerk verifies it, and a human (or a passing check with `--auto-accept`) accepts it.

The coding itself is done by a **doer**: one of two small built-in agents, or any external agent (Claude Code, pi, Cursor) connected over MCP.

```
twrk plan "Add rate limiting to the API" --depth 2     # goal -> tree of leaves
twrk tree TASK-010                                     # see it
twrk run TASK-010 --verify "npm test"                  # doers work the ready leaves
twrk review                                            # what is waiting for you
twrk review TASK-010.2                                 # summary, verification, patch
twrk accept TASK-010.2     |   twrk reject TASK-010.2 -m "missing eviction"
```

## The lifecycle of a task

```
todo --claim--> in-progress --submit--> review --accept--> done
                    |                      \--reject--> todo (feedback kept)
                    \--release / failed run--> todo | blocked
```

- **claim** is atomic. Two agents never hold the same leaf. Claims expire after 2 hours without activity; doer runs keep theirs alive.
- **review** is the "claimed done, not yet verified" state. Tasks in review do not unblock their dependents.
- **reject** drops the submission and records the feedback; the next attempt sees it.
- When the last subtask of a parent is accepted (or marked done), the parent closes itself (rollup). A parent whose subtasks were all cancelled is left for a human.

## The tree (`src/ledger/`)

A task is **ready** when it is `todo`, unclaimed, has no open subtasks, is not tagged `needs-plan`, and every dependency of it *and of its ancestors* is closed. `twrk ready` lists them; `twrk run` works through them in priority order.

Subtasks nest to any depth (`TASK-010.2.1`). Every planned task records its provenance in `metadata.plan` (who planned it, which model, under which instruction).

**The briefing.** Before a doer starts, taskwerk gives it context it would otherwise have to rediscover: where the task sits in the tree, its siblings (so it does not do their work), what its dependencies produced (their review summaries), earlier failed runs and reviewer feedback, and the command that will be used to check it. MCP agents get the same briefing from `taskwerk_show`.

## Planning (`twrk plan`, `src/orchestrator/planner.js`)

One model call per level, answered as JSON. The prompt applies a **leaf test**: a subtask is a leaf when one agent can complete *and verify* it in a single bounded run. Non-leaves are tagged `needs-plan` and stay out of the ready queue until planned (with `--depth N` or a later `twrk plan <id>`). Each subtask may carry a `verify` command. The plan is validated (unique keys, known dependencies, no cycles) before anything is written. `--dry-run` shows it without writing.

## Running a task (`twrk do`, `twrk run`, `src/orchestrator/run-task.js`)

1. **Claim** the task as `@doer-<name>`.
2. **Isolate.** In a git repo, the doer works in a detached worktree under `.git/taskwerk-worktrees/<task>`. Your uncommitted changes are copied in, and `node_modules`/`.venv` are linked so tests run. Your checkout is not touched. `--in-place` turns this off.
3. **Supervise.** Every tool call goes through the supervisor (below).
4. **Verify.** When the doer says it is finished, *taskwerk* runs the verify command (from `--verify`, the task, or an ancestor). If it fails, the output goes back to the doer, which continues the same conversation (`--retries`, default 2).
5. **Submit.** The doer's changes become a patch in `.taskwerk/runs/<run>.patch`, the worktree is removed, and the task moves to `review` with the summary, verification result and patch path. With `--auto-accept` and a passing verification the patch is applied and the task accepted, which lets `twrk run` walk a dependency chain.
6. **Fail.** A run that halts (scope violation, loop, Ctrl-C) leaves the task `blocked`. Other failures return it to `todo` with the attempt recorded for the next briefing.

Nothing is ever committed. `twrk accept` applies the patch to your working tree, using a 3-way merge if the tree has moved on (merged results are staged), and leaves committing to you.

Verify commands you type are trusted. Verify commands written by a planner model only run if *every* part of them classifies as a read or a test/build command; `rm -rf build && npm test` is refused.

## The two doers (`src/doers/`)

| | `pi` | `swe` |
|---|---|---|
| Modelled on | pi coding agent (`badlogic/pi-mono`) | mini-swe-agent (`SWE-agent/mini-swe-agent`, text-based variant) |
| Actions | Native tool calls: `read`, `write`, `edit` (exact-text `edits[]`), `bash` | One fenced bash block per reply, parsed from text |
| Done when | Model replies with no tool calls | First output line is `COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT` and exit 0 |
| Limits | `--max-steps` turns | `--max-steps`, wall time, 3 consecutive format errors |
| Model needs | Tool calling (Anthropic, OpenAI) | Any chat model, including local ones |

Both take the same hooks, so one policy covers both:

```js
hooks.beforeToolCall({ doer, turn, id, tool, args }) -> { allow, reason }
hooks.afterToolCall(event, result) -> { halt?, reason?, steer? }
```

A doer never runs a call that `beforeToolCall` refuses; the reason goes back to the model as the tool result. `steer` injects a message before the next model call; `halt` stops the run.

## The supervisor (`src/supervisor/`)

1. **Gate.** File tools are checked against the write scope. Bash commands are classified (read, write, exec, network, vcs, dangerous, unknown) and their redirect, `tee` and `rm` targets checked against the scope. The answer is allow, deny or ask; ask prompts you (once, always for this run, deny, deny and stop). Without a TTY, ask means deny.
2. **Verify each call.** The workspace is snapshotted before each non-read call and diffed after it. Any change outside the scope halts the run, whatever the classifier predicted (this catches `node -e`, scripts and so on).
3. **Watch.** The same call 3 times gets a steer; 5 times halts. It also halts after 5 denials in a row, and enforces a tool-call budget and a cap on files changed.
4. **Record.** Every decision, result, diff and verification is appended to `.taskwerk/runs/<run>.jsonl`. Each run is also summarised on the task (`metadata.doer_runs`, a note, timeline events).

| Mode | Allowed without asking |
|---|---|
| `read-only` | reads and read-only commands; everything else is denied |
| `ask` | reads only; asks for everything else |
| `auto` (default) | reads, in-scope writes, test and build commands; asks for unknown, network and git-history commands |
| `yolo` | everything except the hard-deny list |

Always enforced: no writes to `.git/**`, `.taskwerk/**` or `.env*`. Always denied: `sudo`, `rm -rf /` or `~`, `curl | sh`, and direct `sqlite3` access to `.taskwerk`. `git push` always asks.

## External agents over MCP (`twrk mcp`, `src/mcp/server.js`)

```
claude mcp add taskwerk -- twrk mcp
```

Tools: `taskwerk_tree`, `taskwerk_ready`, `taskwerk_show` (with the briefing), `taskwerk_claim`, `taskwerk_note`, `taskwerk_submit`, `taskwerk_release`, `taskwerk_plan`. There is deliberately no accept tool: an agent can submit work but cannot close it. The agent name defaults to the MCP client's name.

## Limits of this design

- The classifier is a heuristic, not a sandbox. The doer runs as your user. The worktree protects your checkout, and the per-call diff catches out-of-scope changes inside the workspace, but neither stops writes outside the repository or network side effects. For untrusted tasks, run in a container.
- The worktree starts from your current files, not from commits you have not made yet in other worktrees. Files that git ignores (other than `node_modules` and virtualenvs) are not copied in.
- The per-call diff skips `.git`, `node_modules`, `.taskwerk`, `dist`, `coverage` and `.venv`, and stops after 20,000 files.
- Symlinks inside the workspace that point outside it are not resolved.
- Tool calling is implemented for the Anthropic and OpenAI providers. Other providers work with the `swe` doer and the planner.
