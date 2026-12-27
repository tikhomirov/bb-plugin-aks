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
- **Skills and dashboard on `main`:** the **Skills router** toggle at the top of the Skills tab hides the full catalog, exposes only the generated `skill-router` router and browses fixed categories through `aks_skills`; turning it off restores the links immediately. The dashboard also has Graph and Assistants tabs, and background-worker tracker sync runs queued jobs on the same host with the result shown in the **Integrations** tab.

## Version boundary

The vendored AKS core in this plugin is `tikhomirov/aks@cfe902c4d1d63c5d4c46694465989588a81caec0` (see `source` in `vendor/aks-core.json`); BB exposes only Jira tracker sync. GitHub Issues and Confluence sync are standalone AKS CLI features and are not included in the BB plugin.

| Mode | Purpose |
| --- | --- |
| `off` | Normal BB thread with AKS memory tools. |
| `orchestrator` | Runs the AKS task workflow and delegates implementation to workers. |
| `worker` | Executes the assigned role, such as implementer, test-writer, verifier or researcher. |
| `strategist` | [Astra](prompts/roles/strategist.md) maintains the project root `STRATEGY.md` and gives the planner a directive. |

The [shared strategy rules](prompts/common/strategy.md) give the root document priority over task instructions. Before breaking down work, the planner maps each item to the current milestone, guardrails and acceptance criteria. The orchestrator and workers check those boundaries before design and implementation. If the strategy is missing or the request conflicts with it, pause affected work and refer it to Astra. The one-file limit applies to Astra through its prompt. It does not change host permissions.

Read-only worker roles (`planner`, `verifier`, `researcher`) require provider-enforced Plan mode: on OpenCode the worker uses the Plan session option, while other providers start their first message with the `/plan` command mention when they expose a composer plan action. Dispatch requires that `/plan` command mention for plan-command workers. Spawning or manually selecting a read-only role fails explicitly when the provider exposes no Plan mode. The user controls Plan mode for the orchestrator and strategist. Switching roles preserves the provider session mode. The orchestrator delegates work to workers. Astra never launches workers. Support for choosing a mode before the first message depends on the BB build. Check the actual mode shown on the thread before relying on delegation.

Workers spawned by `aks_spawn_worker` request Full access (`permissionMode: "full"`) when the provider supports it, falling back to `auto` and then `accept-edits` according to the provider's `capabilities.permissionModes`. The orchestrator must actively supervise child workers instead of waiting once: use `aks_worker_wait` in bounded chunks (up to 60 seconds), inspect `aks_worker_list` and `aks_worker_output`, and resolve pending worker interactions (approvals, permission grants, user questions, plugin/request forms) with `aks_worker_interactions` (`list`, then `approve`, `grant`, `deny`, `answer`, `respond` or `cancel`) or send clarifying instructions with `aks_worker_send`. When a worker is waiting for an interaction, `aks_worker_wait` returns `status: "waiting_for_interaction"` with the pending interactions instead of hanging until the timeout; after resolving them, wait on the same worker again. Never leave a child blocked on a permission prompt or question, and never spawn a duplicate worker after an error or interruption.

## Data and settings

`memoryHostId` selects the connected host that owns SQLite; `aksHome` overrides the storage directory on that host. `aks.db` and `history.db` are local to it. Don't mount the same SQLite database on multiple servers. Semantic search is optional. The default provider and model for each assistant are configured in **AKS Memory → Settings → Configure default models for assistants**: the picker uses BB's shared provider/model catalog and applies when selecting the assistant in a new thread and when spawning child worker threads. Memory data stays in local `aks.db` / `history.db`; tracker tokens are write-only in `secrets.env` (mode `0600`) on the memory host. Local storage does not prevent an external model or integration from receiving whatever context you choose to send it.

See [plugin overview](PLUGIN_OVERVIEW.md), [prompt templates guide](prompts/README.md), the [agent protocol](skills/aks-memory/SKILL.md) and `bb aks --help`.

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

## Module profiles (experimental)

In **Settings → Modules** choose the global configuration or an AKS project.
Review the preview before applying. `Custom` starts from an empty set. A profile
replaces manual settings at the selected level; use **Reset** for a module or
**Inherit all** for a project to remove an override.

```sh
bb aks modules
bb aks modules profile Developer --global --dry-run
bb aks modules profile Developer --global
bb aks modules disable tasks --project p_example
bb aks modules reset tasks --project p_example
bb aks modules reset --project p_example
```

The `modules` RPC accepts `args`, `preview` and an optional `project` (AKS
project ID); without `project` the global scope is used. Profiles restrict
memory, tasks, skills, strategy, cycles and tracker operations in the adapter;
global operations without project context use the global profile. The BB tool
catalog updates after saving a profile and on the next activation check (every
minute) for external changes; changes appear at the next agent configuration.
Tabs, background processes and model settings are still managed separately.
Disabling a module never deletes its data.

Orchestrator and strategist modes are selected with separate buttons in the AKS panel.

License: [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md).
