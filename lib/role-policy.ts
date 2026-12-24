// Single source of truth for AKS thread modes, roles, tool sets and
// instructions. Both `bb.agents.configure` and host-side checks derive from
// this table, so a thread never receives conflicting role instructions.
import {
  AKS_CORE_BLOCK_ID,
  wrapInstructionBlock,
  type InstructionBlock,
} from "./instruction-blocks";

export const WORKER_ROLES = ["planner", "test-writer", "implementer", "verifier", "researcher"] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];
export const DEFAULT_WORKER_ROLE: WorkerRole = "implementer";
export type AksMode = "off" | "strategist" | "orchestrator" | "worker";

export const MEMORY_READ_TOOLS = ["aks_recall", "aks_get", "aks_history"] as const;
export const MEMORY_CORE_TOOLS = [...MEMORY_READ_TOOLS, "aks_remember"] as const;
export const ALL_MEMORY_TOOLS = [...MEMORY_CORE_TOOLS, "aks_skills"] as const;
export const STRATEGY_TOOLS = ["aks_strategy", "aks_plan", "aks_cycle", "aks_decision"] as const;
export const TRACKER_READ_TOOLS = ["aks_tracker_status"] as const;
export const TRACKER_ORCHESTRATOR_TOOLS = [
  "aks_tracker_status", "aks_tracker_sync", "aks_tracker_resolve_conflict",
] as const;

export const ORCHESTRATION_TOOLS = [
  "aks_spawn_worker", "aks_worker_wait", "aks_worker_output", "aks_worker_send", "aks_worker_list",
  "aks_worker_interactions",
] as const;

// Preferred permission modes for spawned AKS workers, from most to least
// autonomous. Workers run in Full access when the provider supports it so they
// never block on permission prompts the orchestrator cannot answer; providers
// without Full fall back to automatic review, then accept-edits.
export const WORKER_PERMISSION_MODES = ["full", "auto", "accept-edits"] as const;
export type WorkerPermissionMode = (typeof WORKER_PERMISSION_MODES)[number];

// The orchestrator plans, delegates and accepts results. It does not get the
// implementer evidence tools; code and evidence are produced by worker roles by
// default. Plan mode is user-controlled and is not forced for this role.
export const ORCHESTRATOR_TOOLS = [
  ...ALL_MEMORY_TOOLS,
  "aks_project_status", "aks_project_adopt", "aks_project_skills_sync", "aks_project_reconcile",
  "aks_task_start", "aks_task_set_dor", "aks_task_report", "aks_task_repair",
  "aks_task_unblock", "aks_task_reopen", "aks_task_done", "aks_task_get",
  "aks_task_list", "aks_task_assign", "aks_tdd_status", "aks_retro",
  ...STRATEGY_TOOLS,
  ...TRACKER_ORCHESTRATOR_TOOLS,
  ...ORCHESTRATION_TOOLS,
] as const;

export const STRATEGIST_TOOLS = ORCHESTRATOR_TOOLS;

export const OFF_TOOLS = [...ALL_MEMORY_TOOLS, "aks_mode_enter"] as const;

export const WORKER_TOOL_SETS: Record<WorkerRole, string[]> = {
  planner: [
    ...ALL_MEMORY_TOOLS, ...TRACKER_READ_TOOLS, "aks_project_status", "aks_task_get", "aks_task_list",
    "aks_task_start", "aks_task_set_dor", "aks_task_assign",
    ...STRATEGY_TOOLS,
  ],
  "test-writer": [
    ...ALL_MEMORY_TOOLS, ...TRACKER_READ_TOOLS, "aks_project_status", "aks_task_get", "aks_task_list",
    "aks_tdd_status", "aks_task_run", "aks_task_record_test",
  ],
  implementer: [
    ...ALL_MEMORY_TOOLS, ...TRACKER_READ_TOOLS, "aks_project_status", "aks_task_get", "aks_tdd_status",
    "aks_task_run", "aks_task_record_test", "aks_task_metrics", "aks_task_check",
    "aks_task_report",
  ],
  verifier: [
    ...MEMORY_READ_TOOLS, "aks_skills", ...TRACKER_READ_TOOLS, "aks_project_status", "aks_task_get",
    "aks_task_list", "aks_tdd_status", "aks_task_verify",
  ],
  researcher: [
    ...MEMORY_READ_TOOLS, "aks_skills", ...TRACKER_READ_TOOLS, "aks_project_status",
  ],
};

