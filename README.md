<p align="center">
  <img src="docs/images/banner-bb-plugin.png" alt="AKS Memory for BB">
</p>

<p align="center">Memory, tasks, workers and skills for BB.</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ru.md">Русский</a>
</p>

<p align="center">
  <a href="https://getbb.app"><img alt="BB >=0.52" src="https://img.shields.io/badge/BB-%3E%3D0.52-blue.svg"></a>
  <a href="https://getbb.app"><img alt="Plugin SDK >=0.6.255" src="https://img.shields.io/badge/Plugin%20SDK-%3E%3D0.6.255-green.svg"></a>
  <a href="LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
  <a href="https://github.com/tikhomirov/bb-plugin-aks/releases"><img alt="Release" src="https://img.shields.io/github/v/release/tikhomirov/bb-plugin-aks?color=orange"></a>
</p>

[![AKS Memory overview](docs/images/overview.webp)](docs/images/overview.webp)

## Install

```sh
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.4.0 --yes
bb plugin reload aks
bb aks status
```

From a local checkout:

```sh
npm install
npm run build
bb plugin install . --yes
```

Requires BB 0.52+, Plugin SDK 0.6.255+ and Node.js 22+ on the memory host.

## Version boundary

The vendored AKS core in this plugin is `tikhomirov/aks@8e671740742f24dc200ed1b2e161d47cf7338691` (see `source` in `vendor/aks-core.json`); BB exposes only Jira tracker sync. GitHub Issues and Confluence sync are standalone AKS CLI features and are not included in the BB plugin.

## Quick start

1. Open **AKS Memory** in the BB sidebar.
2. Pick the memory host and optional `AKS_HOME` in **Settings** (or `bb plugin config aks set memoryHostId <id>` / `aksHome <path>`).
3. In a project thread, open the AKS panel and click **Adopt AKS in project**.
4. Choose a thread mode in the composer panel. New threads start as `off`; `/aks` or «используй AKS» switches to orchestrator.

## What you get

- **Memory** — on-demand SQLite memory with `global` / `domain` / `project` / `task` / `agent` scopes, FTS5 history, knowledge graph and optional semantic search.
- **Tasks and quality** — Jira-style `ABC-N` tasks, `.ai/quality.yml` criteria, DoR / TDD / DoD gates, real `aks_task_run` evidence, reports, scores and independent verification.
- **BB workers** — the orchestrator and strategist delegate work to child BB threads (`planner`, `test-writer`, `implementer`, `verifier`, `researcher`) through `aks_spawn_worker`. They operate on memory, task data and worker reports, never ask to leave Plan mode and never do the work themselves. Spawn attempts are durable, wait for `task_assign`, collapse parallel retries and recover unknown outcomes without duplicates.
- **Strategy and cycles** — strategies, plans, hypothesis-driven development cycles with a stop rule and blocking decisions.
- **Skills** — global skills are human-managed; project skills are real files in `.agents/skills`; drafts stay inactive until promoted. The **Skills router** toggle at the top of the Skills tab hides the full catalog, exposes only the generated `skill-router` router and browses fixed categories through `aks_skills`; turning it off restores the links immediately.
- **Tracker integrations** — Jira/Confluence accounts with write-only tokens stored on the memory host, background-worker tracker sync (queued jobs are executed on the same host and their result is shown in the **Integrations** tab), conflict resolution and project numbering.
- **BB-native dashboard** — Overview, Projects, Tasks, Prompts, Memory, Graph, Skills, Context, Strategy, Integrations, Thread modes and Settings, plus project binding reconciliation, live context and an optional BB Tasks mirror.
- **Read-only Plan mode** — read-only modes and roles require provider-enforced Plan. OpenCode enters Plan automatically on dispatch when needed; slash-command providers ask you to enable Plan or switch mode.

## Modes

| Mode | What it does |
| --- | --- |
| `off` | Normal BB agent with AKS memory tools only; creates no tasks or gates. |
| `strategist` | Defines product direction: value, strategy, plans, cycles, metrics and decisions; can delegate worker threads; read-only for code. |
| `orchestrator` | Runs concrete AKS tasks end to end: DoR, roles, worker threads, evidence checks and gate-based closure; read-only for code. |
| `worker` | Child BB thread role: `planner`, `test-writer`, `implementer`, `verifier` or `researcher` (default `implementer`). |

## Tools and CLI

Common tools: `aks_recall`, `aks_remember`, `aks_history`, `aks_skills`, `aks_task_*`, `aks_project_*`, `aks_strategy`, `aks_plan`, `aks_cycle`, `aks_decision`, `aks_tracker_*`, `aks_spawn_worker`, `aks_worker_*`.

```sh
bb aks status
bb aks recall "release decisions"
bb aks task list
bb aks skills project list
bb aks project reconcile --dry-run
```

Full tool list and protocol: [`skills/aks-memory/SKILL.md`](skills/aks-memory/SKILL.md). Agent overview: [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md). CLI help: `bb aks --help`.

## Configuration

| Setting | Meaning |
| --- | --- |
| `memoryHostId` | Host owning the AKS runtime and SQLite store; empty uses BB's primary host. |
| `aksHome` | Absolute AKS storage path on that host; empty uses standard AKS storage. |
| `autoDisableConflicts` | Disable conflicting memory plugins after AKS is ready (default `true`). |
| `extraConflictingPlugins` | Extra conflicting plugin IDs, comma-separated. |
| `autoHealProjects` | Reconcile duplicate/worktree projects and rebind BB projects (default `true`). |
| `mirrorBbTasks` | Opt-in one-way mirror of AKS tasks into the BB Tasks tracker. |

Semantic search is optional and configured in **AKS Memory → Settings → Semantic search**. The default provider and model for each thread mode are configured in **AKS Memory → Settings → Default models for thread modes**: the picker uses BB's shared provider/model catalog and applies when selecting the mode in a new thread and when spawning child worker threads. Memory data stays in local `aks.db` / `history.db`; tracker tokens are write-only in `secrets.env` (mode `0600`) on the memory host.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
bb plugin doctor
```

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
