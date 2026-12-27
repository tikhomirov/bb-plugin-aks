// Single source of truth for AKS thread modes, roles, tool sets and access
// policies. Both `bb.agents.configure` and host-side checks derive from this
// table, so a thread never receives conflicting permissions. Prompt texts live
// in standalone Markdown files under prompts/ and are assembled in lib/prompts.ts.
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

export function modeInstructionBlockId(state: ThreadModeState): string {
  if (state.mode === "off") return "mode:off:v1";
  if (state.mode === "strategist") return "mode:strategist:v3";
  if (state.mode === "orchestrator") return "mode:orchestrator:v3";
  const role = (isWorkerRole(state.role) ? state.role : DEFAULT_WORKER_ROLE) as WorkerRole;
  return `mode:worker:${role}:v2`;
}
