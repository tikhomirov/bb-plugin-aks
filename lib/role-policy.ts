import delivery from "../vendor/assistants.json";

export type AksMode = "off" | "strategist" | "orchestrator" | "worker";
export type WorkerRole = string;
export const WORKER_PERMISSION_MODES = ["full", "auto", "accept-edits"] as const;
export type WorkerPermissionMode = (typeof WORKER_PERMISSION_MODES)[number];
export type Assistant = (typeof delivery.roles)[keyof typeof delivery.roles];
export const DEFAULT_WORKER_ROLE = delivery.defaultWorker;
export const DEFAULT_ROLE = delivery.defaultRole;
export const OFF_TOOLS = delivery.offTools;
export const ORCHESTRATOR_TOOLS = delivery.roles.orchestrator.tools;
export const STRATEGIST_TOOLS = delivery.roles.strategist.tools;
export let assistants: Record<string, Assistant> = Object.assign(Object.create(null), delivery.roles);
export let WORKER_ROLES = delegatedRoles();
function delegatedRoles() {
  return Object.keys(assistants).filter(id => id !== "orchestrator" && id !== "strategist");
}
export function useAssistantDelivery(roles: Record<string, Assistant>) {
  assistants = Object.assign(Object.create(null), roles);
  WORKER_ROLES = delegatedRoles();
}

export interface RolePolicy {
  mode: AksMode;
  role: string | null;
  tools: readonly string[];
  readOnlyCode: boolean;
  readOnlyMemory: boolean;
  permissionMode: WorkerPermissionMode;
}

export interface ThreadModeState {
  mode: AksMode;
  role: string | null;
  taskId: string | null;
  meta: Record<string, unknown>;
}

export function allowsStrategyWrite(state: ThreadModeState | null): boolean {
  return state?.mode === "strategist" && state.taskId === null;
}

export function isWorkerRole(value: unknown): value is WorkerRole {
  return typeof value === "string" && (WORKER_ROLES as readonly string[]).includes(value);
}

export function normalizeModeRole(
  mode: AksMode,
  role?: string | null,
): { mode: AksMode; role: WorkerRole | null } {
  if (mode === "worker") {
    return { mode, role: role || DEFAULT_WORKER_ROLE };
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
    role ??= DEFAULT_WORKER_ROLE;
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
  const id = state.mode === "worker" ? state.role ?? DEFAULT_WORKER_ROLE : state.mode;
  const definition = assistants[id];
  return { mode: state.mode, role: state.role, tools: state.mode === "off" ? OFF_TOOLS : definition?.tools ?? [],
    readOnlyCode: state.mode !== "off" && (definition?.readOnlyCode ?? true),
    readOnlyMemory: state.mode !== "off" && (definition?.readOnlyMemory ?? true), permissionMode: "full" };
}

export function requiresPlanMode(state: Pick<ThreadModeState, "mode" | "role">): boolean {
  return state.mode !== "strategist" && policyForState(state).readOnlyCode;
}

export function toolsForState(state: Pick<ThreadModeState, "mode" | "role">): string[] {
  return [...policyForState(state).tools];
}

export function modeInstructionBlockId(state: ThreadModeState): string {
  if (state.mode === "off") return "mode:off:v1";
  if (state.mode === "strategist") return "mode:strategist:v5";
  if (state.mode === "orchestrator") return "mode:orchestrator:v3";
  const role = state.role ?? DEFAULT_WORKER_ROLE;
  return `mode:worker:${role}:v2`;
}
