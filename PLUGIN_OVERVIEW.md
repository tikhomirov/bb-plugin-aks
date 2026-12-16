AKS Memory is the single durable memory system for AI agents in BB. It connects BB projects, threads and tools to the local AKS knowledge base — confirmed facts, decisions, rules, feedback, preferences and lessons — so knowledge survives chats without creating separate competing memory stores.

## What it adds

- Native agent tools: `aks_recall`, `aks_remember`, `aks_get`, and `aks_history`.
- A `bb aks` CLI with `status`, `remember`, `recall`, `history`, `get`, and `forget`.
- Automatic local AKS runtime installation on the selected memory host: no global npm, sudo or network required.
- Memory conflict cleanup: known memory plugins are disabled only after the bundled AKS core is ready; if a conflict remains, writes are blocked and a clear diagnostic is shown.
- A polished **AKS Memory** sidebar page with tabs for overview, projects, tasks, prompts, memory, skills, context usage and live settings.
- Project isolation: BB projects are explicitly bound to AKS projects, so worktrees of one project share knowledge and different projects stay isolated.
- Idempotent writes with `operationId`, guarded replacements with `expectedRevision`, and bounded history search that combines AKS external history with project-filtered BB conversations.

## One memory system

On activation the plugin prepares its vendored AKS runtime on the chosen host, then checks installed plugins. Conflicting memory providers are disabled automatically while their data is preserved. Leaving `autoDisableConflicts` off is allowed, but AKS refuses to write while a conflicting provider remains enabled. Extra exact plugin IDs can be configured for non-standard installations.

## Data and privacy

Memory remains in AKS's local SQLite database. Standard AKS storage is reused by default; `aksHome` or `AKS_HOME` selects an isolated directory. Everything stays on your BB machines. BB conversations remain owned by BB. No external account or API key is needed.

## Requirements

Node.js 22 or newer on the memory host, a connected BB primary host, and BB 0.52+ with Plugin SDK 0.6.313+. The bundled `aks-memory` skill gives agents one short protocol for using AKS without duplicating memory.
