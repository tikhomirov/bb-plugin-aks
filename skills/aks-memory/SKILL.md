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

AKS is opt-in per BB thread:

- **off** (default): an ordinary BB agent, explicitly not an orchestrator.
  Only memory tools are available (`aks_recall`, `aks_remember`, `aks_get`,
  `aks_history`, `aks_skills` for reading global + project skills). Do not
  create tasks, roles, quality gates or workers, and do not follow the
  orchestrator task cycle below. If the user explicitly asks to use AKS
  («используй AKS» or `/aks`), the plugin enables orchestrator mode via the
  dispatch hook; if tools become available next turn, you can also call
  `aks_mode_enter`.
- **strategist** (Astra) maintains the project root `STRATEGY.md` as its only
  artifact. Read the current strategy and clarify strategic conflicts and
  risks with the user before recording decisions. Follow the five sections
  in the strategist prompt and finish with a short directive to the planner.
  Use AKS tools only for reading. Do not write code, run builds or tests,
  change configuration, manage tasks, run cycles or spawn workers. If the
  user's BB mode prevents writing, report the limitation without delegating.
- **orchestrator**: selected explicitly in the AKS panel (mode buttons
  `off` / `orchestrator` / `strategist` / `worker ▾` with worker roles),
  enabled by `/aks` or «используй AKS», or via `aks_mode_enter`.
  Only this mode follows the full cycle below. Has memory,
  project/task/skills/retro and worker orchestration tools. Plan mode is not
  forced for orchestrator: AKS never adds a `/plan` command mention for this
  role, never rejects its messages for missing `/plan`, and never changes the
  user's BB mode. Delegation is preferred: when the user says «сделай …»,
  «исправь …», «добавь …» or asks for an action, prefer turning the request
  into an AKS task and delegating execution to BB workers via
  `aks_spawn_worker`; code changes and real RED/GREEN evidence runs
  (`aks_task_run`) normally happen in workers. When the user explicitly asks
  for direct work in this thread, do it with the tools available in the
  current BB mode instead of refusing or asking to leave Plan mode. Operate on
  ready information (memory, history, project/task state, worker
  reports/evidence); delegate missing facts to a researcher/planner worker when
  appropriate.
- **worker**: a child BB thread created by the orchestrator via
  `aks_spawn_worker`, or a new thread explicitly started in worker mode from
  the AKS panel, with roles `planner`, `test-writer`, `implementer`,
  `verifier`, `researcher` (default `implementer`) and metadata `aksMode`,
  `aksRole`, `aksTaskId` (task id is optional for planner). Each role gets
  only its own tools and instructions and is not the orchestrator. Planner
  turns strategy into plans and task breakdown with DoR and is read-only for
  code in provider plan mode. Verifier and researcher are read-only for
  memory; verifier writes only the verdict through `aks_task_verify`. Do not
  spawn workers or subagents from a worker thread.

A new thread starts in `off`; the mode/role is chosen explicitly in the AKS
panel after the thread exists. The plugin never assigns a pending mode by FIFO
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

**Never start provider-native subagents, background processes or shell
`bb thread spawn`.** In AKS mode, workers are BB threads created only with
`aks_spawn_worker`; manage them with `aks_worker_wait`, `aks_worker_output`,
`aks_worker_send` and `aks_worker_list`.

## Agent tools

Prefer the native tools in a BB thread (availability depends on the thread
mode/role):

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
- `aks_project_status` — inspect the project binding: path, code, `quality.yml`,
  enabled gates, duplicate warnings and counts. A pathless project must be
  rebound to its BB source path before gated task operations succeed.
- `aks_task_start` — create/start a task with description, `kind`
  (`code`/`docs`/`non-code`), optional `role`/`assignee`. Applies DoR/TDD gates
  from `.ai/quality.yml`; a blocked task returns its ID and missing fields.
- `aks_task_assign` — set the task role and/or assignee thread (`test-writer`,
  `implementer`, `verifier`, `orchestrator`, `human`).
- `aks_task_set_dor` — fill DoR fields (`acceptance_criteria`, `test_plan`, …).
- `aks_task_run` — execute a real test/check command in the working copy and
  record evidence (exit code, artifact snapshot, output file). Use
  `kind: "test"`, `expect: "fail"` with a matching `reason` for RED;
  `expect: "pass"` for GREEN and checks. Only valid runs on the current
  artifact satisfy gates. `aks_task_record_test` / `aks_task_check` are legacy
  claims and do not satisfy gates.
- `aks_task_metrics` — record `coveragePercent` and/or `mutationScore`.
- `aks_task_report` — create/check `.ai/reports/<ID>.md`; fill it with RED/GREEN
  evidence and results before closing.
- `aks_task_verify` — independent verifier approval/rejection; agents always
  act as `verifier`, never as `human`. A verifier must be a different thread
  than the task assignee.
- `aks_task_repair`, `aks_task_unblock`, `aks_task_reopen` — repair attempts,
  explicit unblock/reopen with a note.
- `aks_task_get`, `aks_task_list`, `aks_retro` — inspect tasks and quality
  retrospective.
- `aks_strategy` — create/list/read product strategies (vision, value,
  differentiation, goals, metrics, guardrails).
- `aks_plan` — create/list/read plans linked to a strategy (goal, scope,
  assumptions, risks, rollback).
- `aks_cycle` — start/close/list/get/status development cycles with
  hypothesis, baseline, evaluation, verdict, metrics delta, guardrail
  violations and the stop rule. Check `action: "status"` before another cycle
  and stop when it recommends `stop` or guardrails regress.
- `aks_decision` — create/list/resolve/reopen decisions with options and
  rationale. Open **blocking** decisions block task start/unblock until
  resolved, and the task error names the decision id and resolve command.
