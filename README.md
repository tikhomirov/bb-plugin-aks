<p align="center">
  <img src="docs/images/banner-bb-plugin-v2.png" alt="AKS Memory for BB">
</p>

# AKS Memory for BB

> [!NOTE]
> **Beta · Active development.** Features and interfaces may change.

Use AKS project memory, task tracking and worker threads from inside [BB](https://getbb.app). The plugin includes the AKS runtime; no separate installation of the standalone CLI is required. If you use OpenCode, Claude Code, Codex or Pi outside BB, start with the [standalone AKS CLI](https://github.com/tikhomirov/aks).

[English](README.md) · [Русский](README.ru.md) · [Releases](https://github.com/tikhomirov/bb-plugin-aks/releases)

## Install the published release

| What you install | BB | Plugin SDK | Node.js on the memory host |
| --- | --- | --- | --- |
| [Published v0.4.0](https://github.com/tikhomirov/bb-plugin-aks/releases/tag/v0.4.0) | 0.52+ | **0.6.313+** | 22.13+ |
| Development checkout (`main`) | 0.52+ | 0.6.255+ | 22.13+ |

The SDK floor comes from the manifest for the version you install: [v0.4.0](https://github.com/tikhomirov/bb-plugin-aks/blob/v0.4.0/package.json#L27-L32) or [main](package.json#L27-L32). Use a BB build that provides the required SDK; you do not need to install an SDK separately on the memory host.

```sh
bb plugin install git:github.com/tikhomirov/bb-plugin-aks@v0.4.0
bb plugin reload aks
bb aks status --json
```

Look for `"ready": true` and `coreApiVersion`. If readiness fails, check the selected memory host and its Node.js version before continuing.

> [!IMPORTANT]
> Try this first in a disposable BB environment or test profile. After AKS is ready, the default `autoDisableConflicts=true` may disable other memory plugins without deleting their data. `autoHealProjects=true` may reconcile duplicate project bindings. To avoid changing your existing setup on first activation, use a separate BB environment; changing settings after activation cannot undo earlier changes. If you disable `autoDisableConflicts`, a conflicting plugin left enabled can prevent AKS from reaching the ready state. BB Tasks mirroring is opt-in. Tracker credentials are not needed for this quick start.

## Quick start: confirm project memory works

1. Open **AKS Memory** in the BB sidebar. In **Settings**, check which host owns the memory store. Keep the default unless you need another connected host.
2. Open a disposable project and use **Adopt AKS in project** in the AKS panel. Use that project's **BB project ID**, not its three-letter AKS task prefix.
3. From a terminal outside a BB thread, set `project_id` to that ID, then run:

```sh
project_id='REPLACE_WITH_YOUR_BB_PROJECT_ID'
bb aks remember "Demo decision: keep preview exports as CSV" \
  --key readme.demo.export-format --scope project --project "$project_id"
bb aks recall "preview exports CSV" --scope project --project "$project_id"
```

You should see the CSV decision in the second result. Repeat the recall with the ID of a different disposable project: it should not return the same project-scoped fact. A BB thread can override the CLI project argument with its own project context; the external terminal avoids that ambiguity.

[![AKS Memory overview](docs/images/overview.webp)](docs/images/overview.webp)

## What is available?

- **Published v0.4.0:** local scoped memory, searchable history, project skills, tasks with reports and verification, and BB worker delegation. Start with memory; you don't need a worker or a tracker connection for it.
- **Development checkout (`main`):** newer strategy and cycle flows, a planning worker role, and Jira configuration and queueing. A queued job is not proof of delivery. The Confluence account option is not a working Confluence integration in the current bundled runtime. Neither tracker is documented as part of v0.4.0. Standalone AKS and the plugin's bundled runtime can have different capabilities.
- **Skills and dashboard on `main`:** the **Skills router** toggle at the top of the Skills tab hides the full catalog, exposes only the generated `skill-router` router and browses fixed categories through `aks_skills`; turning it off restores the links immediately. The dashboard also has Graph and Thread modes tabs, and background-worker tracker sync runs queued jobs on the same host with the result shown in the **Integrations** tab.

## Version boundary

The vendored AKS core in this plugin is `tikhomirov/aks@8e671740742f24dc200ed1b2e161d47cf7338691` (see `source` in `vendor/aks-core.json`); BB exposes only Jira tracker sync. GitHub Issues and Confluence sync are standalone AKS CLI features and are not included in the BB plugin.

| Mode | Purpose |
| --- | --- |
| `off` | Normal BB thread with AKS memory tools. |
| `orchestrator` | Runs the AKS task workflow and delegates implementation to workers. |
| `worker` | Executes the assigned role, such as implementer, test-writer, verifier or researcher. |
| `strategist` | Development mode on `main` for strategy, plans and decisions. |

Read-only worker roles (`planner`, `verifier`, `researcher`) require provider-enforced Plan mode: on OpenCode the worker uses the Plan session option, while other providers start their first message with the `/plan` command mention when they expose a composer plan action. Dispatch requires that `/plan` command mention for plan-command workers. Spawning or manually selecting a read-only role fails explicitly when the provider exposes no Plan mode. Orchestrator and strategist do not force Plan mode: the user chooses the BB mode, switching roles never changes the provider session mode, and delegation to worker threads remains the preferred path. Support for choosing a mode before the first message depends on the BB build. Check the actual mode shown on the thread before relying on delegation.

## Data and settings

`memoryHostId` selects the connected host that owns SQLite; `aksHome` overrides the storage directory on that host. `aks.db` and `history.db` are local to it. Don't mount the same SQLite database on multiple servers. Semantic search is optional. The default provider and model for each thread mode are configured in **AKS Memory → Settings → Default models for thread modes**: the picker uses BB's shared provider/model catalog and applies when selecting the mode in a new thread and when spawning child worker threads. Memory data stays in local `aks.db` / `history.db`; tracker tokens are write-only in `secrets.env` (mode `0600`) on the memory host. Local storage does not prevent an external model or integration from receiving whatever context you choose to send it.

See [plugin overview](PLUGIN_OVERVIEW.md), the [agent protocol](skills/aks-memory/SKILL.md) and `bb aks --help`.

## Build from a checkout

```sh
git clone --branch main https://github.com/tikhomirov/bb-plugin-aks.git
cd bb-plugin-aks
npm ci
npm test
npm run typecheck
npm run build
bb plugin install .
```

License: [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md).
