AKS (Agent Knowledge System) is a local SQLite-based knowledge layer for AI agents: on-demand memory, Jira-style tasks with reports and scores, history search, skills and documentation for people and agents. AKS Memory is the BB plugin that connects AKS to BB as one reliable system.

## Problems it solves

- **Context is lost between BB chats.** Decisions and project facts disappear when a chat ends.
- **Memory is mixed with history.** Loading entire conversations and files into every prompt is slow and noisy.
- **Projects and worktrees mix knowledge.** AKS Memory binds BB projects explicitly to AKS projects, sharing knowledge across worktrees and isolating different projects.
- **There is no task score.** AKS uses Jira-like task IDs `ABC-N` (immutable project code, numbers never reused), reports and configurable quality criteria and pass threshold in `.ai/quality.yml`.
- **People and agents use the same files.** AKS separates human documentation (`AGENTS.md`, `.ai/`, `.ai/reports/`) from working memory for agents.
- **Memory plugins conflict.** The plugin installs AKS automatically and disables conflicting memory providers safely, with fail-closed writes if a conflict remains.
- **Different agents lose each other's work.** Memory, skills, tasks and project docs are shared across OpenCode, Claude Code, Codex, Pi and BB providers.

## What the plugin adds to BB

- Native agent tools: `aks_recall`, `aks_remember`, `aks_get`, `aks_history`, and `aks_skills`.
- CLI: `bb aks status|remember|recall|history|get|forget|skills`.
- Automatic local AKS runtime installation on the selected memory host without global npm, sudo or network.
- Safe memory-plugin conflict cleanup with preserved old data.
- AKS Memory sidebar page with tabs for overview, projects, tasks, prompts, memory, skills, context usage and live settings.
- Skills management: global active skills from configured sources, project skills in `.agents/skills`, online search suggestions with explicit confirmation, and agent-created drafts that stay hidden until a person promotes them.
- Project isolation, idempotent writes with `operationId`, guarded replacements with `expectedRevision`, and bounded history search that combines AKS history with project-filtered BB conversations.

## Shared across devices and agents

`memoryHostId` selects one connected host that owns the AKS runtime and SQLite database; BB desktop, web, mobile clients and threads on any machine reach that same store through the BB server and host RPC. Remote devices need no AKS install. SQLite stays local to that host — do not share one `aks.db` across independent BB servers over a network filesystem.

Global skills are linked into agent skill directories and shared through AKS; project skills are linked into `<project>/.agents/skills`. The Skills router toggle replaces those links with a single generated `skill-router` router: the full catalog is hidden and browsed lazily through fixed categories in `aks_skills` (`categories`, `list category=...`, `get name=...`); disabling the toggle restores the original links. Project docs, tasks, reports and memory let another agent continue the previous agent's work.

## Data and requirements

Memory remains in local AKS SQLite storage. Standard AKS storage is reused by default; `aksHome` or `AKS_HOME` selects an isolated directory. Everything stays on your BB machines. BB conversations remain owned by BB. No external account or API key is needed.

Requires Node.js 22+ on the memory host, a connected BB primary host, and BB 0.52+ with Plugin SDK 0.6.255+. The bundled `aks-memory` skill gives agents one short protocol for memory, history and skills without duplicating knowledge.
