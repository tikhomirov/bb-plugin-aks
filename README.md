![AKS — BB plugin: memory, task management, conversation history, skills and AI documentation for AI agents](docs/images/banner-bb-plugin.png)

# AKS Memory for BB

[English](README.md) | [Русский](README.ru.md)

[![BB](https://img.shields.io/badge/BB-%3E%3D0.52-blue.svg)](https://getbb.app)
[![Plugin SDK](https://img.shields.io/badge/Plugin%20SDK-%3E%3D0.6.255-green.svg)](https://getbb.app)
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
- **Native agent tools with thread modes.** By default a thread is a normal BB agent with AKS memory tools only. The composer chip shows the current mode (`off` / `strategist` / `orchestrator` / `worker · role`), and the AKS panel switches mode or role for an existing thread (a new thread starts off and its mode is chosen explicitly after creation); a message with «используй AKS» or `/aks` also switches to **orchestrator** mode. Orchestrator gets full task lifecycle, DoR/TDD gates, project skills, retro and worker orchestration. Orchestrator spawns **worker** threads (`planner`, `test-writer`, `implementer`, `verifier`, `researcher`; default role implementer) with restricted tool sets and role-specific instructions. Strategist is a top-level read-only mode that owns direction, value, strategies, plans, cycles and decisions and can orchestrate workers; planner turns strategy into a plan and task breakdown. Model arguments cannot supply another project ID.
- **BB-native orchestration.** `aks_spawn_worker` uses BB `threads.spawn`: parent-child links, worktree/environment reuse, provider/model/reasoning selection from the composer AKS panel (`aks_worker_execution`), worker metadata (`aksMode`, `aksRole`, `aksTaskId`) and `parentNotifications: auto`. Spawn attempts are durable and keyed by project, parent thread, task, role and `attemptId`; the first worker input is held in `message.dispatch` until `task_assign` is confirmed, parallel retries with the same key converge on one thread, and an unknown spawn outcome is recovered from BB metadata instead of creating a duplicate. Workers are handled via `aks_worker_wait`, `aks_worker_output`, `aks_worker_send` and `aks_worker_list`; no provider subagents, background processes or shell `bb thread spawn`.
- **CLI.** `bb aks status|remember|recall|history|get|forget|tdd-status|task|skills`, including `task start --role/--assignee/--kind`, `task assign`, `skills project list|draft|promote|archive|sync`.
- **Skills management.** Global skills are synced from configured Git sources and managed by humans (agents have read-only access). Project skills live as real files in `<project>/.agents/skills` and a project registry; agents create/promote/archive only project skills, and drafts stay inactive until reviewed. The Skills tab shows global/project scope and project name.
- **Reliable writes.** `operationId` makes retries idempotent; `replace` requires `expectedRevision`, so stale writes are rejected instead of silently overwriting newer knowledge.
- **History that tells the truth.** `aks_history` combines AKS external history with BB conversation search filtered to the current project, and notes when BB returned a partial page.
- **Dashboard and live settings.** AKS Memory page in BB with tabs for overview, projects, tasks, strategy, prompts, memory, cloud, skills, context usage, settings and **Integrations**; the Integrations tab shows tracker accounts without secrets, project bindings with direction/import policy and pending/failed/conflict counters, external issue links, conflict resolution with explicit confirmation, a write-only token form, project numbering (`Следующий номер`) and queue-only Sync now; the Strategy tab shows strategies, plans, development cycles with the stop rule and decisions (create, close a cycle, resolve/reopen a decision, blocking-decision warning); project repository links; database size; prompt frequency; context overhead; live settings with validation.

## Quick start: give this prompt to a BB agent

Copy the prompt below into a BB thread, replace `<project IDs or paths>` with your projects, and let the agent install and configure AKS Memory:

```text
Set up AKS Memory (Agent Knowledge System) for BB and configure it per project.

1. Install the plugin and reload it:
   bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.4.0 --yes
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
- **Project skills** live in `<project>/.agents/skills/<name>/SKILL.md` as real files (not symlinks to global skills) and are tracked per project. Agents can draft, promote and archive only project skills through `aks_skills`; global skills are managed by the human and an agent attempt to change one returns `Global skills are managed by the human`. `project_skills_sync` / `bb aks skills project sync` removes old symlinks pointing at global active skills, registers real project directories and drops missing entries.
- **Online search is deliberate.** `bb aks skills search "<topic>" --online` (or `aks skills search`) can query skills.sh and show suggestions, but AKS never silently installs arbitrary internet skills. To add an internet skill, add its trusted Git source to the skill sources or your own skills repo, then run sync. Ask the user before installing external skills.
- **Drafts, never auto-promoted.** After a repeatable multi-step procedure that no active skill covers, an agent can create a project draft through `aks_skills` (`action: "draft"`), `bb aks skills project draft --name ... --description "Use when ..." --body ...` or MCP `skills_learn`. Project drafts can be promoted/archived by the orchestrator or a human in the **Навыки** tab; global drafts and global transitions remain human operations (`bb aks skills draft|promote|archive`). Drafts are hidden from agents' active list until promoted; managed system/external skills are updated from their source.
- **Context budget** — active skills are limited (60 by default), each has a short description with a `Use when…` trigger; project skills are scoped to one project.

## AKS button, thread modes and roles

- **off (default).** An ordinary BB thread, explicitly told it is not the AKS orchestrator. AKS adds only memory tools (`aks_recall`, `aks_remember`, `aks_get`, `aks_history`, `aks_skills` read-only/global+project read) and a short hint; it does not create tasks, roles, quality gates, worker threads or workflow instructions. Composer UI, dashboard, CLI and `aks_mode_enter` remain available. The composer chip always shows the current mode (`AKS: off`, `AKS: strategist`, `AKS: orchestrator`, `AKS: worker · <role>`) so the active mode is visible without opening the panel.
- **strategist.** Selected explicitly in the AKS panel or chosen as the new thread's mode after creation; owns product direction, value, strategies, plans, cycles and blocking decisions, with orchestrator-level task/worker tools while remaining read-only for code in provider plan mode.
- **orchestrator.** Selected explicitly in the AKS panel (mode buttons `off` / `orchestrator ▾` with `orchestrator` and `strategist` in the menu / `worker ▾` with worker roles), enabled by a user message starting with `/aks` or containing «используй AKS» (a `message.dispatch` hook), or by the fallback tool `aks_mode_enter`. A new thread starts with mode `off`; its mode/role is chosen explicitly in the AKS panel after the thread exists. The plugin never claims a pending mode by FIFO or creation time: `message.dispatch` applies a pending intent only from this plugin's trusted `experimental_submission` carrying the exact `intentId` for that thread, validates project and plugin ownership, binds the intent to that one thread, and keeps repeats idempotent (another thread cannot steal it). When the user says «сделай …», «исправь …», «добавь …» or asks for any action, the orchestrator does not perform it itself and never asks the user to leave Plan mode: it converts the request into an AKS task and delegates execution to BB workers via `aks_spawn_worker`, operating on ready memory/project/task data and worker reports/evidence (missing facts are delegated to a researcher or planner worker). It first clarifies the task with the `grill-me` skill when available (simple task — at most 3–5 questions, medium — 5–8, complex — split; offer a recommended default and look up facts itself), then runs `aks_project_status` → `aks_task_start` → DoR → RED/GREEN via worker threads → report → independent verifier → `aks_task_done` → `aks_retro`. The orchestrator is read-only for code: its turns require provider-enforced plan mode (enable Plan in the composer or use `/plan`, or an OpenCode plan session), providers without read-only plan mode fail closed. For OpenCode sessions AKS enters Plan mode automatically before dispatch when Plan is off, so replies and cross-thread/bulk sends keep working without a Plan toggle; for slash-command providers AKS never inserts `/plan` into the draft — if Plan is off, dispatch rejects with a clear hint to enable Plan or switch to a write-capable worker role or `off`. When switching to a write-capable mode AKS removes a leftover `/plan` mention and resets an OpenCode plan session. It must not start provider-native subagents or background processes; workers are BB threads spawned only through `aks_spawn_worker`. Code changes and real RED/GREEN evidence runs (`aks_task_run`) happen only in workers.
- **worker.** A child BB thread created by `aks_spawn_worker` (or a new thread explicitly started in worker mode) with plugin metadata `aksMode: "worker"`, `aksRole` (`planner`, `test-writer`, `implementer`, `verifier`, `researcher`; default implementer) and `aksTaskId` (optional for planner). Planner works with strategies, plans, cycles and decisions and is read-only for code in provider plan mode. `configure()` gives each role only its tool set and instructions and explicitly marks it as not the orchestrator: test-writer writes and records the failing RED test, implementer turns it GREEN and records metrics/report, verifier independently calls `aks_task_verify` (never `aks_task_done`); its memory tools are read-only and the host spawns it in the provider read-only plan mode, researcher reads project state/memory/skills without write access. Self-verification is rejected because the AKS agent identity is the BB thread id and task assignee tracks the implementer thread.

The composer AKS panel shows the current thread mode with explicit `off`, an `orchestrator` split button whose menu chooses `orchestrator` or `strategist`, and a `worker` split button with a role selector; the controls wrap into a responsive 2-column grid on narrow screens (a new-thread panel explains that the mode is chosen after the thread is created), a compact project card (name, code, `quality.yml` and TDD/DoR/DoD gates with an explanation) and the **Adopt AKS in project** button. The button creates or completes `.ai/quality.yml` and project docs, syncs project skills, and scans project chat history: it detects recurring topics, compares them with existing skills and drafts missing project skills. Active tasks and worker threads stay in BB chats instead of being duplicated in the popup; worker execution defaults are set via `aks_worker_execution`. Full workflow details: [docs/aks-workflow.md](https://github.com/tikhomirov/aks/blob/main/docs/aks-workflow.md).

## Behavior without AKS

AKS mode is opt-in: a normal BB chat in a project without AKS mode enabled behaves as before, with memory tools available on demand. If AKS is not ready, conflicting memory plugins remain untouched, and memory/task writes return a clear diagnostic instead of writing elsewhere. The composer button and popup never block sending messages or modify the draft; project files and skills change only when the user clicks **Adopt AKS in project**.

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
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.4.0 --yes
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

- BB 0.52+ with Plugin SDK 0.6.255+.
- Node.js 22 or newer on the memory host (the host selected for AKS).
- A connected BB primary host, or an explicit `memoryHostId` setting.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `aks_recall` | Search durable memory for the current project. Returns compact cards within a token budget |
| `aks_remember` | Save a confirmed fact, decision, rule, preference, feedback or lesson |
| `aks_get` | Read one memory record by id (`m_12`) |
| `aks_history` | Search AKS external history and BB conversations for the current project |
| `aks_skills` | List/search/read global+project skills; create project drafts; promote/archive project skills (global is human-only). Off mode is read-only |
| `aks_mode_enter` | Fallback tool to enable orchestrator mode when the user explicitly asks to use AKS |
| `aks_tdd_status` | Return `failing_test_exists`, `tests_pass`, `mutation_score`, `repair_attempts`, coverage, verifier and issues for a task |
| `aks_task_start`, `aks_task_set_dor`, `aks_task_record_test` | Start a task, fill DoR fields and record RED/GREEN tests (orchestrator + roles as allowed) |
| `aks_task_metrics`, `aks_task_report` | Record coverage/mutation metrics and create `Reports/<ID>.md` (implementer/orchestrator) |
| `aks_task_verify` | Independent verifier approval/rejection (`verifier` role only; agents never grant human approval) |
| `aks_task_done` | Close a task through TDD/DoD gates; blocks incomplete work; idempotent with `operationId` and `expectedRevision` |
| `aks_task_get`, `aks_task_list`, `aks_task_assign`, `aks_retro`, `aks_project_status` | Inspect tasks/project health, assign roles/threads, view quality retrospective |
| `aks_strategy`, `aks_plan`, `aks_cycle`, `aks_decision` | Strategies, plans, development cycles with stop rule and decisions (including blocking task enforcement) |
| `aks_project_skills_sync` | Sync project skills directory and registry |
| `aks_tracker_status` | Read tracker accounts (no secrets), bindings, pending/failed/conflict counters and external issue keys/URLs; available to read roles |
| `aks_tracker_sync` | Enqueue a background tracker sync (queue only, no HTTP in the call); orchestrator/strategist only |
| `aks_tracker_resolve_conflict` | Resolve a tracker conflict locally/remotely/merged only with explicit `confirm=true` and orchestrator/strategist role; gated tasks cannot be closed from the tracker |
| `aks_spawn_worker` | Spawn a child BB worker thread with role, optional task and host-configured execution defaults via `bb.sdk.threads.spawn`; durable spawn attempt keyed by project/parent/task/role/`attemptId` holds the first input until assignment is confirmed, recovers an unknown spawn outcome and deduplicates retries; read-only roles are forced into plan mode |
| `aks_worker_wait`, `aks_worker_output`, `aks_worker_send`, `aks_worker_list` | Wait for, read, message and list worker threads (orchestrator only) |

Tool availability is dynamic per thread via `bb.agents.configure`: off mode receives memory tools only, each worker role receives its minimal set, and orchestration tools refuse non-orchestrator threads. Worker roles are also enforced on the host side: `aks_remember` is unavailable to verifier/researcher, role permissions and provider/model defaults come from host metadata (`aks_worker_execution`) rather than model arguments, and planner/verifier/researcher require a provider with read-only plan mode. The bundled `aks-memory` skill gives agents the short protocol: recall before asking, save only durable confirmed knowledge, use stable keys, default to project scope, reuse `operationId` on retries, re-read a record before replacing it, use `grill-me` before starting tasks, and never use provider subagents or background processes instead of BB worker threads.

## CLI

```sh
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--max-tokens N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
bb aks tdd-status <ID> [--json]
bb aks task start "<description>" [--tags code] [--kind code] [--role R] [--assignee ID] [--task ID] [--json]
bb aks task assign <ID> --role R [--assignee ID] [--json]
bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--json]
bb aks strategy create --title T [--vision V] [--goals "A|B"] [--metrics "quality=8"] [--guardrails "coverage>=80"] [--json]
bb aks plan create --title T --goal G [--strategy ID] [--risks R] [--rollback B] [--json]
bb aks cycle start --hypothesis H [--kind strategy|planning|implementation] [--plan ID] [--baseline "score=7"] [--json]
bb aks cycle close <id> --evaluation "score=8" --verdict keep|iterate|revert|stop [--json]
bb aks cycle status [--plan ID] [--json]
bb aks decision create --key K --title T --options "A|B" [--blocking] [--json]
bb aks decision list|resolve|reopen [--json]
bb aks skills list [--all] [--json]
bb aks skills search <query> [--online] [--json]
bb aks skills get <name> [--json]
bb aks skills draft --name <slug> --description "Use when ..." --body "<steps>" [--json]
bb aks skills promote <name> | archive <name> [--json]
bb aks skills sync [--dry-run] [--offline] [--update] [--json]
bb aks skills project list [--all] [--json]
bb aks skills project draft --name <slug> --description "Use when ..." --body "<text>" [--json]
bb aks skills project promote|archive <name> [--json]
bb aks skills project sync [--dry-run] [--json]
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

AKS does not load all memory into the prompt. The always-on cost is the `aks-memory` skill description plus short instructions for the tools of the thread's current mode/role (off mode has only memory tools). The full skill text and memory records are loaded on demand through bounded tools. The **Context** tab shows exact numbers for your installation, tool sets per mode/role, and the `recall` / `history` token limits from AKS config.

## Tracker integrations (Jira)

The **Интеграции** tab (Management group) works only through BB RPC → host → vendored AKS core; `app.tsx` has no direct network calls. RPC operations: `tracker_status`, `tracker_conflicts`, `tracker_sync`, `tracker_test`, `tracker_resolve`, `tracker_bind`, `tracker_account_add`, `numbering_get` and `numbering_set`.

- **Write-only token:** `tracker_account_add` accepts `token` only in the RPC input, stores it on the memory host through the AKS core `writeSecrets` (`secrets.env`, mode `0600`) and writes only `secret_ref` to `tracker_accounts`; responses, `tracker_status`, errors, logs and UI never return the token. The UI token field is `type=password` and is cleared after a successful save.
- **Queue-only Sync now:** `tracker_sync` and `aks_tracker_sync` perform no HTTP and return quickly with `{ queued: true, status: "queued", jobId, pending, bindings }`. They insert a `queued` job (`aks-tracker-sync`) in AKS `jobs`; the existing AKS timer `aks-tracker-sync` (every 15 minutes, `aks tracker sync --limit 20 --budget-ms 5000 --quiet`) drains the outbox and pull work outside the RPC. The UI polls `tracker_status`.
- **Confirmation and roles:** `tracker_account_add`, `tracker_bind`, `tracker_resolve`, `numbering_set` require explicit `confirm=true`; read operations (`tracker_status`, `tracker_conflicts`, `numbering_get`) are allowed for read roles; `tracker_sync` and `tracker_resolve` are limited to orchestrator/strategist (and UI RPC); admin account/bind/numbering operations are UI/RPC-only. Resolving a gated `remote_closed` conflict with `remote` is refused by the AKS core gates.
- **RPC timeout:** host requests time out after 30 seconds with a clear error; UI shows timeout/abort errors and re-enables buttons.

## Data and security

- Memory lives in local SQLite (`aks.db`) and history in `history.db`; the plugin sends no data to external services.
- Secrets and tokens are not stored in plugin settings; `aksHome` is only a path.
- Repository links and project paths are displayed only to the local BB owner.
- Disabling the plugin keeps AKS data. Disabling a conflicting memory plugin keeps its data too.
- Host operations run in a separate process with a 30-second timeout and bounded output; if the AKS host is unavailable, normal BB work is not blocked.

## Development

```sh
npm install
npm test            # core, runtime, plugin harness, UI (modes, roles, orchestration, project skills)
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
- `app.tsx` — AKS Memory page plus composer AKS button/panel (current mode/role chip, mode and worker-role selection for an existing thread, compact project card and gates, project adoption); Strategy tab for managing strategies, plans, cycles and decisions.
- `vendor/aks-core.json` — vendored AKS core, internal skill sources and pure-JS `yaml`. Refresh with `node scripts/vendor-core.mjs /path/to/aks`.
- `tests/` — unit, runtime, plugin harness and UI tests.

## Limitations and next steps

The plugin covers the unified flow: canonical project binding → thread modes/roles → memory/history/skills → full DoR/TDD/verify/DoD task lifecycle → BB worker orchestration → retro, plus project/global skill separation and composer UI. BB-native integration: per-project prompt history (`projects.promptHistory`), per-project AKS context contributed into thread instructions (`bb.agents.contributeInstructions`), live dashboard updates from BB realtime (`thread:changed`/`project:changed`), an opt-in one-way mirror of AKS tasks into the native BB Tasks tracker (`bb tasks` CLI; worker threads attach to the mirrored task so its pull requests show up on the card), awareness of per-project/section rules managed by the project-folders plugin, and automatic project-conflict reconciliation: a deterministic engine (`bb aks project reconcile [--all] [--dry-run]`, `aks_project_reconcile`, the project button and a periodic background sweep) chooses the canonical project from the BB source path/code/remote, moves memories, tasks and project skills from worktree or duplicate records, rebinds the BB project and archives empty duplicates; task conflicts are reported rather than forced. Remaining separate steps: authoring global skill sources from the UI. The vendored AKS core is refreshed from AKS HEAD (`c13b555`, including pull/import, conflicts/gates and tracker field/comment mapping); Confluence/GitHub tracker UIs and installing the tracker timer are outside this plugin step.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
