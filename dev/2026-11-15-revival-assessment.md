# Taskwerk Revival Assessment

**Date:** 2026-11-15
**Scope:** Full read of the repo at commit `35aec4e` (last change 2025-09-08), plus running tests, lint, `npm audit`, and the CLI against the checked-in `.taskwerk/taskwerk.db`.
**Author:** Claude (Fable 5.1), at Manu's request. Opinions below are the model's; facts were verified in-session.

---

## 1. Summary

The task-manager core is solid and still works 18 months later. The AI layer is where the project stalled, and most of it is now obsolete, not because it was wrong but because the problems it solved no longer exist. The recursive-decomposition thesis is still alive, but the problem has moved from "how to split" to "how to remember, verify and coordinate."

Recommendation in one line: **keep the task store, delete the agent, expose the store over MCP, and build the decomposition tree on top of the schema that already exists.**

---

## 2. State of the repo (verified)

| Item | Finding |
|---|---|
| Version | `0.7.15-dev1` locally, `0.7.13` on npm (published 2025-07-26) |
| Size | ~21k lines in `src/`, ~13k lines in `test/` + `tests/` |
| History | 200 commits: 22 in Jun 2025, 175 in Jul 2025, 3 in Sep 2025 |
| Runtime | Runs on Node 22 with no native rebuild; `list`, `status`, `intents`, `about`, help all work |
| `test/` | 57 files, 655/655 pass, ~4s |
| `tests/` | 4 files, 23 of 48 fail, one file fails to load. **Not run by `npm test`.** |
| Lint | Clean |
| `npm audit` | 22 vulns (3 critical, 14 high), almost all dev-only (vite, launch-editor). One runtime: `yaml` moderate, fix available |
| Outdated | eslint 8 (EOL), commander 11 vs 14, inquirer 9 vs 12, vitest 3 vs 4, chalk 5 vs 6 |
| Secrets | No real key ever committed (full history scanned). Untracked `.env` holds a real-looking OpenAI key; rotate it. The "remove exposed API key" commit only commented out a placeholder. |

### Bugs found

1. **README quick-start is broken.** README teaches `taskwerk add` / `taskwerk update`; the real commands are `addtask` / `updatetask`. `taskwerk add "x"` returns `error: unknown command 'add'`. 14 occurrences in README.
2. **Literal `~` directory in repo root.** Config default `~/.taskwerk/logs` (`src/config/schema.js:216`) is never tilde-expanded by `src/logging/logger.js`, so logs land in `./~/.taskwerk/logs/`.
3. **Agent loop termination is string matching.** `src/commands/agent.js` ~line 410: if the reply contains `done`, `complete` or `finished` the loop exits; otherwise it injects "Is the task complete? If not, continue working on it." Fragile and token-hungry.
4. **Every hardcoded model is retired.** `src/ai/providers/anthropic.js` probes five Claude 3-era models by sending "Hi" to each. OpenAI filter only admits `gpt-4`, `gpt-3.5`, `o1` names.
5. **Abandoned config refactor.** Three config managers (`config-manager.js`, `config-manager-wrapper.js`, `config-manager.original.js`) plus `global-config-manager.js`. The `.original.js` is dead code. The failing `tests/` directory is the test suite for this refactor.
6. **Duplicate task creation, probable.** Local DB has 12 tasks, 11 of which are near-identical "Fix login bug" entries all created 2025-07-28. Looks like intent-to-task conversion firing repeatedly during testing. Not confirmed as a bug vs. manual test noise.

### Hygiene

- Stray dirs: `test-chat-context.sh`, `test-context-*/`, `test-directory/`, `test-global/`, `test-playground/`, `coverage/`, `dist/`, `~/`, `.DS_Store`
- ~11,800 lines of planning markdown in `dev/` and `docs/`, much of it describing as pending things that now exist (and vice versa). Roadmap targets Q1 to Q3 2025.

---

## 3. What is good and should be kept

- **`src/db/`** Schema with indexes, triggers, generated columns, migrations table. Already has `parent_id`, dotted subtask IDs (`TASK-001.1`), `task_dependencies`, `task_timeline`, and later `source`, `context_id`, `intent_group_id`, `correlation_id` columns.
- **`src/api/taskwerk-api.js`** Clean service layer. SQL parameterized throughout (only two internal table-name interpolations in `db/utils.js`, which are fine).
- **`src/commands/task/*`, `export.js`, `import.js`** Working CLI with fuzzy IDs, quick verbs (`done`, `start`, `block`), markdown round-trip designed to be pasted into an LLM.
- **`src/errors/`** Structured errors with `--verbose-error` JSON mode for automation.
- **`test/`** and its helpers. Green, fast, real asset.
- **Tool system shape** (`src/ai/tools/`, `base-tool.js`, permission prompts, path-traversal check in `write-file.js`). The *design* maps nearly 1:1 onto MCP tools even if the executor around it should go.
- **CI workflow** exists and is sane.