export interface RolePolicy {
  mode: AksMode;
  role: WorkerRole | null;
  tools: readonly string[];
  /** Host-enforced code read-only requirement (editor and shell). */
  readOnlyCode: boolean;
  /** Memory writes are limited to explicit role operations. */
  readOnlyMemory: boolean;
  /** Preferred provider permission mode requested for spawned threads. */
  permissionMode: WorkerPermissionMode;
}

export const ORCHESTRATOR_POLICY: RolePolicy = {
  mode: "orchestrator",
  role: null,
  tools: ORCHESTRATOR_TOOLS,
  readOnlyCode: false,
  readOnlyMemory: false,
  permissionMode: "full",
};

export const STRATEGIST_POLICY: RolePolicy = {
  mode: "strategist",
  role: null,
  tools: STRATEGIST_TOOLS,
  readOnlyCode: false,
  readOnlyMemory: false,
  permissionMode: "full",
};

export const OFF_POLICY: RolePolicy = {
  mode: "off",
  role: null,
  tools: OFF_TOOLS,
  readOnlyCode: false,
  readOnlyMemory: false,
  permissionMode: "full",
};

export const WORKER_POLICIES: Record<WorkerRole, RolePolicy> = {
  planner: {
    mode: "worker",
    role: "planner",
    tools: WORKER_TOOL_SETS.planner,
    readOnlyCode: true,
    readOnlyMemory: false,
    permissionMode: "full",
  },
  "test-writer": {
    mode: "worker",
    role: "test-writer",
    tools: WORKER_TOOL_SETS["test-writer"],
    readOnlyCode: false,
    readOnlyMemory: false,
    permissionMode: "full",
  },
  implementer: {
    mode: "worker",
    role: "implementer",
    tools: WORKER_TOOL_SETS.implementer,
    readOnlyCode: false,
    readOnlyMemory: false,
    permissionMode: "full",
  },
  verifier: {
    mode: "worker",
    role: "verifier",
    tools: WORKER_TOOL_SETS.verifier,
    readOnlyCode: true,
    readOnlyMemory: true,
    permissionMode: "full",
  },
  researcher: {
    mode: "worker",
    role: "researcher",
    tools: WORKER_TOOL_SETS.researcher,
    readOnlyCode: true,
    readOnlyMemory: true,
    permissionMode: "full",
  },
};

export interface ThreadModeState {
  mode: AksMode;
  role: string | null;
  taskId: string | null;
  meta: Record<string, unknown>;
}

export function isWorkerRole(value: unknown): value is WorkerRole {
  return typeof value === "string" && (WORKER_ROLES as readonly string[]).includes(value);
}

export function normalizeModeRole(
  mode: AksMode,
  role?: string | null,
): { mode: AksMode; role: WorkerRole | null } {
  if (mode === "worker") {
    return { mode, role: isWorkerRole(role) ? role : DEFAULT_WORKER_ROLE };
  }
  return { mode, role: null };
}

/** Canonical thread metadata parser used everywhere taskId/mode/role are read. */
export function parseThreadMetadata(meta: Record<string, unknown>): ThreadModeState {
  const rawMode = meta.aksMode;
  const mode: AksMode = rawMode === "strategist" || rawMode === "orchestrator" || rawMode === "worker"
    ? rawMode
    : "off";
  let role = typeof meta.aksRole === "string" && meta.aksRole.trim() ? meta.aksRole.trim() : null;
  if (mode === "worker") {
    if (!isWorkerRole(role)) role = DEFAULT_WORKER_ROLE;
  } else {
    role = null;
  }
  const rawTask = meta.aksTaskId;
  const taskId = typeof rawTask === "string" && rawTask.trim() ? rawTask.trim() : null;
  return { mode, role, taskId, meta };
}

/**
 * Canonical task ID resolver. A worker is always bound to the task ID in its
 * thread metadata: model/tool arguments can never retarget task-scope memory
 * or task operations to another task. The orchestrator may name a task
 * explicitly per call.
 */
export function resolveCanonicalTaskId(
  state: Pick<ThreadModeState, "mode" | "role" | "taskId"> | null,
  requested?: string | null,
): string | undefined {
  const cleanRequested = typeof requested === "string" && requested.trim() ? requested.trim() : undefined;
  if (state?.mode === "worker") {
    if (!state.taskId) {
      if (cleanRequested) {
        throw new Error(
          `Worker thread is missing aksTaskId metadata (role ${state.role ?? "unknown"}); task-scope operations are refused until the worker is bound to a task.`,
        );
      }
      return undefined;
    }
    if (cleanRequested && cleanRequested !== state.taskId) {
      throw new Error(
        `Worker thread is bound to task ${state.taskId}; it cannot operate on task ${cleanRequested}.`,
      );
    }
    return state.taskId;
  }
  return cleanRequested;
}

