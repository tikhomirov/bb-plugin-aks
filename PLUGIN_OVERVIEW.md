AKS (Agent Knowledge System) is a local SQLite-based system for AI agents: on-demand memory, tasks with reports and scores, history search, skill management and knowledge for people. AKS Memory is the BB plugin that connects AKS to BB as one reliable knowledge layer.

## Problems it solves

- **Context is lost between BB chats.** Decisions and project facts disappear when a chat ends.
- **Memory is mixed with history.** Loading entire conversations and files into every prompt is slow and noisy.
- **Projects and worktrees mix knowledge.** AKS Memory binds BB projects explicitly to AKS projects, sharing knowledge across worktrees and isolating different projects.
- **There is no task score.** AKS tracks complex tasks with reports and quality criteria instead of guessing from a finished reply.
- **People and agents use the same files.** AKS separates human documentation from working memory for agents.
- **Memory plugins conflict.** The plugin installs AKS automatically and disables conflicting memory providers safely, with fail-closed writes if a conflict remains.

## What the plugin adds to BB

- Native agent tools: `aks_recall`, `aks_remember`, `aks_get`, `aks_history`.
- CLI: `bb aks status|remember|recall|history|get|forget`.
- Automatic local AKS runtime installation on the selected memory host without global npm, sudo or network.
- Safe memory-plugin conflict cleanup with preserved old data.
- AKS Memory sidebar page with tabs for overview, projects, tasks, prompts, memory, skills, context usage and live settings.
- Project isolation, idempotent writes with `operationId`, guarded replacements with `expectedRevision`, and bounded history search that combines AKS history with project-filtered BB conversations.

## Data and requirements

Memory remains in local AKS SQLite storage. Standard AKS storage is reused by default; `aksHome` or `AKS_HOME` selects an isolated directory. Everything stays on your BB machines. BB conversations remain owned by BB. No external account or API key is needed.

Requires Node.js 22+ on the memory host, a connected BB primary host, and BB 0.52+ with Plugin SDK 0.6.313+. The bundled `aks-memory` skill gives agents one short protocol for using AKS without duplicating memory.
