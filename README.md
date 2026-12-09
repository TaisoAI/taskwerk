[![npm version](https://img.shields.io/npm/v/taskwerk.svg)](https://www.npmjs.com/package/taskwerk)
[![CI](https://github.com/TaisoAI/taskwerk/actions/workflows/ci.yml/badge.svg)](https://github.com/TaisoAI/taskwerk/actions/workflows/ci.yml)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

```text
████████╗ █████╗ ███████╗██╗  ██╗██╗    ██╗███████╗██████╗ ██╗  ██╗
╚══██╔══╝██╔══██╗██╔════╝██║ ██╔╝██║    ██║██╔════╝██╔══██╗██║ ██╔╝
   ██║   ███████║███████╗█████╔╝ ██║ █╗ ██║█████╗  ██████╔╝█████╔╝
   ██║   ██╔══██║╚════██║██╔═██╗ ██║███╗██║██╔══╝  ██╔══██╗██╔═██╗
   ██║   ██║  ██║███████║██║  ██╗╚███╔███╔╝███████╗██║  ██║██║  ██╗
   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝ ╚══╝╚══╝ ╚══════╝╚═╝  ╚═╝╚═╝  ╚═╝
```

A task ledger and supervisor for coding agents.

## What is Taskwerk?

Coding agents are good at doing a task and bad at keeping track of a project: they forget the plan between sessions, decide for themselves what they may touch, and call their own work done. Taskwerk does those jobs for them.

- **It keeps the plan.** A goal becomes a tree of tasks with dependencies, stored in SQLite in your project. The plan, the reasons earlier attempts failed and your review feedback survive across sessions and across agents.
- **It decides what an agent may do, and checks what it did.** Every tool call is checked before it runs, and the workspace is compared after it.
- **It does not let an agent close its own work.** Work is *submitted*, taskwerk runs the check itself, and you accept or reject it.

The coding is done by a **doer**: one of two small built-in agents, or any agent that speaks MCP, such as Claude Code. Without AI, taskwerk is also an ordinary task manager.

> **Status.** The ledger, review and doer commands below are newer than the latest npm release (0.7.13). To use them now, install from source (see [Contributing](#contributing)). They are tested against scripted models; runs against real models are still being evaluated.

## Quick start

```bash
npm install -g taskwerk        # or run from source, see Contributing
cd my-project
twrk init                      # creates .taskwerk/ in this directory
twrk aiconfig --choose         # pick a provider and model, and enter the API key
```

`taskwerk` and `twrk` are the same command.

### Let taskwerk plan and run the work

```bash
twrk plan "Add rate limiting to the API" --depth 2   # goal -> tree of tasks
twrk tree                                            # the tree, with what is ready
twrk run TASK-001 --verify "npm test"                # doers work the ready tasks
twrk review                                          # what is waiting for you
twrk review TASK-001.2                               # summary, check result, patch
twrk accept TASK-001.2                               # apply the patch (not committed)
twrk reject TASK-001.3 -m "no eviction of old keys"  # back to todo, with feedback
```

Your checkout is not touched until you accept, and nothing is ever committed: `accept` applies the patch to your working tree and leaves committing to you.

### Or let Claude Code (or another MCP agent) do the work

```bash
claude mcp add taskwerk -- twrk mcp     # run in the project directory
```

Claude Code can then see the tree, claim a task, read its briefing, add notes and submit its work for review. It cannot accept its own work; you do that with `twrk review` and `twrk accept`.

### Or use it as a plain task manager

```bash
twrk addtask "Fix login bug" -p high -t bug
twrk list
twrk start 1                   # 1 means TASK-001; subtasks need the full ID
twrk updatetask 1 --note "Token expiry was in seconds, not ms"
twrk done 1
```

## How a task moves

```
todo --claim--> in-progress --submit--> review --accept--> done
                    |                      \--reject--> todo (feedback kept)
                    \--release / failed run--> todo | blocked
```

- **Ready.** A task is ready when it is `todo`, unclaimed, has no subtasks of its own, is not tagged `needs-plan`, has no parent that is done, cancelled or blocked, and everything it (and its parents) depends on is done. `twrk ready` lists these; `twrk run` works them in priority order.
- **Claim.** One agent holds a task at a time. Claims expire after 2 hours without activity.
- **Review.** Submitted, not yet accepted. Tasks in review do not unblock the tasks that depend on them.
- **Reject.** Drops the submission and keeps your feedback; the next attempt is shown it.
- **Rollup.** When the last subtask of a parent is accepted or marked done, the parent closes too.

## Planning: `twrk plan`

```bash
twrk plan "Migrate auth to JWT"           # new goal: creates the root task and plans it
twrk plan TASK-004 --depth 2              # plan an existing task, two levels deep
twrk plan TASK-004 --dry-run              # show the plan without writing it
```

The planner makes one model call per level. A subtask is a *leaf* when one agent can complete and check it in a single run; anything bigger is tagged `needs-plan` and stays out of the ready queue until it is planned too. Each subtask can carry a `verify` command. Plans are checked (unique keys, known dependencies, no cycles) before anything is written, and every planned task records who planned it, with which model.

You can also build the tree by hand with `twrk addtask "…" -P TASK-004`.

## Running doers: `twrk do` and `twrk run`

```bash
twrk do TASK-007 --verify "npm test -- auth"     # one task
twrk do "Fix the off-by-one in src/pager.js"     # an instruction creates a task first
twrk run TASK-004 --max-tasks 10 --keep-going    # every ready task under TASK-004
twrk run TASK-004 --verify "npm test" --auto-accept   # accept work that passes the check
```

What a run does:

1. **Claims** the task as `@doer-<name>`, so no other agent takes it.
2. **Isolates** the work in a git worktree under `.git/taskwerk-worktrees/`. Your uncommitted changes are copied in and `node_modules` / `.venv` are linked so tests run. `--in-place` turns this off.
3. **Briefs** the doer: where the task sits in the tree, what its dependencies produced, earlier failed attempts, your feedback, and how the work will be checked.
4. **Supervises** every tool call (see below).
5. **Checks** the work: taskwerk runs the verify command itself (`--verify`, or the one the planner set). If it fails, the doer sees the output and tries again (`--retries`, default 2).
6. **Submits** the doer's changes as a patch in `.taskwerk/runs/` and moves the task to `review`. With `--auto-accept` and a passing check, the patch is applied and the task accepted, so `twrk run` can work down a chain of dependent tasks.

A run that the supervisor stops leaves the task `blocked`; other failures return it to `todo`, and the next attempt is told what went wrong.

### The two doers

| | `--doer pi` (default) | `--doer swe` |
|---|---|---|
| Modelled on | [pi](https://github.com/badlogic/pi-mono) | [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent) |
| Works by | tool calls: `read`, `write`, `edit`, `bash` | one shell command per reply, read from the text |
| Needs | a model with tool calling (Anthropic, OpenAI) | any chat model, including local ones |

### Permissions and supervision

| `--mode` | Allowed without asking |
|---|---|
| `read-only` | reads and read-only commands; everything else is denied |
| `ask` | reads only; asks you about everything else |
| `auto` (default) | reads, writes inside the allowed paths, test and build commands; asks about unknown, network and git-history commands |
| `yolo` | everything except the always-denied list |

- `--allow-path <glob>` limits where the doer may write; `--protect <glob>` forbids paths.
- Writes to `.git`, `.taskwerk` and `.env*` are always refused, and `sudo`, `rm -rf /` and `curl | sh` always denied.
- After each call that could change files, taskwerk compares the workspace. A change outside the allowed paths stops the run, whatever the command looked like.
- The same call repeated 3 times gets a warning, 5 times stops the run; so do 5 refusals in a row or running out of `--max-tool-calls`.
- Every decision is logged to `.taskwerk/runs/<run>.jsonl` and summarised on the task.
- Without a terminal (`--non-interactive`), anything that would ask is refused.

This is a set of checks, not a sandbox: the doer runs as your user. For untrusted work, run taskwerk in a container.

## MCP: `twrk mcp`

`twrk mcp` serves the ledger over MCP (stdio) for any agent. Tools: `taskwerk_tree`, `taskwerk_ready`, `taskwerk_show` (with the briefing), `taskwerk_claim`, `taskwerk_note`, `taskwerk_submit`, `taskwerk_release`, `taskwerk_plan`. There is no accept tool.

```bash
claude mcp add taskwerk -- twrk mcp
```

For other clients: command `twrk`, arguments `["mcp"]`, working directory your project. An agent is named after its MCP client unless it passes its own name.

MCP agents use the ledger, but their own tool calls are not supervised by taskwerk; that is done only for runs started with `twrk do` and `twrk run`.

## Managing tasks by hand

```bash
twrk addtask "Security audit" -p critical -t security -d "Q4 audit"
twrk addtask "Write tests" -P TASK-001          # subtask
twrk list                                       # active tasks
twrk list --all --tree                          # everything, as a tree
twrk list -s todo -p high -t bug                # filter
twrk search "login"
twrk showtask 1
twrk updatetask 1 -p high -a @sarah --add-tags urgent --note "Blocked on API"
twrk start 1  |  twrk block 1  |  twrk done 1
twrk statustask 1 cancelled
twrk splittask 1 -n "Backend" "Frontend"
twrk deletetask 1
twrk status                                     # summary of the project
```

Statuses: `todo`, `in-progress`, `blocked`, `review`, `done`, `cancelled`. Priorities: `low`, `medium`, `high`, `critical`.

### Import and export

```bash
twrk export                                 # active tasks to a dated markdown file
twrk export -o tasks.md --all --with-metadata
twrk export -f json --stdout | jq '.[] | select(.priority=="high")'
twrk import tasks.md --dry-run
twrk import tasks.json -f json
```

## AI configuration

```bash
twrk aiconfig --choose                         # interactive
twrk aiconfig --set anthropic.api_key=...      # store a key
twrk aiconfig --provider anthropic --model <model-id>
twrk aiconfig --list-models anthropic
twrk aiconfig --test
twrk aiconfig --show-origin                    # what is set where
```

Settings go to the project (`.taskwerk/config.yml`) by default, or to `~/.config/taskwerk/` with `--global`. `twrk plan`, `do` and `run` also take `--provider` and `--model`.

Providers: Anthropic, OpenAI, Mistral, Grok, Ollama and LM Studio. The `pi` doer needs tool calling, currently Anthropic or OpenAI; the planner and the `swe` doer work with any of them.

### Older AI commands

These predate the ledger and are likely to change or be removed:

- `twrk ask "…"` answers questions about your tasks and files (read-only).
- `twrk agent "…"` is a chat agent that can edit tasks and files, without the supervision described above.
- `twrk chat`, `twrk context` hold conversations.
- `twrk intents` tracks requests captured from chat.
- `twrk llm "…"` sends a prompt straight to the configured model.

## Files

```
.taskwerk/
├── taskwerk.db          tasks, notes, timeline (SQLite)
├── config.yml           project settings
├── taskwerk_rules.md    project conventions
├── runs/                one .jsonl log and one .patch per doer run
└── logs/
```

`config.yml` and `taskwerk_rules.md` can be committed and shared. `taskwerk.db`, `runs/` and `logs/` are local state; add them to `.gitignore` unless you mean to share the task data.

## Documentation

- [Agents, doers and the ledger](docs/doers.md): the full design, with its limits
- [Build guide](docs/BUILD.md)
- [Release process](docs/release-process.md)

`twrk <command> --help` has examples for every command.

## Contributing

```bash
git clone https://github.com/TaisoAI/taskwerk.git
cd taskwerk
npm install
npm link            # puts this checkout's taskwerk / twrk on your PATH
npm test            # lint + tests
npm run dev -- list # run the CLI from source
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/release-process.md](docs/release-process.md).

## License

MIT © [Taiso.ai](https://www.taiso.ai)
