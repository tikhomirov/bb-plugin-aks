---
name: aks-memory
description: Use AKS as the single durable memory system in BB. Use when saving confirmed facts, decisions, rules, preferences, or lessons; recalling project knowledge; or searching past discussions with bb aks or the aks_* tools.
---

# AKS memory

AKS is the only durable memory store for this BB installation. The plugin
installs its own AKS runtime and disables conflicting memory plugins
automatically. Do not create a second memory store in another plugin, file,
or provider-native memory.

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

## CLI

The same operations are available as `bb aks`:

```
bb aks status [--json]
bb aks remember <text> --key K [--scope project|global|domain|task|agent] [--type T] [--json]
bb aks recall [query] [--brief] [--limit N] [--json]
bb aks history [query] [--brief] [--json]
bb aks get <id> [--json]
bb aks forget <id> --expected-revision N [--json]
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
- If `bb aks status` reports an error or conflicting memory plugin, report
  the error instead of writing to another memory system.
- Only use registered skills or explicitly requested activated skills from
  the AKS skill registry; never copy built-in BB plugin skills into AKS.
