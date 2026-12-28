---
name: aks-memory
description: "Use AKS as BB's single durable knowledge: use when saving confirmed facts, recalling project knowledge, searching history, or working with tasks, roles and skills."
---

# AKS — Agent Knowledge System in BB

AKS is the only durable knowledge system for this BB installation: memory,
tasks with reports and scores, history search, skills and knowledge for people.
The plugin installs its own AKS runtime and disables conflicting memory plugins
automatically. Do not create a second memory store in another plugin, file, or
provider-native memory.

## Modes and roles in BB

AKS is opt-in per BB thread. A new thread starts in `off`; the mode/role is
chosen explicitly in the AKS panel (mode buttons `off` / `orchestrator` /
`strategist` / `worker ▾` with worker roles), enabled by `/aks` or «используй
AKS», or via `aks_mode_enter`. The plugin never assigns a pending mode by FIFO
or creation time: `message.dispatch` applies an intent only from this plugin's
trusted `experimental_submission` with the exact `intentId`, validates the
project and plugin ownership, binds it to that specific thread and stays
idempotent on repeats (another thread cannot claim it). The composer chip
always shows the active mode/role. A CLI/SDK child spawned directly under an
`orchestrator` or `strategist` thread without explicit metadata is adopted on
its first dispatch as `worker` mode with the default role `implementer`;
app-composer/plugin spawns and an explicit `off` mode are never overwritten.
Workers spawned with `aks_spawn_worker` are bound to `aksTaskId`; task-scope
memory and operations always use that canonical task ID (an adopted CLI
fallback worker starts unbound until a task is assigned).

Canonical roles and castes (duties, boundaries and tool sets live only in the
engine; run `aks assistants prompt <role>` or see the catalog):

| Caste | Roles |
|---|---|
| `elite` | `strategist` |
| `management` | `orchestrator`, `planner`, `architect` |
| `workers` | `test-writer`, `implementer`, `verifier`, `researcher` (default `implementer`) |

`human` is not a catalog role; it is an allowed assignment target for
`aks_task_assign` (human approval), not a thread mode or a role in the table.
`off` is an ordinary BB agent and explicitly not an orchestrator: only memory
tools are available (`aks_recall`, `aks_remember`, `aks_get`, `aks_history`,
`aks_skills` for reading global + project skills). Do not create tasks, roles,
quality gates or workers, and do not follow the task cycle. If the user
explicitly asks to use AKS («используй AKS» or `/aks`), the plugin enables
orchestrator mode via the dispatch hook; if tools become available next turn,
call `aks_mode_enter`.

Role duties, tool sets and instructions are delivered by the engine mode
blocks when AKS mode is on (strategist, orchestrator, worker roles). Do not
duplicate them here; in an `off` thread follow only this skill. In AKS mode
use the mode block for the active role: see "Canonical sources" below.

**Never start provider-native subagents, background processes or shell
`bb thread spawn`.** In AKS mode, workers are BB threads created only with
`aks_spawn_worker`; manage them with `aks_worker_wait`, `aks_worker_output`,
`aks_worker_send`, `aks_worker_list` and `aks_worker_interactions`.

## Memory, history and skills protocol

These tools are available in every mode, including `off`:

- `aks_recall` — search current project memory. Scope defaults to project;
  use `scope: "global"` only for durable user-wide preferences.
- `aks_get` — read one record by id (for example `m_12`).
- `aks_remember` — save a confirmed durable fact, decision, rule, feedback,
  preference, or lesson. Use a short stable `key`. For replacement call
  `aks_get` first and pass the current `expectedRevision` with `replace: true`.
- `aks_history` — search external history and BB conversations for this
  project. The result says when BB search returned a partial page, because
  BB search is not project-filtered.
- `aks_skills` — list/search/read global (read-only) and project skills, create
  project skill drafts, and promote/archive project skills. Drafts stay
  inactive until promoted. Global skills are managed by the human: an agent
  attempt returns `Global skills are managed by the human`.

### Task, strategy and worker tools

In AKS modes the role prompt lists the tools available to that role; tool
schemas and per-tool instructions come from BB tool descriptions and
`prompts/tools/*.md`, and role tool sets are enforced by the vendored AKS
contract (`vendor/assistants.json`). Never call `aks_task_done` from a verifier
or `aks_task_verify` from the task assignee; claims without real `aks_task_run`
runs on the current artifact do not satisfy gates.

## Strategy and development cycles

`STRATEGY.md` in the project root is the top-level source of truth; the engine
prompt fragments (`common/strategy.md`, `roles/planner.md`,
`prompts/tools/strategy.md`) define how the strategist, planner and
orchestrator apply it. Use `aks_strategy`, `aks_plan`, `aks_cycle` and
`aks_decision` only within your role permissions; check `aks_cycle
action: "status"` before another cycle and stop when it recommends `stop` or
guardrails regress. Open blocking decisions block task start/unblock until
resolved.

## Full task cycle in BB (orchestrator)

The orchestrator task cycle is defined by the engine orchestrator mode block
and the skills `ask-me`, `plan-gate`, `task-protocol` and `tdd-protocol`. In
`off` mode do not start or follow the cycle. Only the orchestrator closes tasks
with `aks_task_done` after all gates pass; verifier must not call it.

## Shared skills: global vs project

AKS manages skills in two separate scopes:

