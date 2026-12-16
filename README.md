![AKS — Agent Knowledge System: memory, tasks, history, skills and knowledge for AI agents in BB](docs/images/banner.png)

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

AKS includes more than memory:

- **Memory system** — on-demand, scoped memory in local SQLite. A short bootstrap is always loaded; the rest is recalled only when requested. Scopes: `global`, `domain`, `project`, `task`, `agent`. One fact — one key, with source, date and confidence. Secrets are redacted on write.
- **Task system** — tasks get IDs `ABC-N`; numbers only grow and are never reused. Statuses: `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. Complex tasks require a report and a score per `.ai/quality.yml`; below the threshold the task is `not_done`.
- **History** — separate FTS5 database for searching past discussions without mixing them into memory.
- **Skills** — internal system skills and external skills from Git repositories with pinned commits. Drafts → audit → active; only project-relevant skills are linked into a project.
- **Knowledge base** — documentation split by audience: files for people (`AGENTS.md`, `.ai/INDEX.md`, `knowledge/`, `reports/`) and working memory for agents.

## What this plugin does

- **Automatic AKS installation.** The verified AKS core and its pure-JS dependency are vendored into the plugin and materialized on the selected memory host when the plugin loads. No global npm, sudo or network is required.
- **One memory system without conflicts.** Known conflicting memory plugins (`memory`, `bb--memory`, `claude-mem`) and configured extra IDs are disabled only after the AKS runtime is ready. Their data is preserved. If a conflict remains, memory writes are blocked and a clear diagnostic is shown.
- **Explicit project binding.** BB server/project IDs are mapped to AKS projects. Different chats and worktrees of one BB project share knowledge; different projects stay isolated.
- **Native agent tools.** `aks_recall`, `aks_remember`, `aks_get`, `aks_history` with bounded output and trusted project context. Model arguments cannot supply another project ID.
- **CLI.** `bb aks status|remember|recall|history|get|forget`.
- **Reliable writes.** `operationId` makes retries idempotent; `replace` requires `expectedRevision`, so stale writes are rejected instead of silently overwriting newer knowledge.
- **History that tells the truth.** `aks_history` combines AKS external history with BB conversation search filtered to the current project, and notes when BB returned a partial page.
- **Dashboard and live settings.** AKS Memory page in BB with tabs for overview, projects, tasks, prompts, memory, skills, context usage and settings; project repository links; database size; prompt frequency; context overhead; live settings with validation.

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
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.1.1 --yes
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

The bundled `aks-memory` skill gives agents one short protocol: recall before asking, save only durable confirmed knowledge, use stable keys, default to project scope, reuse `operationId` on retries, and re-read a record before replacing it with a new revision.

## CLI

```sh
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--max-tokens N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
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

AKS does not load all memory into the prompt. The always-on cost is the `aks-memory` skill description plus short instructions for four tools. The full skill text and memory records are loaded on demand through bounded tools. The **Context** tab shows exact numbers for your installation and the `recall` / `history` token limits from AKS config.

## Data and security

- Memory lives in local SQLite (`aks.db`) and history in `history.db`; the plugin sends no data to external services.
- Secrets and tokens are not stored in plugin settings; `aksHome` is only a path.
- Repository links and project paths are displayed only to the local BB owner.
- Disabling the plugin keeps AKS data. Disabling a conflicting memory plugin keeps its data too.
- Host operations run in a separate process with a 30-second timeout and bounded output; if the AKS host is unavailable, normal BB work is not blocked.

## Development

```sh
npm install
npm test            # 17 tests: core, runtime, plugin harness, UI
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
- `vendor/aks-core.json` — vendored AKS core and pure-JS `yaml`. Refresh with `node scripts/vendor-core.mjs /path/to/aks`.
- `tests/` — unit, runtime, plugin harness and UI tests.

## Limitations and next steps

The plugin covers the core flow: project → thread → confirmed knowledge → tools and CLI. Integration with BB Tasks and quality evaluation, broader memory/skill management from the UI, and importing old AKS tasks into BB Tasks remain separate next steps.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
