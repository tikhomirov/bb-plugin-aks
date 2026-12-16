![AKS — BB plugin: memory, task management, conversation history, skills and AI documentation for AI agents](docs/images/banner-bb-plugin.png)

# AKS Memory for BB

[English](README.md) | [Русский](README.ru.md)

[![BB](https://img.shields.io/badge/BB-%3E%3D0.52-blue.svg)](https://getbb.app)
[![Plugin SDK](https://img.shields.io/badge/Plugin%20SDK-%3E%3D0.6.313-green.svg)](https://getbb.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/tikhomirov/bb-plugin-aks?color=orange)](https://github.com/tikhomirov/bb-plugin-aks/releases)

> **AKS (Agent Knowledge System)** is a local SQLite-based layer for AI agents: on-demand memory, task tracking with reports and scores, history search, skill management and knowledge for people. This plugin integrates AKS into BB: it installs the AKS runtime automatically, removes memory-plugin conflicts, binds AKS projects to BB projects, gives agents native `aks_*` tools, and adds a dashboard with statistics, prompts, project links and live settings.

## Why AKS Memory exists

Agents working on long projects face the same problems every time:

- **Context is lost between sessions.** Decisions, preferences and project facts disappear when a BB chat ends or a new chat starts.
- **Memory is mixed with history.** Dumping conversations, rules and files into every prompt makes agents slow, noisy and expensive.
- **Facts from different projects get mixed.** Different BB projects and worktrees need isolated knowledge, but a path-based project identity is unstable across worktrees.
- **There is no task score.** You cannot tell whether an agent actually solved a task or merely looked busy; complex work needs reports and quality criteria.
- **People and agents use the same files.** It is hard to separate human documentation from working memory that agents can safely query and update.
- **Two memory plugins fight each other.** Installing another memory plugin duplicates tools, instructions and databases, causing ambiguous agent behavior and wasted context.
- **Manual AKS setup is friction.** Global npm installs, per-machine configuration and missing runtimes block adoption across different BB machines.

AKS solves the knowledge side by separating **working memory** (for agents, on demand) from **documentation** (for people and agents, in files), keeping per-project isolation, tracking tasks with reports and scores, managing skills and preserving history. **This plugin solves the BB integration side**: automatic runtime setup, one memory system per installation, BB project bindings, tools, CLI and visibility.

## What AKS is

AKS — **Agent Knowledge System** — is a local SQLite-based system that works with multiple agents (OpenCode, Claude Code, Codex, Pi and others) and needs no network or external LLM for basic operation. Core project: [tikhomirov/aks](https://github.com/tikhomirov/aks).

AKS is not only memory. It is also the documentation and environment layer for agents: shared project rules, task tracking, reports, quality criteria, skills and history.

- **Memory system** — on-demand, scoped memory in local SQLite. A short bootstrap is always loaded; the rest is recalled only when requested. Scopes: `global`, `domain`, `project`, `task`, `agent`. One fact — one key, with source, date and confidence. Secrets are redacted on write.
- **Task system** — Jira-style IDs `ABC-N`: `ABC` is an immutable three-letter project code, `N` only grows and is never reused. Statuses: `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. Complex tasks require a report and a score; criteria groups and pass threshold are configurable per project in `.ai/quality.yml`.
- **History** — separate FTS5 database for searching past discussions without mixing them into memory.
- **Skills** — internal system skills and external skills from Git repositories with pinned commits. Drafts → audit → active; global skills are linked into agent skill directories, project skills are linked into `<project>/.agents/skills`.
- **Knowledge base** — documentation split by audience: files for people (`AGENTS.md`, `.ai/INDEX.md`, `.ai/knowledge/`, `.ai/handoff/`, `Reports/`) and working memory for agents.

## What this plugin does

- **Automatic AKS installation.** The verified AKS core and its pure-JS dependency are vendored into the plugin and materialized on the selected memory host when the plugin loads. No global npm, sudo or network is required.
- **One memory system without conflicts.** Known conflicting memory plugins (`memory`, `bb--memory`, `claude-mem`) and configured extra IDs are disabled only after the AKS runtime is ready. Their data is preserved. If a conflict remains, memory writes are blocked and a clear diagnostic is shown.
- **Explicit project binding.** BB server/project IDs are mapped to AKS projects. Different chats and worktrees of one BB project share knowledge; different projects stay isolated.
- **Native agent tools.** `aks_recall`, `aks_remember`, `aks_get`, `aks_history`, `aks_skills` (global skill listing, search, reading and draft creation), `aks_tdd_status` (TDD/DoD fields for a task) and gated `aks_task_done` with bounded output and trusted project context. Model arguments cannot supply another project ID.
- **CLI.** `bb aks status|remember|recall|history|get|forget|tdd-status|task|skills`.
- **Skills management.** Global skills are synced from configured Git sources and exposed to agents; project skills are linked into the project checkout. Agents can create drafts for repeatable procedures, but drafts stay hidden until a person promotes them in the Skills tab or via CLI.
- **Reliable writes.** `operationId` makes retries idempotent; `replace` requires `expectedRevision`, so stale writes are rejected instead of silently overwriting newer knowledge.
- **History that tells the truth.** `aks_history` combines AKS external history with BB conversation search filtered to the current project, and notes when BB returned a partial page.
- **Dashboard and live settings.** AKS Memory page in BB with tabs for overview, projects, tasks, prompts, memory, skills, context usage and settings; project repository links; database size; prompt frequency; context overhead; live settings with validation.

## Quick start: give this prompt to a BB agent

Copy the prompt below into a BB thread, replace `<project IDs or paths>` with your projects, and let the agent install and configure AKS Memory:

```text
Set up AKS Memory (Agent Knowledge System) for BB and configure it per project.

1. Install the plugin and reload it:
   bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.2.0 --yes
   bb plugin reload aks
2. Verify activation: `bb aks status --json` must show `ready: true` and `coreApiVersion`. If it is an error, show me the error and stop.
3. Choose the memory host. Leave `memoryHostId` empty to use BB's primary host; otherwise set the connected host that should own the single shared AKS database:
   bb plugin config aks set memoryHostId <host-id>
   Leave `aksHome` empty to reuse standard AKS storage, or set an absolute path on that host for an isolated database:
   bb plugin config aks set aksHome <absolute-path>
4. For each project in this list: <project IDs or paths>
   a. Choose a stable three-letter uppercase project code (like Jira: ABC-N). If the project already has an AKS code in AGENTS.md, keep it.
   b. In the project checkout on its machine, initialize AKS project docs and tasks:
      aks project init --code <CODE> --migrate-docs none
      (use --upgrade for an existing AKS project).
      If the `aks` CLI is not available on that machine, use the plugin-only path: bind project memory with `bb aks remember "<verified project fact>" --key <key> --scope project --project <proj_id>` and continue with `bb aks` commands.
   c. Check active AKS skills with `bb aks skills list` and link only relevant project skills:
      aks project skills link <skill-names...>
      For a repeatable procedure not covered by an active skill, create a draft with `bb aks skills draft --name <slug> --description "Use when ..." --body "<steps>"`; ask me before promoting it.
   d. Verify isolation: save a project fact with `bb aks remember "<fact>" --key <key> --project <proj_id>`, recall it with `bb aks recall "<query>" --project <proj_id>`, and confirm another project does not see it.
5. Do not add a second memory plugin or copy memory into files. Do not store secrets or tokens. Report the activation status, memory host, configured projects and any errors.
```

## Tasks like Jira, with your own quality criteria

AKS tasks look and feel like simple Jira tasks, which matters for traceability and for talking about work with people and agents:

- Each task has an ID `ABC-N`: `ABC` is the project code (three uppercase Latin letters, immutable once assigned) and `N` is a monotonically growing number that is **never reused**, even after reopen or cancel.
- Statuses are explicit: `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. `.ai/TASKS.md` is a generated mirror for people; AKS owns the state.
- Complex tasks require a report (`Reports/ABC-N.md`) and a score. A score without a report or a report without a score is rejected.
- **Criteria and pass threshold are defined by you**, not hard-coded. Edit `.ai/quality.yml` in the project:

```yaml
quality_level: 2
max: 10
pass: 7
groups:
  - name: Result
    max: 4
    levels:
      "0": "No changes or task not solved"
      "4": "Fully: criteria, compatibility and docs"
  - name: Tests
    max: 3
    levels:
      "0": "Tests not run"
      "3": "E2E or contract checks on risky spots"
```

`pass` is the pass threshold (default `5`, score range `0..10`), `groups` and their `levels` describe your own evaluation criteria, and `quality_level` versions those criteria. A task scored below `pass` closes as `not_done`; the report template shows your configured `pass` and `max`. The Task tab in AKS Memory displays task statuses, scores and project links.

For code tasks, `.ai/quality.yml` can also define executable TDD/DoR/DoD gates (`tdd`, `test`, `dor`, `dod`, `quality_gates`, `review.human_required`). A task tagged `code` needs DoR fields and a recorded failing test before start, passing tests and coverage before done, a filled report with RED/GREEN confirmation, independent verifier approval and human approval for sensitive categories. The BB plugin exposes the status and gates closing through `aks_tdd_status` and `aks_task_done` (or `bb aks tdd-status` / `bb aks task done`): when criteria are unmet the tool returns a clear error listing every failed check. Task operations are idempotent with `operationId` and guarded by `expectedRevision`, so retries do not create duplicate events or test records.

## One project, many agents — shared memory, skills and docs

AKS turns a project into a shared working environment for different agents and providers:

- **Shared working memory** — OpenCode, Claude Code, Codex, Pi and BB threads on the same host use the same AKS SQLite store (`AKS_HOME`). A fact saved by one agent is recalled by another; scopes keep global preferences separate from project and task facts.
- **Shared skills** — active global skills are linked into the agents' skill directories; project-relevant skills are linked into `<project>/.agents/skills` (with native agent dirs like `.claude/skills` and `.pi/skills` able to point there too). All agents in the project can discover and use the same procedures.
- **Shared documentation** — `AGENTS.md`, `.ai/INDEX.md`, `.ai/TASKS.md`, `.ai/quality.yml`, `.ai/knowledge/`, `.ai/handoff/` and `Reports/` are versioned files for people and agents. They define project goals, rules, current task state and reports so another agent can continue the work.
- **Shared task state** — `ABC-N` tasks, statuses, reports and scores let an agent see what the previous agent finished and what is still open.
- **History continuity** — `aks_history` searches AKS history and BB conversations for the current project, regardless of which provider ran the BB thread. AKS external history currently ingests OpenCode sessions and imported claude-mem data; Claude Code/Codex/Pi sessions are not auto-ingested, but their shared memory, skills and `.ai/` docs remain available.

## One memory host, many devices

- `memoryHostId` selects one connected host in this BB installation as the owner of the AKS runtime and SQLite database. BB's desktop, web and mobile clients, plus threads running on any machine, all reach that same store through the BB server and host RPC — remote devices do not need their own AKS installation.
- Leave `memoryHostId` empty to use BB's primary host. `aksHome` (absolute path on the memory host) isolates the database; empty reuses standard AKS storage so existing AKS CLI/MCP sessions on that host share the same memory.
- AKS SQLite uses WAL and local file locking. Do **not** point two independent BB servers at the same `aks.db` through a network filesystem; for multiple BB servers use separate stores or backup/export/import. This single-memory-host model is covered by the plugin's host-routing test.

## Skills: global and project

AKS works with skills at two levels:

- **Global skills** live in `~/.config/aks/skills/{active,drafts,archive}`. They are synced from configured sources in `skills/sources.json` — the AKS internal skills and your own Git repository (by default `tikhomirov/skills`) — and linked into configured agent skill directories. `bb aks skills sync` updates them; `bb aks skills list/search/get` inspects them; `aks_skills` exposes the same operations to BB agents.
- **Project skills** are linked into `<project>/.agents/skills` as symlinks to active global skills. `aks project init` detects the stack and links relevant skills automatically; `aks project skills link <name...>` adds or removes them for one project.
- **Online search is deliberate.** `bb aks skills search "<topic>" --online` (or `aks skills search`) can query skills.sh and show suggestions, but AKS never silently installs arbitrary internet skills. To add an internet skill, add its trusted Git source to the skill sources or your own skills repo, then run sync. Ask the user before installing external skills.
- **Drafts, never auto-promoted.** After a repeatable multi-step procedure that no active skill covers, an agent can create a draft through `aks_skills` (`action: "draft"`), `bb aks skills draft --name ... --description "Use when ..." --body ...`, MCP `skills_learn`, or `aks skills learn --name ... --description ... --file -`. Drafts are hidden from agents until a person reviews and promotes them in the **Навыки** tab of AKS Memory or with `bb aks skills promote <name>`. Drafts and agent-created skills can be archived; managed system/external skills are updated from their source.
- **Context budget** — active skills are limited (30 by default), each has a short description with a `Use when…` trigger, and only relevant skills are linked into a project.

## How an agent works with AKS in BB

```text
Person works in a BB thread
    ↓
Agent reads project instructions and AKS memory protocol
    ↓
Agent recalls facts: aks_recall "<question>" (bounded, project-scoped)
    ↓
Agent works and writes verified facts: aks_remember (key, source, revision)
    ↓
Complex work: AKS task ABC-N + report + score in the project
    ↓
Agent searches past context: aks_history (AKS history + BB conversations)
    ↓
Result: project knowledge stays isolated, bounded and visible in the AKS Memory page
```

## Screenshots

![AKS Memory overview: database size, projects, memories, tasks and recent activity](docs/images/overview.webp)

![Projects with memory, tasks and repository links](docs/images/projects.webp)

![Prompt history with frequency and token estimates](docs/images/prompts.webp)

![Context overhead and retrieval limits](docs/images/context.webp)

## Installation

From GitHub:

```sh
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.2.0 --yes
```

From a local checkout:

```sh
npm install
npm run build
bb plugin install . --yes
```

Then open **AKS Memory** in the BB sidebar or check:

```sh
bb aks status
```

Requirements:

- BB 0.52+ with Plugin SDK 0.6.313+.
- Node.js 22 or newer on the memory host (the host selected for AKS).
- A connected BB primary host, or an explicit `memoryHostId` setting.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `aks_recall` | Search durable memory for the current project. Returns compact cards within a token budget |
| `aks_remember` | Save a confirmed fact, decision, rule, preference, feedback or lesson |
| `aks_get` | Read one memory record by id (`m_12`) |
| `aks_history` | Search AKS external history and BB conversations for the current project |
| `aks_skills` | List/search/read active AKS skills or create a draft skill after a repeatable procedure |
| `aks_tdd_status` | Return `failing_test_exists`, `tests_pass`, `mutation_score`, `repair_attempts`, coverage, verifier and issues for a task |
| `aks_task_done` | Close a task through TDD/DoD gates; blocks incomplete work; idempotent with `operationId` and `expectedRevision` |

The bundled `aks-memory` skill gives agents one short protocol: recall before asking, save only durable confirmed knowledge, use stable keys, default to project scope, reuse `operationId` on retries, and re-read a record before replacing it with a new revision.

## CLI

```sh
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--max-tokens N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
bb aks tdd-status <ID> [--json]
bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--json]
bb aks skills list [--all] [--json]
bb aks skills search <query> [--online] [--json]
bb aks skills get <name> [--json]
bb aks skills draft --name <slug> --description "Use when ..." --body "<steps>" [--json]
bb aks skills promote <name> | archive <name> [--json]
bb aks skills sync [--dry-run] [--offline] [--update] [--json]
```

## Settings

| Setting | Meaning |
| --- | --- |
| `autoDisableConflicts` | Automatically disable detected conflicting memory plugins (default `true`) |
| `extraConflictingPlugins` | Additional exact conflicting plugin IDs, comma-separated |
| `memoryHostId` | Host that stores AKS and runs its runtime; empty uses BB's primary host |
| `aksHome` | Absolute `AKS_HOME` on the memory host; empty uses standard AKS storage |

Change them in **Settings → Installed plugins → AKS Memory**, on the **AKS Memory → Settings** page, or via CLI:

```sh
bb plugin config aks set autoDisableConflicts true
```

## Context overhead

AKS does not load all memory into the prompt. The always-on cost is the `aks-memory` skill description plus short instructions for seven tools. The full skill text and memory records are loaded on demand through bounded tools. The **Context** tab shows exact numbers for your installation and the `recall` / `history` token limits from AKS config.

## Data and security

- Memory lives in local SQLite (`aks.db`) and history in `history.db`; the plugin sends no data to external services.
- Secrets and tokens are not stored in plugin settings; `aksHome` is only a path.
- Repository links and project paths are displayed only to the local BB owner.
- Disabling the plugin keeps AKS data. Disabling a conflicting memory plugin keeps its data too.
- Host operations run in a separate process with a 30-second timeout and bounded output; if the AKS host is unavailable, normal BB work is not blocked.

## Development

```sh
npm install
npm test            # 19 tests: core, runtime, plugin harness, UI
npm run typecheck
npm run build
bb plugin doctor
bb plugin publish --check --source github
```

Repository layout:

- `server.ts` — backend: activation, conflicts, settings, RPC, agent tools, CLI, dashboard aggregation.
- `host.ts`, `contract.ts`, `host/aks-adapter.mjs` — host RPC and adapter to the public AKS API.
- `lib/activation.ts` — single memory owner and conflict-disabling order.
- `lib/runtime.ts` — integrity check, atomic runtime materialization and bounded execution.
- `app.tsx` — AKS Memory page.
- `vendor/aks-core.json` — vendored AKS core, internal skill sources and pure-JS `yaml`. Refresh with `node scripts/vendor-core.mjs /path/to/aks`.
- `tests/` — unit, runtime, plugin harness and UI tests.

## Limitations and next steps

The plugin covers the core flow: project → thread → confirmed knowledge → tools and CLI, plus global/project skill visibility and draft review. Integration with BB Tasks and quality evaluation, deeper skill source authoring from the UI, and importing old AKS tasks into BB Tasks remain separate next steps.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