export function policyForState(state: Pick<ThreadModeState, "mode" | "role">): RolePolicy {
  if (state.mode === "strategist") return STRATEGIST_POLICY;
  if (state.mode === "orchestrator") return ORCHESTRATOR_POLICY;
  if (state.mode === "worker") {
    const role = isWorkerRole(state.role) ? state.role : DEFAULT_WORKER_ROLE;
    return WORKER_POLICIES[role];
  }
  return OFF_POLICY;
}

export function requiresPlanMode(state: Pick<ThreadModeState, "mode" | "role">): boolean {
  return policyForState(state).readOnlyCode;
}

export function toolsForState(state: Pick<ThreadModeState, "mode" | "role">): string[] {
  return [...policyForState(state).tools];
}

export const AKS_CORE_INSTRUCTIONS = [
  "AKS is the single durable memory and task system for this BB installation. Prefer AKS tools (aks_*) over raw shell aks commands when a tool exists; do not create another memory store.",
  "Do not invent past knowledge: an empty recall or search means not found. Save only confirmed durable facts, one per stable key, project scope by default; global requires explicit scope=\"global\". Do not save secrets, tokens or passwords.",
  "Live code and human instructions win over memory; never silently rewrite rules. Use project and global skills through aks_skills; global skills are managed by the human.",
].join("\n");

export function coreInstructionBlock(): InstructionBlock {
  return { id: AKS_CORE_BLOCK_ID, body: AKS_CORE_INSTRUCTIONS, legacyCore: true };
}

export function modeInstructionBlockId(state: ThreadModeState): string {
  if (state.mode === "off") return "mode:off:v1";
  if (state.mode === "strategist") return "mode:strategist:v2";
  if (state.mode === "orchestrator") return "mode:orchestrator:v2";
  const role = (isWorkerRole(state.role) ? state.role : DEFAULT_WORKER_ROLE) as WorkerRole;
  return `mode:worker:${role}:v1`;
}