---

## 4. What is obsolete and why

### The intent layer (~4,000 lines, 7 files)

`intent-processor.js`, `intent-loop.js`, `intent-extractor.js`, `intent-task-extractor.js`, `intent-task-manager.js`, `task-enricher.js`, `chat-processor.js`. Two parallel designs (`IntentLoop` and `IntentProcessor`) coexist. `task-enricher` and `chat-processor` have zero test references.

This was built in mid-2025 to compensate for models being unreliable at turning messy language into structured tasks: extractors, clarification rounds, confidence thresholds, pronoun resolution. Frontier models now do that in one call with a JSON schema. The layer was scaffolding for a weakness that no longer exists. **Drop it, or freeze it behind a flag.**

### The agent loop and provider layer

`agent.js`, `ask.js`, `chat.js`, `llm-manager.js`, `providers/*`. A CLI with its own agent loop and hand-rolled tool executor is competing with Claude Code and its peers in late 2026, and losing. The agents now live outside the tool. **Delete the loop. Keep the tool-spec shape only as a reference for the MCP server.**

---

## 5. The decomposition thesis, restated for 2026

The original roadmap (Phase 2, "PRD-to-Tasks Engine", `twrk plan decompose --max-depth 3`) was about teaching a model to split a requirement into subtasks. That got easy. Agents do it implicitly every session.

What is still unsolved, and where this schema is already pointed:

1. **Persistent tree with provenance.** Agents decompose and then forget. Each session re-derives the plan, loses why a branch was pruned, and has no durable record of what was tried. `parent_id`, dotted IDs, `task_dependencies`, `task_timeline`, `source`, `context_id`, `correlation_id` are the skeleton of "which agent created this node, from which parent, under which instruction."
2. **Stopping criteria.** The hard question was never how to split but when to stop, and when to collapse a subtree because the parent was wrong. `--max-depth` was the 2025 control. The 2026 version is a **leaf test**: a node is a leaf when a single agent can complete *and verify* it in one bounded run.
3. **Verification as a first-class state.** Status enum is `todo / in-progress / blocked / done`. The missing state is **"claimed done by an agent, not yet verified."** That one addition is what separates a task tracker from a plan an agent can be trusted to execute.
4. **Multi-agent claiming.** Several agents on one tree need to claim leaves, release on failure, and surface conflicts. SQLite on a local file is fine for this on one machine, and nobody has shipped it cleanly.

**Framing:** Taskwerk should not be the agent. It should be the memory and the ledger that agents are bad at keeping. A human or top-level agent writes a goal; agents decompose it into the tree; each leaf is executed by whatever agent is handy; taskwerk holds state, dependency graph, verification status and audit trail across sessions. Exposed over MCP, every agent gets it for free.

---

## 6. Recommended plan

### Week 1: clear the ground

- [ ] Delete `~/`, `test-*`, `coverage/`, `dist/`, `.DS_Store`, `test-chat-context.sh`
- [ ] Delete `src/config/config-manager.original.js`; decide whether to fix or delete `tests/` (recommend delete; fold any still-relevant cases into `test/config/`)
- [ ] Delete or flag-gate the intent layer and `agent` / `ask` / `chat` commands
- [ ] Fix README commands (`add` to `addtask`, etc.) or add `add` / `update` as aliases in `src/cli/index.js`
- [ ] Fix tilde expansion in `logger.js`
- [ ] Bump deps: eslint 9 (flat config), commander 14, vitest 4, `npm audit fix`
- [ ] Rotate the OpenAI key in `.env`
- [ ] Archive `dev/*.md` older than this file into `dev/archive/2025/`

### Week 2: the experiment

- [ ] Add `verified` (or `review`) to the status enum, and an `owner` / `claimed_by` column with `claimed_at`
- [ ] Write an MCP server over `TaskwerkAPI` with ~5 tools: `plan` (create subtree under a node), `claim`, `complete`, `verify`, `tree` (read subtree with status)
- [ ] Point Claude Code at a real goal in this repo with the server attached and watch whether it uses the tree or ignores it

That test tells you in an afternoon whether the decomposition thesis survives contact with 2026 agents. If agents use the tree unprompted and it survives across sessions, that is the 0.8 product. If they ignore it, the store is still a nice local task CLI and nothing was lost.

### Explicitly out of scope for revival

- Multi-provider LLM abstraction
- Interactive chat REPL
- Intent extraction / clarification loops
- Binary builds (`build:exe`) until there is a reason

---

## 7. Open questions for Manu

- Is the target user a human running `twrk` by hand, or an agent calling MCP tools? The CLI surface can shrink a lot if it is the latter.
- Single machine / single repo, or should the tree be shareable across machines? Changes whether SQLite stays.
- Which entity owns this going forward? The remote is `TaisoAI/taskwerk`; commits must use the matching identity.
