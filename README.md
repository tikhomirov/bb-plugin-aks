![AKS — BB plugin: memory, task management, conversation history, skills and AI documentation for AI agents](docs/images/banner-bb-plugin.png)

# AKS Memory for BB

[English](README.md) | [Русский](README.ru.md)

[![BB](https://img.shields.io/badge/BB-%3E%3D0.52-blue.svg)](https://getbb.app)
[![Plugin SDK](https://img.shields.io/badge/Plugin%20SDK-%3E%3D0.6.255-green.svg)](https://getbb.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/tikhomirov/bb-plugin-aks?color=orange)](https://github.com/tikhomirov/bb-plugin-aks/releases)

> **AKS (Agent Knowledge System)** is a local SQLite-based knowledge layer for AI agents: on-demand memory, Jira-style tasks with reports and quality gates, history search, skills, strategies and cycles, tracker integrations and documentation for people. This plugin integrates AKS into BB: it installs the AKS runtime automatically, removes memory-plugin conflicts, binds AKS projects to BB projects, gives agents native `aks_*` tools with per-thread modes and BB worker orchestration, and adds the AKS Memory dashboard (including Strategy, Cloud, Context, Settings and Integrations tabs).

## Contents

- [Why AKS Memory exists](#why-aks-memory-exists)
- [What AKS is](#what-aks-is)
- [What this plugin does](#what-this-plugin-does)
- [Quick start: give this prompt to a BB agent](#quick-start-give-this-prompt-to-a-bb-agent)
- [Tasks like Jira, with your own quality criteria](#tasks-like-jira-with-your-own-quality-criteria)
- [Strategy, plans, cycles and decisions](#strategy-plans-cycles-and-decisions)
- [One project, many agents — shared memory, skills and docs](#one-project-many-agents--shared-memory-skills-and-docs)
- [One memory host, many devices](#one-memory-host-many-devices)
- [Skills: global and project](#skills-global-and-project)
- [Cloud memory and semantic search](#cloud-memory-and-semantic-search)
- [AKS button, thread modes and roles](#aks-button-thread-modes-and-roles)
- [Behavior without AKS](#behavior-without-aks)
- [Installation](#installation)
- [Agent tools](#agent-tools)
- [CLI](#cli)
- [Settings](#settings)
- [Context overhead](#context-overhead)
- [Tracker integrations (Jira and Confluence)](#tracker-integrations-jira-and-confluence)
- [BB Tasks mirror, project binding and reconciliation](#bb-tasks-mirror-project-binding-and-reconciliation)
- [Data and security](#data-and-security)
- [Development](#development)
- [Limitations and next steps](#limitations-and-next-steps)
- [License](#license)

## Why AKS Memory exists

Agents working on long projects face the same problems every time:

- **Context is lost between sessions.** Decisions, preferences and project facts disappear when a BB chat ends or a new chat starts.
- **Memory is mixed with history.** Dumping conversations, rules and files into every prompt makes agents slow, noisy and expensive.
- **Facts from different projects get mixed.** Different BB projects and worktrees need isolated knowledge, but a path-based project identity is unstable across worktrees.
- **There is no task score.** You cannot tell whether an agent really solved a task or merely looked busy; complex work needs reports and quality criteria.
- **People and agents use the same files.** It is hard to separate human documentation from working memory that agents can safely query and update.
- **Two memory plugins fight each other.** Installing another memory plugin duplicates tools, instructions and databases, causing ambiguous agent behavior and wasted context.
- **Manual AKS setup is friction.** Global npm installs, per-machine configuration and missing runtimes block adoption across different BB machines.
- **Orchestrators try to do everything themselves.** A read-only planning thread starts editing or asks to leave Plan mode instead of delegating execution to worker threads.

AKS solves the knowledge side by separating **working memory** (for agents, on demand) from **documentation** (for people and agents, in files), keeping per-project isolation, tracking tasks with reports and scores, managing skills, strategies and history. **This plugin solves the BB integration side**: automatic runtime setup, one memory system per installation, BB project bindings, thread modes and workers, tools, CLI, tracker UI and visibility.

## What AKS is

AKS — **Agent Knowledge System** — is a local SQLite-based system that works with multiple agents (OpenCode, Claude Code, Codex, Pi and others) and needs no network or external LLM for basic operation. Core project: [tikhomirov/aks](https://github.com/tikhomirov/aks).

AKS is not only memory. It is also the documentation, planning and environment layer for agents: shared project rules, tasks, reports, quality criteria, strategies, cycles, decisions, skills, external trackers and history.

- **Memory system** — on-demand, scoped memory in local SQLite. A short bootstrap is always loaded; the rest is recalled only when requested. Scopes: `global`, `domain`, `project`, `task`, `agent`. One fact — one key, with source, date and confidence. Secrets are redacted on write; private records are visible only to their owner agent.
- **Task system** — Jira-style IDs `ABC-N`: `ABC` is an immutable three-letter project code, `N` only grows and is never reused. Statuses: `planned`, `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. Complex tasks require a report and a score; criteria groups and pass threshold are configurable per project in `.ai/quality.yml`. Code tasks can additionally require DoR, real RED/GREEN runs, metrics, static checks, reports, independent verification and human approval.
- **Strategy and cycles** — product strategies (vision, value, differentiation, goals, metrics, guardrails), plans (scope, assumptions, risks, rollback), hypothesis-driven development cycles with numeric evaluation and stop rule, and decisions with options; open blocking decisions block task start/unblock until resolved.
- **History** — separate FTS5 database for searching past discussions without mixing them into memory, combined with project-filtered BB conversation search.
- **Skills** — internal system skills and external skills from Git repositories with pinned commits. Drafts → audit → active; global skills are linked into agent skill directories, project skills are linked into `<project>/.agents/skills`.
- **Knowledge base** — documentation split by audience: files for people (`AGENTS.md`, `.ai/INDEX.md`, `.ai/knowledge/`, `.ai/handoff/`, `Reports/`) and working memory for agents.
- **Tracker integrations** — Jira-style external issue sync with a durable outbox, pull/import, conflict detection and resolution, write-only credentials on the memory host and optional task field/comment mapping.

## What this plugin does

- **Automatic AKS installation.** The verified AKS core and its pure-JS dependency are vendored into the plugin and materialized on the selected memory host when the plugin loads. No global npm, sudo or network is required.
- **One memory system without conflicts.** Known conflicting memory plugins (`memory`, `bb--memory`, `claude-mem`) and configured extra IDs are disabled only after the AKS runtime is ready. Their data is preserved. If a conflict remains, memory writes are blocked and a clear diagnostic is shown.
- **Explicit project binding and reconciliation.** BB server/project IDs are mapped to AKS projects. Different chats and worktrees of one BB project share knowledge; different projects stay isolated. A deterministic reconciliation engine (`aks_project_reconcile`, `bb aks project reconcile`, the project button and a periodic sweep) moves memories, tasks and project skills from worktree/duplicate records into the canonical project, rebinds the BB project and archives empty duplicates; task conflicts are reported, never forced.
- **Native agent tools with thread modes.** By default a thread is a normal BB agent with AKS memory tools only. The composer chip shows the current mode (`off` / `strategist` / `orchestrator` / `worker · role`), and the AKS panel switches mode or role for an existing thread; a new thread starts `off` and its mode is chosen after creation. A message with «используй AKS» or `/aks` also switches to **orchestrator** mode. Orchestrator/strategist/worker roles get restricted, role-specific tools and instructions.
- **Orchestrator delegation, not literal execution.** The orchestrator never edits files, runs shell commands or asks the user to leave Plan mode. Requests like «сделай …», «исправь …», «добавь …» are converted into AKS tasks and delegated to BB worker threads via `aks_spawn_worker`; the orchestrator operates on ready memory, project/task data and worker reports/evidence. Missing facts are delegated to a researcher or planner worker.
- **Strategist mode and planner role.** Strategist is a top-level read-only mode for direction, value, strategies, plans, cycles and decisions with orchestrator-level task/worker tools. Worker roles are `planner`, `test-writer`, `implementer`, `verifier` and `researcher` (default `implementer`); planner turns strategy into plans and task breakdown with DoR.
- **BB-native worker orchestration.** `aks_spawn_worker` uses BB `threads.spawn`: parent-child links, worktree/environment reuse, provider/model/reasoning selection from the composer AKS panel (`aks_worker_execution`), worker metadata (`aksMode`, `aksRole`, `aksTaskId`) and `parentNotifications: auto`. Spawn attempts are durable and keyed by project, parent thread, task, role and `attemptId`; the first worker input is held in `message.dispatch` until `task_assign` is confirmed, parallel retries with the same key converge on one thread, and an unknown spawn outcome is recovered from BB metadata instead of creating a duplicate. Workers are managed via `aks_worker_wait`, `aks_worker_output`, `aks_worker_send` and `aks_worker_list`; no provider subagents, background processes or shell `bb thread spawn`.
- **Read-only provider enforcement.** Orchestrator, strategist, planner, verifier and researcher are read-only for code. They require provider-enforced Plan mode; OpenCode sessions enter Plan automatically before dispatch when Plan is off so replies and cross-thread/bulk sends work without a Plan toggle. Slash-command providers (`Claude Code`, `Codex`) never get `/plan` inserted into the draft automatically: if Plan is off, dispatch rejects with a clear hint to enable Plan or switch to a write-capable worker role or `off`. Switching to a write-capable mode removes a leftover `/plan` mention and resets an OpenCode plan session.
- **Strategy, planning and governance tools.** `aks_strategy`, `aks_plan`, `aks_cycle` and `aks_decision` expose the strategy loop with an explicit stop rule and blocking-decision enforcement in both agent tools and CLI; the **Strategy** tab manages them visually.
- **Tracker integrations.** The **Integrations** tab and `tracker_*` RPCs manage tracker accounts, project bindings, import policy, outbox counters, external links, conflicts and project numbering only through BB RPC → host → vendored AKS core. Tokens are write-only and stored on the memory host; Sync now is queue-only and reports progress through `tracker_status`.
- **Dashboard, cloud and live settings.** The AKS Memory page has grouped tabs: **Overview**, **Projects**, **Tasks**, **Prompts**; **Memory**, **Cloud**, **Skills**, **Context**; **Strategy**, **Integrations**, **Settings**. It shows database size, repository links, prompt frequency, context overhead, the interactive memory graph with semantic search configuration, strategies/plans/cycles/decisions, tracker integration state, live settings with validation and diagnostics.
- **CLI.** `bb aks status|remember|recall|history|get|forget|tdd-status|task|test|check|retro|project|skills|strategy|plan|cycle|decision` with the full task, strategy, skills and project lifecycle.
- **Skills management.** Global skills are synced from configured Git sources and managed by humans (agents have read-only access). Project skills live as real files in `<project>/.agents/skills` and a project registry; agents create/promote/archive only project skills, and drafts stay inactive until reviewed. The Skills tab shows global/project scope and project name.
- **Reliable writes and honest history.** `operationId` makes retries idempotent; `replace` requires `expectedRevision`, so stale writes are rejected instead of silently overwriting newer knowledge. `aks_history` combines AKS external history with BB conversation search filtered to the current project and notes partial pages.
- **BB-native integration.** Per-project prompt history (`projects.promptHistory`), per-project AKS context in thread instructions, live dashboard updates from BB realtime, awareness of project-folders rules, and an opt-in one-way mirror of AKS tasks into the native BB Tasks tracker (`bb tasks`) with attached worker threads and PR visibility.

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
   b. Adopt AKS in the project. Preferred plugin path: open the project thread, open the AKS composer panel and click "Adopt AKS in project", or use the `aks_project_adopt` agent tool in an AKS-enabled thread. If the `aks` CLI is installed in the checkout, you can also run `aks project init --code <CODE> --migrate-docs none` (use `--upgrade` for an existing AKS project).
   c. Inspect active skills with `bb aks skills list`; create project skill drafts only for repeatable procedures that no active skill covers:
      bb aks skills project draft --name <slug> --description "Use when ..." --body "<steps>"
      Ask me before promoting any draft.
   d. Verify isolation: save a project fact with `bb aks remember "<verified fact>" --key <key> --scope project --project <proj_id>`, recall it with `bb aks recall "<query>" --project <proj_id>`, and confirm another project does not see it.
5. Do not add a second memory plugin or copy memory into files. Do not store secrets or tokens in memory. Report the activation status, memory host, configured projects and any errors.
```

## Tasks like Jira, with your own quality criteria

AKS tasks look and feel like simple Jira tasks, which matters for traceability and for talking about work with people and agents:

- Each task has an ID `ABC-N`: `ABC` is the project code (three uppercase Latin letters, immutable once assigned) and `N` is a monotonically growing number that is **never reused**, even after reopen or cancel.
- Statuses are explicit: `planned`, `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. `.ai/TASKS.md` is a generated mirror for people; AKS owns the state.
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

`pass` is the pass threshold (default `5`, score range `0..10`), `groups` and their `levels` describe your own evaluation criteria, and `quality_level` versions those criteria. A task scored below `pass` closes as `not_done`; the report template shows your configured `pass` and `max`. The **Tasks** tab in AKS Memory displays statuses, scores and project links.

For code tasks, `.ai/quality.yml` can also define executable TDD/DoR/DoD gates (`tdd`, `test`, `dor`, `dod`, `quality_gates`, `review.human_required`). A task tagged `code` needs DoR fields and a recorded failing test before start, real passing tests and coverage before done, a filled report with RED/GREEN confirmation, independent verifier approval and human approval for sensitive categories. Worker threads record real command evidence with `aks_task_run` (RED with `expect: "fail"` and a matching `reason`; GREEN and checks with `expect: "pass"` / `kind: "check"`); `aks_task_record_test` / `aks_task_check` remain legacy claims and do not satisfy gates. The orchestrator probes status with `aks_tdd_status` and closes through `aks_task_done`; unmet criteria return a clear error listing every failed check. Task operations are idempotent with `operationId` and guarded by `expectedRevision`, so retries do not create duplicate events or test records.

## Strategy, plans, cycles and decisions

For direction and multi-cycle work, AKS adds a product-development loop around the task cycle:

- **Strategy** (`aks_strategy`, `bb aks strategy`, Strategy tab) captures vision, value proposition, differentiation, measurable goals, metrics, guardrails, horizon and owner.
- **Plan** (`aks_plan`, `bb aks plan`) links an executable plan to a strategy with goal, scope, assumptions, risks, rollback plan and status.
- **Cycle** (`aks_cycle`, `bb aks cycle`) runs strategy/planning/implementation cycles with hypothesis, baseline, guardrails, evaluation metrics, verdict (`keep|iterate|revert|stop`), improvement delta and a stop rule (`action: "status"`). Check status before starting another cycle and stop when the rule recommends stop or guardrails regress.
- **Decision** (`aks_decision`, `bb aks decision`) records options, rationale and resolution. Mark a decision `blocking: true` to block task start/unblock until it is resolved; the task error names the decision and resolve command.

Strategist mode owns direction and can inspect projects/tasks and delegate workers; planner workers turn strategy into task breakdown with DoR. Implementation evidence stays with code worker roles.

## One project, many agents — shared memory, skills and docs

AKS turns a project into a shared working environment for different agents and providers:

- **Shared working memory** — OpenCode, Claude Code, Codex, Pi and BB threads on the same host use the same AKS SQLite store (`AKS_HOME`). A fact saved by one agent is recalled by another; scopes keep global preferences separate from project and task facts.
- **Shared skills** — active global skills are linked into the agents' skill directories; project-relevant skills are linked into `<project>/.agents/skills` (with native agent dirs like `.claude/skills` and `.pi/skills` able to point there too). All agents in the project can discover and use the same procedures.
- **Shared documentation** — `AGENTS.md`, `.ai/INDEX.md`, `.ai/TASKS.md`, `.ai/quality.yml`, `.ai/knowledge/`, `.ai/handoff/` and `Reports/` are versioned files for people and agents. They define project goals, rules, current task state and reports so another agent can continue the work. Project-folders rules are respected.
- **Shared task and planning state** — `ABC-N` tasks, statuses, reports, scores, strategies, plans, cycles and decisions let an agent see what the previous agent finished and what is still open.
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
- **Drafts, never auto-promoted.** After a repeatable multi-step procedure that no active skill covers, an agent can create a project draft through `aks_skills` (`action: "draft"`), `bb aks skills project draft --name ... --description "Use when ..." --body ...` or MCP `skills_learn`. Project drafts can be promoted/archived by the orchestrator or a human in the **Skills** tab; global drafts and global transitions remain human operations (`bb aks skills draft|promote|archive`). Drafts are hidden from agents' active list until promoted; managed system/external skills are updated from their source.

## Cloud memory and semantic search

The **Cloud** tab renders the interactive AKS knowledge graph: memory, decisions, tasks, projects, skills, strategies, plans, cycles and agents as nodes, with links, conflicts, claims, handoff and drift. Filters cover projects (multi-select), type, status, scope, channel, period, pinned items, conflicts/drift and search. Selecting a node shows its details, neighbors and breakdowns by type, scope and project. Private-channel records are not disclosed to other agents.

Semantic search is optional and disabled by default; AKS works on FTS5. **Settings → Semantic search** configures a local embedder command (text on stdin → JSON vector), model, dimensions and cosine threshold; values are stored in the node's `config.json`, and reindexing runs from the UI or `semantic_reindex` RPC. Without a command AKS stays on FTS5.

## AKS button, thread modes and roles

- **off (default).** An ordinary BB thread, explicitly told it is not the AKS orchestrator. AKS adds only memory tools (`aks_recall`, `aks_remember`, `aks_get`, `aks_history`, `aks_skills` read-only/global+project read) and a short hint; it does not create tasks, roles, quality gates, worker threads or workflow instructions. Composer UI, dashboard, CLI and `aks_mode_enter` remain available. The composer chip always shows the current mode (`AKS: off`, `AKS: strategist`, `AKS: orchestrator`, `AKS: worker · <role>`) so the active mode is visible without opening the panel.
- **strategist.** Selected explicitly in the AKS panel or chosen as a new thread's mode after creation. Owns product direction, value, strategies, plans, cycles and blocking decisions, with orchestrator-level task/worker tools while remaining read-only for code in provider plan mode. Concrete actions are delegated to BB workers.
- **orchestrator.** Selected explicitly in the AKS panel (`off` / orchestrator split menu with `orchestrator` and `strategist` / worker split button with roles), enabled by a user message starting with `/aks` or containing «используй AKS» (a `message.dispatch` hook), or by the fallback tool `aks_mode_enter`. A new thread starts `off`; its mode/role is chosen explicitly in the AKS panel after the thread exists. The plugin never claims a pending mode by FIFO or creation time: `message.dispatch` applies a pending intent only from this plugin's trusted `experimental_submission` carrying the exact `intentId` for that thread, validates project and plugin ownership, binds the intent to that one thread, and keeps repeats idempotent (another thread cannot steal it). The orchestrator converts «сделай / исправь / добавь» requests into AKS tasks and delegates execution to BB worker threads through `aks_spawn_worker`; it never performs them itself and never asks the user to leave Plan mode. It operates on ready memory, project/task data and worker reports/evidence, clarifies with `grill-me` when available, then runs `aks_project_status` → `aks_task_start` → DoR → RED/GREEN via workers → report → independent verifier → `aks_task_done` → `aks_retro`. It is read-only for code: its turns require provider-enforced plan mode (enable Plan in the composer or use `/plan`, or an OpenCode plan session), and providers without read-only plan mode fail closed. For OpenCode sessions AKS switches the session to plan automatically before dispatch when Plan is off, so replies and cross-thread/bulk sends keep working without a Plan toggle. For slash-command providers AKS does not insert `/plan` into the draft; switching to a write-capable mode removes a leftover `/plan` mention and resets an OpenCode plan session. It must not start provider-native subagents or background processes; workers are BB threads spawned only through `aks_spawn_worker`. Code changes and real RED/GREEN evidence runs (`aks_task_run`) happen only in workers.
- **worker.** A child BB thread created by `aks_spawn_worker` (or a new thread explicitly started in worker mode) with plugin metadata `aksMode: "worker"`, `aksRole` (`planner`, `test-writer`, `implementer`, `verifier`, `researcher`; default implementer) and `aksTaskId` (optional for planner). `configure()` gives each role only its tool set and instructions and explicitly marks it as not the orchestrator: test-writer writes and records the failing RED test, implementer turns it GREEN and records metrics/report, verifier independently calls `aks_task_verify` (never `aks_task_done`); its memory tools are read-only and the host spawns it in the provider read-only plan mode, researcher reads project state/memory/skills without write access. Planner works with strategies, plans, cycles and decisions and is read-only for code in provider plan mode. Self-verification is rejected because the AKS agent identity is the BB thread id and task assignee tracks the implementer thread.

The composer AKS panel shows the current thread mode with adaptive controls: `off`, an `orchestrator` split button whose menu chooses `orchestrator` or `strategist`, and a `worker` split button with a role selector; controls wrap into a 2-column grid on narrow screens (a new-thread panel explains that the mode is chosen after the thread is created), a compact project card (name, code, `quality.yml` and TDD/DoR/DoD gates with an explanation) and the **Adopt AKS in project** button. The button creates or completes `.ai/quality.yml` and project docs, syncs project skills, and scans project chat history: it detects recurring topics, compares them with existing skills and drafts missing project skills. Active tasks and worker threads stay in BB chats instead of being duplicated in the popup; worker execution defaults are set via `aks_worker_execution`. Full workflow details: [docs/aks-workflow.md](https://github.com/tikhomirov/aks/blob/main/docs/aks-workflow.md).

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
Complex work: AKS task ABC-N + DoR + workers + report + score in the project
    ↓
Orchestrator delegates to BB workers: planner / test-writer / implementer / verifier / researcher
    ↓
Verifier checks evidence on the current revision; orchestrator closes the task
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
| `aks_project_status` | Inspect project binding: path, code, `quality.yml`, gates, duplicates and counts |
| `aks_project_adopt` | Adopt/upgrade AKS in the project: `.ai/quality.yml`, docs, project skills and history-based skill drafts |
| `aks_project_reconcile` | Repair project conflicts: canonical project, move memories/tasks/skills from duplicates or worktrees, archive empty duplicates; supports dry-run |
| `aks_project_skills_sync` | Sync project skills directory and registry |
| `aks_tdd_status` | Return `failing_test_exists`, `tests_pass`, `mutation_score`, `repair_attempts`, coverage, test types, checks, verifier and issues for a task |
| `aks_task_start`, `aks_task_set_dor` | Start a task and fill DoR fields (orchestrator/planner) |
| `aks_task_assign` | Assign task role and/or assignee thread/agent id |
| `aks_task_run` | Execute a real test/check command in the working copy and record evidence; RED `expect=fail` with `reason`, GREEN/checks `expect=pass` |
| `aks_task_record_test`, `aks_task_check` | Legacy test/check claim tools; kept for compatibility, do not satisfy hardened gates |
| `aks_task_metrics`, `aks_task_report` | Record coverage/mutation metrics and create/check `Reports/<ID>.md` |
| `aks_task_verify` | Independent verifier approval/rejection (`verifier` role only; agents never grant human approval) |
| `aks_task_done` | Close a task through TDD/DoR/DoD gates; blocks incomplete work; idempotent with `operationId` and `expectedRevision` |
| `aks_task_repair`, `aks_task_unblock`, `aks_task_reopen` | Record repair attempts, explicitly unblock/reopen with a note |
| `aks_task_get`, `aks_task_list`, `aks_retro` | Inspect tasks, task details and quality retrospective |
| `aks_strategy`, `aks_plan`, `aks_cycle`, `aks_decision` | Strategies, plans, development cycles with stop rule and decisions (including blocking task enforcement) |
| `aks_tracker_status` | Read tracker accounts (no secrets), bindings, outbox counts and external issue keys/URLs; available to read roles |
| `aks_tracker_sync` | Enqueue a background tracker sync (queue only, no HTTP in the call); orchestrator/strategist only |
| `aks_tracker_resolve_conflict` | Resolve a tracker conflict locally/remotely/merged only with explicit `confirm=true` and orchestrator/strategist role; gated tasks cannot be closed from the tracker |
| `aks_spawn_worker` | Spawn a child BB worker thread with role, optional task and host-configured execution defaults via `bb.sdk.threads.spawn`; durable spawn attempt keyed by project/parent/task/role/`attemptId` holds the first input until assignment is confirmed, recovers unknown outcomes and deduplicates retries; read-only roles use plan mode |
| `aks_worker_wait`, `aks_worker_output`, `aks_worker_send`, `aks_worker_list` | Wait for, read, message and list worker threads (orchestrator/strategist only) |

Tool availability is dynamic per thread via `bb.agents.configure`: off mode receives memory tools only, each worker role receives its minimal set, and orchestration tools refuse non-orchestrator threads. Worker roles are also enforced on the host side: `aks_remember` is unavailable to verifier/researcher, role permissions and provider/model defaults come from host metadata (`aks_worker_execution`) rather than model arguments, and planner/verifier/researcher require a provider with read-only plan mode. The bundled `aks-memory` skill gives agents the short protocol: recall before asking, save only durable confirmed knowledge, use stable keys, default to project scope, reuse `operationId` on retries, re-read a record before replacing it, use `grill-me` before starting tasks, delegate actions to BB workers and never use provider subagents or background processes instead of BB worker threads.

## CLI

```sh
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--max-tokens N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
bb aks tdd-status <ID> [--json]
bb aks task start "<description>" [--tags code] [--kind code] [--role R] [--assignee ID] [--task ID] [--operation-id ID] [--json]
bb aks task set-dor <ID> --field F --value V [--operation-id ID] [--json]
bb aks task assign <ID> --role R [--assignee ID] [--json]
bb aks task verify <ID> [--fail] [--note TEXT] [--expected-revision N] [--operation-id ID] [--json]
bb aks task unblock|reopen <ID> [--note TEXT] [--project ID] [--json]
bb aks task report <ID> [--force] [--dry-run] [--project ID] [--json]
bb aks task list [--status S] [--project ID] [--json]
bb aks task show <ID> [--project ID] [--json]
bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--json]
bb aks task run <ID> --name N --command CMD [--kind test|check] [--expect pass|fail] [--reason TEXT] [--type unit|integration|e2e|contract] [--timeout MS] [--operation-id ID] [--json]
bb aks test record <ID> --name N --status failing|passing [--type unit|integration|e2e|contract] [--expected-revision N] [--operation-id ID] [--json]
bb aks test repair <ID> [--error TEXT] [--limit N] [--operation-id ID] [--json]
bb aks test coverage <ID> --percent N [--operation-id ID] [--json]
bb aks test mutation <ID> --score N [--operation-id ID] [--json]
bb aks test status <ID> [--json]
bb aks check record <ID> --name N --status passed|failed [--command CMD] [--output TEXT] [--operation-id ID] [--json]
bb aks check status <ID> [--json]
bb aks retro [--project ID] [--json]
bb aks project status [--project ID] [--json]
bb aks project rebind --to <aksProjectId> [--external ID] [--dry-run] [--project ID] [--json]
bb aks project reconcile [--all] [--dry-run] [--project ID] [--json]
bb aks strategy create --title T [--vision V] [--value V] [--differentiation D] [--goals "A|B"] [--metrics "quality=8"] [--guardrails "coverage>=80"] [--horizon H] [--json]
bb aks strategy list [--status S] [--json]
bb aks strategy show <id> [--json]
bb aks plan create --title T --goal G [--strategy ID] [--scope S] [--assumptions A] [--risks R] [--rollback B] [--status S] [--json]
bb aks plan list [--status S] [--strategy ID] [--json]
bb aks plan show <id> [--json]
bb aks cycle start --hypothesis H [--kind strategy|planning|implementation] [--plan ID] [--strategy ID] [--task ID] [--baseline "score=7"] [--guardrails "coverage>=80"] [--parent ID] [--json]
bb aks cycle close <id> [--evaluation "score=8"] [--verdict keep|iterate|revert|stop] [--note TEXT] [--json]
bb aks cycle list|status [--kind K] [--plan ID] [--strategy ID] [--task ID] [--patience N] [--min-delta N] [--all] [--json]
bb aks cycle show <id> [--json]
bb aks decision create --key K --title T --options "A|B" [--context C] [--blocking] [--scope project|global] [--json]
bb aks decision list [--status S] [--all] [--json]
bb aks decision resolve <id> --choice N --rationale R [--json]
bb aks decision reopen <id> [--note TEXT] [--json]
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
| `autoDisableConflicts` | Automatically disable detected conflicting memory plugins after AKS is ready (default `true`) |
| `extraConflictingPlugins` | Additional exact conflicting plugin IDs, comma-separated |
| `memoryHostId` | Host that stores AKS and runs its runtime; empty uses BB's primary host |
| `aksHome` | Absolute `AKS_HOME` on the memory host; empty uses standard AKS storage |
| `autoHealProjects` | Automatically reconcile duplicate/git-worktree AKS projects and rebind BB projects (default `true`); task conflicts are reported, not forced |
| `mirrorBbTasks` | Opt-in one-way mirror of AKS tasks into the native BB Tasks tracker (default `false`, source of truth remains AKS) |

Change them in **Settings → Installed plugins → AKS Memory**, on the **AKS Memory → Settings** page (except `mirrorBbTasks`), or via CLI:

```sh
bb plugin config aks set autoDisableConflicts true
bb plugin config aks set mirrorBbTasks true
```

Semantic-search settings are stored in the memory host's AKS `config.json` from **AKS Memory → Settings → Semantic search** (or `semantic_update` RPC), not in plugin settings.

## Context overhead

AKS does not load all memory into the prompt. The always-on cost is the `aks-memory` skill description plus short instructions for the tools of the thread's current mode/role (off mode has only memory tools). The full skill text and memory records are loaded on demand through bounded tools. The **Context** tab shows exact numbers for your installation, tool sets per mode/role, and the `recall` / `history` token limits from AKS config.

## Tracker integrations (Jira and Confluence)

The **Integrations** tab (Management group) works only through BB RPC → host → vendored AKS core; `app.tsx` has no direct network calls. RPC operations: `tracker_status`, `tracker_conflicts`, `tracker_sync`, `tracker_test`, `tracker_resolve`, `tracker_bind`, `tracker_account_add`, `numbering_get` and `numbering_set`.

- **Accounts and write-only token:** `tracker_account_add` accepts provider `jira` or `confluence` (the current sync/verify adapter is Jira REST API v2 for Server/Data Center), auth kinds `pat`, `bearer`, `basic`, `oauth`, and `token` only in the RPC input. The token is stored on the memory host through AKS core `writeSecrets` (`secrets.env`, mode `0600`) and only `secret_ref` is written to `tracker_accounts`; responses, `tracker_status`, errors, logs and UI never return the token. The UI token field is `type=password` and is cleared after a successful save.
- **Bindings and import policy:** `tracker_bind` connects an AKS project to an external tracker project with direction `push|pull|both|off`, import policy `off|backlog|active` and explicit `confirm=true`. `numbering_get`/`numbering_set` inspect and change the next task number (lowering below the last issued number is refused).
- **Queue-only Sync now:** `tracker_sync` and `aks_tracker_sync` perform no HTTP and return quickly with `{ queued: true, status: "queued", jobId, pending, bindings }`. They insert a `queued` job (`aks-tracker-sync`) in AKS `jobs`; the AKS timer `aks-tracker-sync` (every 15 minutes, `aks tracker sync --limit 20 --budget-ms 5000 --quiet`) drains the outbox and pull work outside the RPC. The UI polls `tracker_status`.
- **Conflicts and roles:** `tracker_account_add`, `tracker_bind`, `tracker_resolve`, `numbering_set` require explicit `confirm=true`; read operations (`tracker_status`, `tracker_conflicts`, `numbering_get`) are allowed for read roles; `tracker_sync` and `tracker_resolve` are limited to orchestrator/strategist (and UI RPC); admin account/bind/numbering operations are UI/RPC-only. Resolving a gated `remote_closed` conflict with `remote` is refused by AKS core gates; conflicts show local/remote/merge choices with an explicit confirmation and note.
- **RPC timeout:** host requests time out after 30 seconds with a clear error; UI shows timeout/abort errors and re-enables buttons.

## BB Tasks mirror, project binding and reconciliation

- **Native project binding:** each BB project source path is resolved to a canonical AKS project code; chats and worktrees of one project share memory and tasks while different projects stay isolated. Pathless or duplicate bindings are reported in the AKS panel and **Projects** tab.
- **Automatic conflict repair:** with `autoHealProjects` enabled, a deterministic engine (`bb aks project reconcile [--all] [--dry-run]`, agent tool `aks_project_reconcile`, the project button and a periodic sweep) chooses the canonical project from source path/code/remote, moves memories, tasks and project skills from duplicate/worktree records, rebinds the BB project and archives empty duplicates. Task conflicts are reported, not silently forced.
- **BB Tasks mirror:** with `mirrorBbTasks` enabled, AKS remains the source of truth but tasks are mirrored one-way into the native BB Tasks tracker via `bb tasks`; worker threads attach to the mirrored task so its pull requests show on the card. The mirror is best-effort and backs off when the `bb` CLI or tasks plugin is unavailable.
- **Live context:** keep per-project prompt history from BB, inject a compact AKS project snapshot (project, active tasks, gates) into thread instructions, and refresh the dashboard from BB realtime events (`thread:changed`/`project:changed`).

## Data and security

- Memory lives in local SQLite (`aks.db`) and history in `history.db`; the plugin sends no data to external services by itself. Tracker sync contacts only the configured tracker base URL when enabled.
- Secrets and tokens are not stored in plugin settings: tracker tokens are write-only, stored in `secrets.env` with mode `0600` on the memory host; `aksHome` is only a path.
- Repository links and project paths are displayed only to the local BB owner.
- Disabling the plugin keeps AKS data. Disabling a conflicting memory plugin keeps its data too.
- Host operations run in a separate process with a 30-second timeout and bounded output; if the AKS host is unavailable, normal BB work is not blocked. Read-only modes fail closed when the provider cannot enforce plan mode.

## Development

```sh
npm install
npm test            # activation, runtime, plugin harness and UI tests (modes, roles, workers, trackers, cloud, settings)
npm run typecheck
npm run build
bb plugin doctor
bb plugin publish --check --source github
npm run vendor:core # refresh the vendored AKS core from a local aks checkout
```

Repository layout:

- `server.ts` — backend: activation, conflicts, settings, RPC, agent tools, CLI, worker orchestration, tracker bridge, cloud/semantic and dashboard aggregation.
- `host.ts`, `contract.ts`, `host/aks-adapter.mjs` — host RPC and adapter to the public AKS API.
- `lib/activation.ts` — single memory owner and conflict-disabling order.
- `lib/role-policy.ts`, `lib/thread-context.ts` — canonical mode/role policy, tool sets, instructions and thread/task context resolver.
- `lib/runtime.ts` — integrity check, atomic runtime materialization and bounded execution.
- `app.tsx` — AKS Memory page with grouped tabs (Overview/Projects/Tasks/Prompts, Memory/Cloud/Skills/Context, Strategy/Integrations/Settings), composer AKS chip/panel (mode, role, worker execution defaults, project card and adoption) and interactive cloud graph.
- `vendor/aks-core.json` — vendored AKS core, internal skill sources and pure-JS `yaml` (digest pinned in the file).
- `skills/aks-memory/SKILL.md` — bundled agent protocol for memory, tasks, modes, roles and delegation.
- `tests/` — activation, runtime, plugin harness and UI tests.

## Limitations and next steps

The plugin covers the unified flow: canonical project binding and reconciliation → memory/history/skills → thread modes and roles → strategy/plans/cycles/decisions → full DoR/TDD/verify/DoD task lifecycle → BB worker orchestration with durable spawn attempts → retro, plus tracker RPC/UI, cloud graph and semantic settings. Remaining separate steps: authoring global skill sources from the UI; installing the external `aks-tracker-sync` timer on the memory host; full Confluence/GitHub sync adapters and richer tracker UIs beyond the Jira Server/Data Center adapter; automatic ingestion of Claude Code/Codex/Pi sessions into AKS external history (their shared memory, skills and `.ai/` docs are already available); semantic search requires a local embedder command.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