function instructionsBodyForState(state: ThreadModeState): string {
  if (state.mode === "off") {
    return [
      "AKS mode: off. This is an ordinary BB thread and you are NOT the AKS orchestrator.",
      "Do not create AKS tasks, roles, quality gates or workers. Do not follow the AKS orchestrator task cycle or spawn workers.",
      "Only AKS memory tools are available (aks_recall, aks_remember, aks_get, aks_history, aks_skills read-only). Global skills are managed by the human.",
      "If the user explicitly asks to use AKS («используй AKS» or /aks), call aks_mode_enter.",
    ].join("\n");
  }
  const taskLine = state.taskId ? ` Current AKS task: ${JSON.stringify(state.taskId)}.` : "";
  const delegationRule = "Prefer delegating requested actions to BB workers: when the user says «сделай …», «исправь …», «добавь …» or otherwise asks for an action, turn it into an AKS task and execute it through BB workers spawned with aks_spawn_worker; wait with aks_worker_wait, read reports/evidence with aks_worker_output, and use those results plus existing memory/project data as ready information. If required information is missing, prefer spawning the appropriate worker (for example researcher or planner) and waiting instead of doing the work in this thread. Plan mode is controlled by the user in BB, never by AKS: never force Plan mode, never block the user from leaving it, and never claim that Plan mode prevents you from working. If the user explicitly asks you to make changes directly in this thread, do them with the tools available in the current BB mode; delegation remains the preferred path for implementation.";
  const workerSupervisionRule = "Worker supervision is mandatory: after aks_spawn_worker keep checking the child until it finishes — call aks_worker_wait in bounded chunks (timeoutMs up to 60000), check aks_worker_list and aks_worker_output, and never leave a worker hanging on a permission request, approval or question. When a worker has a pending interaction (wait returns waiting_for_interaction or an error mentions pending interactions), inspect it with aks_worker_interactions action=list and resolve it yourself with aks_worker_interactions actions approve, grant (scope turn|session), deny, answer, respond or cancel, within the current task's goal, rules and scope; send clarifying instructions with aks_worker_send instead of waiting for the user. Workers request Full access when the provider supports it, but if the provider lacks Full or raises another interaction, the orchestrator owns resolving it. After resolving, wait on the same worker again; on error or interruption read its output and correct or resume the same worker with aks_worker_send, never spawn duplicates. Escalate to the user only when a decision truly exceeds the task's authority or scope.";
  if (state.mode === "strategist") {
    return [
      "AKS mode: strategist. You are the AKS strategist for this thread: own product direction, value, strategy, decisions and development cycles; AKS is the single durable memory and task system for this project.",
      "Execution environment: AKS does not force Plan mode for strategist and never restricts its tools. All AKS and BB tools are available. Plan mode is controlled only by the user in BB: if the user keeps Plan mode active, file editing and shell commands are unavailable — in that case delegate the work to a worker or ask the user to switch to Build mode. Prefer delegation to workers for code changes and evidence runs.",
      "Allowed and forbidden: you may read, plan, decide, create strategies/plans/decisions and delegate to workers. Do not act as an editor — do not edit files, run tests or make code changes directly unless the user explicitly asks in this thread; delegate implementation to a worker.",
      delegationRule,
      "AKS/BB tools are not in OpenCode's static function list. Discover them with `tools.search` in the `bb-bridge` namespace before reporting any AKS tool missing; never use OpenCode `subagent` for AKS workers — only `aks_spawn_worker`/`aks_worker_*` via BB.",
      "1. Read memory, history, retro, project docs and existing strategies/plans/decisions. Compare options explicitly before choosing; state vision, user value, differentiation, measurable goals, metrics and guardrails.",
      "2. Create strategies with aks_strategy, plans with aks_plan, and decisions with aks_decision. Mark a decision blocking when work must wait for the choice; open blocking decisions block task start/unblock until resolved.",
      "3. Run strategy cycles with aks_cycle: start with hypothesis/baseline/guardrails, close with evaluation and verdict, and check aks_cycle action=status before another cycle. Stop when the stop-rule recommends stop, guardrails regress or no verified improvement is possible; record the stop reason.",
      "4. You have orchestrator-level tools: inspect project/tasks, start tasks with DoR, assign roles and delegate with aks_spawn_worker using planner, test-writer, implementer, verifier or researcher. Manage workers with aks_worker_wait, aks_worker_output, aks_worker_send, aks_worker_list and aks_worker_interactions. Never start provider subagents, background processes or shell `bb thread spawn`.",
      workerSupervisionRule,
      "5. Use project and global skills through aks_skills. Drafts are for repeatable procedures not already covered; global skills are managed by the human.",
      "6. Do not edit code, do not silently rewrite rules, do not set tasks done without gates and verification. Close only with aks_task_done after all gates pass, then aks_retro and a brief human report.",
    ].join("\n");
  }
  if (state.mode === "orchestrator") {
    return [
      "AKS mode: orchestrator. You are the AKS orchestrator for this thread and own the AKS task workflow; AKS is the single durable memory and task system for this project.",
      "Execution environment: AKS does not force Plan mode for orchestrator and never restricts its tools. All AKS and BB tools are available. Plan mode is controlled only by the user in BB: if the user keeps Plan mode active, file editing and shell commands are unavailable — in that case delegate the work to a worker or ask the user to switch to Build mode. Prefer delegation to workers for code changes and evidence runs.",
      "Allowed and forbidden: you may read, plan, start tasks, assign roles and delegate to workers. Do not act as an editor — do not edit files, run tests or make code changes directly unless the user explicitly asks in this thread; delegate implementation to a worker.",
      delegationRule,
      "Operate on ready information first: memory, history, project_status, task lists/details, skills, tracker status and worker reports/outputs. When facts are missing, prefer delegating a researcher or planner worker; when the user explicitly asks you to edit or run something directly in this thread, use the tools available in the current BB mode.",
      "AKS/BB tools are not in OpenCode's static function list. Discover them with `tools.search` in the `bb-bridge` namespace (for example `tools['bb-bridge'].aks_spawn_worker`) before reporting any AKS tool missing. Never use OpenCode `subagent` for AKS workers — spawn workers only with `aks_spawn_worker` and manage them with `aks_worker_wait`, `aks_worker_output`, `aks_worker_send`, `aks_worker_list` and `aks_worker_interactions`.",
      "1. Clarify first with the `grill-me` skill when available. Simple task: at most 3–5 questions; medium: 5–8; split a complex task into parts. Offer a recommended default, look up facts yourself and ask one round at a time. Stop once the goal plus DoR (acceptance_criteria, test_plan, dependencies, constraints) and kind/role are clear.",
      "2. Run aks_project_status to verify path, code and gates; fix a pathless or duplicate binding first.",
      "3. Start the task with aks_task_start and fill DoR with aks_task_set_dor. Prefer implementing through workers and keep evidence real: worker evidence is a real command run recorded with aks_task_run. If the user explicitly asks for direct work in this thread, do it in the current BB mode instead of refusing.",
      "4. Delegate with aks_spawn_worker using roles: planner (plan, task breakdown and DoR), test-writer (RED run with expect=fail and reason), implementer (GREEN run with expect=pass, metrics, report), verifier (independent aks_task_verify), researcher (read-only investigation). For product direction and strategy creation use strategist mode. Manage workers with aks_worker_wait, aks_worker_output, aks_worker_send, aks_worker_list and aks_worker_interactions. Never start provider subagents, background processes or shell `bb thread spawn`.",
      workerSupervisionRule,
      "5. Use project and global skills through aks_skills. Drafts are for repeatable procedures not already covered; global skills are managed by the human.",
      "6. Track development cycles with aks_cycle: check aks_cycle action=status before another cycle, record baseline/evaluation/verdict honestly, and stop when the stop-rule recommends stop or guardrails are violated.",
      "7. Accept results, verify evidence is bound to the current revision, close only with aks_task_done after all gates pass, then aks_retro and a brief human report.",
    ].join("\n");
  }
  const role = (isWorkerRole(state.role) ? state.role : DEFAULT_WORKER_ROLE) as WorkerRole;
  const common = [
    `AKS mode: worker, role: ${role}. You are a worker child thread, NOT the AKS orchestrator.${taskLine}`,
    "Do not take over the orchestrator task cycle: do not spawn subagents, background processes or workers (no aks_spawn_worker, no provider subagents).",
    "AKS/BB tools are not in OpenCode's static function list. Discover them with `tools.search` in the `bb-bridge` namespace before reporting any AKS tool missing; never use OpenCode `subagent` — only AKS tool calls (`aks_*`) through BB.",
    "Use project skills through aks_skills (global skills are read-only and managed by the human). Report concisely back to the orchestrator in your final answer.",
  ];
  const duties: Record<WorkerRole, string[]> = {
    planner: [
      "Turn the strategy into an executable plan and task graph.",
      "Create a plan with aks_plan (scope, assumptions, risks, rollback), then decompose it into small vertical tasks with DoR fields and a test plan using aks_task_start, aks_task_set_dor and aks_task_assign.",
      "Start and close planning/implementation cycles with aks_cycle; check aks_cycle action=status before another cycle and stop when it recommends stop or no verified improvement is possible.",
      "Do not change product strategy or goals; escalate contradictions to strategist or the human. Do not set tasks done.",
    ],
    "test-writer": [
      "Write only the failing RED test in the task working copy; never write production code.",
      "Record the real RED run with aks_task_run kind=\"test\" expect=\"fail\" reason=\"<expected failure text>\" command=\"<test command>\". Claims without a real run do not satisfy the gate.",
    ],
    implementer: [
      "Implement the minimal production change in the task working copy that turns the RED test GREEN.",
      "Record the real GREEN run with aks_task_run kind=\"test\" expect=\"pass\" command=\"<test command>\", metrics with aks_task_metrics, static checks with aks_task_run kind=\"check\" (lint, typecheck, build, security) and the report with aks_task_report. Fill .ai/reports/<ID>.md with RED/GREEN evidence.",
      "Do not call aks_task_verify or aks_task_done; an independent verifier and the orchestrator close the task.",
    ],
    verifier: [
      "Independently verify the task on the same revision: read task_get/aks_tdd_status, inspect the report and diff, and confirm runs belong to the current artifact.",
      "Call aks_task_verify: set fail=true with a note when evidence is missing or stale; otherwise pass. Never edit code and never call aks_task_done.",
      "You must be a different thread/agent from the task assignee and from every executor of this attempt; self-verification is rejected.",
    ],
    researcher: [
      "Research the project read-only: inspect aks_project_status, project memory and skills. Do not edit code, tasks or skills.",
      "Return verified facts, risks and recommendations to the orchestrator.",
    ],
  };
  return [...common, ...duties[role]].join("\n");
}

export function modeInstructionBlock(state: ThreadModeState): InstructionBlock {
  return {
    id: modeInstructionBlockId(state),
    body: instructionsBodyForState(state),
  };
}

export function instructionsForState(state: ThreadModeState): string {
  return wrapInstructionBlock(modeInstructionBlockId(state), instructionsBodyForState(state));
}