- **Global skills** live under `~/.config/aks/skills/`: built-in AKS system
  skills in `system/` (read-only for agents; never installed into `active/`),
  installed/active skills in `active/`, drafts in `drafts/`, archived in
  `archive/`. They are synced from configured sources and linked into
  configured agents' skill directories. They are **managed by the human**.
  Agents only list, search and read them; they must never draft, promote,
  archive or otherwise write global skills.
- **Project skills** live in `<project>/.agents/skills/<name>/SKILL.md` as real
  files (not symlinks to global skills) and in the per-project registry.
  Agents may create/update project drafts, and the orchestrator may
  promote/archive project skills. Overlapping names with an active/draft
  global skill conflict and are rejected.
- Old symlinks in `<project>/.agents/skills` that point to AKS global active
  skills are removed by `project_skills_sync` (`aks_project_skills_sync`,
  `bb aks skills project sync`); real project directories are registered.

Before inventing a skill, check both scopes:

```sh
bb aks skills list
bb aks skills project list [--all]
bb aks skills search "<topic>" [--online]
bb aks skills project get <name>
```

`bb aks skills search --online` queries skills.sh. Online results are
**suggestions only** — ask the person before installing an external skill or
adding a new skill source. AKS syncs only configured sources in
`skills/sources.json`; it never installs arbitrary internet skills silently.

If you used or discovered a repeatable multi-step procedure that no active
skill covers, create a **project draft** (never auto-activate):

```sh
bb aks skills project draft --name <slug> --description "Use when …" --body "<steps>"
```

or via the agent tool `aks_skills` with `action: "draft"` in a project thread.
Drafts are hidden from active lists until a person or orchestrator reviews and
promotes them in **AKS Memory → Навыки** or with
`bb aks skills project promote <name>`. Project skills can be archived with
`promote`/`archive`; global skills are changed only by the human via
`bb aks skills promote|archive`.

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
bb aks assistants list [--json]
bb aks assistants prompt [role] [--json]
bb aks task start "<description>" [--tags code] [--kind code] [--role R] [--assignee ID] [--json]
bb aks task assign <ID> --role R [--assignee ID] [--json]
bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--json]
bb aks task run <ID> --name N --command CMD [--kind test|check] [--expect pass|fail] [--reason TEXT] [--json]
bb aks strategy create --title T [--vision V] [--value V] [--goals "A|B"] [--metrics "quality=8"] [--guardrails "coverage>=80"] [--json]
bb aks strategy list|show [--json]
bb aks plan create --title T --goal G [--strategy ID] [--scope S] [--risks R] [--rollback B] [--json]
bb aks plan list|show [--json]
bb aks cycle start --hypothesis H [--kind strategy|planning|implementation] [--plan ID] [--strategy ID] [--task ID] [--baseline "score=7"] [--guardrails "coverage>=80"] [--json]
bb aks cycle close <id> --evaluation "score=8" --verdict keep|iterate|revert|stop [--note TEXT] [--json]
bb aks cycle list|status|show [--json]
bb aks decision create --key K --title T --options "A|B" [--blocking] [--json]
bb aks decision list|resolve|reopen [--json]
bb aks skills list [--all] [--json]
bb aks skills search <query> [--online] [--json]
bb aks skills get <name> [--json]
bb aks skills draft --name <slug> --description "Use when …" --body "<steps>" [--json]
bb aks skills promote <name> | archive <name> [--json]
bb aks skills sync [--dry-run] [--offline] [--update] [--json]
bb aks skills project list [--all] [--json]
bb aks skills project draft --name <slug> --description "Use when …" --body "<steps>" [--json]
bb aks skills project promote|archive <name> [--json]
bb aks skills project sync [--dry-run] [--json]
```

## Canonical sources

- Roles, castes, boundaries and prompts: AKS engine
  `src/aks/modules/assistants/catalog.json` and
  `src/aks/modules/assistants/prompts/{common,roles,workflows}/`; consumed by
  the plugin as `vendor/assistants.json` and `vendor/aks-core.json`.
- Role prompt lookup: `aks assistants list`, `aks assistants prompt [role]`,
  `bb aks assistants list`, `bb aks assistants prompt [role]` (default
  `orchestrator`).
- Mode blocks and tool instructions in BB: `lib/prompts.ts`,
  `prompts/roles/off.md`, `prompts/common/memory.md`, `prompts/tools/*.md`.
- Workflow skills: `ask-me`, `plan-gate`, `task-protocol`, `tdd-protocol`,
  `skills-protocol`.

## Rules

- Save only durable knowledge; do not dump the whole conversation into memory.
- One fact per memory with a stable key. Search first with `aks_recall` to
  avoid duplicates.
- Default to project scope. `scope: "global"` needs an explicit reason.
- For retries of the same write, reuse the same `operationId` so a retry
  does not add a second confirmation. Use a new id for a new observation.
- If a revision conflict occurs, read the record again with `aks_get`; do not
  blindly overwrite it.
- Use project and global skills instead of copying procedures from chat
  history. Create project drafts only for repeatable procedures not already
  covered. Never write global skills from an agent or promote a skill you were
  not asked to promote.
- Never install an online skill without the person's confirmation.
- Never replace BB worker threads with provider-native subagents, background
  processes or shell `bb thread spawn`.
- If `bb aks status` reports an error or conflicting memory plugin, report the
  error instead of writing to another memory system.
- Do not copy built-in BB plugin skills into AKS.
