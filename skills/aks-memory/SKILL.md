---
name: aks-memory
description: Use AKS as the single durable knowledge system in BB. Use when saving confirmed facts, recallings project knowledge, searching past discussions, or working with shared AKS skills (global and project-local).
---

# AKS — Agent Knowledge System in BB

AKS is the only durable knowledge system for this BB installation: memory,
tasks with reports and scores, history search, skills and knowledge for people.
The plugin installs its own AKS runtime and disables conflicting memory plugins
automatically. Do not create a second memory store in another plugin, file, or
provider-native memory.

## Agent tools

Prefer the native tools in a BB thread:

- `aks_recall` — search current project memory. Scope defaults to project;
  use `scope: "global"` only for durable user-wide preferences.
- `aks_get` — read one record by id (for example `m_12`).
- `aks_remember` — save a confirmed durable fact, decision, rule, feedback,
  preference, or lesson. Use a short stable `key`. For replacement call
  `aks_get` first and pass the current `expectedRevision` with `replace: true`.
- `aks_history` — search external history and BB conversations for this
  project. The result says when BB search returned a partial page, because
  BB search is not project-filtered.
- `aks_skills` — list or search active AKS skills shared across agents, read
  one skill, or create a draft skill after a repeatable multi-step procedure.
- `aks_tdd_status` — read TDD/DoD status for a task: `failing_test_exists`,
  `tests_pass`, `mutation_score`, `repair_attempts`, coverage and verifier.
- `aks_task_done` — close a task only after TDD/DoR/DoD gates pass. A failing
  gate returns an error listing unmet checks; retries are idempotent with
  `operationId` and guarded by `expectedRevision`.

## Shared skills (global and project)

AKS manages skills in two places:

- **Global skills** live in the AKS registry (`~/.config/aks/skills/active`,
  `drafts`, `archive`), are linked into configured agents' skill directories,
  and are available to BB agents through `aks_skills`.
- **Project skills** live in `<project>/.agents/skills` as links to active
  skills. Only project-relevant skills are linked; for example
  `aks project init` selects detected skills and `aks project skills link
  <name...>` adds or removes them for a project.

Before inventing a skill, check what exists:

```sh
bb aks skills list
bb aks skills search "<topic>" [--online]
bb aks skills get <name>
```

`bb aks skills search --online` queries skills.sh. Online results are
**suggestions only** — ask the person before installing an external skill or
adding a new skill source. AKS syncs only configured sources in
`skills/sources.json`; it never installs arbitrary internet skills silently.

If you used or discovered a repeatable multi-step procedure that no active
skill covers, create a **draft** (never auto-activate):

```sh
bb aks skills draft --name <slug> --description "Use when …" --body "<steps>"
```

Drafts are hidden from agents until a person reviews and promotes them in
**AKS Memory → Навыки** or with `bb aks skills promote <name>`. An owner can
archive a draft or an agent-created skill; managed system/external skills are
updated from their source with `bb aks skills sync`.

## CLI

The same memory and skill operations are available as `bb aks`:

```
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
bb aks tdd-status <ID> [--json]
bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--json]
bb aks skills list [--all] [--json]
bb aks skills search <query> [--online] [--json]
bb aks skills get <name> [--json]
bb aks skills draft --name <slug> --description "Use when …" --body "<steps>" [--json]
bb aks skills promote <name> | archive <name> [--json]
bb aks skills sync [--dry-run] [--offline] [--update] [--json]
```

## Rules

- Save only durable knowledge; do not dump the whole conversation into memory.
- One fact per memory with a stable key. Search first with `aks_recall` to
  avoid duplicates.
- Default to project scope. `scope: "global"` needs an explicit reason.
- For retries of the same write, reuse the same `operationId` so a retry
  does not add a second confirmation. Use a new id for a new observation.
- If a revision conflict occurs, read the record again with `aks_get`; do not
  blindly overwrite it.
- Use active skills shared by AKS instead of copying procedures from chat
  history. Create a draft only for a repeatable procedure not already covered.
- Never promote a skill yourself and never install an online skill without the
  person's confirmation.
- If `bb aks status` reports an error or conflicting memory plugin, report
  the error instead of writing to another memory system.
- Do not copy built-in BB plugin skills into AKS.