- `aks_task_done` — close a task only after TDD/DoR/DoD gates pass. A failing
  gate returns an error listing unmet checks; retries are idempotent with
  `operationId` and guarded by `expectedRevision`. Only the orchestrator closes
  the task; verifier must not call it.
- `aks_project_skills_sync` — sync `<project>/.agents/skills` with the project
  skill registry, removing old symlinks to global skills and registering real
  project directories.
- `aks_spawn_worker` — spawn a BB worker thread for a role (`planner`,
  `test-writer`, `implementer`, `verifier`, `researcher`) with
  parent link, environment reuse, host-configured provider/model/reasoning
  defaults (`aks_worker_execution`) and AKS metadata (orchestrator only).
  The spawn attempt is durable and keyed by project, parent thread, task, role
  and `attemptId`: its first input is held in `message.dispatch` until
  `task_assign` is confirmed, and retrying with the same `attemptId` recovers
  an unknown spawn from BB metadata instead of creating a duplicate thread
  (use a new `attemptId` only for a deliberate new launch). Agent-supplied
  model/permission arguments are ignored. Planner, verifier and researcher
  start read-only: on OpenCode the worker uses the provider Plan session
  option, while other providers start their first message with `/plan` when
  the provider exposes a composer plan action. Spawning fails explicitly if
  the provider exposes no read-only Plan mode.
- `aks_worker_wait`, `aks_worker_output`, `aks_worker_send`, `aks_worker_list` —
  wait for, read, message and list child worker threads (orchestrator only).

## Strategy and development cycles

The root `STRATEGY.md` has priority over local plans, task requests and AKS
records. The planner must read it before every breakdown, mapping each item
to the current milestone, guardrails and acceptance criteria. The orchestrator
and workers must check the architectural invariants before assigning work,
designing modules or writing code. Pause affected work and escalate to Astra
if the document is missing, the scope is unclear or a request conflicts with it.

The following tools support planning and execution by the orchestrator and
planner within their role permissions. Astra's only write is `STRATEGY.md`.

1. Use `aks_strategy` to consult existing strategy records. Check them against
   the file before relying on them. Respect blocking decisions in `aks_decision`.
2. `aks_plan` (`action: "create"`) — link the plan to the strategy with goal,
   scope, assumptions, risks and rollback.
3. `aks_cycle` (`action: "start"`) — hypothesis, baseline metrics and
   guardrails. Close with `action: "close"`, evaluation metrics and verdict
   (`keep|iterate|revert|stop`).
4. `aks_cycle` (`action: "status"`) — stop-rule recommendation. Stop when it
   recommends `stop`, the last verdict is `revert`/`stop`, guardrails are
   violated or no verified improvement is possible; record the stop reason.
5. The orchestrator assigns decomposition to the planner and coordinates
   test-writer → implementer → verifier according to the agreed dependencies.

## Full task cycle in BB (orchestrator)

**Delegation rule:** an orchestrator prefers delegation over doing code
changes itself and never starts provider-native subagents or shell
`bb thread spawn`. A request like «сделай то-то» is preferably converted into
a task and assigned to BB worker threads (`aks_spawn_worker`); the orchestrator
consumes ready memory, project/task data and worker reports, decides next
steps, verifies evidence and closes tasks. Missing facts are preferably
delegated to a researcher or planner worker. Plan mode is user-controlled:
never force it, never block the user from leaving it, and do not refuse a
direct user request solely because of Plan mode.

1. **Clarify with `grill-me`** (when the skill is available; otherwise ask the
   same minimum yourself). Do not interrogate the user: a simple task needs at
   most 3–5 questions, a medium task 5–8, a complex task is split into parts.
   Every question comes with a recommended default; look up facts in the
   project yourself instead of asking. Stop once you can state the goal in one
   sentence and fill DoR (`acceptance_criteria`, `test_plan`, `dependencies`,
   `constraints`), and have chosen `kind`/role.
2. `aks_project_status` — confirm path, code and quality gates; fix a pathless
   or duplicate binding first.
3. `aks_task_start` — the task is blocked with its ID until DoR and RED exist.
   Record `kind`, `role`, `assignee` when known.
4. `aks_task_set_dor` for each missing DoR field.
5. Spawn a **test-writer** worker with `aks_spawn_worker`; it writes the failing
   test (never production code) and records the real RED command with
   `aks_task_run` (`kind: "test"`, `expect: "fail"`, matching `reason`). Wait
   with `aks_worker_wait` and read its report with `aks_worker_output`.
6. `aks_task_start` again with `taskId` to enter `in_progress`.
7. Spawn an **implementer** worker; it implements the minimal change, records
   the real GREEN command with `aks_task_run` (`expect: "pass"`), static checks
   with `aks_task_run` (`kind: "check"`), calls `aks_task_metrics` with
   coverage and mutation score, creates the report with `aks_task_report` and
   fills `.ai/reports/<ID>.md` with RED/GREEN evidence. It must not call verify or
   done.
8. Spawn a separate **verifier** worker; it independently reads
   `aks_task_get`/`aks_tdd_status`, runs checks, and calls `aks_task_verify`
   (pass or `fail: true` with a note when evidence is missing). Self-verify by
   the assignee thread is rejected.
9. Close the task with `aks_task_done` only after all gates pass, then check
   `aks_tdd_status`, run `aks_retro` and report to the person.
10. Use a **researcher** worker for read-only investigation when facts are
    missing.

## Shared skills: global vs project

AKS manages skills in two separate scopes:

- **Global skills** live in `~/.config/aks/skills/{active,drafts,archive}`,
  are synced from configured sources, and are linked into configured agents'
  skill directories. They are **managed by the human**. Agents only list,
  search and read them; they must never draft, promote, archive or otherwise
  write global skills.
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
