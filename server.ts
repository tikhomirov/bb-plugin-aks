// bb-plugin-aks — AKS as BB's single durable memory system.
import { execFile } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  defineRpcContract,
  type BbPluginApi,
  type PluginAgentConfigurationContext,
  type PluginAgentToolContext,
  type PluginAgentToolRegistrationBase,
  type PluginAgentToolResult,
  type PluginCliContext,
  type PluginCliResult,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./contract";
import { activate, findConflicts } from "./lib/activation";
import {
  DEFAULT_WORKER_ROLE,
  DEFAULT_ROLE,
  WORKER_PERMISSION_MODES,
  WORKER_ROLES,
  isWorkerRole, assistants, useAssistantDelivery, type Assistant,
  allowsStrategyWrite,
  normalizeModeRole,
  parseThreadMetadata,
  policyForState,
  resolveCanonicalTaskId,
  requiresPlanMode,
  toolsForState,
  type AksMode,
  type ThreadModeState,
  type WorkerRole,
} from "./lib/role-policy";
import {
  coreInstructionBlock,
  modeInstructionBlock,
  renderProjectContext,
  renderSkillAiPrompt,
  renderToolInstructions,
  renderWorkerSpawnPrompt,
  type ToolInstructionKey,
} from "./lib/prompts";
import { renderMissingInstructionBlocks } from "./lib/instruction-blocks";
import { parseStrategyProposal, STRATEGY_PROPOSAL_SCHEMA } from "./lib/strategy-proposal";
import { parseSkillsShSearchOutput, skillsShSearchUrl, type SkillsShSearchItem } from "./lib/skills-sh";

export { WORKER_ROLES, parseThreadMetadata, resolveCanonicalTaskId };
export type { AksMode, WorkerRole };


const MEMORY_SCOPES = ["project", "global", "domain", "task", "agent"] as const;
const MEMORY_TYPES = [
  "preference",
  "decision",
  "fact",
  "feedback",
  "lesson",
  "negative",
  "rule",
  "reference",
  "state",
] as const;
const MAX_TOOL_TEXT = 24_000;
const PLUGIN_SKILL_NAME = "aks-memory";
let TOOL_INSTRUCTIONS: Record<ToolInstructionKey, string> | null = null;
function toolInstructions(): Record<ToolInstructionKey, string> {
  TOOL_INSTRUCTIONS ??= renderToolInstructions();
  return TOOL_INSTRUCTIONS;
}

export const activationStatusSchema = z.object({
  state: z.enum(["pending", "ready", "error"]),
  ready: z.boolean(),
  hostId: z.string(),
  coreApiVersion: z.number().int().nullable(),
  conflictsDisabled: z.array(z.string()),
  pendingConflicts: z.array(z.string()),
  error: z.string().nullable(),
  skillsSyncError: z.string().nullable().optional(),
  skillsSyncedAt: z.string().nullable().optional(),
});

const projectHealthSchema = z.object({
  hasPath: z.boolean(),
  hasCode: z.boolean(),
  hasQualityFile: z.boolean(),
  qualityFile: z.string().nullable().optional(),
  adopted: z.boolean().optional(),
  gates: z.object({
    tdd: z.boolean().optional(),
    dor: z.boolean().optional(),
    dod: z.boolean().optional(),
    qualityGates: z.array(z.string()).optional(),
  }).optional(),
  duplicate: z.boolean().optional(),
  duplicates: z.array(z.object({
    id: z.string(),
    name: z.string().optional(),
    code: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
  })).optional(),
  warnings: z.array(z.string()).optional(),
}).passthrough();

const dashboardProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string().nullable(),
  path: z.string().nullable(),
  remote: z.string().nullable(),
  domains: z.array(z.string()),
  memoryCount: z.number(),
  memoryActive: z.number(),
  memoryProposed: z.number(),
  taskCount: z.number(),
  taskByStatus: z.record(z.string(), z.number()),
  lastMemoryAt: z.number().nullable(),
  lastTaskAt: z.number().nullable(),
  updatedAt: z.number().nullable(),
  bbProjectId: z.string().nullable(),
  bbProjectName: z.string().nullable(),
  bound: z.boolean(),
  gitRemoteUrl: z.string().nullable(),
  repoUrl: z.string().nullable(),
  repoLabel: z.string().nullable(),
  health: projectHealthSchema.optional().nullable(),
});

export const settingsSchema = z.object({
  uiLanguage: z.string(),
  autoDisableConflicts: z.boolean(),
  extraConflictingPlugins: z.string(),
  memoryHostId: z.string(),
  aksHome: z.string(),
  autoHealProjects: z.boolean(),
  skillsRouterEnabled: z.boolean(),
});

const graphNodeSchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  subtitle: z.string().optional(),
  project_id: z.string().nullable().optional(),
  scope: z.string().optional(),
  channel: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
  confidence: z.number().optional(),
  evidence_count: z.number().optional(),
  pinned: z.boolean().optional(),
  created_at: z.number().nullable().optional(),
  updated_at: z.number().nullable().optional(),
  size: z.number().optional(),
  flags: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
}).passthrough();

const graphEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  relation: z.string(),
  weight: z.number().optional(),
  status: z.string().optional(),
}).passthrough();

export const graphSchema = z.object({
  nodes: z.array(graphNodeSchema),
  edges: z.array(graphEdgeSchema),
  stats: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()),
}).passthrough();
export type GraphData = z.infer<typeof graphSchema>;

export const semanticStatusSchema = z.object({
  enabled: z.boolean(),
  provider: z.string(),
  cmd: z.string(),
  model: z.string(),
  dimensions: z.number(),
  minScore: z.number(),
  embeddings: z.number().optional(),
}).passthrough();
export type SemanticStatus = z.infer<typeof semanticStatusSchema>;

const semanticReindexSchema = z.object({
  model: z.string(),
  indexed: z.number(),
  skipped: z.number(),
  errors: z.array(z.object({ memory_id: z.number(), error: z.string() })),
  total: z.number(),
}).passthrough();

const threadSystemContextSchema = z.object({
  available: z.boolean(),
  systemInstructionsTokens: z.number().int().nonnegative().nullable(),
  threadId: z.string().nullable(),
});

const trackerOutboxCountsSchema = z.object({
  pending: z.number(),
  running: z.number(),
  done: z.number(),
  failed: z.number(),
  dead: z.number(),
}).passthrough();

const trackerAccountSchema = z.object({
  id: z.string(),
  provider: z.string(),
  name: z.string(),
  base_url: z.string(),
  auth_kind: z.string(),
  secret_ref: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  deployment: z.string().optional(),
  status: z.string(),
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
}).passthrough();

const trackerNumberingSchema = z.object({
  project: z.string().nullable().optional(),
  next_number: z.number(),
  last_issued: z.number().nullable().optional(),
  max_task_number: z.number(),
}).passthrough();
export type TrackerNumbering = z.infer<typeof trackerNumberingSchema>;

const trackerBindingSchema = z.object({
  id: z.number(),
  tracker_id: z.string(),
  account: z.string().optional(),
  provider: z.string().nullable().optional(),
  external_project_id: z.string(),
  external_project_key: z.string().nullable().optional(),
  external_key: z.string().nullable().optional(),
  project_id: z.string(),
  project: z.string().nullable().optional(),
  aks_code: z.string().nullable().optional(),
  direction: z.string(),
  import: z.string().optional(),
  cursor: z.string().nullable().optional(),
  last_sync_at: z.number().nullable().optional(),
  last_error: z.string().nullable().optional(),
  revision: z.number().optional(),
  outbox: trackerOutboxCountsSchema.optional(),
  counts: z.object({
    pending: z.number(),
    running: z.number(),
    done: z.number(),
    failed: z.number(),
    dead: z.number(),
    conflicts: z.number(),
    links: z.number(),
  }).passthrough().optional(),
  conflicts: z.number().optional(),
  numbering: trackerNumberingSchema.nullable().optional(),
}).passthrough();

const trackerLinkSchema = z.object({
  id: z.number().optional(),
  task_id: z.string(),
  tracker_project_id: z.number().optional(),
  tracker_id: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  external_id: z.string().optional(),
  external_key: z.string(),
  external_url: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  sync_state: z.string(),
  last_synced_at: z.number().nullable().optional(),
  last_error: z.string().nullable().optional(),
  task_description: z.string().nullable().optional(),
  task_status: z.string().nullable().optional(),
}).passthrough();

const trackerTaskSchema = z.object({
  id: z.string(),
  description: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  links: z.array(trackerLinkSchema),
}).passthrough();

const trackerConflictSchema = z.object({
  id: z.number(),
  task_id: z.string().nullable().optional(),
  link_id: z.number().optional(),
  tracker_project_id: z.number().nullable().optional(),
  field: z.string(),
  type: z.string().optional(),
  base_value: z.string().nullable().optional(),
  local_value: z.string().nullable().optional(),
  remote_value: z.string().nullable().optional(),
  status: z.string(),
  resolution: z.string().nullable().optional(),
  resolved_by: z.string().nullable().optional(),
  resolved_at: z.number().nullable().optional(),
  note: z.string().nullable().optional(),
  created_at: z.number().optional(),
  external_key: z.string().nullable().optional(),
  external_url: z.string().nullable().optional(),
}).passthrough();

export const trackerStatusSchema = z.object({
  scope: z.string(),
  project: z.object({
    id: z.string(),
    code: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
  }).passthrough().nullable().optional(),
  task: z.object({
    id: z.string(),
    project_id: z.string().optional(),
    description: z.string().optional(),
    status: z.string().optional(),
  }).passthrough().nullable().optional(),
  accounts: z.array(trackerAccountSchema),
  bindings: z.array(trackerBindingSchema),
  counts: z.object({
    links: z.number(),
    outbox: trackerOutboxCountsSchema,
    conflicts: z.number().optional(),
  }).passthrough(),
  links: z.array(trackerLinkSchema),
  tasks: z.array(trackerTaskSchema).optional(),
  outbox: z.array(z.unknown()).optional(),
  jobs: z.array(z.object({
    id: z.number(),
    status: z.string(),
    error: z.string().nullable().optional(),
    started_at: z.number().nullable().optional(),
    finished_at: z.number().nullable().optional(),
    stats: z.unknown().optional(),
  }).passthrough()).optional(),
}).passthrough();
export type TrackerStatusData = z.infer<typeof trackerStatusSchema>;

const trackerConflictsSchema = z.object({
  scope: z.string().optional(),
  project: z.unknown().nullable().optional(),
  all: z.boolean().optional(),
  counts: z.object({
    total: z.number(),
    open: z.number(),
    resolved: z.number().optional(),
  }).passthrough().optional(),
  conflicts: z.array(trackerConflictSchema),
}).passthrough();
export type TrackerConflictsData = z.infer<typeof trackerConflictsSchema>;

const trackerActionResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  result: z.unknown().optional(),
}).passthrough();

const strategyRecordSchema = z.object({
  id: z.number(),
  project_id: z.string().optional(),
  title: z.string(),
  vision: z.string().nullable().optional(),
  value_proposition: z.string().nullable().optional(),
  differentiation: z.string().nullable().optional(),
  goals: z.array(z.string()).optional(),
  metrics: z.array(z.string()).optional(),
  guardrails: z.array(z.string()).optional(),
  horizon: z.string().nullable().optional(),
  status: z.string().optional(),
  owner: z.string().nullable().optional(),
  created_at: z.number().nullable().optional(),
  updated_at: z.number().nullable().optional(),
}).passthrough();

const planRecordSchema = z.object({
  id: z.number(),
  strategy_id: z.number().nullable().optional(),
  project_id: z.string().optional(),
  title: z.string(),
  goal: z.string().optional(),
  scope: z.string().nullable().optional(),
  assumptions: z.string().nullable().optional(),
  risks: z.string().nullable().optional(),
  rollback_plan: z.string().nullable().optional(),
  status: z.string().optional(),
  created_at: z.number().nullable().optional(),
  updated_at: z.number().nullable().optional(),
}).passthrough();

const cycleRecordSchema = z.object({
  id: z.number(),
  kind: z.string(),
  project_id: z.string().optional(),
  parent_cycle_id: z.number().nullable().optional(),
  strategy_id: z.number().nullable().optional(),
  plan_id: z.number().nullable().optional(),
  task_id: z.string().nullable().optional(),
  iteration: z.number().optional(),
  hypothesis: z.string().optional(),
  baseline: z.record(z.string(), z.unknown()).nullable().optional(),
  evaluation: z.record(z.string(), z.unknown()).nullable().optional(),
  metrics_delta: z.record(z.string(), z.unknown()).optional(),
  guardrails: z.array(z.unknown()).optional(),
  improvement: z.number().optional(),
  guardrail_violation: z.number().optional(),
  verdict: z.string().nullable().optional(),
  stop_reason: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  status: z.string(),
  created_at: z.number().nullable().optional(),
  closed_at: z.number().nullable().optional(),
}).passthrough();

const cycleStatusRecordSchema = z.object({
  cycles: z.array(cycleRecordSchema),
  recommended: z.string(),
  reason: z.string(),
  no_improvement_streak: z.number(),
  patience: z.number(),
  min_delta: z.number(),
  last_cycle_id: z.number().nullable().optional(),
}).passthrough();

const decisionOptionSchema = z.object({
  idx: z.number(),
  label: z.string(),
  description: z.string().nullable().optional(),
  tradeoffs: z.string().nullable().optional(),
  chosen: z.number().optional(),
}).passthrough();

const decisionRecordSchema = z.object({
  memory_id: z.number(),
  project_id: z.string().nullable().optional(),
  status: z.string(),
  blocking: z.number().optional(),
  context: z.string().nullable().optional(),
  chosen_option: z.number().nullable().optional(),
  rationale: z.string().nullable().optional(),
  resolved_by: z.string().nullable().optional(),
  resolved_at: z.number().nullable().optional(),
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
  revision: z.number().optional(),
  key: z.string().optional(),
  title: z.string(),
  body: z.string().optional(),
  memory_status: z.string().optional(),
  memory_revision: z.number().optional(),
  options: z.array(decisionOptionSchema),
}).passthrough();

export const planningStateSchema = z.object({
  projectId: z.string(),
  strategies: z.array(strategyRecordSchema),
  plans: z.array(planRecordSchema),
  cycles: z.array(cycleRecordSchema),
  cycleStatus: cycleStatusRecordSchema.nullable(),
  decisions: z.array(decisionRecordSchema),
});
export type PlanningState = z.infer<typeof planningStateSchema>;

const workerExecutionSchema = z.object({
  providerId: z.string().optional(),
  model: z.string().optional(),
  reasoningLevel: z.string().optional(),
  serviceTier: z.string().optional(),
}).strict();

const dashboardSchema = z.object({
  generatedAt: z.string(),
  activation: activationStatusSchema,
  settings: settingsSchema,
  assistantIds: z.array(z.string()).optional(),
  modeDefaults: z.record(z.string(), workerExecutionSchema).optional(),
  loadError: z.string().nullable(),
  storage: z.object({
    memoryDb: z.string(),
    historyDb: z.string(),
    memoryDbBytes: z.number(),
    historyDbBytes: z.number(),
    totalBytes: z.number(),
  }),
  config: z.object({
    language: z.string(),
    semantic: z.boolean(),
    retentionDays: z.number(),
    recallLimit: z.number(),
    recallMaxTokens: z.number(),
    historyLimit: z.number(),
    historyMaxTokens: z.number(),
    projectsRoot: z.string(),
    mcp: z.boolean(),
    agents: z.array(z.string()),
  }),
  counts: z.object({
    projects: z.number(),
    projectsActive: z.number(),
    projectsCoded: z.number(),
    memories: z.number(),
    memoriesActive: z.number(),
    memoriesProposed: z.number(),
    memoriesDisputed: z.number(),
    memoriesArchived: z.number(),
    tasks: z.number(),
    tasksByStatus: z.record(z.string(), z.number()),
    skills: z.number(),
    skillsActive: z.number(),
    skillsDraft: z.number(),
  }),
  history: z.object({
    sessions: z.number(),
    turns: z.number(),
    lastTurnAt: z.number().nullable(),
  }),
  memoryTypes: z.array(z.object({ type: z.string(), count: z.number() })),
  memoryScopes: z.array(z.object({ scope: z.string(), count: z.number() })),
  projects: z.array(dashboardProjectSchema),
  tasks: z.array(z.object({
    id: z.string(),
    projectId: z.string(),
    projectName: z.string(),
    projectCode: z.string().nullable(),
    description: z.string(),
    status: z.string(),
    score: z.number().nullable(),
    qualityLevel: z.number().nullable(),
    reportPath: z.string().nullable(),
    createdAt: z.number().nullable(),
    updatedAt: z.number().nullable(),
    closedAt: z.number().nullable(),
  })),
  memories: z.array(z.object({
    id: z.number(),
    projectId: z.string().nullable(),
    projectName: z.string().nullable(),
    scope: z.string(),
    type: z.string(),
    key: z.string(),
    title: z.string(),
    body: z.string().optional(),
    status: z.string(),
    confidence: z.number(),
    revision: z.number(),
    source: z.string().nullable(),
    updatedAt: z.number(),
  })),
  skills: z.array(z.object({
    name: z.string(),
    status: z.string(),
    scope: z.string(),
    origin: z.string(),
    description: z.string(),
    category: z.string().optional(),
    usageCount: z.number(),
    successCount: z.number(),
    failureCount: z.number(),
    lastUsedAt: z.number().nullable(),
    updatedAt: z.number(),
    projectId: z.string().nullable().optional(),
    projectName: z.string().nullable().optional(),
    bbProjectId: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
  })),
  skillsRouterStats: z.object({
    totalSkills: z.number(),
    managedSkills: z.number(),
    baselineTokens: z.number(),
    managedTokens: z.number(),
    routerOverheadTokens: z.number(),
    savingsTokens: z.number(),
    savingsPercent: z.number(),
    categories: z.number(),
  }),
  prompts: z.object({
    available: z.boolean(),
    error: z.string().nullable(),
    total: z.number(),
    unique: z.number(),
    withAttachments: z.number(),
    items: z.array(z.object({
      text: z.string(),
      preview: z.string(),
      count: z.number(),
      chars: z.number(),
      approxTokens: z.number(),
      lastUsedAt: z.number(),
      projectIds: z.array(z.string()),
      projectNames: z.array(z.string()),
    })),
  }),
  context: z.object({
    skillName: z.string(),
    skillChars: z.number(),
    skillTokens: z.number(),
    skillSummaryChars: z.number(),
    skillSummaryTokens: z.number(),
    toolCount: z.number(),
    toolNames: z.array(z.string()).optional(),
    toolInstructionsChars: z.number(),
    toolInstructionsTokens: z.number(),
    alwaysOnTokens: z.number(),
    recallMaxTokens: z.number(),
    historyMaxTokens: z.number(),
    modes: z.record(z.string(), z.object({
      tools: z.array(z.string()),
      toolCount: z.number(),
      instructionsChars: z.number(),
      instructionsTokens: z.number(),
    })).optional(),
  }),
});

export type ActivationStatus = z.infer<typeof activationStatusSchema>;
export type DashboardData = z.infer<typeof dashboardSchema>;
export type PluginSettingsValues = z.infer<typeof settingsSchema>;
type HostProject = Omit<
  DashboardData["projects"][number],
  "bbProjectId" | "bbProjectName" | "bound" | "gitRemoteUrl" | "repoUrl" | "repoLabel"
> & {
  bindings: Array<{ serverId: string; externalProjectId: string }>;
};
type HostDashboard = Omit<
  DashboardData,
  "generatedAt" | "activation" | "settings" | "loadError" | "projects" | "prompts" | "context" | "skillsRouterStats"
> & {
  projects: HostProject[];
};

type ModelProfileKey = AksMode | `worker:${WorkerRole}`;
const modeDefaultKeys = (stored: Record<string, unknown>): ModelProfileKey[] => [
  "off", "strategist", "orchestrator", "worker", ...Object.keys(stored).filter((key): key is `worker:${string}` => /^worker:[a-z][a-z0-9-]{0,39}$/.test(key)),
];
const MODE_DEFAULTS_STORAGE_KEY = "mode-execution-defaults";

export const projectStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  aksProjectId: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  /** Host that owns the BB project source path, for opening live files. */
  hostId: z.string().nullable().optional(),
  assistantRoles: z.array(z.object({id: z.string(), caste: z.string(), boundaries: z.string(), readOnlyCode: z.boolean()})).optional(),
  /** Configured provider/model defaults per thread mode (empty uses BB defaults). */
  modeDefaults: z.record(z.string(), workerExecutionSchema).optional(),
  /** BB project bound to this AKS project, when known. */
  bbProjectId: z.string().optional(),
  duplicates: z.array(z.object({
    id: z.string(),
    name: z.string(),
    code: z.string().nullable().optional(),
  })).optional(),
  quality: z.object({
    hasQualityFile: z.boolean().optional(),
    qualityFile: z.string().nullable().optional(),
    adopted: z.boolean().optional(),
    gates: z.record(z.string(), z.unknown()).optional(),
    warnings: z.array(z.string()).optional(),
  }).nullable().optional(),
});

export type ProjectState = z.infer<typeof projectStateSchema>;

export const threadStateSchema = z.object({
  threadId: z.string(),
  mode: z.enum(["off", "strategist", "orchestrator", "worker"]),
  role: z.string().nullable(),
  taskId: z.string().nullable(),
  readOnlyCode: z.boolean().optional(),
  readOnlyMemory: z.boolean().optional(),
  readOnlyMode: z.string().nullable().optional(),
  project: projectStateSchema.nullable(),
  activeTasks: z.array(z.object({
    id: z.string(),
    description: z.string(),
    status: z.string(),
    role: z.string().nullable().optional(),
    assignee: z.string().nullable().optional(),
  }).passthrough()),
  workerThreads: z.array(z.object({
    threadId: z.string(),
    title: z.string().nullable(),
    status: z.string().nullable(),
    role: z.string().nullable(),
    taskId: z.string().nullable(),
    mode: z.string().nullable().optional(),
    hasPendingInteraction: z.boolean().optional(),
  })),
  executionDefaults: workerExecutionSchema.nullable(),
  currentExecution: workerExecutionSchema.nullable(),
});

export type ThreadState = z.infer<typeof threadStateSchema>;

const aksModeSchema = z.enum(["off", "strategist", "orchestrator", "worker"]);
const workerRoleSchema = z.string().min(1).max(40).refine(isWorkerRole, "Unknown assistant role");

export const pendingThreadModeSchema = z.object({
  projectId: z.string(),
  mode: aksModeSchema,
  role: z.string().nullable(),
  updatedAt: z.number().nullable(),
});

export type PendingThreadModeState = z.infer<typeof pendingThreadModeSchema>;

const moduleRequest = z.object({
  args: z.array(z.string().min(1)).max(2),
  project: z.string().trim().min(1).optional(),
  preview: z.boolean(),
}).strict();
const moduleResponse = z.object({
  profile: z.string(), tools: z.array(z.string()),
  modules: z.record(z.string(), z.object({
    name: z.string(), description: z.string(), dependencies: z.array(z.string()),
    active: z.boolean(), enabled: z.boolean(), source: z.string(), blockedBy: z.array(z.string()),
  })),
});
export type ModuleStatus = z.infer<typeof moduleResponse>;

export const rpcContract = defineRpcContract({
  activation_status: {
    input: z.null(),
    output: activationStatusSchema,
  },
  activation_refresh: {
    input: z.null(),
    output: activationStatusSchema,
  },
  dashboard: {
    input: z.null(),
    output: dashboardSchema,
  },
  thread_system_context: {
    input: z.object({
      threadId: z.string().trim().min(1).max(512).optional(),
      projectId: z.string().trim().min(1).max(512).optional(),
    }).strict(),
    output: threadSystemContextSchema,
  },
  settings_update: {
    input: settingsSchema.partial().strict(),
    output: z.object({
      settings: settingsSchema,
      activation: activationStatusSchema,
    }),
  },
  aks_mode_defaults_update: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512).optional(),
      defaults: z.record(z.string(), workerExecutionSchema),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      defaults: z.record(z.string(), workerExecutionSchema),
    }),
  },
  modules: { input: moduleRequest, output: moduleResponse },
  aks_mode_defaults_project: {
    input: z.object({ projectId: z.string().trim().min(1).max(512) }).strict(),
    output: z.object({
      overrides: z.record(z.string(), workerExecutionSchema),
      defaults: z.record(z.string(), workerExecutionSchema),
    }),
  },
  skills_router_update: {
    input: z.object({ enabled: z.boolean() }).strict(),
    output: z.object({
      ok: z.boolean(),
      enabled: z.boolean(),
      message: z.string(),
      report: z.unknown().optional(),
      settings: settingsSchema.optional(),
    }),
  },
  graph: {
    input: z.object({
      projectIds: z.array(z.string()).optional(),
      scopes: z.string().optional(),
      types: z.string().optional(),
      statuses: z.string().optional(),
      channels: z.string().optional(),
      agentId: z.string().optional(),
      days: z.number().optional(),
      pinnedOnly: z.boolean().optional(),
      conflictsOnly: z.boolean().optional(),
      search: z.string().optional(),
      limit: z.number().optional(),
    }).strict(),
    output: graphSchema,
  },
  semantic_status: {
    input: z.null(),
    output: semanticStatusSchema,
  },
  semantic_update: {
    input: z.object({
      enabled: z.boolean().optional(),
      provider: z.string().optional(),
      cmd: z.string().optional(),
      model: z.string().optional(),
      dimensions: z.number().optional(),
      minScore: z.number().optional(),
    }).strict(),
    output: semanticStatusSchema,
  },
  semantic_reindex: {
    input: z.object({ force: z.boolean().optional(), limit: z.number().optional() }).strict(),
    output: semanticReindexSchema,
  },
  planning_state: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
    }).strict(),
    output: planningStateSchema,
  },
  planning_action: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      action: z.enum([
        "strategy_create", "plan_create", "cycle_budget_set", "cycle_start", "cycle_close",
        "decision_create", "decision_resolve", "decision_reopen",
      ]),
      input: z.record(z.string(), z.unknown()),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  memory_update: {
    input: z.object({
      id: z.number().int().positive(),
      text: z.string().trim().min(1).max(20000),
      expectedRevision: z.number().int().positive(),
      projectId: z.string().trim().min(1).max(512),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      memory: z.object({
        id: z.number(),
        title: z.string(),
        body: z.string(),
        status: z.string(),
        revision: z.number(),
      }).optional(),
    }),
  },
  memory_delete: {
    input: z.object({
      id: z.number().int().positive(),
      expectedRevision: z.number().int().positive(),
      projectId: z.string().trim().min(1).max(512),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  skills_sync: {
    input: z.object({ dryRun: z.boolean().optional(), offline: z.boolean().optional(), update: z.boolean().optional() }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      installed: z.array(z.unknown()).optional(),
      updated: z.array(z.unknown()).optional(),
      kept: z.array(z.unknown()).optional(),
      errors: z.array(z.string()).optional(),
    }),
  },
  projects_binding: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512).optional(),
      action: z.enum(["list", "bind", "rebind", "dedupe", "reconcile"]).optional(),
      aksProjectId: z.string().trim().max(512).optional(),
      dryRun: z.boolean().optional(),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      action: z.string(),
      message: z.string(),
      projects: z.array(dashboardProjectSchema),
      bbProjects: z.array(z.object({
        id: z.string(),
        name: z.string(),
        path: z.string().nullable(),
        remote: z.string().nullable(),
        domains: z.array(z.string()),
      })),
      duplicates: z.array(z.object({
        key: z.string().optional(),
        projectIds: z.array(z.string()),
        names: z.array(z.string()),
      })).optional(),
      result: z.unknown().optional(),
    }),
  },
  skills_transition: {
    input: z.object({
      name: z.string().trim().min(1).max(80),
      action: z.enum(["promote", "archive"]),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  skills_draft: {
    input: z.object({
      name: z.string().trim().min(2).max(60),
      description: z.string().trim().min(1).max(180),
      body: z.string().trim().min(40).max(8000),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  skills_ai_update: {
    input: z.object({
      target: z.enum(["skill", "description", "body"]),
      name: z.string().trim().max(200).optional(),
      description: z.string().trim().max(2000).optional(),
      body: z.string().trim().max(20000).optional(),
      skillScope: z.enum(["global", "project"]).optional(),
      projectId: z.string().trim().min(1).max(512).optional(),
      threadId: z.string().trim().min(1).max(512).optional(),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      target: z.enum(["skill", "description", "body"]),
      description: z.string().optional(),
      body: z.string().optional(),
      providerId: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
    }),
  },
  skills_get: {
    input: z.object({
      name: z.string().trim().min(1).max(200),
      includeDraft: z.boolean().optional(),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      skill: z.unknown().optional(),
      content: z.string().optional(),
      message: z.string().optional(),
    }),
  },
  project_skills_get: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      name: z.string().trim().min(1).max(200),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      skill: z.unknown().optional(),
      content: z.string().optional(),
      message: z.string().optional(),
    }),
  },
  project_skills_draft: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      name: z.string().trim().min(2).max(60),
      description: z.string().trim().min(1).max(180),
      body: z.string().trim().min(40).max(8000),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  skills_search_online: {
    input: z.object({
      query: z.string().trim().min(1).max(500),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      query: z.string().optional(),
      searchUrl: z.string().optional(),
      items: z.array(z.object({
        package: z.string(),
        name: z.string(),
        repository: z.string(),
        installs: z.string(),
        url: z.string(),
        installCommand: z.string(),
      })).optional(),
      result: z.unknown().optional(),
    }),
  },
  aks_thread_state: {
    input: z.object({
      threadId: z.string().trim().min(1).max(512),
    }).strict(),
    output: threadStateSchema,
  },
  project_state: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
    }).strict(),
    output: projectStateSchema,
  },
  aks_thread_mode: {
    input: z.object({
      threadId: z.string().trim().min(1).max(512),
      mode: aksModeSchema,
      role: workerRoleSchema.optional(),
    }).strict(),
    output: z.object({ ok: z.boolean(), state: threadStateSchema }),
  },
  aks_thread_pending_state: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      intentId: z.string().trim().min(1).max(512).optional(),
    }).strict(),
    output: pendingThreadModeSchema,
  },
  aks_thread_pending_mode: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      mode: aksModeSchema,
      role: workerRoleSchema.optional(),
      intentId: z.string().trim().min(1).max(512).optional(),
    }).strict(),
    output: z.object({ ok: z.boolean(), state: pendingThreadModeSchema }),
  },
  aks_worker_execution: {
    input: z.object({
      threadId: z.string().trim().min(1).max(512),
      providerId: z.string().trim().min(1).max(200).nullable().optional(),
      model: z.string().trim().min(1).max(300).nullable().optional(),
      reasoningLevel: z.string().trim().min(1).max(80).nullable().optional(),
      serviceTier: z.string().trim().min(1).max(80).nullable().optional(),
    }).strict(),
    output: z.object({
      executionDefaults: workerExecutionSchema.nullable(),
      currentExecution: workerExecutionSchema.nullable(),
    }),
  },
  project_skills_sync: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512).optional(),
      threadId: z.string().trim().min(1).max(512).optional(),
      dryRun: z.boolean().optional(),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      result: z.unknown().optional(),
    }),
  },
  project_adopt: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512).optional(),
      threadId: z.string().trim().min(1).max(512).optional(),
    }).strict(),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      result: z.unknown().optional(),
    }),
  },
  project_skills_transition: {
    input: z.object({
      projectId: z.string().trim().min(1).max(512),
      name: z.string().trim().min(1).max(80),
      action: z.enum(["promote", "archive"]),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  tracker_status: {
    input: z.object({
      project: z.string().trim().min(1).max(512).optional(),
      task: z.string().trim().min(1).max(512).optional(),
      all: z.boolean().optional(),
    }).strict(),
    output: trackerStatusSchema,
  },
  tracker_conflicts: {
    input: z.object({
      project: z.string().trim().min(1).max(512).optional(),
      all: z.boolean().optional(),
    }).strict(),
    output: trackerConflictsSchema,
  },
  tracker_sync: {
    input: z.object({
      project: z.string().trim().min(1).max(512).optional(),
      direction: z.enum(["push", "pull", "both"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      jql: z.string().max(4000).optional(),
      dryRun: z.boolean().optional(),
    }).strict(),
    output: trackerActionResultSchema,
  },
  tracker_cloud_read: {
    input: z.object({
      accountId: z.string().trim().min(1).max(128),
      reference: z.string().trim().min(1).max(64),
    }).strict(),
    output: trackerActionResultSchema,
  },
  tracker_test: {
    input: z.object({
      accountId: z.string().trim().min(1).max(128),
    }).strict(),
    output: trackerActionResultSchema,
  },
  tracker_resolve: {
    input: z.object({
      conflictId: z.number().int().min(1),
      choice: z.enum(["local", "remote", "merge"]),
      note: z.string().trim().max(2000).optional(),
      confirm: z.boolean(),
    }).strict(),
    output: trackerActionResultSchema,
  },
  tracker_bind: {
    input: z.object({
      trackerId: z.string().trim().min(1).max(128),
      project: z.string().trim().min(1).max(512),
      externalProjectKey: z.string().trim().min(1).max(512),
      externalProjectId: z.string().trim().min(1).max(512).optional(),
      direction: z.enum(["push", "pull", "both", "off"]).optional(),
      importPolicy: z.enum(["off", "backlog", "active"]).optional(),
      confirm: z.boolean(),
    }).strict(),
    output: trackerActionResultSchema,
  },
  tracker_account_add: {
    input: z.object({
      id: z.string().trim().min(2).max(64),
      name: z.string().trim().min(1).max(200).optional(),
      provider: z.enum(["jira", "confluence"]),
      baseUrl: z.string().trim().min(1).max(2048),
      authKind: z.enum(["pat", "bearer", "basic", "oauth"]).optional(),
      secretRef: z.string().trim().max(128).optional(),
      token: z.string().min(1).max(8192).optional(),
      email: z.string().trim().max(320).optional(),
      confirm: z.boolean(),
    }).strict(),
    output: trackerActionResultSchema,
  },
  numbering_get: {
    input: z.object({
      project: z.string().trim().min(1).max(512),
    }).strict(),
    output: trackerNumberingSchema,
  },
  numbering_set: {
    input: z.object({
      project: z.string().trim().min(1).max(512),
      start: z.number().int().min(1),
      confirm: z.boolean(),
    }).strict(),
    output: trackerActionResultSchema,
  },
});

interface ActivationState {
  state: "pending" | "ready" | "error";
  hostId: string;
  coreApiVersion: number | null;
  conflictsDisabled: string[];
  pendingConflicts: string[];
  error: string | null;
  skillsSyncError?: string | null;
  skillsSyncedAt?: string | null;
  updatedAt: string;
}

const EMPTY_ACTIVATION: ActivationState = {
  state: "pending",
  hostId: "",
  coreApiVersion: null,
  conflictsDisabled: [],
  pendingConflicts: [],
  error: null,
  skillsSyncError: null,
  skillsSyncedAt: null,
  updatedAt: "",
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbsoluteHostPath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\");
}

function parseExtraConflicts(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/u).map((part) => part.trim()).filter(Boolean))]
    .filter((id) => /^[a-z0-9][a-z0-9-]{0,63}$/u.test(id));
}

function omitUndefined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function bounded(text: string): string {
  if (text.length <= MAX_TOOL_TEXT) return text;
  return `${text.slice(0, MAX_TOOL_TEXT)}\n… truncated (${text.length - MAX_TOOL_TEXT} characters omitted)`;
}

function formatMemory(memory: Record<string, unknown>): string {
  const lines = [
    `m_${String(memory.id)} ${String(memory.scope)}/${String(memory.type)} ${String(memory.status)} rev ${String(memory.revision)} key=${String(memory.key)}`,
    String(memory.title ?? ""),
  ];
  if (memory.body && memory.body !== memory.title) lines.push("", String(memory.body));
  if (memory.source) {
    lines.push("", `source: ${String(memory.source)}${memory.source_ref ? ` ${String(memory.source_ref)}` : ""}`);
  }
  return bounded(lines.join("\n"));
}

function formatRememberResult(result: Record<string, unknown>): string {
  const memory = result.memory as Record<string, unknown> | undefined;
  if (!memory) return bounded(JSON.stringify(result));
  return `${String(result.action ?? "saved")} m_${String(memory.id)} rev ${String(memory.revision)} key=${String(memory.key)} scope=${String(memory.scope)}`;
}

function formatTddStatus(result: Record<string, unknown>): string {
  const checks = Array.isArray(result.checks) ? result.checks as Array<Record<string, unknown>> : [];
  const testTypes = Array.isArray(result.test_types) ? result.test_types.map(String) : [];
  const requiredTypes = Array.isArray(result.required_test_types) ? result.required_test_types.map(String) : [];
  const lines = [
    `TDD status ${String(result.task_id ?? "unknown")}${result.required ? " (required)" : ""}`,
    `failing_test_exists: ${String(result.failing_test_exists)}`,
    `tests_pass: ${String(result.tests_pass)}`,
    `mutation_score: ${result.mutation_score === null || result.mutation_score === undefined ? "null" : String(result.mutation_score)}`,
    `repair_attempts: ${String(result.repair_attempts ?? 0)}${result.repair_limit ? `/${String(result.repair_limit)}` : ""}`,
    `coverage_percent: ${result.coverage_percent === null || result.coverage_percent === undefined ? "null" : String(result.coverage_percent)}`,
    `test_types: ${testTypes.length ? testTypes.join(", ") : "none"}${requiredTypes.length ? ` (required: ${requiredTypes.join(", ")})` : ""}`,
    `checks_passed: ${String(result.checks_passed ?? true)}${checks.length ? ` (${checks.map((entry) => `${String(entry.name)}=${String(entry.status)}`).join(", ")})` : ""}`,
    `verifier: ${(result.verifier as { status?: string } | null)?.status ?? "none"}`,
    `score_penalty: ${String(result.score_penalty ?? 0)}`,
    `adjusted_score: ${String(result.adjusted_score ?? 10)}`,
  ];
  const issues = Array.isArray(result.issues) ? result.issues : [];
  lines.push(`issues: ${issues.length ? issues.join("; ") : "none"}`);
  return bounded(lines.join("\n"));
}

function formatTrackerStatus(result: Record<string, unknown>): string {
  const accounts = Array.isArray(result.accounts) ? result.accounts as Array<Record<string, unknown>> : [];
  const bindings = Array.isArray(result.bindings) ? result.bindings as Array<Record<string, unknown>> : [];
  const links = Array.isArray(result.links) ? result.links as Array<Record<string, unknown>> : [];
  const counts = asRecord(result.counts);
  const lines = [`Tracker accounts: ${accounts.length}`];
  for (const account of accounts) {
    lines.push(
      `- ${String(account.id)} (${String(account.provider)}, ${String(account.base_url)}, `
      + `auth=${String(account.auth_kind)}, status=${String(account.status)}, `
      + `secret_ref=${String(account.secret_ref ?? "—")})`,
    );
  }
  lines.push(`Bindings: ${bindings.length}`);
  for (const binding of bindings) {
    const bindingCounts = asRecord(binding.counts);
    const conflictCount = Number(bindingCounts.conflicts ?? binding.conflicts ?? 0);
    lines.push(
      `- ${String(binding.project ?? "—")} <-> ${String(binding.external_project_key ?? binding.external_project_id ?? "—")} `
      + `(tracker=${String(binding.tracker_id)}, direction=${String(binding.direction)}, `
      + `import=${String(binding.import ?? "off")}, pending ${Number(bindingCounts.pending ?? 0)}, `
      + `failed ${Number(bindingCounts.failed ?? 0)}, conflicts ${conflictCount}`
      + `${binding.last_error ? `, last_error=${String(binding.last_error)}` : ""})`,
    );
  }
  lines.push(`Links: ${links.length}`);
  for (const link of links) {
    lines.push(
      `- ${String(link.task_id)} -> ${String(link.external_key)}`
      + `${link.external_url ? ` ${String(link.external_url)}` : ""} [${String(link.sync_state)}]`,
    );
  }
  const conflictCount = typeof counts.conflicts === "number" ? counts.conflicts : 0;
  if (conflictCount > 0) lines.push(`Open conflicts: ${conflictCount}`);
  const jobs = Array.isArray(result.jobs) ? result.jobs as Array<Record<string, unknown>> : [];
  if (jobs.length) {
    lines.push(`Recent tracker-sync jobs: ${jobs.length}`);
    for (const job of jobs.slice(0, 5)) {
      const stats = asRecord(job.stats);
      const jobResult = asRecord(stats.result);
      const detail = job.error
        ? `error=${String(job.error)}`
        : jobResult.human
          ? String(jobResult.human)
          : job.status === "queued" || job.status === "running"
            ? "not finished yet"
            : "";
      lines.push(`- job #${String(job.id)} [${String(job.status)}]${detail ? ` ${detail}` : ""}`);
    }
  }
  return bounded(lines.join("\n"));
}

function normalizePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/[\\/]+$/u, "");
  return trimmed || null;
}

function firstProjectSourceInfo(project: unknown): { path: string | null; hostId: string | null } {
  const sources = (project as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(sources)) return { path: null, hostId: null };
  const entries: Array<{ path: string; hostId: string | null; isDefault: boolean }> = [];
  for (const source of sources) {
    const raw = typeof source === "string"
      ? source
      : source && typeof source === "object" && "path" in source
        ? (source as { path?: unknown }).path
        : null;
    const normalized = normalizePath(raw);
    if (normalized) {
      const hostId = source && typeof source === "object" && "hostId" in source
        && typeof (source as { hostId?: unknown }).hostId === "string"
        && (source as { hostId: string }).hostId.trim()
        ? (source as { hostId: string }).hostId.trim()
        : null;
      entries.push({
        path: normalized,
        hostId,
        isDefault: Boolean(source && typeof source === "object" && (source as { isDefault?: unknown }).isDefault),
      });
    }
  }
  const chosen = entries.find((item) => item.isDefault) ?? entries[0];
  return { path: chosen?.path ?? null, hostId: chosen?.hostId ?? null };
}

function firstProjectSourcePath(project: unknown): string | null {
  return firstProjectSourceInfo(project).path;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function taskRecordOf(result: unknown): Record<string, unknown> {
  const obj = asRecord(result);
  if (obj.task && typeof obj.task === "object") return asRecord(obj.task);
  return obj;
}

function formatTaskLine(task: Record<string, unknown>): string {
  const parts = [
    `${String(task.id ?? "?")} ${String(task.status ?? "?")} ${String(task.description ?? "")}`.trim(),
  ];
  if (Array.isArray(task.tags) && task.tags.length) parts.push(`tags=${task.tags.join(",")}`);
  else if (typeof task.tags === "string" && task.tags) parts.push(`tags=${task.tags}`);
  if (task.role) parts.push(`role=${String(task.role)}`);
  if (task.assignee) parts.push(`assignee=${String(task.assignee)}`);
  if (task.kind) parts.push(`kind=${String(task.kind)}`);
  if (task.score !== null && task.score !== undefined) parts.push(`score=${String(task.score)}/10`);
  if (task.revision !== undefined) parts.push(`rev=${String(task.revision)}`);
  return parts.join(" | ");
}

function formatTaskDetail(result: unknown): string {
  const obj = asRecord(result);
  const task = taskRecordOf(result);
  const lines = [formatTaskLine(task)];
  const tddRaw = task.tdd && typeof task.tdd === "object"
    ? task.tdd
    : obj.tdd && typeof obj.tdd === "object"
      ? obj.tdd
      : null;
  if (tddRaw) {
    const tdd = tddRaw as Record<string, unknown>;
    const verifier = tdd.verifier as { status?: string } | null | undefined;
    const testTypes = Array.isArray(tdd.test_types) ? tdd.test_types.map(String) : [];
    const testTypesPart = testTypes.length ? ` test_types=${testTypes.join(",")}` : "";
    lines.push(
      `TDD: failing_test_exists=${String(tdd.failing_test_exists)} tests_pass=${String(tdd.tests_pass)}`
      + ` coverage=${tdd.coverage_percent ?? "null"} mutation=${tdd.mutation_score ?? "null"}`
      + ` checks_passed=${String(tdd.checks_passed ?? true)}${testTypesPart}`
      + ` repairs=${String(tdd.repair_attempts ?? 0)} verifier=${verifier?.status ?? "none"}`,
    );
    const issues = Array.isArray(tdd.issues) ? tdd.issues : [];
    if (issues.length) lines.push(`issues: ${issues.join("; ")}`);
    const checks = Array.isArray(tdd.checks) ? tdd.checks as Array<Record<string, unknown>> : [];
    if (checks.length) {
      lines.push(`checks: ${checks.map((entry) => `${String(entry.name)}=${String(entry.status)}`).join(", ")}`);
    }
  }
  if (task.dor && typeof task.dor === "object" && !Array.isArray(task.dor)) {
    const entries = Object.entries(task.dor as Record<string, unknown>)
      .filter(([, value]) => String(value ?? "").trim());
    lines.push(`DoR: ${entries.length ? entries.map(([key, value]) => `${key}=${String(value)}`).join("; ") : "empty"}`);
  }
  if (Array.isArray(task.events)) lines.push(`events: ${task.events.length}`);
  if (obj.blocked === true) {
    const messages = Array.isArray(obj.messages) ? obj.messages.map(String) : [];
    lines.push(`blocked: true${messages.length ? ` — ${messages.join("; ")}` : ""}`);
  }
  if (typeof obj.message === "string" && obj.message) lines.push(obj.message);
  if (typeof obj.repair_attempts === "number") lines.push(`repair_attempts: ${obj.repair_attempts}${obj.limit ? `/${String(obj.limit)}` : ""}`);
  if (obj.report_path) lines.push(`report: ${String(obj.report_path)}`);
  const verification = obj.verification as { status?: string; role?: string; note?: string | null } | undefined;
  if (verification?.status) {
    lines.push(`verification: ${verification.status}${verification.role ? ` (${verification.role})` : ""}${verification.note ? ` — ${verification.note}` : ""}`);
  }
  return bounded(lines.join("\n"));
}

function formatTaskList(result: unknown): string {
  const obj = asRecord(result);
  const rows = Array.isArray(result)
    ? result
    : Array.isArray(obj.tasks)
      ? obj.tasks
      : [];
  if (!rows.length) return "No AKS tasks in this project.";
  return bounded(rows.map((row) => formatTaskLine(taskRecordOf(row))).join("\n"));
}

function formatRetro(result: unknown): string {
  const obj = asRecord(result);
  const tdd = asRecord(obj.tdd);
  const adherence = tdd.adherence === null || tdd.adherence === undefined
    ? "n/a"
    : `${Math.round(Number(tdd.adherence) * 100)}%`;
  const lines = [
    `Retro project ${String(obj.project ?? "?")}`,
    `tasks: ${String(obj.tasks ?? 0)}`,
    `tdd_required: ${String(tdd.required ?? 0)}, adherent: ${String(tdd.adherent ?? 0)}, adherence: ${adherence} (min ${Math.round(Number(tdd.min_adherence ?? 0) * 100)}%)`,
    `average_score: ${obj.average_score === null || obj.average_score === undefined ? "n/a" : String(obj.average_score)}`,
  ];
  if (obj.warning) lines.push(`warning: ${String(obj.warning)}`);
  if (obj.gatedTasks !== undefined) lines.push(`gated_tasks: ${String(obj.gatedTasks)}, ungated_tasks: ${String(obj.ungatedTasks ?? 0)}`);
  const reasons = Array.isArray(obj.blockedReasons) ? obj.blockedReasons : [];
  if (reasons.length) {
    lines.push("blocked_reasons:");
    for (const entry of reasons.slice(0, 5)) {
      const row = asRecord(entry);
      lines.push(`- ${String(row.reason ?? "unknown")} ×${String(row.count ?? 1)}`);
    }
  }
  const improvements = Array.isArray(obj.improvements) ? obj.improvements : [];
  lines.push(`improvements: ${improvements.length ? improvements.join(" | ") : "none"}`);
  return bounded(lines.join("\n"));
}

function formatCycleStatus(result: unknown): string {
  const obj = asRecord(result);
  const cycles = Array.isArray(obj.cycles) ? obj.cycles : [];
  return bounded([
    `Recommended: ${String(obj.recommended ?? "iterate")}`,
    `Reason: ${String(obj.reason ?? "—")}`,
    ...(obj.budget ? [`Task cycle budget: ${String(asRecord(obj.budget).used)}/${String(asRecord(obj.budget).maxCycles)}`] : []),
    `No improvement streak: ${String(obj.no_improvement_streak ?? 0)}/${String(obj.patience ?? 2)} (min delta ${String(obj.min_delta ?? 0.01)})`,
    `Cycles: ${cycles.length}${obj.last_cycle_id ? `, last #${String(obj.last_cycle_id)}` : ""}`,
  ].join("\n"));
}

function formatProjectStatus(result: unknown): string {
  const obj = asRecord(result);
  const project = asRecord(obj.project ?? obj);
  const health = asRecord(obj.health ?? project.health);
  const lines = [
    `Project ${String(project.name ?? project.id ?? "?")} (${String(project.id ?? "?")})`,
    `code: ${project.code ? String(project.code) : "—"}`,
    `path: ${project.path ? String(project.path) : "—"}`,
    `remote: ${project.remote ? String(project.remote) : "—"}`,
  ];
  if (Array.isArray(project.domains) && project.domains.length) lines.push(`domains: ${project.domains.join(", ")}`);
  if (Object.keys(health).length) {
    lines.push(`quality.yml: ${health.hasQualityFile ? "found" : "missing"}`);
    const gates = asRecord(health.gates);
    if (Object.keys(gates).length) {
      lines.push(`gates: TDD=${Boolean(gates.tdd)} DoR=${Boolean(gates.dor)} DoD=${Boolean(gates.dod)}`);
    }
    const warnings = Array.isArray(health.warnings) ? health.warnings : [];
    if (warnings.length) {
      lines.push("warnings:");
      for (const warning of warnings) lines.push(`- ${String(warning)}`);
    }
  }
  const counts = asRecord(obj.counts);
  if (Object.keys(counts).length) lines.push(`counts: memories=${String(counts.memories ?? 0)}, tasks=${String(counts.tasks ?? 0)}`);
  const bindings = Array.isArray(obj.bindings) ? obj.bindings : [];
  lines.push(`bindings: ${bindings.length ? bindings.map((entry) => {
    const row = asRecord(entry);
    return `${String(row.serverId ?? "?")}/${String(row.externalProjectId ?? "?")}`;
  }).join(", ") : "none"}`);
  const duplicates = Array.isArray(obj.duplicates) ? obj.duplicates : [];
  if (duplicates.length) {
    lines.push(`duplicates: ${duplicates.map((entry) => String(asRecord(entry).id ?? entry)).join(", ")}`);
  }
  return bounded(lines.join("\n"));
}

function operationJson(result: unknown, operationId?: string): unknown {
  if (!operationId) return result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    return { ...(result as Record<string, unknown>), operationId };
  }
  return { result, operationId };
}

function repoLink(remote: unknown): { url: string; label: string } | null {
  if (typeof remote !== "string" || !remote.trim()) return null;
  let value = remote.trim();
  const ssh = value.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/iu);
  if (ssh) {
    value = `https://${ssh[1]}/${ssh[2]}`;
  } else if (/^(?:https?|ssh):\/\//iu.test(value)) {
    value = value.replace(/^ssh:\/\/git@/iu, "https://");
  } else if (/^(?:www\.)?github\.com\//iu.test(value)) {
    value = `https://${value}`;
  } else {
    return null;
  }
  value = value.replace(/\.git$/iu, "").replace(/\/+$/u, "");
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.replace(/^www\./iu, "");
    return { url: url.toString().replace(/\/+$/u, ""), label: host === "github.com" ? "GitHub" : host };
  } catch {
    return null;
  }
}

interface RawPromptEntry {
  createdAt?: unknown;
  projectId?: unknown;
  input?: unknown;
}

function extractPromptTexts(entries: unknown[]): string[] {
  const texts: string[] = [];
  for (const raw of entries) {
    const entry = asRecord(raw);
    const input = Array.isArray(entry.input) ? entry.input as Array<Record<string, unknown>> : [];
    const text = input
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => String(part.text).trim())
      .filter(Boolean)
      .join("\n");
    if (text) texts.push(text);
  }
  return texts;
}

async function collectProjectPromptTexts(
  sdk: BbPluginApi["sdk"],
  projectId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  // Prefer the per-project endpoint: it returns this project's prompts
  // directly, without scanning and filtering the shared history (which loses
  // old project prompts beyond the most recent shared pages).
  try {
    const result = await sdk.projects.promptHistory({
      projectId,
      limit: 400,
      ...(signal ? { signal } : {}),
    }) as unknown;
    const entries = Array.isArray(result)
      ? result
      : Array.isArray((result as { entries?: unknown } | null)?.entries)
        ? (result as { entries: unknown[] }).entries
        : [];
    return extractPromptTexts(entries).slice(0, 400);
  } catch { /* fall back to the shared experimental history */ }
  const texts: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = await sdk.experimental_promptHistory.list({
      limit: 200,
      ...(cursor ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    }) as unknown;
    const record = asRecord(result);
    const entries = Array.isArray(record.entries) ? record.entries : [];
    for (const raw of entries) {
      const entry = asRecord(raw);
      if (entry.projectId !== projectId) continue;
      texts.push(...extractPromptTexts([entry]));
    }
    cursor = typeof record.nextCursor === "string" && record.nextCursor ? record.nextCursor : undefined;
    if (!cursor || texts.length >= 400) break;
  }
  return texts.slice(0, 400);
}

function buildPrompts(
  result: unknown,
  projects: Array<{ id?: unknown; name?: unknown }>,
): DashboardData["prompts"] {
  if (!result || typeof result !== "object" || !Array.isArray((result as { entries?: unknown }).entries)) {
    const error = result && typeof result === "object" && "error" in result
      ? messageOf((result as { error: unknown }).error)
      : "Prompt history is unavailable";
    return { available: false, error, total: 0, unique: 0, withAttachments: 0, items: [] };
  }
  const entries = (result as { entries: RawPromptEntry[] }).entries;
  const projectNames = new Map<string, string>();
  for (const project of projects) {
    if (typeof project.id === "string" && typeof project.name === "string") {
      projectNames.set(project.id, project.name);
    }
  }
  const groups = new Map<string, {
    text: string;
    count: number;
    chars: number;
    approxTokens: number;
    lastUsedAt: number;
    projectIds: Set<string>;
    projectNames: Set<string>;
  }>();
  let withAttachments = 0;
  for (const entry of entries) {
    const input = Array.isArray(entry.input) ? entry.input as Array<{ type?: unknown; text?: unknown }> : [];
    const textParts = input.filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => String(part.text));
    if (input.some((part) => part?.type !== "text")) withAttachments += 1;
    const raw = textParts.join("\n").trim();
    if (!raw) continue;
    const normalized = raw.replace(/\s+/gu, " ").trim();
    const createdAt = typeof entry.createdAt === "number" ? entry.createdAt : 0;
    let group = groups.get(normalized);
    if (!group) {
      const chars = normalized.length;
      group = {
        text: chars > 2000 ? `${normalized.slice(0, 1999)}…` : normalized,
        count: 0,
        chars,
        approxTokens: Math.ceil(chars / 4),
        lastUsedAt: 0,
        projectIds: new Set(),
        projectNames: new Set(),
      };
      groups.set(normalized, group);
    }
    group.count += 1;
    group.lastUsedAt = Math.max(group.lastUsedAt, createdAt);
    if (typeof entry.projectId === "string" && entry.projectId) {
      group.projectIds.add(entry.projectId);
      const name = projectNames.get(entry.projectId);
      if (name) group.projectNames.add(name);
    }
  }
  const items = [...groups.values()]
    .sort((a, b) => b.count - a.count || b.lastUsedAt - a.lastUsedAt)
    .slice(0, 100)
    .map((group) => ({
      text: group.text,
      preview: group.text.length > 220 ? `${group.text.slice(0, 219)}…` : group.text,
      count: group.count,
      chars: group.chars,
      approxTokens: group.approxTokens,
      lastUsedAt: group.lastUsedAt,
      projectIds: [...group.projectIds],
      projectNames: [...group.projectNames],
    }));
  return {
    available: true,
    error: null,
    total: entries.length,
    unique: groups.size,
    withAttachments,
    items,
  };
}

function skillSummaryFromText(text: string): string {
  const frontmatter = text.match(/^---\s*\n([\s\S]*?)\n---/u)?.[1] ?? "";
  const name = frontmatter.match(/^name:\s*(.+)$/mu)?.[1]?.trim() ?? PLUGIN_SKILL_NAME;
  const description = frontmatter.match(/^description:\s*(.+)$/mu)?.[1]?.trim() ?? "";
  return `${name} ${description}`.trim();
}

const MAX_INSTRUCTION_FILE_CHARS = 200_000;

function readInstructionFile(filePath: string): string | null {
  try {
    const text = readFileSync(filePath, "utf8");
    if (!text.trim()) return null;
    return text.length > MAX_INSTRUCTION_FILE_CHARS ? text.slice(0, MAX_INSTRUCTION_FILE_CHARS) : text;
  } catch {
    return null;
  }
}

function providerIdMatches(id: string, agentName: string): boolean {
  if (!id || !agentName) return false;
  const tokens = (value: string) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const idTokens = tokens(id);
  const nameTokens = tokens(agentName);
  if (id === agentName) return true;
  return idTokens.some((token) => nameTokens.includes(token));
}

function providerInstructionPaths(home: string, providerId: string): string[] {
  const id = providerId.trim().toLowerCase();
  if (!id) return [];
  const paths: string[] = [];
  const known: Array<[string, string]> = [
    ["opencode", join(home, ".config", "opencode", "AGENTS.md")],
    ["claude", join(home, ".claude", "CLAUDE.md")],
    ["codex", join(home, ".codex", "AGENTS.md")],
    ["hermes", join(home, ".hermes", "AGENTS.md")],
    ["pi", join(home, ".pi", "AGENTS.md")],
  ];
  for (const [name, file] of known) {
    if (providerIdMatches(id, name)) paths.push(file);
  }
  // AKS agent manifests point at the real rules file for each configured agent.
  const agentsDir = join(home, ".config", "aks", "agents");
  try {
    for (const entry of readdirSync(agentsDir)) {
      if (!entry.endsWith(".json")) continue;
      try {
        const manifest = JSON.parse(readFileSync(join(agentsDir, entry), "utf8")) as {
          name?: unknown;
          rules?: unknown;
        };
        const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
        const rules = typeof manifest.rules === "string" ? manifest.rules.trim() : "";
        if (!name || !rules) continue;
        if (providerIdMatches(id, name)) paths.push(rules);
      } catch { /* ignore malformed manifest */ }
    }
  } catch { /* no AKS manifests */ }
  return paths;
}

function collectExistingInstructionTexts(
  context: PluginAgentConfigurationContext,
  extraDataDir: string | null,
): string[] {
  const home = process.env.AKS_BB_HOME?.trim()
    || process.env.AKS_USER_HOME?.trim()
    || homedir();
  const candidates = new Set<string>();
  // Instructions BB itself injects into the thread.
  if (extraDataDir) candidates.add(join(extraDataDir, "AGENTS.md"));
  candidates.add(join(home, ".bb", "AGENTS.md"));
  const workspace = context.environment?.path?.trim();
  if (workspace) {
    candidates.add(join(workspace, ".bb", "AGENTS.md"));
    candidates.add(join(workspace, "AGENTS.md"));
  }
  // Rules loaded natively by the provider agent.
  for (const file of providerInstructionPaths(home, String(context.provider?.id ?? ""))) {
    candidates.add(file);
  }
  const texts: string[] = [];
  for (const file of candidates) {
    const text = readInstructionFile(file);
    if (text) texts.push(text);
  }
  return texts;
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  // Live updates are best-effort: after a plugin reload/disable the API
  // handle goes stale and publish throws, even though the state change
  // that triggered the publish already succeeded. Never let a stale
  // handle break the caller (RPC handler, hook, deferred timer).
  function safeRealtimePublish(channel: string, payload: unknown): void {
    try {
      bb.realtime.publish(channel, payload);
    } catch { /* plugin lifetime may have ended */ }
  }

  const settings = bb.settings.define({
    uiLanguage: {
      type: "string",
      label: "Interface language: English, Russian, Spanish, German, French, Chinese or Japanese",
      default: "en",
      experimental_schema: z.string().refine(
        (value) => ["en", "ru", "es", "de", "fr", "zh", "ja"].includes(value),
        "uiLanguage must be one of: en, ru, es, de, fr, zh, ja",
      ),
    },
    autoDisableConflicts: {
      type: "boolean",
      label: "Disable conflicting memory plugins automatically",
      default: true,
    },
    extraConflictingPlugins: {
      type: "string",
      label: "Additional conflicting plugin IDs (comma-separated)",
      default: "",
    },
    memoryHostId: {
      type: "string",
      label: "Memory host ID (empty uses BB's primary host)",
      default: "",
    },
    aksHome: {
      type: "string",
      label: "AKS_HOME absolute path on the memory host (empty uses standard AKS storage)",
      default: "",
      experimental_schema: z.string().max(4096).refine(
        (value) => value === "" || isAbsoluteHostPath(value),
        "AKS_HOME must be an absolute path on the memory host, or empty for standard storage",
      ),
    },
    mirrorBbTasks: {
      type: "boolean",
      label: "Mirror AKS tasks into the native BB Tasks tracker (AKS stays the source of truth)",
      default: false,
    },
    autoHealProjects: {
      type: "boolean",
      label: "Automatically repair AKS project bindings and duplicate projects (worktree copies, empty duplicates)",
      default: true,
    },
    skillsRouterEnabled: {
      type: "boolean",
      label: "Skills router: hide the full AKS skill catalog and expose only the skill-router router",
      default: false,
    },
  });

  const host = bb.hosts.experimental_client({ contract: hostContract });
  const ACTIVATION_KEY = "activation";
  let readyState: ActivationState | null = null;
  let activationRun: Promise<ActivationState> | null = null;

  async function readActivation(): Promise<ActivationState> {
    const stored = await bb.storage.kv.get<ActivationState>(ACTIVATION_KEY);
    if (!stored) return { ...EMPTY_ACTIVATION };
    return {
      ...EMPTY_ACTIVATION,
      ...stored,
      conflictsDisabled: Array.isArray(stored.conflictsDisabled) ? stored.conflictsDisabled : [],
      pendingConflicts: Array.isArray(stored.pendingConflicts) ? stored.pendingConflicts : [],
      skillsSyncError: typeof stored.skillsSyncError === "string" ? stored.skillsSyncError : null,
      skillsSyncedAt: typeof stored.skillsSyncedAt === "string" ? stored.skillsSyncedAt : null,
    };
  }

  async function writeActivation(state: ActivationState): Promise<void> {
    const next = { ...state, updatedAt: new Date().toISOString() };
    const previous = await bb.storage.kv.get<ActivationState>(ACTIVATION_KEY);
    if (previous) {
      const prior = { ...EMPTY_ACTIVATION, ...previous };
      if (JSON.stringify(publicStatus(prior)) === JSON.stringify(publicStatus(next))) return;
    }
    await bb.storage.kv.set(ACTIVATION_KEY, next);
    safeRealtimePublish("activation-changed", publicStatus(next));
  }

  function publicStatus(state: ActivationState): ActivationStatus {
    return {
      state: state.state,
      ready: state.state === "ready",
      hostId: state.hostId,
      coreApiVersion: state.coreApiVersion,
      conflictsDisabled: state.conflictsDisabled,
      pendingConflicts: state.pendingConflicts,
      error: state.error,
      skillsSyncError: state.skillsSyncError ?? null,
      skillsSyncedAt: state.skillsSyncedAt ?? null,
    };
  }

  function settingsPublic(values: Awaited<ReturnType<typeof settings.get>>): PluginSettingsValues {
    return {
      uiLanguage: values.uiLanguage,
      autoDisableConflicts: values.autoDisableConflicts,
      extraConflictingPlugins: values.extraConflictingPlugins,
      memoryHostId: values.memoryHostId,
      aksHome: values.aksHome,
      autoHealProjects: values.autoHealProjects,
      skillsRouterEnabled: values.skillsRouterEnabled,
    };
  }

  async function runActivation(): Promise<ActivationState> {
    const previous = await readActivation();
    let hostId = previous.hostId;
    let coreApiVersion = previous.coreApiVersion;
    let state: ActivationState = {
      ...previous,
      state: "pending",
      error: null,
      pendingConflicts: [],
      skillsSyncError: null,
    };
    try {
      const values = await settings.get();
      const config = await bb.sdk.system.config() as {
        serverId?: string;
        primaryHostId?: string | null;
      };
      const selectedHost = values.memoryHostId.trim() || config.primaryHostId?.trim() || "";
      if (!selectedHost) {
        throw new Error(
          "BB has no primary host. Connect a machine or set the AKS memory host ID in plugin settings.",
        );
      }
      hostId = selectedHost;
      const home = values.aksHome.trim() || undefined;
      const extra = parseExtraConflicts(values.extraConflictingPlugins);
      state = { ...state, hostId };
      await writeActivation(state);

      const prepared = await host.call(
        "prepare",
        { home },
        { hostId: selectedHost },
      );
      coreApiVersion = prepared.apiVersion;
      state = { ...state, coreApiVersion };

      const listPlugins = async () =>
        (await bb.sdk.plugins.list()).plugins.map((plugin) => ({
          id: plugin.id,
          enabled: plugin.enabled,
        }));

      if (!values.autoDisableConflicts) {
        const conflicts = findConflicts(await listPlugins(), bb.pluginId, extra);
        if (conflicts.length > 0) {
          throw new Error(
            `Conflicting memory plugins remain enabled: ${conflicts.join(", ")}. `
            + "Disable them or enable automatic conflict disabling so AKS is the only memory system.",
          );
        }
      }

      const disabledNow = await activate({
        prepare: async () => {},
        list: listPlugins,
        disable: async (pluginId) => {
          await bb.sdk.plugins.disable({ pluginId });
        },
        record: async (ids) => {
          state = { ...state, pendingConflicts: ids };
          await writeActivation(state);
        },
      }, bb.pluginId, extra);

      const conflictsDisabled = [...new Set([...state.conflictsDisabled, ...disabledNow])];
      state = {
        ...state,
        state: "ready",
        hostId,
        coreApiVersion,
        conflictsDisabled,
        pendingConflicts: [],
        error: null,
      };

      try {
        const syncResponse = await host.call(
          "knowledge",
          {
            home,
            request: { operation: "skills_sync", input: { offline: true, update: false } },
          } as never,
          { hostId: selectedHost },
        );
        const report = syncResponse.result as { ok?: boolean; errors?: string[] } | null;
        if (report?.ok === false || (report?.errors?.length ?? 0) > 0) {
          throw new Error(report?.errors?.join("; ") || "skills sync failed");
        }
        state = {
          ...state,
          skillsSyncError: null,
          skillsSyncedAt: new Date().toISOString(),
        };
      } catch (syncError) {
        const warning = messageOf(syncError);
        state = { ...state, skillsSyncError: warning };
        bb.log.warn(`skills sync failed: ${warning}`);
      }
      // Recovery after restart: drain any tracker-sync jobs left queued.
      queueTrackerSyncWorker();
    } catch (error) {
      state = {
        ...state,
        state: "error",
        hostId,
        coreApiVersion,
        pendingConflicts: [],
        error: messageOf(error),
      };
      bb.log.warn(`activation failed: ${state.error}`);
    }
    await writeActivation(state);
    return state;
  }

  async function ensureActivation(options: { force?: boolean } = {}): Promise<ActivationState> {
    if (!options.force && readyState?.state === "ready") return readyState;
    if (activationRun) {
      if (!options.force) return activationRun;
      await activationRun.catch(() => {});
    }
    readyState = null;
    const run = runActivation().then((state) => {
      if (state.state === "ready") readyState = state;
      return state;
    });
    activationRun = run;
    try {
      return await run;
    } finally {
      if (activationRun === run) activationRun = null;
    }
  }

  async function requireReady(): Promise<ActivationState> {
    const state = await ensureActivation();
    if (state.state !== "ready") {
      throw new Error(`AKS is not ready: ${state.error ?? state.state}`);
    }
    return state;
  }

  // OpenCode inside BB receives AKS tools through bb-bridge. Disable the
  // standalone AKS MCP server inherited from the user's opencode.json so the
  // thread has one tool surface, one project context and no duplicate schemas.
  bb.providers.experimental_contributeEnv("acp-opencode", async () => {
    const state = await ensureActivation();
    if (state.state !== "ready") return [];
    return [{
      name: "AKS_MCP_DISABLE",
      value: "1",
      reason: "AKS tools are provided by bb-bridge in BB threads; the standalone AKS MCP server is disabled to avoid duplicate tools.",
    }];
  });

  async function hostTarget(): Promise<{ hostId: string; home?: string }> {
    const values = await settings.get();
    const config = await bb.sdk.system.config() as { primaryHostId?: string | null };
    const hostId = values.memoryHostId.trim() || config.primaryHostId?.trim() || "";
    if (!hostId) {
      throw new Error(
        "BB has no primary host. Connect a machine or set the AKS memory host ID in plugin settings.",
      );
    }
    const home = values.aksHome.trim() || undefined;
    return { hostId, home };
  }

  type ProjectAksBinding = { code?: string; domains?: string[]; aksProjectId?: string };
  type BbProjectContext = {
    id: string;
    name: string;
    path?: string;
    hostId?: string;
    remote?: string;
    code?: string;
    domains?: string[];
    aksProjectId?: string;
  };
  const projectBindingCache = new Map<string, { value: ProjectAksBinding; expiresAt: number }>();
  const PROJECT_BINDING_TTL_MS = 30_000;

  async function bbProjectContext(projectId: string): Promise<BbProjectContext> {
    const project = await bb.sdk.projects.get({ projectId }) as {
      name?: string;
      gitRemoteUrl?: string;
      remote?: string;
      sources?: unknown;
    };
    const source = firstProjectSourceInfo(project);
    let hostId = source.hostId ?? undefined;
    if (!hostId) {
      try {
        const config = await bb.sdk.system.config() as { primaryHostId?: string | null };
        hostId = config.primaryHostId ?? undefined;
      } catch { /* fall back to the server primary host */ }
    }
    const base: BbProjectContext = {
      id: projectId,
      name: project.name || projectId,
      path: source.path ?? undefined,
      hostId,
      remote: typeof project.gitRemoteUrl === "string" && project.gitRemoteUrl.trim()
        ? project.gitRemoteUrl.trim()
        : typeof project.remote === "string" && project.remote.trim()
          ? project.remote.trim()
          : undefined,
    };
    // The native BB project object carries no AKS fields; resolve the canonical
    // binding (AKS project id, code, domains) from the AKS host instead.
    const cached = projectBindingCache.get(projectId);
    if (cached && cached.expiresAt > Date.now()) return { ...base, ...cached.value };
    try {
      const [target, config] = await Promise.all([
        hostTarget(),
        bb.sdk.system.config() as Promise<{ serverId?: string }>,
      ]);
      if (!config.serverId) throw new Error("BB server identity is unavailable");
      const response = await host.call(
        "knowledge",
        {
          home: target.home,
          request: omitUndefined({
            operation: "project_resolve",
            serverId: config.serverId,
            externalProjectId: projectId,
            projectName: base.name,
            path: base.path,
            remote: base.remote,
          }),
        } as never,
        { hostId: target.hostId },
      );
      const payload = asRecord(response.result);
      const brief = asRecord(payload.project ?? payload.resolved);
      const value: ProjectAksBinding = {
        code: typeof brief.code === "string" && brief.code.trim() ? brief.code.trim() : undefined,
        domains: Array.isArray(brief.domains) ? brief.domains.map(String) : undefined,
        aksProjectId: typeof brief.id === "string" && brief.id.trim() ? brief.id.trim() : undefined,
      };
      if (value.aksProjectId) {
        projectBindingCache.set(projectId, {
          value,
          expiresAt: Date.now() + PROJECT_BINDING_TTL_MS,
        });
      }
      return { ...base, ...omitUndefined(value) };
    } catch { /* binding resolution is best effort */ }
    return base;
  }

  async function threadWorkspacePath(threadId?: string | null): Promise<string | undefined> {
    if (!threadId) return undefined;
    try {
      const thread = asRecord(await bb.sdk.threads.get({ threadId }) as unknown);
      const environmentId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
      if (!environmentId) return undefined;
      const environment = asRecord(await bb.sdk.environments.get({ environmentId }) as unknown);
      return normalizePath(environment.path) ?? undefined;
    } catch {
      return undefined;
    }
  }

  function normalizeBbProjectList(raw: unknown[]) {
    return raw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        id: typeof item.id === "string" ? item.id : "",
        name: typeof item.name === "string" ? item.name : "",
        path: firstProjectSourcePath(item),
        remote: typeof item.gitRemoteUrl === "string" && item.gitRemoteUrl.trim()
          ? item.gitRemoteUrl.trim()
          : typeof item.remote === "string" && item.remote.trim()
            ? item.remote.trim()
            : null,
        domains: Array.isArray(item.domains) ? item.domains.map(String) : [],
      }))
      .filter((item) => item.id);
  }

  type WorkerExecution = {
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    serviceTier?: string;
  };

  function parseExecution(value: unknown): WorkerExecution | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const source = value as Record<string, unknown>;
    const result: WorkerExecution = {};
    for (const key of ["providerId", "model", "reasoningLevel", "serviceTier"] as const) {
      if (typeof source[key] === "string" && source[key].trim()) result[key] = source[key].trim();
    }
    return Object.keys(result).length ? result : null;
  }

  function parseModeExecutionDefaults(raw: unknown): Record<string, WorkerExecution> {
    let source: unknown = raw;
    if (typeof raw === "string") {
      if (!raw.trim()) return {};
      try {
        source = JSON.parse(raw) as unknown;
      } catch {
        return {};
      }
    }
    if (!source || typeof source !== "object" || Array.isArray(source)) return {};
    const record = source as Record<string, unknown>;
    const result: Record<string, WorkerExecution> = {};
    for (const mode of modeDefaultKeys(record)) {
      const execution = parseExecution(record[mode]);
      if (execution?.providerId && execution.model) result[mode] = execution;
    }
    return result;
  }

  function modeDefaultsKey(projectId?: string | null): string {
    return projectId ? `${MODE_DEFAULTS_STORAGE_KEY}:project:${encodeURIComponent(projectId)}` : MODE_DEFAULTS_STORAGE_KEY;
  }

  async function readModeExecutionDefaults(projectId?: string | null): Promise<Record<string, WorkerExecution>> {
    try {
      return parseModeExecutionDefaults(await bb.storage.kv.get<unknown>(modeDefaultsKey(projectId)));
    } catch {
      return {};
    }
  }

  function mergeModeExecutionDefaults(
    global: Record<string, WorkerExecution>,
    scoped: Record<string, WorkerExecution>,
  ): Record<string, WorkerExecution> {
    const result = { ...global, ...scoped };
    // A project-wide worker setting outranks global role-specific defaults.
    // Publish the same effective role entries the spawn resolver will select.
    if (scoped.worker) {
      for (const role of WORKER_ROLES) {
        const key = `worker:${role}` as const;
        if (global[key] || scoped[key]) result[key] = scoped[key] ?? scoped.worker;
      }
    }
    return result;
  }

  async function modeExecutionDefaults(projectId?: string | null): Promise<Record<string, WorkerExecution>> {
    const global = await readModeExecutionDefaults();
    return projectId ? mergeModeExecutionDefaults(global, await readModeExecutionDefaults(projectId)) : global;
  }

  async function workerModelProfile(projectId: string, role: WorkerRole) {
    const [global, scoped] = await Promise.all([readModeExecutionDefaults(), readModeExecutionDefaults(projectId)]);
    const key = `worker:${role}` as const;
    if (scoped[key]) return { value: scoped[key], source: "project-role" };
    if (scoped.worker) return { value: scoped.worker, source: "project-mode" };
    if (global[key]) return { value: global[key], source: "global-role" };
    if (global.worker) return { value: global.worker, source: "global-mode" };
    return { value: {}, source: "bb-default" };
  }

  async function saveModeExecutionDefaults(raw: unknown, projectId?: string | null): Promise<Record<string, WorkerExecution>> {
    if (projectId) await bbProjectContext(projectId);
    const defaults = parseModeExecutionDefaults(raw);
    const key = modeDefaultsKey(projectId);
    if (Object.keys(defaults).length) {
      await bb.storage.kv.set(key, defaults);
    } else {
      await bb.storage.kv.delete(key);
    }
    return defaults;
  }

  function toolCallId(ctx: PluginAgentToolContext): string {
    // SDK 0.6.255 and earlier do not expose callId on the tool context.
    const callId = (ctx as { callId?: unknown }).callId;
    return typeof callId === "string" && callId.trim() ? callId.trim() : randomUUID();
  }

  async function readThreadMetadataStrict(threadId: string): Promise<Record<string, unknown>> {
    const meta = await bb.sdk.threads.getPluginMetadata({ threadId }) as unknown;
    if (meta === null || meta === undefined) return {};
    if (typeof meta !== "object" || Array.isArray(meta)) {
      throw new Error(`AKS plugin metadata for thread ${threadId} is invalid`);
    }
    return meta as Record<string, unknown>;
  }

  async function readThreadMetadata(threadId: string): Promise<Record<string, unknown>> {
    try {
      return await readThreadMetadataStrict(threadId);
    } catch {
      return {};
    }
  }

  async function updateThreadMetadata(
    threadId: string,
    patch: { set?: Record<string, unknown>; remove?: string[] },
  ): Promise<void> {
    await bb.sdk.threads.updatePluginMetadata({
      threadId,
      ...(patch.set ? { set: patch.set as never } : {}),
      ...(patch.remove?.length ? { remove: patch.remove } : {}),
    });
  }

  // A pending composer mode is never guessed by project order or creation
  // time. It can only be applied when the dispatch carries this plugin's
  // experimental_submission with the exact intentId, and the intent is then
  // bound to that one thread forever (repeats stay idempotent).
  const PENDING_THREAD_MODES_PREFIX = "pending-thread-modes:";
  const PENDING_THREAD_MODE_LEGACY_PREFIX = "pending-thread-mode:";
  const PENDING_THREAD_MODE_TTL_MS = 12 * 60 * 60 * 1000;
  const MAX_PENDING_INTENTS = 32;
  type PendingModeIntent = {
    id: string;
    mode: Exclude<AksMode, "off">;
    role: string | null;
    createdAt: number;
    claimedThreadId: string | null;
  };
  type StoredPendingThreadModes = {
    version: 2;
    intents: PendingModeIntent[];
  };
  type StoredLegacyPendingThreadMode = {
    mode: Exclude<AksMode, "off">;
    role: string | null;
    createdAt: number;
  };
  const pendingModeLocks = new Map<string, Promise<unknown>>();

  function pendingModesKey(projectId: string): string {
    return `${PENDING_THREAD_MODES_PREFIX}${projectId}`;
  }

  function legacyPendingModeKey(projectId: string): string {
    return `${PENDING_THREAD_MODE_LEGACY_PREFIX}${projectId}`;
  }

  function withPendingModeLock<T>(projectId: string, run: () => Promise<T>): Promise<T> {
    const previous = pendingModeLocks.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run);
    pendingModeLocks.set(projectId, next);
    void next.finally(() => {
      if (pendingModeLocks.get(projectId) === next) pendingModeLocks.delete(projectId);
    }).catch(() => {});
    return next;
  }

  async function writePendingIntents(projectId: string, intents: PendingModeIntent[]): Promise<void> {
    if (!intents.length) {
      await bb.storage.kv.delete(pendingModesKey(projectId)).catch(() => {});
      await bb.storage.kv.delete(legacyPendingModeKey(projectId)).catch(() => {});
      return;
    }
    await bb.storage.kv.set(pendingModesKey(projectId), {
      version: 2,
      intents,
    } satisfies StoredPendingThreadModes);
  }

  function isPendingAksMode(value: unknown): value is Exclude<AksMode, "off"> {
    return value === "strategist" || value === "orchestrator" || value === "worker";
  }

  async function readPendingIntentsUnlocked(projectId: string): Promise<PendingModeIntent[]> {
    const now = Date.now();
    let intents: PendingModeIntent[] = [];
    try {
      const stored = await bb.storage.kv.get<StoredPendingThreadModes>(pendingModesKey(projectId));
      if (stored && Array.isArray(stored.intents)) {
        intents = stored.intents.filter((entry) => Boolean(
          entry
          && typeof entry === "object"
          && typeof entry.id === "string"
          && isPendingAksMode(entry.mode)
          && typeof entry.createdAt === "number"
          && entry.createdAt > 0
          && now - entry.createdAt <= PENDING_THREAD_MODE_TTL_MS,
        )).map((entry) => {
          const normalized = normalizeModeRole(entry.mode, entry.role);
          return {
            id: entry.id,
            mode: normalized.mode as Exclude<AksMode, "off">,
            role: normalized.role,
            createdAt: entry.createdAt,
            claimedThreadId: typeof entry.claimedThreadId === "string" && entry.claimedThreadId.trim()
              ? entry.claimedThreadId.trim()
              : null,
          };
        });
      }
      if (intents.length === 0) {
        const legacy = await bb.storage.kv.get<StoredLegacyPendingThreadMode>(legacyPendingModeKey(projectId));
        if (legacy && typeof legacy === "object"
          && isPendingAksMode(legacy.mode)
          && typeof legacy.createdAt === "number"
          && legacy.createdAt > 0
          && now - legacy.createdAt <= PENDING_THREAD_MODE_TTL_MS) {
          const normalized = normalizeModeRole(legacy.mode, legacy.role);
          intents = [{
            id: `legacy-${legacy.createdAt}`,
            mode: normalized.mode as Exclude<AksMode, "off">,
            role: normalized.role,
            createdAt: legacy.createdAt,
            claimedThreadId: null,
          }];
        }
      }
    } catch {
      return [];
    }
    return intents;
  }

  function pendingIntentState(
    projectId: string,
    intent: PendingModeIntent | null,
  ): PendingThreadModeState {
    if (!intent) return { projectId, mode: "off", role: null, updatedAt: null };
    return {
      projectId,
      mode: intent.mode,
      role: intent.role,
      updatedAt: intent.createdAt,
    };
  }

  async function readPendingThreadMode(
    projectId: string,
    intentId?: string | null,
  ): Promise<{ state: PendingThreadModeState; createdAt: number; intentId: string } | null> {
    const intents = await withPendingModeLock(projectId, () => readPendingIntentsUnlocked(projectId));
    const intent = intentId
      ? intents.find((entry) => entry.id === intentId) ?? null
      : intents[intents.length - 1] ?? null;
    if (!intent) return null;
    return {
      createdAt: intent.createdAt,
      intentId: intent.id,
      state: pendingIntentState(projectId, intent),
    };
  }

  async function setPendingThreadMode(
    projectId: string,
    mode: AksMode,
    role?: string | null,
    intentId?: string | null,
  ): Promise<PendingThreadModeState> {
    return withPendingModeLock(projectId, async () => {
      const intents = await readPendingIntentsUnlocked(projectId);
      if (mode === "off") {
        const next = intentId ? intents.filter((entry) => entry.id !== intentId) : [];
        await writePendingIntents(projectId, next);
        return pendingIntentState(projectId, null);
      }
      const normalized = normalizeModeRole(mode, role);
      const createdAt = Date.now();
      const cleanIntentId = typeof intentId === "string" && intentId.trim() ? intentId.trim() : null;
      const existingIndex = cleanIntentId
        ? intents.findIndex((entry) => entry.id === cleanIntentId)
        : -1;
      const intent: PendingModeIntent = {
        id: cleanIntentId ?? randomUUID(),
        mode: normalized.mode as Exclude<AksMode, "off">,
        role: normalized.role,
        createdAt,
        claimedThreadId: existingIndex >= 0 ? intents[existingIndex]!.claimedThreadId : null,
      };
      const next = existingIndex >= 0
        ? intents.map((entry, index) => index === existingIndex ? intent : entry)
        : [...intents, intent];
      await writePendingIntents(projectId, next.slice(-MAX_PENDING_INTENTS));
      return pendingIntentState(projectId, intent);
    });
  }

  type PendingSubmissionBinding = {
    intent: PendingModeIntent;
    alreadyClaimed: boolean;
  };

  async function bindPendingThreadModeFromSubmission(
    projectId: string,
    threadId: string,
    submission: unknown,
  ): Promise<PendingSubmissionBinding | null> {
    if (!submission || typeof submission !== "object" || Array.isArray(submission)) return null;
    const entry = submission as Record<string, unknown>;
    // The submission must be authored by this plugin; foreign or forged
    // submissions cannot claim an AKS composer intent.
    if (entry.pluginId !== bb.pluginId) return null;
    const data = entry.data && typeof entry.data === "object" && !Array.isArray(entry.data)
      ? entry.data as Record<string, unknown>
      : null;
    const intentId = typeof data?.intentId === "string" ? data.intentId.trim() : "";
    if (!intentId) {
      throw new Error("AKS composer submission did not include a valid mode intentId.");
    }
    return withPendingModeLock(projectId, async () => {
      const intents = await readPendingIntentsUnlocked(projectId);
      const intent = intents.find((item) => item.id === intentId);
      if (!intent) {
        throw new Error(`AKS mode intent ${intentId} was not found for project ${projectId}.`);
      }
      if (intent.claimedThreadId && intent.claimedThreadId !== threadId) {
        throw new Error(
          `AKS mode intent ${intentId} is already bound to another thread (${intent.claimedThreadId}); refusing to apply it to ${threadId}.`,
        );
      }
      if (intent.claimedThreadId === threadId) {
        return { intent, alreadyClaimed: true };
      }
      const claimed = { ...intent, claimedThreadId: threadId };
      const next = intents.map((item) => item.id === intentId ? claimed : item);
      await writePendingIntents(projectId, next);
      return { intent: claimed, alreadyClaimed: false };
    });
  }

  // --- Durable spawn attempts ------------------------------------------------
  // The stable key binds project, parent thread, task, role and the caller's
  // attemptId. The attempt is persisted before BB is called; message.dispatch
  // holds the worker's first input until the assignment is confirmed, so the
  // model cannot run before task_assign succeeds. Parallel retries with the
  // same key converge to one thread, and an unknown spawn outcome is recovered
  // from BB plugin metadata instead of blindly starting a second thread.
  const SPAWN_ATTEMPT_PREFIX = "spawn-attempt:";
  type SpawnAttemptStatus = "spawning" | "thread_created" | "assigned" | "failed";
  type SpawnAttemptRecord = {
    version: 1;
    key: string;
    attemptId: string;
    projectId: string;
    parentThreadId: string;
    taskId: string | null;
    role: WorkerRole;
    title: string;
    threadId: string | null;
    status: SpawnAttemptStatus;
    error: string | null;
    assignmentRequired: boolean;
    result: Record<string, unknown> | null;
    createdAt: number;
    updatedAt: number;
  };
  const spawnAttemptLocks = new Map<string, Promise<unknown>>();

  function withSpawnAttemptLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = spawnAttemptLocks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run);
    spawnAttemptLocks.set(key, next);
    void next.finally(() => {
      if (spawnAttemptLocks.get(key) === next) spawnAttemptLocks.delete(key);
    }).catch(() => {});
    return next;
  }

  function buildSpawnAttemptKey(args: {
    projectId: string;
    parentThreadId: string;
    taskId: string | null;
    role: WorkerRole;
    attemptId: string;
  }): string {
    return JSON.stringify({
      projectId: args.projectId,
      parentThreadId: args.parentThreadId,
      taskId: args.taskId,
      role: args.role,
      attemptId: args.attemptId,
    });
  }

  function spawnAttemptStorageKey(key: string): string {
    return `${SPAWN_ATTEMPT_PREFIX}${Buffer.from(key, "utf8").toString("base64url")}`;
  }

  async function readSpawnAttemptByKey(key: string): Promise<SpawnAttemptRecord | null> {
    // Only a genuinely absent record (null/undefined from kv.get) may return
    // null and allow a new spawn attempt. A storage failure or a corrupt
    // record must throw: treating either as "no record" would spawn a second
    // thread for an attempt that may already have created one.
    let attemptLabel = key;
    try {
      const parsedKey = JSON.parse(key) as { attemptId?: unknown };
      if (typeof parsedKey.attemptId === "string" && parsedKey.attemptId) attemptLabel = parsedKey.attemptId;
    } catch { /* fall back to the raw key in messages */ }
    let raw: unknown;
    try {
      raw = await bb.storage.kv.get<unknown>(spawnAttemptStorageKey(key));
    } catch (error) {
      throw new Error(
        `AKS spawn attempt storage read failed for attempt ${attemptLabel}: ${messageOf(error)}. `
        + "Retry with the same attemptId after storage recovery; no new thread was spawned.",
      );
    }
    if (raw === null || raw === undefined) return null;
    const invalid = (reason: string): Error => new Error(
      `AKS spawn attempt invalid attempt record for attempt ${attemptLabel} (${reason}). `
      + "Retry with the same attemptId after storage recovery; no new thread was spawned.",
    );
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw invalid("stored value is not an object");
    }
    const record = raw as Partial<SpawnAttemptRecord>;
    if (record.version !== 1) throw invalid(`unsupported version ${String(record.version)}`);
    if (record.key !== key) throw invalid("key mismatch");
    if (
      typeof record.attemptId !== "string"
      || typeof record.projectId !== "string"
      || typeof record.parentThreadId !== "string"
      || typeof record.role !== "string"
      || typeof record.status !== "string"
    ) throw invalid("missing or invalid required fields");
    return record as SpawnAttemptRecord;
  }

  async function writeSpawnAttempt(record: SpawnAttemptRecord): Promise<void> {
    const next = { ...record, updatedAt: Date.now() };
    await bb.storage.kv.set(spawnAttemptStorageKey(record.key), next);
  }

  async function readSpawnAttemptForThread(threadId: string): Promise<SpawnAttemptRecord | null> {
    const meta = await readThreadMetadata(threadId);
    const key = typeof meta.aksSpawnAttemptKey === "string" && meta.aksSpawnAttemptKey.trim()
      ? meta.aksSpawnAttemptKey.trim()
      : "";
    if (!key) return null;
    return readSpawnAttemptByKey(key);
  }

  async function findSpawnAttemptThread(record: SpawnAttemptRecord): Promise<string | null> {
    const rowsRaw = await bb.sdk.threads.list({
      projectId: record.projectId,
      parentThreadId: record.parentThreadId,
      limit: 200,
    }) as unknown;
    const rows = Array.isArray(rowsRaw)
      ? rowsRaw
      : Array.isArray(asRecord(rowsRaw).threads)
        ? asRecord(rowsRaw).threads as unknown[]
        : [];
    const candidates = rows
      .map((row) => asRecord(row))
      .filter((row) => {
        const id = typeof row.id === "string" ? row.id : typeof row.threadId === "string" ? row.threadId : "";
        if (!id) return false;
        if (typeof row.projectId === "string" && row.projectId !== record.projectId) return false;
        if (typeof row.parentThreadId === "string" && row.parentThreadId !== record.parentThreadId) return false;
        if (typeof row.originPluginId === "string" && row.originPluginId && row.originPluginId !== bb.pluginId) return false;
        if (typeof row.deletedAt === "number" && row.deletedAt > 0) return false;
        if (record.threadId && id !== record.threadId) return false;
        return true;
      });
    if (!candidates.length) return null;
    const ids = candidates
      .map((row) => typeof row.id === "string" ? row.id : String(row.threadId ?? ""))
      .filter(Boolean);
    if (!ids.length) return null;
    const response = await bb.sdk.threads.experimental_listPluginMetadata({ threadIds: ids }) as unknown;
    const list = Array.isArray(response)
      ? response
      : Array.isArray(asRecord(response).threads)
        ? asRecord(response).threads as unknown[]
        : [];
    const matched: string[] = [];
    for (const item of list) {
      const entry = asRecord(item);
      const id = typeof entry.threadId === "string" ? entry.threadId : "";
      const meta = asRecord(entry.metadata);
      if (id && meta.aksSpawnAttemptKey === record.key) matched.push(id);
    }
    if (matched.length > 1) {
      throw new Error(
        `AKS spawn attempt ${record.attemptId} matched multiple BB threads (${matched.join(", ")}); refusing to guess.`,
      );
    }
    return matched[0] ?? null;
  }

  function spawnAttemptContextError(
    record: SpawnAttemptRecord,
    threadId: string,
    projectId: string | null,
    parentThreadId: string | null,
  ): string | null {
    if (!projectId || record.projectId !== projectId) {
      return `AKS spawn attempt ${record.attemptId} belongs to project ${record.projectId}, not ${projectId ?? "unknown"}.`;
    }
    if (record.parentThreadId !== parentThreadId) {
      return `AKS spawn attempt ${record.attemptId} belongs to parent thread ${record.parentThreadId}, not ${parentThreadId ?? "unknown"}.`;
    }
    if (record.threadId && record.threadId !== threadId) {
      return `AKS spawn attempt ${record.attemptId} is already bound to thread ${record.threadId}, not ${threadId}.`;
    }
    return null;
  }

  async function recheckMessageDispatch(): Promise<void> {
    await bb.experimental_hooks.recheck("message.dispatch");
  }

  async function assertWorkerSpawnAttemptReady(threadId: string): Promise<void> {
    const meta = await readThreadMetadataStrict(threadId);
    const key = typeof meta.aksSpawnAttemptKey === "string" && meta.aksSpawnAttemptKey.trim()
      ? meta.aksSpawnAttemptKey.trim()
      : "";
    if (!key) return;
    const record = await readSpawnAttemptByKey(key);
    if (!record) {
      throw new Error(
        `AKS worker ${threadId} has spawn attempt metadata but its attempt record is missing; refusing to use an unconfirmed worker.`,
      );
    }
    if (record.status === "failed") {
      throw new Error(
        `AKS worker ${threadId} did not start: ${record.error ?? "worker spawn attempt failed before assignment."}`,
      );
    }
    if (record.status !== "assigned") {
      throw new Error(
        `AKS worker ${threadId} has not confirmed its assignment yet (attempt ${record.attemptId}, status ${record.status}); retry aks_spawn_worker with the same attemptId.`,
      );
    }
  }

  function hasPlanCommandMention(blocks: unknown): boolean {
    if (!Array.isArray(blocks)) return false;
    return blocks.some((block) => {
      const entry = asRecord(block);
      if (entry.type !== "text" || !Array.isArray(entry.mentions)) return false;
      return entry.mentions.some((mention) => {
        const resource = asRecord(asRecord(mention).resource);
        return resource.kind === "command" && resource.name === "plan";
      });
    });
  }

  function detectExplicitAksRequest(text: string): boolean {
    const cleaned = String(text ?? "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/"[^"\n]*"/g, " ")
      .replace(/«[^»\n]*»/g, " ")
      .replace(/“[^”\n]*”/g, " ")
      .replace(/„[^“”\n]*[“”]/g, " ")
      .replace(/'[^'\n]*'/g, " ");
    return /(?:^|\s)\/aks(?:\s|$)|используй\s+aks\b/iu.test(cleaned);
  }

  type ReadOnlyMode = "plan-command" | "opencode-session";

  // Fail-closed deny-list for providers whose composer `/plan` action is only
  // a textual prompt command: BB does not switch their session into a
  // host-enforced read-only sandbox, so a strategist or read-only worker on
  // them could still execute writes (observed live on codex: `--plan` ran a
  // shell write outside the workspace). Treat them as not plan-capable until
  // the provider exposes an enforced Plan mode. This is deliberately keyed by
  // provider id because BB's provider metadata has no plan-enforcement
  // capability flag — only composerActions, which codex also advertises.
  const PROVIDERS_WITHOUT_ENFORCED_PLAN = new Set(["codex"]);

  function readOnlyModeForProvider(
    providerId: string | undefined,
    providerInfo: Record<string, unknown> | null,
  ): ReadOnlyMode | null {
    // claude-code has no server-side safety check on custom gateways like
    // ai.codegears.ru: forcing plan-command (prepending `/plan`) + auto-mode
    // makes the SDK deny Bash with "Classifier unavailable" and end the turn
    // with is_error=true. Its provider plugin enforces the permission mode
    // itself, so skip the /plan prefix for this provider.
    if (providerId === "claude-code") return null;
    if (providerId === "acp-opencode") return "opencode-session";
    if (providerId && PROVIDERS_WITHOUT_ENFORCED_PLAN.has(providerId)) return null;
    const actions = providerInfo && Array.isArray(providerInfo.composerActions)
      ? providerInfo.composerActions
      : [];
    const supportsPlan = actions.some((entry) => (
      typeof entry === "string"
        ? entry === "plan"
        : asRecord(entry).kind === "plan" || asRecord(entry).name === "plan"
    ));
    return supportsPlan ? "plan-command" : null;
  }

  function readOnlyProviderUnsupportedError(roleLabel: string, providerId: string | undefined): Error {
    return new Error(
      `AKS ${roleLabel} is read-only for code, but provider ${providerId ?? "unknown"} exposes no read-only plan mode (no composer plan action and not OpenCode). Choose a plan-capable provider on the host and retry.`,
    );
  }

  /**
   * Resolve a plan-capable provider for a read-only worker role.
   *
   * Precedence: the provider resolved from mode defaults / explicit
   * execution wins if it is plan-capable; otherwise fall back to the
   * orchestrator thread's provider (OpenCode via session option `mode=plan`),
   * then the project/worker default provider, then any plan-capable provider
   * reported by the host. Explicit host settings (`aks_worker_execution`) are
   * never silently replaced — if the resolved provider is not plan-capable the
   * caller gets `null` and throws the early, actionable error.
   */
  async function resolveReadOnlyProvider(
    configuredProviderId: string | undefined,
    currentThreadProviderId: string | undefined,
    projectId: string | undefined,
  ): Promise<string | undefined> {
    const candidates: Array<{ providerId: string | undefined; source: string }> = [
      { providerId: configuredProviderId, source: "mode-defaults" },
      { providerId: currentThreadProviderId, source: "orchestrator thread" },
    ];
    if (projectId) {
      try {
        const scoped = await readModeExecutionDefaults(projectId);
        const workerDefault = scoped.worker?.providerId;
        if (workerDefault) candidates.push({ providerId: workerDefault, source: "project worker default" });
      } catch { /* best effort */ }
    }
    // Any plan-capable provider reported by the host is a last resort.
    try {
      const providers = await bb.sdk.providers.list() as unknown as Array<Record<string, unknown>>;
      if (Array.isArray(providers)) {
        for (const entry of providers.map(asRecord)) {
          const id = typeof entry.id === "string" && entry.id ? entry.id : undefined;
          if (!id || candidates.some((c) => c.providerId === id)) continue;
          candidates.push({ providerId: id, source: "host provider catalog" });
        }
      }
    } catch { /* best effort */ }

    let tried = "";
    for (const candidate of candidates) {
      if (!candidate.providerId) continue;
      tried += ` ${candidate.providerId}(${candidate.source})`;
      const info = await providerInfoFor(candidate.providerId).catch(() => null);
      if (hasPlanMode(candidate.providerId, info)) {
        bb.log.warn(
          `AKS read-only worker: selected provider is not plan-capable, falling back to ${candidate.providerId} (${candidate.source}); tried:${tried}`,
        );
        return candidate.providerId;
      }
    }
    bb.log.warn(`AKS read-only worker: no plan-capable provider found; tried:${tried}`);
    return undefined;
  }

  function providerOptionsNotReported(error: unknown): boolean {
    return /has not reported any session options/i.test(messageOf(error));
  }

  function hasPlanMode(
    providerId: string | undefined,
    providerInfo: Record<string, unknown> | null,
  ): boolean {
    if (providerInfo && providerInfo.available === false) return false;
    return readOnlyModeForProvider(providerId, providerInfo) !== null;
  }

  async function threadProviderId(threadId: string, hint?: unknown): Promise<string | undefined> {
    if (typeof hint === "string" && hint.trim()) return hint.trim();
    try {
      const thread = asRecord(await bb.sdk.threads.get({ threadId }) as unknown);
      return typeof thread.providerId === "string" && thread.providerId.trim()
        ? thread.providerId.trim()
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Set a live OpenCode session's Plan option, or require Plan on the first
   * cold start. BB's ACP bridge must confirm the staged requirement before it
   * prompts; failures reject the mode change instead of falling back to an
   * invalid /plan command mention.
   */
  async function enforceOpenCodePlanSession(
    threadId: string,
    state: Pick<ThreadModeState, "mode" | "role">,
    providerId: string | undefined,
    providerInfo: Record<string, unknown> | null,
  ): Promise<void> {
    const roleLabel = state.mode === "worker" ? `worker role ${state.role}` : state.mode;
    if (!policyForState(state).readOnlyCode) {
      throw new Error(
        `AKS ${roleLabel} is not read-only; OpenCode Plan session options are allowed only for planner, verifier and researcher.`,
      );
    }
    if (!hasPlanMode(providerId, providerInfo)) {
      throw readOnlyProviderUnsupportedError(roleLabel, providerId);
    }
    const threads = bb.sdk.threads as unknown as { update?: (args: Record<string, unknown>) => Promise<unknown> };
    if (typeof threads.update !== "function") {
      throw new Error(
        `AKS ${roleLabel} read-only mode requires provider session options, but this BB SDK does not expose threads.update; refusing to run without provider-enforced read-only mode.`,
      );
    }
    try {
      await threads.update({ threadId, sessionOptions: { mode: "plan" } });
    } catch (error) {
      if (providerOptionsNotReported(error)) {
        if (!hasPlanMode(providerId, providerInfo)) {
          throw readOnlyProviderUnsupportedError(roleLabel, providerId);
        }
        try {
          // A cold thread has no native session options to patch yet. This
          // request stages a requirement, not a claim that Plan is active.
          await threads.update({ threadId, initialOpenCodePlan: true });
          return;
        } catch (initialError) {
          throw new Error(
            `AKS ${roleLabel} could not require read-only Plan on the first OpenCode session for thread ${threadId}: ${messageOf(initialError)}`,
          );
        }
      }
      throw new Error(
        `AKS ${roleLabel} could not enter provider read-only Plan mode for thread ${threadId}: ${messageOf(error)}`,
      );
    }
  }

  async function providerPlanState(threadId: string): Promise<"plan" | "unreported" | "not-plan" | "unknown"> {
    const threads = bb.sdk.threads as unknown as {
      experimental_headState?: (args: { threadId: string }) => Promise<unknown>;
    };
    if (typeof threads.experimental_headState !== "function") return "unknown";
    try {
      const head = asRecord(await threads.experimental_headState({ threadId }));
      if (head.sessionOptions === null || (Array.isArray(head.sessionOptions) && head.sessionOptions.length === 0)) {
        return "unreported";
      }
      if (!Array.isArray(head.sessionOptions)) return "unknown";
      const modeOption = head.sessionOptions.map((entry) => asRecord(entry)).find((entry) => entry.id === "mode");
      if (!modeOption) return "not-plan";
      return (modeOption.pendingValue ?? modeOption.value) === "plan" ? "plan" : "not-plan";
    } catch (error) {
      bb.log.warn(`AKS could not read provider plan mode for thread ${threadId}: ${messageOf(error)}`);
      return "unknown";
    }
  }

  async function stageColdOpenCodePlan(threadId: string): Promise<boolean> {
    // The BB server only accepts this requirement before the first session,
    // and its bridge confirms native Plan before sending the prompt. No
    // observed live Build session can pass this branch.
    const threads = bb.sdk.threads as unknown as { update?: (args: Record<string, unknown>) => Promise<unknown> };
    if (typeof threads.update !== "function") return false;
    try {
      await threads.update({ threadId, initialOpenCodePlan: true });
      return true;
    } catch (error) {
      bb.log.warn(`AKS could not stage initial OpenCode Plan for ${threadId}: ${messageOf(error)}`);
      return false;
    }
  }

  async function currentThreadState(threadId: string): Promise<ThreadModeState> {
    return parseThreadMetadata(await readThreadMetadataStrict(threadId));
  }

  async function ensureToolAllowed(toolName: string, ctx: { threadId: string }): Promise<ThreadModeState> {
    const state = await currentThreadState(ctx.threadId);
    if (!toolsForState(state).includes(toolName)) {
      if (state.mode === "off") {
        throw new Error(`AKS mode is off for thread ${ctx.threadId}. Enable AKS in the composer or call aks_mode_enter; tool ${toolName} is unavailable.`);
      }
      throw new Error(`Tool ${toolName} is not available for AKS mode ${state.mode}${state.role ? ` (${state.role})` : ""}.`);
    }
    return state;
  }

  async function requireOrchestrator(ctx: { threadId: string }): Promise<ThreadModeState> {
    const state = await currentThreadState(ctx.threadId);
    if (state.mode !== "orchestrator") {
      throw new Error(`AKS orchestrator mode is required for this tool (thread ${ctx.threadId} is ${state.mode}${state.role ? `/${state.role}` : ""}).`);
    }
    return state;
  }

  function duplicateProjectGroups(projects: DashboardData["projects"]) {
    const groups = new Map<string, Array<{ id: string; name: string; path: string | null }>>();
    const add = (key: string, project: DashboardData["projects"][number]) => {
      const list = groups.get(key) ?? [];
      list.push({ id: project.id, name: project.name, path: project.path });
      groups.set(key, list);
    };
    for (const project of projects) {
      if (project.path) add(`path:${normalizePath(project.path)}`, project);
      if (project.name.trim()) add(`name:${project.name.trim().toLowerCase()}`, project);
    }
    const seen = new Set<string>();
    const result: Array<{ key: string; projectIds: string[]; names: string[] }> = [];
    for (const [key, list] of groups) {
      const unique = [...new Map(list.map((entry) => [entry.id, entry])).values()];
      if (unique.length < 2) continue;
      const signature = unique.map((entry) => entry.id).sort().join("|");
      if (seen.has(signature)) continue;
      seen.add(signature);
      result.push({
        key,
        projectIds: unique.map((entry) => entry.id),
        names: unique.map((entry) => entry.name),
      });
    }
    return result;
  }

  async function projectsBindingAction(
    input: {
      projectId?: string;
      externalProjectId?: string;
      action?: "list" | "bind" | "rebind" | "dedupe" | "reconcile";
      aksProjectId?: string;
      dryRun?: boolean;
    },
    signal?: AbortSignal,
  ) {
    const action = input.action ?? "list";
    try {
      if (action === "list") {
        const dashboard = await buildDashboard(signal);
        const rawProjects = await (bb.sdk.projects.list() as Promise<unknown[]>).catch(() => []);
        return {
          ok: true,
          action,
          message: "",
          projects: dashboard.projects,
          bbProjects: normalizeBbProjectList(rawProjects),
          duplicates: duplicateProjectGroups(dashboard.projects),
        };
      }
      if (!input.projectId && !input.externalProjectId) {
        throw new Error("projectId is required for bind/rebind/dedupe");
      }
      await requireReady();
      const target = await hostTarget();
      const config = await bb.sdk.system.config() as { serverId?: string };
      if (!config.serverId) throw new Error("BB server identity is unavailable");
      const lookupId = input.projectId ?? input.externalProjectId!;
      const project = await bbProjectContext(lookupId);
      const externalProjectId = input.externalProjectId ?? project.id;
      const aksProjectId = input.aksProjectId?.trim() || project.aksProjectId;
      const baseRequest = {
        serverId: config.serverId,
        externalProjectId,
        projectName: project.name,
        path: project.path,
        remote: project.remote,
        code: project.code,
        domains: project.domains,
        aksProjectId,
      };
      const callHost = async (
        operation: "project_bind" | "project_rebind" | "project_reconcile",
        extra: Record<string, unknown>,
      ) => {
        const response = await host.call(
          "knowledge",
          {
            home: target.home,
            request: omitUndefined({
              ...baseRequest,
              operation,
              input: omitUndefined(extra),
            }),
          } as never,
          {
            hostId: target.hostId,
            ...(signal ? { signal } : {}),
          },
        );
        return response.result;
      };
      if (action === "dedupe" || action === "reconcile") {
        const result = await callHost(
          "project_reconcile",
          omitUndefined({
            aksProjectId: input.aksProjectId?.trim() || undefined,
            preferredPath: project.path,
            dryRun: input.dryRun,
          }),
        ) as Record<string, unknown> | null;
        const payload = asRecord(result);
        const targetProject = asRecord(payload.target);
        const counts = asRecord(payload.counts);
        const memories = Number(counts.memories ?? 0) || 0;
        const tasks = Number(counts.tasks ?? 0) || 0;
        const archivedCount = Number(counts.archived ?? (Array.isArray(payload.archived) ? payload.archived.length : 0)) || 0;
        const targetLabel = `${targetProject.code ? `${String(targetProject.code)} ` : ""}${String(targetProject.name ?? payload.to ?? "?")} (${String(targetProject.id ?? payload.to ?? "?")})`;
        const actions = Array.isArray(payload.actions) ? payload.actions : [];
        const conflicts = (Array.isArray(payload.conflicts) ? payload.conflicts : [])
          .map((entry) => String(asRecord(entry).projectId ?? asRecord(entry).taskId ?? "?"));
        const skippedActions = actions
          .filter((entry) => asRecord(entry).type === "skip")
          .map((entry) => String(asRecord(entry).projectId ?? asRecord(entry).from ?? "?"));
        const attention = [...new Set([...conflicts, ...skippedActions])];
        const skippedText = attention.length
          ? `; требуют внимания: ${attention.join(", ")}`
          : "";
        const message = input.dryRun
          ? `Проверка: перенести память ${memories}, задачи ${tasks} → ${targetLabel}; архивировать дублей: ${archivedCount}${skippedText}`
          : `Дубль убран: перенесено память ${memories}, задачи ${tasks} → ${targetLabel}`
            + `${archivedCount ? `; архивировано дублей: ${archivedCount}` : ""}${skippedText}`;
        if (!input.dryRun) {
          projectBindingCache.clear();
          invalidateProjectSnapshots();
        }
        return {
          ok: true,
          action,
          message,
          projects: [],
          bbProjects: [],
          duplicates: [],
          result,
        };
      }
      const operation: "project_bind" | "project_rebind" = action === "bind" ? "project_bind" : "project_rebind";
      const result = await callHost(
        operation,
        omitUndefined({ aksProjectId, dryRun: input.dryRun }),
      ) as Record<string, unknown> | null;
      const payload = asRecord(result);
      const to = payload.to ?? asRecord(payload.resolved).id ?? aksProjectId ?? null;
      const message = input.dryRun
        ? `Проверка привязки: ${to ? String(to) : "цель не выбрана"}`
        : `Привязка обновлена: ${String(payload.from ?? "—")} → ${String(to ?? "—")}`;
      if (!input.dryRun) projectBindingCache.clear();
      return {
        ok: true,
        action,
        message,
        projects: [],
        bbProjects: [],
        duplicates: [],
        result,
      };
    } catch (error) {
      return {
        ok: false,
        action,
        message: messageOf(error),
        projects: [],
        bbProjects: [],
        duplicates: [],
      };
    }
  }

  let skillTextCache: string | undefined;
  async function runProjectReconcile(
    input: { projectId?: string | null; all?: boolean; dryRun?: boolean },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    await requireReady();
    const target = await hostTarget();
    const config = await bb.sdk.system.config() as { serverId?: string };
    if (!config.serverId) throw new Error("BB server identity is unavailable");
    let request: Record<string, unknown>;
    if (input.all) {
      const projects = await (bb.sdk.projects.list() as Promise<unknown[]>).catch(() => []);
      const preferredPaths: Record<string, string> = {};
      for (const item of projects) {
        const record = asRecord(item);
        if (typeof record.id !== "string" || !record.id) continue;
        const path = firstProjectSourcePath(record);
        if (path) preferredPaths[record.id] = path;
      }
      request = {
        operation: "project_reconcile",
        input: omitUndefined({ all: true, dryRun: input.dryRun, preferredPaths }),
      };
    } else {
      const projectId = input.projectId?.trim();
      if (!projectId) throw new Error("projectId is required for project reconcile");
      const project = await bbProjectContext(projectId);
      request = omitUndefined({
        operation: "project_reconcile",
        serverId: config.serverId,
        externalProjectId: projectId,
        path: project.path,
        input: omitUndefined({ preferredPath: project.path, dryRun: input.dryRun }),
      });
    }
    const response = await host.call(
      "knowledge",
      { home: target.home, request } as never,
      { hostId: target.hostId, ...(signal ? { signal } : {}) },
    );
    const report = asRecord(response.result);
    if (!input.dryRun) {
      projectBindingCache.clear();
      invalidateProjectSnapshots();
      const totals = asRecord(report.totals);
      const changed = (Number(totals.archived ?? 0) + Number(totals.memories ?? 0) + Number(totals.tasks ?? 0)) > 0;
      if (changed) publishDashboardChanged();
    }
    return report;
  }
  async function readSkillText(): Promise<string> {
    if (skillTextCache !== undefined) return skillTextCache;
    for (const candidate of [
      new URL("../skills/aks-memory/SKILL.md", import.meta.url),
      new URL("./skills/aks-memory/SKILL.md", import.meta.url),
    ]) {
      try {
        skillTextCache = await readFile(candidate, "utf8");
        return skillTextCache;
      } catch { /* try next candidate */ }
    }
    skillTextCache = "";
    return "";
  }

  const registeredToolNames: string[] = [];
  const registeredToolInstructions = new Map<string, string>();

  async function contextStats(
    recallMaxTokens: number,
    historyMaxTokens: number,
  ): Promise<DashboardData["context"]> {
    const skillText = await readSkillText();
    const summary = skillSummaryFromText(skillText);
    const toolInstructionsChars = [...registeredToolInstructions.values()]
      .reduce((sum, value) => sum + value.length, 0);
    const skillSummaryTokens = Math.ceil(summary.length / 4);
    const toolInstructionsTokens = Math.ceil(toolInstructionsChars / 4);
    const modeStates: Array<{ key: string; state: ThreadModeState }> = [
      { key: "off", state: parseThreadMetadata({ aksMode: "off" }) },
      { key: "strategist", state: parseThreadMetadata({ aksMode: "strategist" }) },
      { key: "orchestrator", state: parseThreadMetadata({ aksMode: "orchestrator" }) },
      ...WORKER_ROLES.map((role) => ({
        key: `worker:${role}`,
        state: parseThreadMetadata({ aksMode: "worker", aksRole: role }),
      })),
    ];
    const modes = Object.fromEntries(modeStates.map(({ key, state }) => {
      const tools = toolsForState(state);
      const toolChars = tools.reduce(
        (sum, name) => sum + (registeredToolInstructions.get(name)?.length ?? 0),
        0,
      );
      const blockChars = renderMissingInstructionBlocks([], [
        coreInstructionBlock(),
        modeInstructionBlock(state),
      ]).length;
      const chars = blockChars + toolChars;
      return [key, {
        tools,
        toolCount: tools.length,
        instructionsChars: chars,
        instructionsTokens: Math.ceil(chars / 4),
      }];
    }));
    const maxModeTokens = Math.max(0, ...Object.values(modes).map((mode) => mode.instructionsTokens));
    return {
      skillName: PLUGIN_SKILL_NAME,
      skillChars: skillText.length,
      skillTokens: Math.ceil(skillText.length / 4),
      skillSummaryChars: summary.length,
      skillSummaryTokens,
      toolCount: registeredToolNames.length,
      toolNames: [...registeredToolNames],
      toolInstructionsChars,
      toolInstructionsTokens,
      alwaysOnTokens: skillSummaryTokens + maxModeTokens,
      recallMaxTokens,
      historyMaxTokens,
      modes,
    };
  }

  function decorateProjects(
    hostProjects: HostProject[],
    bbProjectsRaw: unknown[],
    serverId: string,
  ): DashboardData["projects"] {
    const bbProjects = bbProjectsRaw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        id: typeof item.id === "string" ? item.id : null,
        name: typeof item.name === "string" ? item.name : "",
        gitRemoteUrl: typeof item.gitRemoteUrl === "string" ? item.gitRemoteUrl : null,
        sources: Array.isArray(item.sources)
          ? item.sources.map((source) => {
              const path = source && typeof source === "object" && "path" in source
                ? normalizePath((source as { path?: unknown }).path)
                : null;
              return path;
            }).filter((path): path is string => Boolean(path))
          : [],
      }));
    const byId = new Map(bbProjects.filter((project) => project.id).map((project) => [project.id!, project]));
    const byPath = new Map<string, (typeof bbProjects)[number]>();
    for (const project of bbProjects) {
      for (const path of project.sources) {
        if (!byPath.has(path)) byPath.set(path, project);
      }
    }
    return hostProjects.map((hostProject) => {
      const { bindings, ...rest } = hostProject;
      const binding = bindings.find((item) => item.serverId === serverId);
      const bbProject = (binding ? byId.get(binding.externalProjectId) : null)
        ?? (hostProject.path ? byPath.get(normalizePath(hostProject.path) ?? "") : null)
        ?? null;
      const remote = bbProject?.gitRemoteUrl || hostProject.remote || null;
      const link = repoLink(remote);
      return {
        ...rest,
        bbProjectId: bbProject?.id ?? null,
        bbProjectName: bbProject?.name || null,
        bound: Boolean(binding),
        gitRemoteUrl: bbProject?.gitRemoteUrl ?? null,
        repoUrl: link?.url ?? null,
        repoLabel: link?.label ?? null,
      };
    }).sort((a, b) =>
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      || (b.memoryCount + b.taskCount) - (a.memoryCount + a.taskCount)
      || a.name.localeCompare(b.name));
  }

  function emptyHostDashboard(): HostDashboard {
    return {
      storage: { memoryDb: "", historyDb: "", memoryDbBytes: 0, historyDbBytes: 0, totalBytes: 0 },
      config: {
        language: "ru",
        semantic: false,
        retentionDays: 180,
        recallLimit: 5,
        recallMaxTokens: 600,
        historyLimit: 5,
        historyMaxTokens: 800,
        projectsRoot: "~/Projects",
        mcp: false,
        agents: [],
      },
      counts: {
        projects: 0,
        projectsActive: 0,
        projectsCoded: 0,
        memories: 0,
        memoriesActive: 0,
        memoriesProposed: 0,
        memoriesDisputed: 0,
        memoriesArchived: 0,
        tasks: 0,
        tasksByStatus: {},
        skills: 0,
        skillsActive: 0,
        skillsDraft: 0,
      },
      history: { sessions: 0, turns: 0, lastTurnAt: null },
      memoryTypes: [],
      memoryScopes: [],
      projects: [],
      tasks: [],
      memories: [],
      skills: [],
    };
  }

  type RouterStatSkill = { name: string; status?: string; description?: string | null; category?: string };
  type RouterProject = { bbProjectId?: string | null };

  async function computeSkillsRouterStats(
    skills: RouterStatSkill[],
    projects: RouterProject[],
  ): Promise<DashboardData["skillsRouterStats"]> {
    const managed = skills.filter((skill) => skill.status === "active");
    const skillChars = (skill: RouterStatSkill) => skill.name.length + String(skill.description ?? "").length + 4;
    const managedChars = managed.reduce((sum, skill) => sum + skillChars(skill), 0);
    const managedTokens = Math.max(1, Math.ceil(managedChars / 4));
    const categories = new Set(managed.map((skill) => skill.category).filter(Boolean)).size;
    const categoryCount = Math.max(1, categories);
    // A project-scoped BB catalog may omit the managed skills, especially while
    // the router is on. Use it only to count additional names, never as the
    // denominator of savings from the managed AKS catalog.
    const allNames = new Set(managed.map((skill) => skill.name.trim().toLowerCase()));
    const baselineTokens = managedTokens;
    try {
      const projectId = projects.find((project) => project.bbProjectId)?.bbProjectId;
      const skillsArea = (bb.sdk as unknown as {
        skills?: { list?: (args: { projectId: string; environmentId: string | null }) => Promise<{ skills?: Array<{ name?: string }> }> };
      }).skills;
      if (projectId && typeof skillsArea?.list === "function") {
        const result = await skillsArea.list({ projectId, environmentId: null });
        for (const skill of Array.isArray(result?.skills) ? result.skills : []) {
          const name = String(skill.name ?? "").trim().toLowerCase();
          if (name && name !== "skill-router") allNames.add(name);
        }
      }
    } catch { /* fall back to the AKS catalog when BB skills are unavailable */ }
    const totalSkills = allNames.size;
    const routerOverheadTokens = 42 + 350 + 260 + Math.round(managedTokens / categoryCount);
    const savingsTokens = Math.max(0, managedTokens - routerOverheadTokens);
    const savingsPercent = baselineTokens > 0 ? Math.round((savingsTokens / baselineTokens) * 100) : 0;
    return {
      totalSkills,
      managedSkills: managed.length,
      baselineTokens,
      managedTokens,
      routerOverheadTokens,
      savingsTokens,
      savingsPercent,
      categories,
    };
  }

  async function buildDashboard(signal?: AbortSignal): Promise<DashboardData> {
    const values = await settings.get();
    const settingsView = settingsPublic(values);
    const activationState = await ensureActivation();
    const activation = publicStatus(activationState);
    let hostData = emptyHostDashboard();
    let bbProjects: unknown[] = [];
    let serverId = "";
    let loadError: string | null = null;
    let prompts: DashboardData["prompts"] = {
      available: false,
      error: "AKS is not ready",
      total: 0,
      unique: 0,
      withAttachments: 0,
      items: [],
    };

    if (activationState.state === "ready") {
      try {
        const config = await bb.sdk.system.config() as {
          serverId?: string;
          primaryHostId?: string | null;
        };
        serverId = config.serverId ?? "";
        const selectedHost = values.memoryHostId.trim() || config.primaryHostId?.trim() || "";
        if (!selectedHost) throw new Error("No memory host is selected");
        const home = values.aksHome.trim() || undefined;
        const [hostResponse, projectResult, promptResult] = await Promise.all([
          host.call(
            "knowledge",
            { home, request: { operation: "dashboard" } },
            { hostId: selectedHost, ...(signal ? { signal } : {}) },
          ),
          (bb.sdk.projects.list() as Promise<unknown[]>).catch((error) => {
            bb.log.warn(`dashboard projects unavailable: ${messageOf(error)}`);
            return [];
          }),
          (bb.sdk.experimental_promptHistory.list({
            limit: 200,
            ...(signal ? { signal } : {}),
          }) as Promise<unknown>).catch((error) => ({ error })),
        ]);
        hostData = hostResponse.result as HostDashboard;
        bbProjects = Array.isArray(projectResult) ? projectResult : [];
        prompts = buildPrompts(
          promptResult,
          bbProjects as Array<{ id?: unknown; name?: unknown }>,
        );
      } catch (error) {
        loadError = messageOf(error);
        prompts = {
          available: false,
          error: loadError,
          total: 0,
          unique: 0,
          withAttachments: 0,
          items: [],
        };
      }
    }

    const decoratedProjects = decorateProjects(hostData.projects, bbProjects, serverId);
    const decoratedById = new Map(decoratedProjects.map((project) => [project.id, project]));
    const skills = hostData.skills.map((skill) => {
      const source = skill as typeof skill & { projectId?: string | null; projectName?: string | null; path?: string | null };
      const matched = source.projectId ? decoratedById.get(source.projectId) : null;
      return {
        ...skill,
        bbProjectId: matched?.bbProjectId ?? null,
      };
    });
    return {
      generatedAt: new Date().toISOString(),
      activation,
      settings: settingsView,
      assistantIds: WORKER_ROLES,
      modeDefaults: await modeExecutionDefaults(),
      loadError,
      storage: hostData.storage,
      config: hostData.config,
      counts: hostData.counts,
      history: hostData.history,
      memoryTypes: hostData.memoryTypes,
      memoryScopes: hostData.memoryScopes,
      projects: decoratedProjects,
      tasks: hostData.tasks,
      memories: hostData.memories,
      skills,
      skillsRouterStats: await computeSkillsRouterStats(skills, decoratedProjects),
      prompts,
      context: await contextStats(
        hostData.config.recallMaxTokens,
        hostData.config.historyMaxTokens,
      ),
    };
  }

  // BB calls agents.configure synchronously. Refresh the host snapshot on
  // activation, after writes and periodically for external CLI changes.
  const catalogSchema = z.object({
    disabled: z.array(z.string()),
    projects: z.array(z.object({ id: z.string(), disabled: z.array(z.string()) })),
    assistants: z.record(z.string(), z.custom<Assistant>()).optional(),
    owners: z.record(z.string(), z.string()),
  });
  let catalog: z.infer<typeof catalogSchema> | undefined;
  let generation = 0;
  async function refreshModules() {
    const revision = ++generation;
    const { serverId } = await bb.sdk.system.config() as { serverId?: string };
    const next = catalogSchema.parse(await globalKnowledge({ operation: "module_catalog", serverId }));
    if (revision === generation) {
      catalog = next;
      if (next.assistants) useAssistantDelivery(next.assistants);
    }
  }

  function disabledModules(projectId?: string | null) {
    return new Set(catalog?.projects.find(item => item.id === projectId)?.disabled ?? catalog?.disabled);
  }

  function toolEnabled(name: string, disabled: Set<string>) {
    const owner = catalog?.owners[name] ?? ({
      aks_skills: "skills", aks_strategy: "strategy", aks_plan: "strategy", aks_decision: "strategy",
      aks_cycle: "cycles", aks_task_metrics: "quality", aks_tracker_resolve_conflict: "integrations",
      aks_project_status: "tasks", aks_project_adopt: "tasks", aks_project_reconcile: "tasks",
      aks_mode_enter: "orchestrator",
    } as Record<string, string>)[name] ?? (name.startsWith("aks_worker_") || name === "aks_spawn_worker" ? "orchestrator" : "");
    return !disabled.has(owner);
  }

  async function manageModules(input: z.infer<typeof moduleRequest>) {
    const result = moduleResponse.parse(await globalKnowledge({ operation: "modules", input: omitUndefined(input) }));
    if (!input.preview) await refreshModules();
    return result;
  }

  async function globalKnowledge(
    request: Record<string, unknown> & { operation: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    await requireReady();
    const target = await hostTarget();
    const response = await host.call(
      "knowledge",
      {
        home: target.home,
        request: omitUndefined(request),
      } as never,
      {
        hostId: target.hostId,
        ...(signal ? { signal } : {}),
      },
    );
    return response.result;
  }

  // Background tracker-sync drain: at most one worker call runs at a time
  // (in-process chain); the DB claim in the core is the second line of defence
  // against duplicate execution. Fire-and-forget: callers never await this.
  let trackerSyncWorkerChain: Promise<void> = Promise.resolve();
  const trackerSyncWorkerQueued = new Set<string>();
  function queueTrackerSyncWorker(jobId?: number): void {
    const key = jobId !== undefined ? `job:${jobId}` : "all";
    if (trackerSyncWorkerQueued.has(key)) return;
    trackerSyncWorkerQueued.add(key);
    trackerSyncWorkerChain = trackerSyncWorkerChain.then(async () => {
      try {
        await globalKnowledge({
          operation: "tracker_sync_worker",
          input: jobId !== undefined ? { jobId } : {},
        });
      } catch (error) {
        bb.log.warn(`tracker sync worker failed: ${messageOf(error)}`);
      } finally {
        trackerSyncWorkerQueued.delete(key);
      }
    });
  }

  async function knowledge(
    request: Record<string, unknown> & { operation: string },
    context: {
      projectId?: string | null;
      threadId?: string | null;
      signal?: AbortSignal;
      taskId?: string;
    },
  ): Promise<unknown> {
    await requireReady();
    const projectId = context.projectId ?? null;
    if (!projectId) {
      throw new Error(
        "AKS requires an active project context. Open a thread in a project or pass --project <id>.",
      );
    }
    const [target, config, project] = await Promise.all([
      hostTarget(),
      bb.sdk.system.config() as Promise<{ serverId?: string }>,
      bbProjectContext(projectId),
    ]);
    if (!config.serverId) throw new Error("BB server identity is unavailable");
    const threadId = context.threadId ?? undefined;
    const workspacePath = await threadWorkspacePath(threadId);
    const state = threadId ? await currentThreadState(threadId) : null;
    if (request.operation === "strategy_file_write" && (!allowsStrategyWrite(state) || context.taskId)) {
      throw new Error("Strategy writes require a current strategist thread without a task binding.");
    }
    const taskId = resolveCanonicalTaskId(state, context.taskId);
    const role = state?.mode === "strategist"
      ? "strategist"
      : state?.mode === "orchestrator"
        ? "orchestrator"
        : state?.mode === "worker" && state.role
          ? state.role
          : undefined;
    const response = await host.call(
      "knowledge",
      {
        home: target.home,
        request: omitUndefined({
          ...request,
          serverId: config.serverId,
          externalProjectId: projectId,
          projectName: project.name || projectId,
          path: project.path ?? request.path,
          remote: project.remote ?? request.remote,
          code: project.code ?? request.code,
          domains: project.domains ?? request.domains,
          aksProjectId: request.aksProjectId ?? project.aksProjectId,
          workspacePath,
          threadId,
          taskId,
          role,
        }),
      } as never,
      {
        hostId: target.hostId,
        ...(context.signal ? { signal: context.signal } : {}),
      },
    );
    return response.result;
  }

  const strategyProposalLocks = new Map<string, Promise<void>>();

  function serializeStrategyProposal(threadId: string, run: () => Promise<void>): Promise<void> {
    const previous = strategyProposalLocks.get(threadId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run).finally(() => {
      if (strategyProposalLocks.get(threadId) === next) strategyProposalLocks.delete(threadId);
    });
    strategyProposalLocks.set(threadId, next);
    return next;
  }

  // A grant belongs to one dispatch in this host process. A restart loses
  // pending grants, so an old idle notification cannot authorize a write.
  type PlanDispatch = { projectId: string; providerId: string; afterSeq: number; blocks: unknown };
  const pendingStrategyDispatch = new Map<string, PlanDispatch>();

  async function completedStrategyTurn(threadId: string, grant: PlanDispatch, reply: string) {
    let afterSeq = grant.afterSeq;
    let requestId: string | null = null;
    let turnId: string | null = null;
    let assistantText: string | null = null;
    let completed = false;
    for (;;) {
      const rows = await bb.sdk.threads.events.list({ threadId, afterSeq, order: "asc", limit: 100,
        types: ["client/turn/requested", "turn/input/accepted", "item/completed", "turn/completed"] });
      for (const row of rows) {
        if (row.seq <= afterSeq || completed) return null;
        afterSeq = row.seq;
        if (row.type === "client/turn/requested") {
          if (requestId || row.data.initiator !== "user" || !isDeepStrictEqual(row.data.input, grant.blocks)) return null;
          requestId = row.data.requestId;
        } else if (row.type === "turn/input/accepted") {
          if (!requestId || turnId || row.data.clientRequestId !== requestId || row.scope.kind !== "turn") return null;
          turnId = row.scope.turnId;
        } else {
          if (!turnId || row.scope.kind !== "turn" || row.scope.turnId !== turnId) return null;
          if (row.type === "item/completed" && row.data.item.type === "agentMessage") assistantText = row.data.item.text;
          if (row.type === "turn/completed") completed = row.data.status === "completed";
          if (row.type === "turn/completed" && !completed) return null;
        }
      }
      if (rows.length < 100) return completed && assistantText === reply ? turnId : null;
    }
  }

  async function recordStrategyProposalState(threadId: string, record: Record<string, unknown>): Promise<void> {
    try {
      await updateThreadMetadata(threadId, { set: { aksStrategyProposalLast: record } });
    } catch (error) {
      bb.log.warn(`AKS could not record strategy proposal state for thread ${threadId}: ${messageOf(error)}`);
    }
  }

  // The strategist runs in a provider-enforced read-only Plan session. The
  // model cannot write files through tools there, so it returns the complete
  // STRATEGY.md text in one explicit versioned proposal block. This trusted
  // host handler is the separate narrow write step: it verifies the thread is
  // still the strategist of its own project, then lets AKS runtime re-check
  // the role and write only <project root>/STRATEGY.md.
  async function applyStrategyProposal(
    thread: Record<string, unknown>,
    lastAssistantText: string | null,
    grant: PlanDispatch | undefined,
  ): Promise<void> {
    const threadId = typeof thread.id === "string" ? thread.id.trim() : "";
    if (!threadId) return;
    const meta = await readThreadMetadataStrict(threadId);
    const state = parseThreadMetadata(meta);
    if (state.mode !== "strategist") return;
    if (state.taskId) {
      const error = `Strategist thread ${threadId} has an unexpected task binding (${state.taskId}); refusing strategy write.`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error,
        at: new Date().toISOString(),
      });
      bb.log.warn(error);
      return;
    }
    const parsed = parseStrategyProposal(lastAssistantText);
    if (parsed.kind === "none") return;
    if (parsed.kind === "invalid") {
      const error = `Invalid strategy proposal in thread ${threadId}: ${parsed.reason}`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error,
        at: new Date().toISOString(),
      });
      bb.log.warn(error);
      return;
    }
    const projectId = typeof thread.projectId === "string" ? thread.projectId.trim() : "";
    if (!projectId) {
      const error = `Strategy proposal in thread ${threadId} has no project binding.`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error,
        at: new Date().toISOString(),
      });
      bb.log.warn(error);
      return;
    }
    let currentProjectId = "";
    try {
      const current = asRecord(await bb.sdk.threads.get({ threadId }) as unknown);
      currentProjectId = typeof current.projectId === "string" ? current.projectId.trim() : "";
    } catch (error) {
      const message = `Cannot verify project for strategy proposal in thread ${threadId}: ${messageOf(error)}`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error: message,
        digest: parsed.digest,
        at: new Date().toISOString(),
      });
      bb.log.warn(message);
      return;
    }
    if (!currentProjectId || currentProjectId !== projectId) {
      const error = `Strategy proposal project ${projectId} does not match thread ${threadId} project ${currentProjectId || "(missing)"}.`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error,
        digest: parsed.digest,
        at: new Date().toISOString(),
      });
      bb.log.warn(error);
      return;
    }
    if (disabledModules(projectId).has("strategy")) {
      const error = `AKS strategy module is disabled for project ${projectId}; refusing STRATEGY.md write.`;
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error,
        digest: parsed.digest,
        at: new Date().toISOString(),
      });
      bb.log.warn(error);
      return;
    }
    if (!grant || grant.projectId !== projectId || grant.providerId !== thread.providerId || !lastAssistantText) return;
    const turnId = await completedStrategyTurn(threadId, grant, lastAssistantText);
    if (!turnId || pendingStrategyDispatch.get(threadId) !== grant) return;
    pendingStrategyDispatch.delete(threadId);
    try {
      const result = asRecord(await knowledge({
        operation: "strategy_file_write",
        input: { content: parsed.content },
      }, { projectId, threadId }));
      const path = typeof result.path === "string" && result.path.trim() ? result.path.trim() : "STRATEGY.md";
      const bytes = typeof result.bytes === "number"
        ? result.bytes
        : Buffer.byteLength(parsed.content, "utf8");
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "written",
        path,
        bytes,
        digest: parsed.digest,
        projectId,
        turnId,
        at: new Date().toISOString(),
      });
    } catch (error) {
      const message = messageOf(error);
      await recordStrategyProposalState(threadId, {
        schema: STRATEGY_PROPOSAL_SCHEMA,
        status: "rejected",
        error: message,
        digest: parsed.digest,
        projectId,
        turnId,
        at: new Date().toISOString(),
      });
      bb.log.warn(`AKS strategy proposal rejected for thread ${threadId}: ${message}`);
    }
  }

  async function listWorkerThreads(
    parentThreadId: string,
    projectId?: string | null,
    signal?: AbortSignal,
  ): Promise<Array<{
    threadId: string;
    title: string | null;
    status: string | null;
    role: string | null;
    taskId: string | null;
    mode: string | null;
    hasPendingInteraction: boolean;
  }>> {
    try {
      const rows = await bb.sdk.threads.list({
        parentThreadId,
        limit: 50,
        ...(projectId ? { projectId } : {}),
        ...(signal ? { signal } : {}),
      }) as unknown;
      if (!Array.isArray(rows)) return [];
      const entries = rows as Array<Record<string, unknown>>;
      const ids = entries
        .map((row) => typeof row.id === "string" ? row.id : typeof row.threadId === "string" ? row.threadId : "")
        .filter(Boolean);
      const metaById = new Map<string, Record<string, unknown>>();
      if (ids.length) {
        try {
          const response = await bb.sdk.threads.experimental_listPluginMetadata({
            threadIds: ids,
            ...(signal ? { signal } : {}),
          }) as unknown;
          const list = Array.isArray(response)
            ? response
            : response && typeof response === "object" && Array.isArray((response as { threads?: unknown }).threads)
              ? (response as { threads: unknown[] }).threads
              : [];
          for (const item of list) {
            const entry = asRecord(item);
            if (typeof entry.threadId === "string" && entry.metadata && typeof entry.metadata === "object") {
              metaById.set(entry.threadId, entry.metadata as Record<string, unknown>);
            }
          }
        } catch { /* metadata is supplementary */ }
      }
      return entries.map((row) => {
        const id = typeof row.id === "string" ? row.id : String(row.threadId ?? "");
        const meta = metaById.get(id) ?? {};
        const title = typeof row.title === "string"
          ? row.title
          : typeof row.titleFallback === "string"
            ? row.titleFallback
            : null;
        return {
          threadId: id,
          title,
          status: typeof row.status === "string" ? row.status : null,
          role: typeof meta.aksRole === "string" ? meta.aksRole : null,
          taskId: typeof meta.aksTaskId === "string" ? meta.aksTaskId : null,
          mode: typeof meta.aksMode === "string" ? meta.aksMode : null,
          hasPendingInteraction: row.hasPendingInteraction === true,
        };
      }).filter((row) => row.threadId);
    } catch {
      return [];
    }
  }

  async function currentExecutionFor(threadId: string): Promise<WorkerExecution | null> {
    try {
      const resolved = await bb.sdk.threads.defaultExecutionOptions({ threadId }) as Record<string, unknown> | null;
      if (!resolved) return null;
      return parseExecution({
        providerId: resolved.providerId,
        model: resolved.model,
        reasoningLevel: resolved.reasoningLevel,
        serviceTier: resolved.serviceTier,
      });
    } catch {
      return null;
    }
  }

  async function buildProjectState(projectId: string, threadId?: string | null, signal?: AbortSignal): Promise<ProjectState> {
    const modeDefaults = await modeExecutionDefaults(projectId);
    const assistantRoles = WORKER_ROLES.map(id => ({id, caste: assistants[id]!.caste, boundaries: assistants[id]!.boundaries, readOnlyCode: assistants[id]!.readOnlyCode}));
    let project: ProjectState = { assistantRoles, id: projectId, name: projectId, path: null, hostId: null, modeDefaults };
    try {
      const contextProject = await bbProjectContext(projectId);
      project = {
        id: projectId,
        name: contextProject.name,
        assistantRoles,
        path: contextProject.path ?? null,
        hostId: contextProject.hostId ?? null,
        modeDefaults,
      };
    } catch { /* project lookup is best effort */ }
    try {
      const statusResult = await knowledge(
        { operation: "project_status", input: {} },
        { projectId, threadId, signal },
      );
      const statusObj = asRecord(statusResult);
      const hostProject = asRecord(statusObj.project);
      const health = asRecord(statusObj.health);
      return {
        ...project,
        name: typeof hostProject.name === "string" && hostProject.name ? hostProject.name : project.name,
        aksProjectId: typeof hostProject.id === "string" ? hostProject.id : null,
        code: typeof hostProject.code === "string" ? hostProject.code : null,
        path: typeof hostProject.path === "string" ? hostProject.path : project.path,
        modeDefaults,
        bbProjectId: projectId,
        duplicates: Array.isArray(statusObj.duplicates)
          ? (statusObj.duplicates as Array<Record<string, unknown>>).map((entry) => ({
            id: typeof entry.id === "string" ? entry.id : "",
            name: typeof entry.name === "string" ? entry.name : "",
            code: typeof entry.code === "string" ? entry.code : null,
          })).filter((entry) => entry.id)
          : [],
        quality: {
          hasQualityFile: Boolean(health.hasQualityFile),
          qualityFile: typeof health.qualityFile === "string" ? health.qualityFile : null,
          adopted: Boolean(health.adopted),
          gates: asRecord(health.gates) as Record<string, unknown>,
          warnings: Array.isArray(health.warnings) ? health.warnings.map(String) : [],
        },
      };
    } catch {
      return project;
    }
  }

  async function buildThreadState(threadId: string, signal?: AbortSignal): Promise<z.infer<typeof threadStateSchema>> {
    const meta = await readThreadMetadata(threadId);
    const state = parseThreadMetadata(meta);
    let thread: Record<string, unknown> | null = null;
    try {
      const raw = await bb.sdk.threads.get({ threadId, ...(signal ? { signal } : {}) }) as unknown;
      thread = asRecord(raw);
    } catch { /* thread lookup is best effort */ }
    const projectId = typeof thread?.projectId === "string" && thread.projectId.trim() ? thread.projectId : null;
    let project: z.infer<typeof threadStateSchema>["project"] = null;
    let activeTasks: z.infer<typeof threadStateSchema>["activeTasks"] = [];
    if (projectId) {
      const [projectResult, tasksResult] = await Promise.allSettled([
        buildProjectState(projectId, threadId, signal),
        knowledge({ operation: "task_list", input: {} }, { projectId, threadId, signal }),
      ]);
      project = projectResult.status === "fulfilled"
        ? projectResult.value
        : { id: projectId, name: projectId, path: null };
      if (tasksResult.status === "fulfilled") {
        const taskRows = Array.isArray(tasksResult.value)
          ? tasksResult.value
          : Array.isArray(asRecord(tasksResult.value).tasks)
            ? asRecord(tasksResult.value).tasks as unknown[]
            : [];
        activeTasks = taskRows
          .map((row) => asRecord(row))
          .filter((row) => typeof row.id === "string" && ["planned", "in_progress", "blocked"].includes(String(row.status ?? "")))
          .map((row) => ({
            id: String(row.id),
            description: String(row.description ?? ""),
            status: String(row.status ?? ""),
            role: typeof row.role === "string" ? row.role : null,
            assignee: typeof row.assignee === "string" ? row.assignee : null,
          }));
      }
    }
    const workerThreads = await listWorkerThreads(threadId, projectId, signal);
    const currentExecution = await currentExecutionFor(threadId);
    const policy = policyForState(state);
    return {
      threadId,
      mode: state.mode,
      role: state.role,
      taskId: state.taskId,
      readOnlyCode: policy.readOnlyCode,
      readOnlyMemory: policy.readOnlyMemory,
      readOnlyMode: typeof meta.aksReadOnlyMode === "string" ? meta.aksReadOnlyMode : null,
      project,
      activeTasks,
      workerThreads,
      executionDefaults: parseExecution(meta.aksWorkerExecution),
      currentExecution,
    };
  }

  async function historyTool(
    input: {
      query?: string;
      brief?: boolean;
      limit?: number;
      maxTokens?: number;
      days?: number;
    },
    context: {
      projectId?: string | null;
      threadId?: string | null;
      signal?: AbortSignal;
    },
  ): Promise<string> {
    const result = await knowledge(
      { operation: "history", input: omitUndefined(input) },
      context,
    ) as { text?: string };
    const lines = [result.text ?? "Nothing found."];
    const query = input.query?.trim();
    if (query) {
      const projectId = context.projectId;
      try {
        const limitPerGroup = Math.min(50, Math.max(1, input.limit ?? 5));
        const search = await bb.sdk.threads.search({
          query,
          limitPerGroup,
          ...(context.signal ? { signal: context.signal } : {}),
        });
        const groups = [search.active, search.archived];
        const matched = groups.flatMap((group) => group.results)
          .filter((item) => item.thread.projectId === projectId);
        const partial = groups.some((group) => group.total > group.results.length || group.totalCapped);
        lines.push("", "BB conversations (filtered to this project):");
        if (matched.length === 0) {
          lines.push(partial
            ? "No matching BB conversations in this project on the returned page. BB search is not project-filtered and the page was partial."
            : "No matching BB conversations in this project.");
        } else {
          for (const item of matched) {
            const title = item.thread.title || item.thread.id;
            const snippet = item.matches?.[0]?.text ?? "";
            lines.push(`- ${title} — ${snippet.slice(0, 240)} (thread:${item.thread.id})`);
          }
          if (partial) {
            lines.push("Note: BB search returned a partial page without a project filter; results may be incomplete.");
          }
        }
      } catch (error) {
        lines.push("", `BB conversation search unavailable: ${messageOf(error)}`);
      }
    }
    return bounded(lines.join("\n"));
  }

  type SkillAiTarget = "skill" | "description" | "body";

  function stripOuterCodeFence(value: string): string {
    const trimmed = value.trim();
    const match = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
    return match ? (match[1] ?? "").trim() : trimmed;
  }

  function normalizeSkillAiMarkers(value: string): string {
    return value.replace(/<<<\s*aks_([a-z]+)\s*>>>/gi, (_match, name: string) => `<<<AKS_${name.toUpperCase()}>>>`);
  }

  function markerValue(value: string, marker: string): string | null {
    const start = value.indexOf(marker);
    if (start < 0) return null;
    const rest = value.slice(start + marker.length);
    const end = rest.search(/<<<AKS_(?:DESCRIPTION|BODY|END)>>>/);
    return (end >= 0 ? rest.slice(0, end) : rest).trim();
  }

  function parseSkillAiOutput(
    raw: string,
    target: SkillAiTarget,
    limits: { descriptionMax: number; bodyMax: number },
  ): { description?: string; body?: string } {
    const normalized = normalizeSkillAiMarkers(raw.trim());
    let description = target === "description" || target === "skill"
      ? markerValue(normalized, "<<<AKS_DESCRIPTION>>>")
      : null;
    let body = target === "body" || target === "skill"
      ? markerValue(normalized, "<<<AKS_BODY>>>")
      : null;

    if (target === "description" && description === null) {
      description = stripOuterCodeFence(normalized);
    }
    if (target === "body" && body === null) {
      body = stripOuterCodeFence(normalized);
    }
    if (target === "skill" && (!description || !body)) {
      try {
        const start = normalized.indexOf("{");
        const end = normalized.lastIndexOf("}");
        if (start >= 0 && end > start) {
          const parsed = asRecord(JSON.parse(normalized.slice(start, end + 1)));
          if (!description && typeof parsed.description === "string") description = parsed.description.trim();
          if (!body && typeof parsed.body === "string") body = parsed.body.trim();
        }
      } catch { /* fall through to the format error */ }
    }
    if ((target === "skill" && (!description || !body))
      || (target === "description" && !description)
      || (target === "body" && !body)) {
      throw new Error(
        "Агент вернул ответ в неожиданном формате: не найдены маркеры <<<AKS_DESCRIPTION>>> и <<<AKS_BODY>>>. Попробуйте ещё раз.",
      );
    }
    const result: { description?: string; body?: string } = {};
    if (description) {
      const cleaned = stripOuterCodeFence(description).replace(/^(["'«»])([\s\S]*)\1$/, "$2").trim();
      if (!cleaned) throw new Error("Агент вернул пустое описание навыка. Попробуйте ещё раз.");
      if (cleaned.length > limits.descriptionMax) {
        throw new Error(`Агент вернул описание длиннее ${limits.descriptionMax} символов. Попробуйте ещё раз.`);
      }
      if (!/Use (?:when|before|after|for|to)\b|Используй/i.test(cleaned)) {
        throw new Error("Агент вернул описание без триггера «Use when…» или «Используй…». Попробуйте ещё раз.");
      }
      result.description = cleaned;
    }
    if (body) {
      const cleaned = stripOuterCodeFence(body);
      if (cleaned.length < 40) {
        throw new Error("Агент вернул слишком короткую процедуру навыка (нужно не меньше 40 символов). Попробуйте ещё раз.");
      }
      if (cleaned.length > limits.bodyMax) {
        throw new Error(`Агент вернул процедуру длиннее допустимых ${limits.bodyMax} символов. Попробуйте ещё раз.`);
      }
      result.body = cleaned;
    }
    const combined = (result.description?.length ?? 0) + (result.body?.length ?? 0);
    if (combined > 8000) {
      throw new Error("Агент вернул описание и процедуру длиннее общего лимита 8000 символов. Попробуйте ещё раз.");
    }
    return result;
  }

  function buildSkillAiPrompt(
    input: {
      target: SkillAiTarget;
      name?: string;
      description?: string;
      body?: string;
      skillScope?: "global" | "project";
    },
    limits: { descriptionMax: number; bodyMax: number },
  ): string {
    return renderSkillAiPrompt(input, limits);
  }

  async function generateSkillAiUpdate(
    input: {
      target: SkillAiTarget;
      name?: string;
      description?: string;
      body?: string;
      skillScope?: "global" | "project";
      projectId?: string;
      threadId?: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    message: string;
    target: SkillAiTarget;
    description?: string;
    body?: string;
    providerId?: string | null;
    model?: string | null;
  }> {
    let projectId = input.projectId?.trim() || undefined;
    let environment: Record<string, unknown> = { type: "project-default" };
    if (input.threadId) {
      try {
        const thread = asRecord(await bb.sdk.threads.get({
          threadId: input.threadId,
          ...(signal ? { signal } : {}),
        }) as unknown);
        if (!projectId && typeof thread.projectId === "string" && thread.projectId.trim()) {
          projectId = thread.projectId.trim();
        }
        const environmentId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
        if (environmentId) environment = { type: "reuse", environmentId };
      } catch { /* project and environment fall back to the explicit target */ }
    }
    if (!projectId) {
      try {
        const listed = await bb.sdk.projects.list() as unknown;
        const first = Array.isArray(listed) && listed.length ? asRecord(listed[0]) : {};
        if (typeof first.id === "string" && first.id.trim()) projectId = first.id.trim();
      } catch { /* explicit error below */ }
    }
    if (!projectId) {
      throw new Error("Не удалось определить проект BB для ИИ-обновления навыка.");
    }
    const defaults = await modeExecutionDefaults(input.skillScope === "project" ? projectId : undefined);
    let execution: WorkerExecution | null = defaults.worker ?? null;
    if ((!execution?.providerId || !execution?.model) && input.threadId) {
      const current = await currentExecutionFor(input.threadId);
      if (current?.providerId && current.model) execution = current;
    }
    const limits = { descriptionMax: 180, bodyMax: 8000 };
    const prompt = buildSkillAiPrompt(input, limits);
    const spawnArgs: Record<string, unknown> = {
      projectId,
      environment,
      title: `AKS · ИИ-обновление навыка${input.name?.trim() ? ` ${input.name.trim()}` : ""}`,
      visibility: "hidden",
      prompt,
      pluginMetadata: { aksMode: "off", aksAiHelper: true },
      ...(input.threadId ? { parentThreadId: input.threadId, parentNotifications: "off" } : {}),
    };
    if (execution?.providerId) spawnArgs.providerId = execution.providerId;
    if (execution?.model) spawnArgs.model = execution.model;
    if (execution?.reasoningLevel) spawnArgs.reasoningLevel = execution.reasoningLevel;
    if (execution?.serviceTier) spawnArgs.serviceTier = execution.serviceTier;

    let helperThreadId = "";
    try {
      const spawned = asRecord(await bb.sdk.threads.spawn(spawnArgs as never));
      helperThreadId = typeof spawned.id === "string"
        ? spawned.id
        : typeof spawned.threadId === "string"
          ? spawned.threadId
          : "";
      if (!helperThreadId) throw new Error("BB не вернул идентификатор служебного диалога агента.");
      try {
        await bb.sdk.threads.wait({
          threadId: helperThreadId,
          status: "idle",
          timeoutMs: 120_000,
          ...(signal ? { signal } : {}),
        } as never);
      } catch (error) {
        try {
          const thread = asRecord(await bb.sdk.threads.get({ threadId: helperThreadId }) as unknown);
          if (thread.status === "error") {
            throw new Error("Агент завершил обновление навыка с ошибкой. Попробуйте ещё раз или проверьте настройки модели.");
          }
        } catch (inner) {
          if (inner instanceof Error && inner.message.includes("Агент завершил")) throw inner;
        }
        throw new Error(`Агент не успел завершить обновление навыка: ${messageOf(error)}`);
      }
      const rawOutput = await bb.sdk.threads.output({ threadId: helperThreadId } as never) as unknown;
      const output = typeof rawOutput === "string"
        ? rawOutput
        : (() => {
          const record = asRecord(rawOutput);
          return typeof record.output === "string"
            ? record.output
            : typeof record.text === "string"
              ? record.text
              : "";
        })();
      if (!output.trim()) throw new Error("Агент вернул пустой ответ.");
      const parsed = parseSkillAiOutput(output, input.target, limits);
      const modelLabel = execution?.providerId && execution?.model
        ? ` (${execution.providerId} / ${execution.model})`
        : "";
      const verb = input.target === "description"
        ? "Описание обновлено агентом"
        : input.target === "body"
          ? "Содержимое обновлено агентом"
          : "Навык обновлён агентом";
      return {
        ok: true,
        message: `${verb}${modelLabel}. Изменения не сохранены — проверьте и нажмите «Сохранить».`,
        target: input.target,
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.body !== undefined ? { body: parsed.body } : {}),
        ...(execution?.providerId ? { providerId: execution.providerId } : {}),
        ...(execution?.model ? { model: execution.model } : {}),
      };
    } finally {
      if (helperThreadId) {
        try {
          const threads = bb.sdk.threads as unknown as {
            delete?: (args: { threadId: string }) => Promise<unknown>;
          };
          if (typeof threads.delete === "function") {
            await threads.delete.call(bb.sdk.threads, { threadId: helperThreadId });
          }
        } catch (error) {
          bb.log.warn(`AKS AI helper cleanup failed: ${messageOf(error)}`);
        }
      }
    }
  }

  bb.rpc.register(rpcContract, {
    activation_status: async () => publicStatus(await ensureActivation()),
    activation_refresh: async () => publicStatus(await ensureActivation({ force: true })),
    dashboard: async (_input, context) => buildDashboard(context?.experimental_signal),
    thread_system_context: async (input, context) => {
      const signal = context?.experimental_signal;
      const empty = { available: false, systemInstructionsTokens: null, threadId: input.threadId ?? null };
      const readSystemInstructions = async (threadId: string) => {
        const result = await bb.sdk.threads.context({
          threadId,
          ...(signal ? { signal } : {}),
        });
        const entries = result.usage?.snapshot?.categories.flatMap((category) => category.entries) ?? [];
        const matching = entries.filter((entry) => entry.label.trimStart().startsWith("<system_instructions>"));
        return {
          found: matching.length > 0,
          tokens: matching.reduce((sum, entry) => sum + entry.tokens, 0),
        };
      };
      try {
        if (input.threadId) {
          const found = await readSystemInstructions(input.threadId);
          return found.found
            ? { available: true, systemInstructionsTokens: found.tokens, threadId: input.threadId }
            : empty;
        }
        const listed = await bb.sdk.threads.list({
          limit: 8,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(signal ? { signal } : {}),
        });
        for (const thread of Array.isArray(listed) ? listed.slice(0, 5) : []) {
          const threadId = typeof thread?.id === "string" ? thread.id : null;
          if (!threadId) continue;
          const found = await readSystemInstructions(threadId);
          if (found.found) {
            return { available: true, systemInstructionsTokens: found.tokens, threadId };
          }
        }
        return empty;
      } catch {
        return empty;
      }
    },
    settings_update: async (input) => {
      const next = await settings.experimental_set(input);
      const activation = await ensureActivation({ force: true });
      return {
        settings: settingsPublic(next),
        activation: publicStatus(activation),
      };
    },
    aks_mode_defaults_update: async (input) => {
      const defaults = await saveModeExecutionDefaults(input.defaults, input.projectId);
      safeRealtimePublish("dashboard-changed", {});
      return { ok: true, defaults };
    },
    modules: manageModules,
    aks_mode_defaults_project: async (input) => {
      await bbProjectContext(input.projectId);
      const overrides = await readModeExecutionDefaults(input.projectId);
      return { overrides, defaults: mergeModeExecutionDefaults(await modeExecutionDefaults(), overrides) };
    },
    skills_router_update: async (input) => {
      const next = await settings.experimental_set({ skillsRouterEnabled: input.enabled });
      const report = await globalKnowledge({
        operation: "skills_router_update",
        input: { enabled: input.enabled },
      });
      return {
        ok: true,
        enabled: input.enabled,
        message: input.enabled
          ? "Роутер навыков включён: каталог скрыт, агенту доступен skill-router"
          : "Роутер навыков выключен: глобальные навыки восстановлены",
        report,
        settings: settingsPublic(next),
      };
    },
    graph: async (input, context) => (
      await globalKnowledge({ operation: "graph", input }, context?.experimental_signal)
    ) as GraphData,
    semantic_status: async (_input, context) => (
      await globalKnowledge({ operation: "semantic_status", input: {} }, context?.experimental_signal)
    ) as SemanticStatus,
    semantic_update: async (input, context) => (
      await globalKnowledge({ operation: "semantic_update", input }, context?.experimental_signal)
    ) as SemanticStatus,
    semantic_reindex: async (input, context) => (
      await globalKnowledge({ operation: "semantic_reindex", input }, context?.experimental_signal)
    ) as { model: string; indexed: number; skipped: number; errors: Array<{ memory_id: number; error: string }>; total: number },
    planning_state: async (input, context) => {
      const signal = context?.experimental_signal;
      const projectContext = { projectId: input.projectId, signal };
      const [strategies, plans, cycles, cycleStatus, decisions] = await Promise.all([
        knowledge({ operation: "strategy_list", input: {} }, projectContext),
        knowledge({ operation: "plan_list", input: {} }, projectContext),
        knowledge({ operation: "cycle_list", input: {} }, projectContext),
        knowledge({ operation: "cycle_status", input: {} }, projectContext),
        knowledge({ operation: "decision_list", input: { all: true } }, projectContext),
      ]);
      return {
        projectId: input.projectId,
        strategies: Array.isArray(strategies) ? strategies : [],
        plans: Array.isArray(plans) ? plans : [],
        cycles: Array.isArray(cycles) ? cycles : [],
        cycleStatus: asRecord(cycleStatus) && Object.keys(asRecord(cycleStatus)).length
          ? cycleStatus as z.infer<typeof cycleStatusRecordSchema>
          : null,
        decisions: Array.isArray(decisions) ? decisions : [],
      } as PlanningState;
    },
    planning_action: async (input, context) => {
      try {
        const result = await knowledge(
          { operation: input.action, input: input.input },
          { projectId: input.projectId, signal: context?.experimental_signal },
        );
        if (input.action === "cycle_budget_set") {
          const budget = asRecord(result);
          return { ok: true, message: `Лимит сохранён: ${String(budget.taskId)} — ${String(budget.used)}/${String(budget.maxCycles)}, осталось ${String(budget.remaining)}` };
        }
        const messages: Record<string, string> = {
          strategy_create: "Стратегия создана",
          plan_create: "План создан",
          cycle_start: "Цикл запущен",
          cycle_close: "Цикл закрыт",
          decision_create: "Решение создано",
          decision_resolve: "Решение принято",
          decision_reopen: "Решение переоткрыто",
        };
        return { ok: true, message: messages[input.action] ?? "Сохранено" };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    memory_update: async (input, context) => {
      try {
        const result = await knowledge(
          {
            operation: "memory_update",
            input: {
              id: input.id,
              text: input.text,
              expectedRevision: input.expectedRevision,
            },
          },
          { projectId: input.projectId, signal: context?.experimental_signal },
        ) as Record<string, unknown>;
        const stored = asRecord(asRecord(result)?.memory ?? result);
        const memory = {
          id: Number(stored.id ?? input.id),
          title: String(stored.title ?? input.text.split(/(?<=[.!?])\s+/)[0]?.slice(0, 90) ?? input.text),
          body: String(stored.body ?? input.text),
          status: String(stored.status ?? "active"),
          revision: Number(stored.revision ?? input.expectedRevision + 1),
        };
        safeRealtimePublish("dashboard-changed", { at: Date.now() });
        return { ok: true, message: "Запись памяти сохранена", memory };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    memory_delete: async (input, context) => {
      try {
        await knowledge(
          {
            operation: "memory_delete",
            input: { id: input.id, expectedRevision: input.expectedRevision },
          },
          { projectId: input.projectId, signal: context?.experimental_signal },
        );
        safeRealtimePublish("dashboard-changed", { at: Date.now() });
        return { ok: true, message: "Запись памяти удалена" };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    skills_sync: async (input, context) => {
      try {
        const report = await globalKnowledge(
          { operation: "skills_sync", input },
          context?.experimental_signal,
        ) as {
          ok?: boolean;
          installed?: Array<{ name?: string }>;
          updated?: Array<{ name?: string }>;
          kept?: unknown[];
          conflicts?: unknown[];
          errors?: string[];
        };
        const parts = [
          `установлено ${report.installed?.length ?? 0}`,
          `обновлено ${report.updated?.length ?? 0}`,
          `актуально ${report.kept?.length ?? 0}`,
        ];
        if (report.conflicts?.length) parts.push(`конфликтов ${report.conflicts.length}`);
        if (report.errors?.length) parts.push(`ошибок ${report.errors.length}`);
        return {
          ok: report.ok !== false,
          message: `Синхронизация навыков: ${parts.join(", ")}${report.errors?.length ? ` — ${report.errors.join("; ")}` : ""}`,
          installed: report.installed ?? [],
          updated: report.updated ?? [],
          kept: report.kept ?? [],
          errors: report.errors ?? [],
        };
      } catch (error) {
        return { ok: false, message: messageOf(error), installed: [], updated: [], kept: [], errors: [messageOf(error)] };
      }
    },
    projects_binding: async (input, context) => projectsBindingAction(input, context?.experimental_signal),
    skills_transition: async (input, context) => {
      try {
        await globalKnowledge(
          { operation: "skills_transition", input },
          context?.experimental_signal,
        );
        return {
          ok: true,
          message: input.action === "promote"
            ? `Навык ${input.name} активирован`
            : `Навык ${input.name} перемещён в архив`,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    skills_draft: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "skills_draft", input: { ...input, source: "bb-ui" } },
          context?.experimental_signal,
        ) as { errors?: string[]; name?: string; existed?: boolean };
        if (result.errors?.length) {
          return { ok: false, message: result.errors.join("; ") };
        }
        return {
          ok: true,
          message: `Черновик навыка ${result.name} ${result.existed ? "обновлён" : "создан"}`,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    skills_ai_update: async (input, context) => {
      try {
        return await generateSkillAiUpdate(input, context?.experimental_signal);
      } catch (error) {
        return { ok: false, message: messageOf(error), target: input.target };
      }
    },
    skills_get: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "skills_get", input: { name: input.name, includeDraft: input.includeDraft === true } },
          context?.experimental_signal,
        ) as { skill?: unknown; content?: string } | null;
        if (!result) {
          return { ok: false, message: `Активный навык не найден: ${input.name}` };
        }
        return {
          ok: true,
          ...(result.skill !== undefined ? { skill: result.skill } : {}),
          ...(typeof result.content === "string" ? { content: result.content } : {}),
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    project_skills_get: async (input, context) => {
      try {
        const result = await knowledge(
          { operation: "project_skill_get", input: { name: input.name } },
          { projectId: input.projectId, signal: context?.experimental_signal },
        ) as { skill?: unknown; content?: string } | null;
        if (!result) {
          return { ok: false, message: `Проектный навык не найден: ${input.name}` };
        }
        return {
          ok: true,
          ...(result.skill !== undefined ? { skill: result.skill } : {}),
          ...(typeof result.content === "string" ? { content: result.content } : {}),
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    project_skills_draft: async (input, context) => {
      try {
        const result = await knowledge(
          {
            operation: "project_skill_draft",
            input: {
              name: input.name,
              description: input.description,
              body: input.body,
              source: "bb-ui",
            },
          },
          { projectId: input.projectId, signal: context?.experimental_signal },
        ) as { errors?: string[]; skill?: { name?: string }; existed?: boolean } | null;
        if (result?.errors?.length) {
          return { ok: false, message: result.errors.join("; ") };
        }
        const name = result?.skill?.name ?? input.name;
        return {
          ok: true,
          message: result?.existed
            ? `Проектный навык ${name} обновлён`
            : `Проектный навык ${name} сохранён (черновик)`,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    skills_search_online: async (input, context) => {
      const query = input.query.trim();
      const searchUrl = skillsShSearchUrl(query);
      try {
        const result = await globalKnowledge(
          { operation: "skills_search", input: { query, online: true } },
          context?.experimental_signal,
        ) as {
          local?: unknown[];
          online?: { output?: string; error?: string; skipped?: boolean; reason?: string } | null;
        } | null;
        const online = result?.online ?? null;
        if (online?.error) {
          return {
            ok: false,
            message: `Не удалось выполнить поиск на skills.sh: ${online.error}`,
            query,
            searchUrl,
            items: [],
            result,
          };
        }
        const output = typeof online?.output === "string" ? online.output : "";
        const items: SkillsShSearchItem[] = parseSkillsShSearchOutput(output);
        const message = items.length > 0
          ? `Найдено на skills.sh: ${items.length}${online?.skipped ? ` (${online.reason ?? "поиск пропущен"})` : ""}`
          : online?.skipped
            ? `Поиск на skills.sh пропущен: ${online.reason ?? "offline"}`
            : "На skills.sh ничего не найдено";
        return {
          ok: true,
          message,
          query,
          searchUrl,
          items,
          result,
        };
      } catch (error) {
        return {
          ok: false,
          message: `Не удалось выполнить поиск на skills.sh: ${messageOf(error)}`,
          query,
          searchUrl,
          items: [],
        };
      }
    },
    aks_thread_state: async (input, context) => buildThreadState(input.threadId, context?.experimental_signal),
    project_state: async (input, context) => buildProjectState(input.projectId, null, context?.experimental_signal),
    aks_thread_mode: async (input, context) => {
      const normalized = normalizeModeRole(input.mode, input.role);
      const set: Record<string, unknown> = { aksMode: normalized.mode };
      const remove: string[] = [];
      if (normalized.mode === "worker") {
        set.aksRole = normalized.role ?? DEFAULT_WORKER_ROLE;
      } else {
        remove.push("aksRole");
      }
      if (normalized.mode === "off") remove.push("aksTaskId");
      let readOnlyMode: ReadOnlyMode | null = null;
      if (requiresPlanMode(normalized)) {
        const roleLabel = normalized.mode === "worker" ? `worker role ${normalized.role}` : normalized.mode;
        const providerId = await threadProviderId(input.threadId);
        const providerInfo = await providerInfoFor(providerId);
        readOnlyMode = readOnlyModeForProvider(providerId, providerInfo);
        if (!readOnlyMode) throw readOnlyProviderUnsupportedError(roleLabel, providerId);
        if (readOnlyMode === "opencode-session") {
          await enforceOpenCodePlanSession(input.threadId, normalized, providerId, providerInfo);
        }
      }
      if (readOnlyMode) set.aksReadOnlyMode = readOnlyMode;
      else remove.push("aksReadOnlyMode");
      await updateThreadMetadata(input.threadId, { set, remove });
      safeRealtimePublish("aks-thread-state", {
        threadId: input.threadId,
        mode: normalized.mode,
        role: normalized.mode === "worker" ? set.aksRole : null,
        readOnlyMode,
      });
      return {
        ok: true,
        state: await buildThreadState(input.threadId, context?.experimental_signal),
      };
    },
    aks_thread_pending_state: async (input) => {
      const pending = await readPendingThreadMode(input.projectId, input.intentId);
      if (pending) return pending.state;
      return {
        projectId: input.projectId,
        mode: "off" as const,
        role: null,
        updatedAt: null,
      };
    },
    aks_thread_pending_mode: async (input) => {
      const state = await setPendingThreadMode(input.projectId, input.mode, input.role, input.intentId);
      safeRealtimePublish("aks-thread-state", {
        projectId: input.projectId,
        mode: state.mode,
        role: state.role,
        updatedAt: state.updatedAt,
      });
      return { ok: true, state };
    },
    aks_worker_execution: async (input, context) => {
      const meta = await readThreadMetadata(input.threadId);
      let next = parseExecution(meta.aksWorkerExecution);
      const hasUpdate = ["providerId", "model", "reasoningLevel", "serviceTier"]
        .some((key) => (input as Record<string, unknown>)[key] !== undefined);
      if (hasUpdate) {
        const merged: WorkerExecution = { ...(next ?? {}) };
        for (const key of ["providerId", "model", "reasoningLevel", "serviceTier"] as const) {
          const value = input[key];
          if (value === undefined) continue;
          if (value === null) delete merged[key];
          else merged[key] = value;
        }
        next = Object.keys(merged).length ? merged : null;
        if (next) await updateThreadMetadata(input.threadId, { set: { aksWorkerExecution: next } });
        else await updateThreadMetadata(input.threadId, { remove: ["aksWorkerExecution"] });
        safeRealtimePublish("aks-thread-state", { threadId: input.threadId, executionDefaults: next });
      }
      return {
        executionDefaults: next,
        currentExecution: await currentExecutionFor(input.threadId),
      };
    },
    project_skills_sync: async (input, context) => {
      try {
        let projectId = input.projectId?.trim() || null;
        let threadId = input.threadId?.trim() || null;
        if (!projectId && threadId) {
          try {
            const thread = asRecord(await bb.sdk.threads.get({ threadId }) as unknown);
            if (typeof thread.projectId === "string" && thread.projectId.trim()) projectId = thread.projectId;
          } catch { /* handled below */ }
        }
        if (!projectId) throw new Error("projectId or a threadId with a project is required");
        const result = await knowledge(
          { operation: "project_skills_sync", input: omitUndefined({ dryRun: input.dryRun }) },
          { projectId, threadId, signal: context?.experimental_signal },
        );
        const report = asRecord(result);
        const countOf = (key: string) => Array.isArray(report[key]) ? (report[key] as unknown[]).length : 0;
        return {
          ok: true,
          message: `Навыки проекта синхронизированы: symlink'ов удалено ${countOf("removedSymlinks")}, зарегистрировано ${countOf("registered")}, обновлено ${countOf("updated")}, удалено ${countOf("removed")}`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    project_adopt: async (input, context) => {
      try {
        let projectId = input.projectId?.trim() || null;
        let threadId = input.threadId?.trim() || null;
        if (!projectId && threadId) {
          try {
            const thread = asRecord(await bb.sdk.threads.get({ threadId }) as unknown);
            if (typeof thread.projectId === "string" && thread.projectId.trim()) projectId = thread.projectId;
          } catch { /* handled below */ }
        }
        if (!projectId) throw new Error("projectId or a threadId with a project is required");
        let healedNote = "";
        try {
          const values = await settings.get();
          if (values.autoHealProjects) {
            const report = await runProjectReconcile({ projectId }, context?.experimental_signal);
            const healed = asRecord(report.counts);
            const memories = Number(healed.memories ?? 0) || 0;
            const tasks = Number(healed.tasks ?? 0) || 0;
            const archived = Number(healed.archived ?? 0) || 0;
            if (memories || tasks || archived) {
              healedNote = `; авто-исправление: перенесено память ${memories}, задачи ${tasks}, архивировано дублей ${archived}`;
            }
          }
        } catch { /* auto-heal is best effort; adopt reports its own errors */ }
        const prompts = await collectProjectPromptTexts(bb.sdk, projectId, context?.experimental_signal).catch(() => []);
        const result = await knowledge(
          { operation: "project_adopt", input: { prompts } },
          { projectId, threadId, signal: context?.experimental_signal },
        );
        const report = asRecord(result);
        const quality = asRecord(report.quality);
        const gates = asRecord(quality.gates);
        const skillsSync = asRecord(report.skillsSync);
        const analysis = asRecord(report.skillAnalysis);
        const listCount = (source: Record<string, unknown>, key: string) =>
          Array.isArray(source[key]) ? (source[key] as unknown[]).length : 0;
        const calls = Array.isArray(report.docs) ? report.docs : [];
        const createdDocs = calls.filter((item) => asRecord(item).action === "created").length;
        const qualityAction = String(quality.action ?? "kept");
        const qualityPart = qualityAction === "created"
          ? "quality.yml создан"
          : qualityAction === "updated"
            ? "quality.yml дополнен"
            : "quality.yml актуален";
        const promptsScanned = typeof analysis.promptsScanned === "number" ? analysis.promptsScanned : prompts.length;
        const needs = listCount(analysis, "needs");
        const drafts = Array.isArray(analysis.draftsCreated) ? analysis.draftsCreated.map(String) : [];
        const historyPart = needs > 0
          ? `история: проверено промптов ${promptsScanned}, потребностей в навыках ${needs}${drafts.length ? `, черновики: ${drafts.join(", ")}` : ""}`
          : `история: проверено промптов ${promptsScanned}, новых потребностей в навыках не найдено`;
        const message = [
          "AKS внедрён в проект",
          qualityPart,
          `гейты TDD=${gates.tdd ? "да" : "нет"} · DoR=${gates.dor ? "да" : "нет"} · DoD=${gates.dod ? "да" : "нет"}`,
          `${createdDocs ? `файлов проекта создано ${createdDocs}; ` : ""}навыки проекта: зарегистрировано ${listCount(skillsSync, "registered")}, обновлено ${listCount(skillsSync, "updated")}`,
          historyPart,
        ].join("; ") + healedNote;
        return { ok: true, message, result };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    project_skills_transition: async (input, context) => {
      try {
        await knowledge(
          { operation: "project_skill_transition", input: { name: input.name, action: input.action } },
          { projectId: input.projectId, signal: context?.experimental_signal },
        );
        return {
          ok: true,
          message: input.action === "promote"
            ? `Проектный навык ${input.name} активирован`
            : `Проектный навык ${input.name} перемещён в архив`,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_status: async (input, context) => (
      await globalKnowledge({ operation: "tracker_status", input }, context?.experimental_signal)
    ) as TrackerStatusData,
    tracker_conflicts: async (input, context) => (
      await globalKnowledge({ operation: "tracker_conflicts", input }, context?.experimental_signal)
    ) as TrackerConflictsData,
    tracker_sync: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_sync", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        const jobId = typeof result.jobId === "number" ? result.jobId : undefined;
        if (jobId !== undefined) queueTrackerSyncWorker(jobId);
        const pending = typeof result.pending === "number" ? ` (pending ${result.pending})` : "";
        return {
          ok: true,
          message: `Синхронизация поставлена в очередь (job #${jobId ?? "—"}); результат появится после обработки${pending}`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_cloud_read: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_cloud_read", input },
          context?.experimental_signal,
        );
        return { ok: true, message: "Тестовая запись прочитана", result };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_test: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_test", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        const user = asRecord(result.user);
        const label = String(user.displayName ?? user.name ?? "—");
        return { ok: true, message: `Соединение установлено: ${label}`, result };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_resolve: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_resolve", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        const conflict = asRecord(result.conflict);
        const resolution = String(conflict.resolution ?? input.choice);
        return {
          ok: true,
          message: `Конфликт #${input.conflictId} разрешён (${resolution})`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_bind: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_bind", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        const binding = asRecord(result.binding);
        const warning = typeof result.warning === "string" && result.warning ? ` — ${result.warning}` : "";
        return {
          ok: true,
          message: `Проект ${String(binding.project ?? input.project)} привязан к ${String(binding.external_project_key ?? input.externalProjectKey)}${warning}`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    tracker_account_add: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "tracker_account_add", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        const account = asRecord(result.account);
        return {
          ok: true,
          message: `Аккаунт ${String(account.id ?? input.id)} добавлен`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
    numbering_get: async (input, context) => (
      await globalKnowledge({ operation: "numbering_get", input }, context?.experimental_signal)
    ) as TrackerNumbering,
    numbering_set: async (input, context) => {
      try {
        const result = await globalKnowledge(
          { operation: "numbering_set", input },
          context?.experimental_signal,
        ) as Record<string, unknown>;
        return {
          ok: true,
          message: `Следующий номер проекта ${String(result.project ?? input.project)}: ${String(result.next_number ?? input.start)}`,
          result,
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
  });

  bb.onInstall(() => {
    // Do not hold the install request open while another plugin is disabled.
    void ensureActivation({ force: true });
  });

  settings.onChange(() => {
    void ensureActivation({ force: true });
  });

  bb.background.service("activation", {
    async start(signal) {
      if ((await ensureActivation({ force: true })).state === "ready") await refreshModules().catch(error => bb.log.warn(messageOf(error)));
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60_000);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        if (signal.aborted) break;
        if ((await ensureActivation({ force: true })).state === "ready") await refreshModules().catch(error => bb.log.warn(messageOf(error)));
      }
    },
  });

  // --- Agent tools: one explicit AKS tool set, no automatic context dump. ---

  function registerAgentTool<Schema extends z.ZodType>(
    definition: PluginAgentToolRegistrationBase & {
      parameters: Schema;
      execute(params: z.output<Schema>, ctx: PluginAgentToolContext): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    },
  ): void {
    registeredToolNames.push(definition.name);
    if (definition.instructions) registeredToolInstructions.set(definition.name, definition.instructions);
    bb.agents.registerTool({
      ...definition,
      execute(input, ctx) {
        if (!toolEnabled(definition.name, disabledModules(ctx.projectId))) throw new Error("Module disabled: " + definition.name);
        return definition.execute(input, ctx);
      },
    });
  }

  registerAgentTool({
    name: "aks_recall",
    description: "Search AKS durable memory for the current project. Returns bounded memory cards; use aks_get for full text.",
    instructions: toolInstructions().recall,
    presentation: {
      label: { pending: "Recalling AKS memory", completed: "Recalled AKS memory" },
    },
    parameters: z.object({
      query: z.string().trim().max(2000).optional(),
      scope: z.string().max(100).optional(),
      type: z.enum(MEMORY_TYPES).optional(),
      brief: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
      maxTokens: z.number().int().min(1).max(4000).optional(),
      includeProposed: z.boolean().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_recall", ctx);
      const result = await knowledge(
        { operation: "recall", input: omitUndefined(input) },
        ctx,
      ) as { text?: string };
      return bounded(result.text ?? "Nothing found.");
    },
  });

  registerAgentTool({
    name: "aks_remember",
    description: "Save a confirmed durable fact, decision, rule, feedback, preference, or lesson to AKS memory. Idempotent when operationId is reused with the same input.",
    instructions: toolInstructions().remember,
    presentation: {
      label: { pending: "Saving AKS memory", completed: "Saved AKS memory" },
    },
    parameters: z.object({
      text: z.string().trim().min(1).max(20_000),
      key: z.string().trim().min(1).max(200).optional(),
      title: z.string().trim().min(1).max(200).optional(),
      scope: z.enum(MEMORY_SCOPES).default("project"),
      type: z.enum(MEMORY_TYPES).optional(),
      domain: z.string().trim().min(1).max(100).optional(),
      replace: z.boolean().optional(),
      expectedRevision: z.number().int().min(1).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      status: z.enum(["active", "proposed"]).optional(),
      confidence: z.number().min(0).max(1).optional(),
      expires: z.union([z.string().max(100), z.number()]).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_remember", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge(
        {
          operation: "remember",
          input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
        },
        ctx,
      ) as Record<string, unknown>;
      return formatRememberResult(result);
    },
  });

  registerAgentTool({
    name: "aks_get",
    description: "Read one AKS memory record in full by id (for example m_12).",
    parameters: z.object({ id: z.string().trim().min(1).max(100) }),
    async execute({ id }, ctx) {
      await ensureToolAllowed("aks_get", ctx);
      const result = await knowledge({ operation: "get", input: { id } }, ctx) as Record<string, unknown> | null;
      if (!result) return "Memory not found or not visible in this project context.";
      return formatMemory(result);
    },
  });
  registerAgentTool({
    name: "aks_history",
    description: "Search historical discussions for the current project across AKS external history and BB conversations. Returns source details and thread links when available.",
    instructions: toolInstructions().history,
    presentation: {
      label: { pending: "Searching AKS history", completed: "Searched AKS history" },
    },
    parameters: z.object({
      query: z.string().trim().max(2000).optional(),
      brief: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
      maxTokens: z.number().int().min(1).max(4000).optional(),
      days: z.number().int().min(1).max(36_500).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_history", ctx);
      return historyTool(input, ctx);
    },
  });

  registerAgentTool({
    name: "aks_mode_enter",
    description: "Enable AKS orchestrator mode for this thread. Call only when the user explicitly asks to use AKS («используй AKS» or /aks). After enabling, task, project skills and BB worker orchestration tools become available.",
    presentation: {
      label: { pending: "Enabling AKS mode", completed: "Enabled AKS mode" },
    },
    parameters: z.object({}),
    async execute(_input, ctx) {
      await updateThreadMetadata(ctx.threadId, {
        set: { aksMode: "orchestrator" },
        remove: ["aksRole", "aksReadOnlyMode"],
      });
      safeRealtimePublish("aks-thread-state", { threadId: ctx.threadId, mode: "orchestrator" });
      return "AKS orchestrator mode enabled for this thread. Task, skills and worker orchestration tools become available on the next message; start with aks_project_status.";
    },
  });

  registerAgentTool({
    name: "aks_skills",
    description: "Work with AKS skills across two scopes: browse fixed categories, list/search/read global skills (read-only, managed by the human) and project skills of the current project; create project skill drafts after a repeatable procedure; promote/archive project skills. Drafts stay inactive until promoted; global skills cannot be changed by agents.",
    instructions: toolInstructions().skills,
    presentation: {
      label: { pending: "Reading AKS skills", completed: "Read AKS skills" },
    },
    parameters: z.object({
      action: z.enum(["categories", "list", "search", "get", "draft", "promote", "archive"]),
      query: z.string().trim().max(500).optional(),
      category: z.string().trim().max(80).optional(),
      online: z.boolean().optional(),
      all: z.boolean().optional(),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().trim().min(1).max(180).optional(),
      body: z.string().trim().min(1).max(8000).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_skills", ctx);
      const state = await currentThreadState(ctx.threadId);
      const skillRead = (request: { operation: string; input: Record<string, unknown> }) =>
        ctx.projectId ? knowledge(request, ctx) : globalKnowledge(request, ctx.signal);
      if (input.action === "categories") {
        const result = await skillRead({ operation: "skills_categories", input: {} }) as {
          enabled?: boolean;
          router?: string;
          categories?: Array<{ id: string; count: number; description?: string }>;
        };
        const categories = Array.isArray(result.categories) ? result.categories : [];
        const lines = [
          `Skills router: ${result.enabled ? "on" : "off"} (${result.router ?? "skill-router"})`,
          ...categories.map((category) => `${category.id}: ${category.count} — ${category.description ?? ""}`.trim()),
        ];
        return bounded(lines.join("\n"));
      }
      if (input.action === "list" || input.action === "search") {
        const query = (input.query ?? "").trim().toLowerCase();
        const onlineRequested = input.action === "search" && input.online === true;
        type SkillRow = { name: string; description?: string; status?: string; scope?: string; origin?: string; category?: string };
        let globalRows: SkillRow[] = [];
        let projectRows: SkillRow[] = [];
        let conflicts: Array<{ name?: string }> = [];
        let onlineResult: { output?: string; error?: string } | null = null;
        let fetchedProjectSkills = false;
        if (ctx.projectId) {
          try {
            const result = await knowledge({
              operation: "project_skills_list",
              input: omitUndefined({ all: input.all }),
            }, ctx) as { global?: SkillRow[]; project?: SkillRow[]; conflicts?: Array<{ name?: string }> };
            globalRows = Array.isArray(result.global) ? result.global : [];
            projectRows = Array.isArray(result.project) ? result.project : [];
            conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
            fetchedProjectSkills = true;
          } catch { /* fall back to global skills below */ }
        }
        if (onlineRequested || !fetchedProjectSkills) {
          const result = await skillRead({
            operation: input.action === "list" ? "skills_list" : "skills_search",
            input: omitUndefined({
              query: input.query,
              category: input.category,
              online: onlineRequested || undefined,
              all: input.all,
            }),
          }) as {
            skills?: SkillRow[];
            local?: SkillRow[];
            online?: { output?: string; error?: string } | null;
          };
          if (!fetchedProjectSkills) {
            const rows = input.action === "list" ? result.skills ?? [] : result.local ?? [];
            globalRows = rows.map((skill) => ({ ...skill, scope: skill.scope ?? "global" }));
          }
          onlineResult = result.online ?? null;
        }
        const wantedCategory = (input.category ?? "").trim().toLowerCase();
        const matches = (skill: SkillRow) => {
          if (wantedCategory && (skill.category ?? "").toLowerCase() !== wantedCategory) return false;
          if (!query) return true;
          return `${skill.name} ${skill.description ?? ""} ${skill.category ?? ""}`.toLowerCase().includes(query);
        };
        const visible = (skill: SkillRow) => input.all === true || skill.status === "active" || typeof skill.status === "undefined";
        const rows: Array<{ label: string; skill: SkillRow }> = [
          ...globalRows.filter((skill) => (input.action === "search" ? skill.status === "active" : visible(skill))).map((skill) => ({
            label: "global",
            skill,
          })),
          ...projectRows.filter(visible).map((skill) => ({ label: "project", skill })),
        ].filter(({ skill }) => matches(skill));
        const lines = rows.length
          ? rows.map(({ label, skill }) =>
            `[${label}] ${skill.name}${skill.category ? ` (${skill.category})` : ""}${skill.status ? ` [${skill.status}]` : ""}${skill.origin ? ` · ${skill.origin}` : ""} — ${skill.description ?? ""}`.trim())
          : ["No matching skills found."];
        if (conflicts.length) {
          lines.push("", `Name conflicts between global and project skills: ${conflicts.map((row) => String(row.name ?? "?")).join(", ")}`);
        }
        if (onlineRequested && onlineResult) {
          if (onlineResult.output) {
            lines.push("", "Online suggestions (ask the user before installing):", onlineResult.output);
          } else if (onlineResult.error) {
            lines.push("", `Online search unavailable: ${onlineResult.error}`);
          }
        }
        return bounded(lines.join("\n"));
      }
      if (input.action === "get") {
        if (!input.name) return "Skill name is required. Use action=\"list\" or \"search\" first.";
        if (ctx.projectId) {
          try {
            const result = await knowledge({
              operation: "project_skill_get",
              input: { name: input.name },
            }, ctx) as { scope?: string; content?: string; skill?: { category?: string } } | null;
            if (result) {
              const category = result.skill?.category ?? "other";
              return bounded(`[${result.scope ?? "project"}] ${input.name} (category: ${category})\n\n${result.content ?? ""}`);
            }
          } catch (error) {
            const message = messageOf(error);
            if (message.includes("conflict") || message.includes("Global skills")) throw error;
          }
        }
        const result = await skillRead({
          operation: "skills_get",
          input: { name: input.name },
        }) as { content?: string; skill?: { category?: string } } | null;
        if (!result) return `Active skill not found: ${input.name}`;
        const category = result.skill?.category ?? "other";
        return bounded(`[global] ${input.name} (category: ${category})\n\n${result.content ?? ""}`);
      }
      if (input.action === "draft") {
        if (!ctx.projectId) {
          throw new Error("Project context is required to create a project skill draft. Open a thread in a project.");
        }
        const canDraft = state.mode === "orchestrator"
          || (state.mode === "worker" && ["test-writer", "implementer"].includes(state.role ?? ""));
        if (!canDraft) {
          throw new Error(`AKS mode ${state.mode}${state.role ? `/${state.role}` : ""} cannot create project skill drafts; drafts are created by the orchestrator or writers.`);
        }
        if (!input.name || !input.description || !input.body) {
          return "Draft requires name, description (\"Use when …\") and body.";
        }
        let result: { errors?: string[]; skill?: { name?: string }; existed?: boolean };
        try {
          result = await knowledge({
            operation: "project_skill_draft",
            input: {
              name: input.name,
              description: input.description,
              body: input.body,
              source: "bb-agent",
            },
          }, ctx) as { errors?: string[]; skill?: { name?: string }; existed?: boolean };
        } catch (error) {
          return `Draft not created: ${messageOf(error)}`;
        }
        if (result.errors?.length) return `Draft not created: ${result.errors.join("; ")}`;
        const name = result.skill?.name ?? input.name;
        return `Draft project skill ${name} ${result.existed ? "updated" : "created"}. A person must review and promote it before it becomes active.`;
      }
      // promote / archive — project skills only; global skills are managed by the human.
      if (!ctx.projectId) {
        throw new Error(`Project context is required to ${input.action} a project skill.`);
      }
      if (!input.name) {
        return `${input.action} requires a project skill name.`;
      }
      let projectExists = false;
      try {
        const found = await knowledge({
          operation: "project_skill_get",
          input: { name: input.name },
        }, ctx) as { scope?: string } | null;
        if (found?.scope === "global") {
          throw new Error("Global skills are managed by the human");
        }
        projectExists = Boolean(found);
      } catch (error) {
        const message = messageOf(error);
        if (message.includes("Global skills are managed by the human")) throw error;
        if (!message.includes("Skill not found")) throw error;
      }
      if (!projectExists) {
        let globalExists = false;
        try {
          globalExists = Boolean(await skillRead({
            operation: "skills_get",
            input: { name: input.name },
          }));
        } catch { /* not a global skill */ }
        if (globalExists) throw new Error("Global skills are managed by the human");
        throw new Error(`Project skill not found: ${input.name}`);
      }
      if (state.mode !== "orchestrator") {
        throw new Error(`Only the AKS orchestrator or a human can ${input.action} project skills in this thread.`);
      }
      const result = await knowledge({
        operation: "project_skill_transition",
        input: { name: input.name, action: input.action },
      }, ctx) as { skill?: { name?: string; status?: string } };
      return `Project skill ${result.skill?.name ?? input.name}: ${input.action === "promote" ? "active" : "archived"}.`;
    },
  });

  registerAgentTool({
    name: "aks_tracker_status",
    description: "Read tracker integration status for the current project (or all projects with all=true): accounts without secrets, bindings with direction/import policy, outbox pending/failed counters, open conflicts and external issue keys/URLs. Read-only; available to read roles.",
    instructions: toolInstructions().tracker,
    presentation: {
      label: { pending: "Reading tracker status", completed: "Read tracker status" },
    },
    parameters: z.object({
      project: z.string().trim().min(1).max(200).optional(),
      task: z.string().trim().min(1).max(100).optional(),
      all: z.boolean().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_tracker_status", ctx);
      const result = await knowledge(
        { operation: "tracker_status", input: omitUndefined(input) },
        ctx,
      ) as Record<string, unknown>;
      return formatTrackerStatus(result);
    },
  });

  registerAgentTool({
    name: "aks_tracker_sync",
    description: "Enqueue a tracker sync (push/pull/both) for the current project. The RPC call itself performs no HTTP and queued does not mean synced; a background worker on the same host executes the job and writes the result into the same jobId — check aks_tracker_status for the outcome. Orchestrator/strategist only.",
    presentation: {
      label: { pending: "Queueing tracker sync", completed: "Queued tracker sync" },
    },
    parameters: z.object({
      project: z.string().trim().min(1).max(200).optional(),
      direction: z.enum(["push", "pull", "both"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      jql: z.string().max(4000).optional(),
      dryRun: z.boolean().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_tracker_sync", ctx);
      const result = await knowledge(
        { operation: "tracker_sync", input: omitUndefined(input) },
        ctx,
      ) as Record<string, unknown>;
      if (typeof result.jobId === "number") queueTrackerSyncWorker(result.jobId);
      return bounded(
        `Tracker sync queued: job #${String(result.jobId ?? "—")}, status ${String(result.status ?? "queued")}, `
        + `pending ${String(result.pending ?? 0)}, bindings ${String(result.bindings ?? 0)}. `
        + "Queued is not synced: the background worker on this host executes the job and writes the result into the same jobId; check aks_tracker_status for the outcome.",
      );
    },
  });

  registerAgentTool({
    name: "aks_tracker_resolve_conflict",
    description: "Resolve one tracker sync conflict by choosing local, remote or merge. Orchestrator/strategist only and requires explicit confirm=true after the human decision; gated remote_closed conflicts cannot be closed from the tracker and must be resolved locally or via aks_task_done.",
    presentation: {
      label: { pending: "Resolving tracker conflict", completed: "Resolved tracker conflict" },
    },
    parameters: z.object({
      conflictId: z.union([z.number().int().min(1), z.string().trim().min(1).max(100)]),
      resolution: z.enum(["local", "remote", "merge"]),
      note: z.string().trim().max(2000).optional(),
      confirm: z.boolean(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_tracker_resolve_conflict", ctx);
      if (input.confirm !== true) {
        throw new Error("aks_tracker_resolve_conflict requires explicit confirm=true after the human chooses the resolution");
      }
      const state = await currentThreadState(ctx.threadId);
      if (state.mode !== "orchestrator" && state.mode !== "strategist") {
        throw new Error("Only the AKS orchestrator can resolve tracker conflicts");
      }
      const result = await knowledge({
        operation: "tracker_resolve",
        input: omitUndefined({
          conflictId: input.conflictId,
          choice: input.resolution,
          note: input.note,
          confirm: true,
        }),
      }, ctx) as Record<string, unknown>;
      const conflict = asRecord(result.conflict);
      const resolution = String(conflict.resolution ?? input.resolution);
      return bounded(`Tracker conflict #${String(conflict.id ?? input.conflictId)} resolved (${resolution}).`);
    },
  });

  registerAgentTool({
    name: "aks_tdd_status",
    description: "Show TDD/DoD status for an AKS task: failing_test_exists, tests_pass, mutation_score, repair_attempts, coverage, verifier and issues.",
    presentation: {
      label: { pending: "Reading AKS TDD status", completed: "Read AKS TDD status" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
    }),
    async execute({ taskId }, ctx) {
      await ensureToolAllowed("aks_tdd_status", ctx);
      const result = await knowledge(
        { operation: "tdd_status", input: { taskId } },
        ctx,
      ) as Record<string, unknown>;
      return formatTddStatus(result);
    },
  });

  // --- Optional one-way mirror of AKS tasks into the native BB Tasks tracker.
  // AKS stays the source of truth (gates, reports, scoring); BB Tasks provides
  // the visible cards, attached worker threads and — through environment
  // metadata — the pull request links of those threads. Opt-in via the
  // mirrorBbTasks setting and silently skipped when the bb CLI or the tasks
  // plugin is unavailable. ---
  type TaskMirrorRecord = { bbKey: string; tracker: string };
  type TrackerMirrorRecord = { prefix: string };
  const MIRROR_BACKOFF_MS = 10 * 60_000;
  let mirrorBackoffUntil = 0;
  const mirrorKeys = new Map<string, TaskMirrorRecord>();

  function mirrorStatus(status: unknown): string | null {
    switch (String(status ?? "")) {
      case "planned":
      case "blocked": return "todo";
      case "in_progress": return "in_progress";
      case "done": return "done";
      case "not_done":
      case "cancelled": return "canceled";
      default: return null;
    }
  }

  async function runBbTasks(args: string[]): Promise<Record<string, unknown>> {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        "bb",
        ["tasks", ...args],
        { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
        (error, out) => error ? reject(error) : resolve(String(out)),
      );
    });
    const text = stdout.trim();
    if (!text) return {};
    try { return JSON.parse(text) as Record<string, unknown>; } catch { return { raw: text }; }
  }

  async function taskMirrorReady(): Promise<boolean> {
    if (Date.now() < mirrorBackoffUntil) return false;
    try {
      const values = await settings.get();
      return values.mirrorBbTasks === true;
    } catch { return false; }
  }

  async function mirrorTrackerPrefix(
    projectId: string,
    projectName: string,
    code?: string,
  ): Promise<string | null> {
    const cacheKey = `mirror:tracker:${projectId}`;
    const cached = await bb.storage.kv.get<TrackerMirrorRecord>(cacheKey);
    if (cached?.prefix) return cached.prefix;
    let list: Record<string, unknown>;
    try {
      list = await runBbTasks(["project", "list", "--json"]);
    } catch (error) {
      mirrorBackoffUntil = Date.now() + MIRROR_BACKOFF_MS;
      bb.log.warn(`BB Tasks mirror unavailable: ${messageOf(error)}`);
      return null;
    }
    const rows = Array.isArray(list.projects)
      ? list.projects as Array<Record<string, unknown>>
      : [];
    const wantedName = `AKS ${code || projectName}`.trim();
    const found = rows.find((row) => (
      (typeof row.name === "string" && row.name === wantedName)
      || (code !== undefined && typeof row.prefix === "string"
        && row.prefix.toUpperCase() === code.toUpperCase())
    ));
    if (found && typeof found.prefix === "string") {
      await bb.storage.kv.set(cacheKey, { prefix: found.prefix });
      return found.prefix;
    }
    try {
      const createArgs = ["project", "create", "--name", wantedName, "--link-bb-project", projectId, "--json"];
      if (code && /^[A-Z][A-Z0-9]{0,9}$/u.test(code)) createArgs.push("--prefix", code);
      const created = await runBbTasks(createArgs);
      const project = asRecord(created.project ?? created);
      const prefix = typeof project.prefix === "string" ? project.prefix : null;
      if (prefix) await bb.storage.kv.set(cacheKey, { prefix });
      return prefix;
    } catch (error) {
      mirrorBackoffUntil = Date.now() + MIRROR_BACKOFF_MS;
      bb.log.warn(`BB Tasks tracker project create failed: ${messageOf(error)}`);
      return null;
    }
  }

  async function mirrorTaskUpsert(
    taskId: string,
    context: { projectId?: string | null; projectName?: string; code?: string },
    options: { status?: string; title?: string; description?: string } = {},
  ): Promise<TaskMirrorRecord | null> {
    if (!(await taskMirrorReady())) return null;
    if (!context.projectId) return null;
    try {
      let prefix = (await bb.storage.kv.get<TrackerMirrorRecord>(`mirror:tracker:${context.projectId}`))?.prefix ?? null;
      if (!prefix) {
        prefix = await mirrorTrackerPrefix(context.projectId, context.projectName ?? taskId, context.code);
        if (!prefix) return null;
      }
      const cacheKey = `mirror:task:${taskId}`;
      let record = mirrorKeys.get(taskId) ?? await bb.storage.kv.get<TaskMirrorRecord>(cacheKey) ?? null;
      if (!record) {
        const title = (options.title ?? `${taskId} ${options.description ?? ""}`.trim()).slice(0, 200) || taskId;
        const createArgs = ["create", "--project", prefix, "--title", title, "--json"];
        if (options.description) createArgs.push("--description", options.description);
        const created = await runBbTasks(createArgs);
        const bbTask = asRecord(created.task ?? created);
        const bbKey = typeof bbTask.key === "string" ? bbTask.key : null;
        if (!bbKey) throw new Error("BB Tasks create returned no task key");
        record = { bbKey, tracker: prefix };
        mirrorKeys.set(taskId, record);
        await bb.storage.kv.set(cacheKey, record);
      }
      const status = options.status ?? null;
      if (status) await runBbTasks(["update", record.bbKey, "--status", status, "--json"]);
      return record;
    } catch (error) {
      bb.log.warn(`BB Tasks mirror skipped for ${taskId}: ${messageOf(error)}`);
      return null;
    }
  }

  async function mirrorTaskStatus(
    taskId: string,
    status: unknown,
    comment?: string,
  ): Promise<TaskMirrorRecord | null> {
    if (!(await taskMirrorReady())) return null;
    try {
      const record = mirrorKeys.get(taskId)
        ?? await bb.storage.kv.get<TaskMirrorRecord>(`mirror:task:${taskId}`);
      if (!record) return null;
      const mapped = mirrorStatus(status);
      if (mapped) await runBbTasks(["update", record.bbKey, "--status", mapped, "--json"]);
      if (comment) await runBbTasks(["comment", record.bbKey, "--body", comment, "--json"]);
      return record;
    } catch (error) {
      bb.log.warn(`BB Tasks mirror update skipped for ${taskId}: ${messageOf(error)}`);
      return null;
    }
  }

  async function mirrorWorkerAttach(taskId: string, threadId: string): Promise<void> {
    if (!(await taskMirrorReady())) return;
    try {
      const record = mirrorKeys.get(taskId)
        ?? await bb.storage.kv.get<TaskMirrorRecord>(`mirror:task:${taskId}`);
      if (!record) return;
      await runBbTasks(["attach", record.bbKey, "--thread", threadId, "--json"]);
    } catch (error) {
      bb.log.warn(`BB Tasks mirror attach skipped for ${taskId}: ${messageOf(error)}`);
    }
  }

  registerAgentTool({
    name: "aks_task_done",
    description: "Close an AKS task after TDD/DoD gates pass. Rejects work without a failing test red phase, passing tests, report, verifier or required human approval. Idempotent with operationId; expectedRevision guards stale writes.",
    instructions: toolInstructions().tdd,
    presentation: {
      label: { pending: "Closing AKS task", completed: "Closed AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      score: z.number().int().min(0).max(10).optional(),
      report: z.boolean().optional(),
      breakdown: z.record(z.string(), z.number()).optional(),
      expectedRevision: z.number().int().min(1).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_done", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge(
        {
          operation: "task_done",
          input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
        },
        ctx,
      ) as { task?: { id?: string; status?: string; score?: number | null; description?: string } };
      const task = result.task;
      const taskDescription = task?.id ?? input.taskId;
      void (async () => {
        const mirror = await mirrorTaskStatus(
          input.taskId,
          task?.status,
          task?.score === null || task?.score === undefined ? undefined : `Closed via AKS: score ${task.score}/10.`,
        );
        if (!mirror) {
          const project = ctx.projectId
            ? await bbProjectContext(ctx.projectId).catch(() => null)
            : null;
          await mirrorTaskUpsert(input.taskId, {
            projectId: ctx.projectId,
            projectName: project?.name,
            code: project?.code,
          }, {
            status: "done",
            title: `${taskDescription} ${task?.description ?? ""}`.trim().slice(0, 200),
            description: task?.description,
          });
        }
      })();
      return bounded(
        `Task ${taskDescription}: ${task?.status ?? "done"}`
        + (task?.score === null || task?.score === undefined ? "" : `, score ${task.score}/10`),
      );
    },
  });

  registerAgentTool({
    name: "aks_task_start",
    description: "Start or create an AKS task. Applies DoR/TDD gates from .ai/quality.yml; returns a clear blocked error with the task ID and missing fields until DoR and a failing test are recorded. Idempotent with operationId and guarded by expectedRevision.",
    presentation: {
      label: { pending: "Starting AKS task", completed: "Started AKS task" },
    },
    parameters: z.object({
      description: z.string().trim().min(1).max(500),
      tags: z.union([z.array(z.string()), z.string()]).optional(),
      taskId: z.string().trim().min(1).max(100).optional(),
      kind: z.string().trim().min(1).max(40).optional(),
      role: z.string().trim().min(1).max(40).optional(),
      assignee: z.string().trim().min(1).max(200).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_start", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_start",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx);
      const task = taskRecordOf(result);
      const taskId = typeof task.id === "string" && task.id ? task.id : null;
      void (async () => {
        if (!taskId) return;
        const project = ctx.projectId ? await bbProjectContext(ctx.projectId).catch(() => null) : null;
        await mirrorTaskUpsert(taskId, {
          projectId: ctx.projectId,
          projectName: project?.name,
          code: project?.code,
        }, {
          status: mirrorStatus(task.status) ?? "in_progress",
          title: `${taskId} ${input.description}`.slice(0, 200),
          description: input.description,
        });
      })();
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_set_dor",
    description: "Fill one Definition of Ready field for a blocked or planned AKS task (for example acceptance_criteria, test_plan, dependencies, constraints).",
    presentation: {
      label: { pending: "Updating AKS DoR", completed: "Updated AKS DoR" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      field: z.string().trim().min(1).max(100),
      value: z.string().trim().min(1).max(4000),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_set_dor", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_set_dor",
        input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
      }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_record_test",
    description: "Legacy test-status claim for an AKS task. Claims do not satisfy TDD gates in the hardened core; use aks_task_run to execute the real RED/GREEN command and record evidence.",
    presentation: {
      label: { pending: "Recording AKS test", completed: "Recorded AKS test" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(300),
      status: z.enum(["failing", "passing"]),
      type: z.enum(["unit", "integration", "e2e", "contract"]).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_record_test", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_record_test",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx) as unknown;
      const test = asRecord(asRecord(result).test);
      const prefix = `Recorded test ${String(test.name ?? input.name)}[${String(test.type ?? input.type ?? "unit")}]: ${String(test.status ?? input.status)}`;
      return bounded(`${prefix}\n${formatTaskDetail(result)}`);
    },
  });

  registerAgentTool({
    name: "aks_task_run",
    description: "Run a real test or check command for an AKS task and record the execution as evidence (exit code, artifact snapshot, output file). RED runs use expect=\"fail\" with a reason that must appear in the failure output; GREEN/check runs use expect=\"pass\". Only valid runs on the current artifact satisfy gates; claims recorded without a run do not.",
    presentation: {
      label: { pending: "Running AKS evidence command", completed: "Recorded AKS evidence run" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(300),
      kind: z.enum(["test", "check"]).optional(),
      type: z.enum(["unit", "integration", "e2e", "contract"]).optional(),
      command: z.string().trim().min(1).max(4000),
      expect: z.enum(["pass", "fail"]).optional(),
      reason: z.string().trim().min(1).max(1000).optional(),
      timeoutMs: z.number().int().min(1).max(3_600_000).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_run", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_run",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx) as unknown;
      const record = asRecord(result);
      const run = asRecord(record.run);
      const outcome = run.valid === true
        ? (run.expected === "fail" ? "RED" : "GREEN")
        : "INVALID";
      const prefix = `Run ${String(run.run_id ?? "?")}: ${outcome} (${String(run.kind ?? input.kind ?? "test")} ${String(run.name ?? input.name)}, exit ${run.exit_code ?? "—"})`
        + `${run.output_path ? `, output ${String(run.output_path)}` : ""}`;
      const detail = formatTaskDetail({ task: record.task, tdd: record.tdd });
      return bounded(`${prefix}\n${detail}`);
    },
  });

  registerAgentTool({
    name: "aks_task_check",
    description: "Legacy static analysis check claim for an AKS task. Claims do not satisfy gates in the hardened core; use aks_task_run kind=\"check\" with the real command.",
    presentation: {
      label: { pending: "Recording AKS check", completed: "Recorded AKS check" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(80),
      status: z.enum(["passed", "failed"]),
      command: z.string().trim().max(500).optional(),
      output: z.string().trim().max(4000).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_check", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_check",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx) as unknown;
      const check = asRecord(asRecord(result).check);
      const prefix = `Recorded check ${String(check.name ?? input.name)}: ${String(check.status ?? input.status)}`;
      return bounded(`${prefix}\n${formatTaskDetail(result)}`);
    },
  });

  registerAgentTool({
    name: "aks_task_repair",
    description: "Record a failed repair attempt for an AKS task. Reaching the limit blocks and escalates the task to a human with a repair report.",
    presentation: {
      label: { pending: "Recording AKS repair", completed: "Recorded AKS repair" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      error: z.string().trim().min(1).max(4000).optional(),
      limit: z.number().int().min(1).max(20).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_repair", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_repair",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_metrics",
    description: "Record coverage and/or mutation score metrics for an AKS task (calls task_coverage and/or task_mutation).",
    presentation: {
      label: { pending: "Recording AKS metrics", completed: "Recorded AKS metrics" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      coveragePercent: z.number().min(0).max(100).optional(),
      mutationScore: z.number().min(0).max(100).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_metrics", ctx);
      if (input.coveragePercent === undefined && input.mutationScore === undefined) {
        throw new Error("Pass coveragePercent and/or mutationScore to aks_task_metrics.");
      }
      const baseOperationId = input.operationId ?? toolCallId(ctx);
      const both = input.coveragePercent !== undefined && input.mutationScore !== undefined;
      const lines: string[] = [];
      let revision = input.expectedRevision;
      let last: unknown = null;
      if (input.coveragePercent !== undefined) {
        last = await knowledge({
          operation: "task_coverage",
          input: omitUndefined({
            taskId: input.taskId,
            percent: input.coveragePercent,
            operationId: baseOperationId,
            expectedRevision: revision,
          }),
        }, ctx);
        const task = asRecord(asRecord(last).task);
        if (task.revision !== undefined && Number.isFinite(Number(task.revision))) {
          revision = Number(task.revision);
        }
        lines.push(`coverage: ${String(asRecord(last).coverage_percent ?? input.coveragePercent)}%`);
      }
      if (input.mutationScore !== undefined) {
        last = await knowledge({
          operation: "task_mutation",
          input: omitUndefined({
            taskId: input.taskId,
            score: input.mutationScore,
            operationId: both && baseOperationId ? `${baseOperationId}:mutation` : baseOperationId,
            expectedRevision: revision,
          }),
        }, ctx);
        lines.push(`mutation: ${String(asRecord(last).mutation_score ?? input.mutationScore)}`);
      }
      if (last) lines.push(formatTaskDetail(last));
      return bounded(lines.join("\n"));
    },
  });

  registerAgentTool({
    name: "aks_task_verify",
    description: "Record verifier approval or rejection for an AKS task. Role is always verifier from BB tools; human approval is never granted by an agent.",
    instructions: toolInstructions().verify,
    presentation: {
      label: { pending: "Verifying AKS task", completed: "Verified AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      fail: z.boolean().optional(),
      note: z.string().trim().max(2000).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_verify", ctx);
      if (!ctx.threadId) {
        throw new Error("agentId/threadId is required for independent verification");
      }
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_verify",
        input: omitUndefined({
          ...rest,
          role: "verifier",
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_unblock",
    description: "Unblock a blocked AKS task when its DoR/TDD blockers are resolved or an explicit human reason is recorded.",
    presentation: {
      label: { pending: "Unblocking AKS task", completed: "Unblocked AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      note: z.string().trim().max(2000).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_unblock", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_unblock",
        input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
      }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_reopen",
    description: "Reopen a closed AKS task for rework with an optional note.",
    presentation: {
      label: { pending: "Reopening AKS task", completed: "Reopened AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      note: z.string().trim().max(2000).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_reopen", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_reopen",
        input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
      }, ctx);
      const task = taskRecordOf(result);
      if (typeof task.id === "string" && task.id) {
        void mirrorTaskStatus(task.id, task.status, input.note ? `Reopened via AKS: ${input.note}` : "Reopened via AKS.");
      }
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_report",
    description: "Create or check the .ai/reports/<ID>.md report file for an AKS task. Fill it with RED/GREEN evidence and results before closing.",
    presentation: {
      label: { pending: "Creating AKS report", completed: "Created AKS report" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      force: z.boolean().optional(),
      dryRun: z.boolean().optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_report", ctx);
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_report",
        input: omitUndefined({ ...rest, operationId: operationId ?? toolCallId(ctx) }),
      }, ctx) as Record<string, unknown>;
      return bounded([
        `Report ${String(result.relative ?? result.file ?? input.taskId)}: ${String(result.action ?? "kept")}${result.dryRun ? " (dry run)" : ""}`,
        result.file ? `file: ${String(result.file)}` : "",
      ].filter(Boolean).join("\n"));
    },
  });

  registerAgentTool({
    name: "aks_task_get",
    description: "Read one AKS task with tags, DoR, TDD status, metrics, verification and recent events.",
    presentation: {
      label: { pending: "Reading AKS task", completed: "Read AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
    }),
    async execute({ taskId }, ctx) {
      await ensureToolAllowed("aks_task_get", ctx);
      const result = await knowledge({ operation: "task_get", input: { taskId } }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_task_list",
    description: "List AKS tasks in the current project, optionally filtered by status.",
    presentation: {
      label: { pending: "Listing AKS tasks", completed: "Listed AKS tasks" },
    },
    parameters: z.object({
      status: z.string().trim().min(1).max(40).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_list", ctx);
      const result = await knowledge({ operation: "task_list", input: omitUndefined(input) }, ctx);
      return formatTaskList(result);
    },
  });

  registerAgentTool({
    name: "aks_retro",
    description: "Show a quality retrospective for the current AKS project: TDD adherence, average score, rework, blocked reasons and improvements.",
    presentation: {
      label: { pending: "Building AKS retro", completed: "Built AKS retro" },
    },
    parameters: z.object({}),
    async execute(_input, ctx) {
      await ensureToolAllowed("aks_retro", ctx);
      const result = await knowledge({ operation: "retro", input: {} }, ctx);
      return formatRetro(result);
    },
  });

  registerAgentTool({
    name: "aks_strategy",
    description: "Create, list or read an AKS product strategy for the current project: vision, value proposition, differentiation, goals, metrics, guardrails and horizon.",
    instructions: toolInstructions().strategy,
    presentation: {
      label: { pending: "Working with AKS strategy", completed: "Updated AKS strategy" },
    },
    parameters: z.object({
      action: z.enum(["create", "list", "get"]),
      id: z.number().int().min(1).optional(),
      title: z.string().trim().min(1).max(300).optional(),
      vision: z.string().trim().max(4000).optional(),
      valueProposition: z.string().trim().max(4000).optional(),
      differentiation: z.string().trim().max(4000).optional(),
      goals: z.union([z.array(z.string()), z.string()]).optional(),
      metrics: z.union([z.array(z.string()), z.string()]).optional(),
      guardrails: z.union([z.array(z.string()), z.string()]).optional(),
      horizon: z.string().trim().max(100).optional(),
      owner: z.string().trim().max(200).optional(),
      status: z.string().trim().min(1).max(40).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_strategy", ctx);
      const { action, ...rest } = input;
      if (action === "create") {
        const result = await knowledge({
          operation: "strategy_create",
          input: omitUndefined(rest),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "list") {
        const result = await knowledge({
          operation: "strategy_list",
          input: omitUndefined({ status: input.status }),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      const result = await knowledge({
        operation: "strategy_get",
        input: omitUndefined({ id: input.id }),
      }, ctx);
      return bounded(JSON.stringify(result, null, 2));
    },
  });

  registerAgentTool({
    name: "aks_plan",
    description: "Create, list or read an AKS plan linked to a strategy: goal, scope, assumptions, risks and rollback plan.",
    presentation: {
      label: { pending: "Working with AKS plan", completed: "Updated AKS plan" },
    },
    parameters: z.object({
      action: z.enum(["create", "list", "get"]),
      id: z.number().int().min(1).optional(),
      strategyId: z.number().int().min(1).optional(),
      title: z.string().trim().min(1).max(300).optional(),
      goal: z.string().trim().min(1).max(4000).optional(),
      scope: z.string().trim().max(4000).optional(),
      assumptions: z.string().trim().max(4000).optional(),
      risks: z.string().trim().max(4000).optional(),
      rollbackPlan: z.string().trim().max(4000).optional(),
      status: z.string().trim().min(1).max(40).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_plan", ctx);
      const { action, ...rest } = input;
      if (action === "create") {
        const result = await knowledge({
          operation: "plan_create",
          input: omitUndefined(rest),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "list") {
        const result = await knowledge({
          operation: "plan_list",
          input: omitUndefined({ status: input.status, strategyId: input.strategyId }),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      const result = await knowledge({
        operation: "plan_get",
        input: omitUndefined({ id: input.id }),
      }, ctx);
      return bounded(JSON.stringify(result, null, 2));
    },
  });

  registerAgentTool({
    name: "aks_cycle",
    description: "Start, close, list, read or check stop-rule status of AKS development cycles with hypothesis, baseline, evaluation, verdict, metrics delta and guardrail violations.",
    presentation: {
      label: { pending: "Working with AKS cycle", completed: "Updated AKS cycle" },
    },
    parameters: z.object({
      action: z.enum(["start", "close", "list", "get", "status"]),
      id: z.number().int().min(1).optional(),
      kind: z.enum(["strategy", "planning", "implementation"]).optional(),
      strategyId: z.number().int().min(1).optional(),
      planId: z.number().int().min(1).optional(),
      taskId: z.string().trim().min(1).max(100).optional(),
      hypothesis: z.string().trim().min(1).max(4000).optional(),
      baseline: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
      guardrails: z.union([z.array(z.string()), z.string()]).optional(),
      parentCycleId: z.number().int().min(1).optional(),
      evaluation: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
      verdict: z.enum(["keep", "iterate", "revert", "stop"]).optional(),
      note: z.string().trim().max(4000).optional(),
      patience: z.number().int().min(1).max(100).optional(),
      minDelta: z.number().min(0).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_cycle", ctx);
      const { action, ...rest } = input;
      if (action === "start") {
        const result = await knowledge({
          operation: "cycle_start",
          input: omitUndefined(rest),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "close") {
        const result = await knowledge({
          operation: "cycle_close",
          input: omitUndefined(rest),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "list") {
        const result = await knowledge({
          operation: "cycle_list",
          input: omitUndefined({
            kind: input.kind, strategyId: input.strategyId, planId: input.planId, taskId: input.taskId,
          }),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "status") {
        const result = await knowledge({
          operation: "cycle_status",
          input: omitUndefined({
            kind: input.kind, strategyId: input.strategyId, planId: input.planId, taskId: input.taskId,
            patience: input.patience, minDelta: input.minDelta,
          }),
        }, ctx);
        return formatCycleStatus(result);
      }
      const result = await knowledge({
        operation: "cycle_get",
        input: omitUndefined({ id: input.id }),
      }, ctx);
      return bounded(JSON.stringify(result, null, 2));
    },
  });

  registerAgentTool({
    name: "aks_decision",
    description: "Create, list, resolve or reopen AKS decisions with options, rationale and blocking flag. Open blocking decisions block task start and unblock until resolved.",
    presentation: {
      label: { pending: "Working with AKS decision", completed: "Updated AKS decision" },
    },
    parameters: z.object({
      action: z.enum(["create", "list", "resolve", "reopen"]),
      id: z.string().trim().min(1).max(100).optional(),
      scope: z.enum(["project", "global"]).optional(),
      key: z.string().trim().min(1).max(200).optional(),
      title: z.string().trim().min(1).max(300).optional(),
      context: z.string().trim().max(4000).optional(),
      text: z.string().trim().max(20_000).optional(),
      options: z.union([z.array(z.string()), z.string()]).optional(),
      blocking: z.boolean().optional(),
      status: z.string().trim().min(1).max(40).optional(),
      all: z.boolean().optional(),
      choice: z.number().int().min(1).max(100).optional(),
      rationale: z.string().trim().min(1).max(4000).optional(),
      note: z.string().trim().max(4000).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_decision", ctx);
      const { action, ...rest } = input;
      if (action === "create") {
        const result = await knowledge({
          operation: "decision_create",
          input: omitUndefined(rest),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "list") {
        const result = await knowledge({
          operation: "decision_list",
          input: omitUndefined({ status: input.status, all: input.all }),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      if (action === "resolve") {
        const result = await knowledge({
          operation: "decision_resolve",
          input: omitUndefined({ id: input.id, choice: input.choice, rationale: input.rationale }),
        }, ctx);
        return bounded(JSON.stringify(result, null, 2));
      }
      const result = await knowledge({
        operation: "decision_reopen",
        input: omitUndefined({ id: input.id, note: input.note }),
      }, ctx);
      return bounded(JSON.stringify(result, null, 2));
    },
  });

  registerAgentTool({
    name: "aks_project_status",
    description: "Show the current AKS project binding health: path, code, quality.yml, gates, duplicates, bindings and counts.",
    instructions: toolInstructions().project,
    presentation: {
      label: { pending: "Reading AKS project status", completed: "Read AKS project status" },
    },
    parameters: z.object({}),
    async execute(_input, ctx) {
      await ensureToolAllowed("aks_project_status", ctx);
      const result = await knowledge({ operation: "project_status", input: {} }, ctx);
      return formatProjectStatus(result);
    },
  });

  registerAgentTool({
    name: "aks_project_reconcile",
    description: "Repair AKS project conflicts for the current project: choose the canonical project, move memories/tasks from duplicate or transient git-worktree records, rebind the BB project and archive empty duplicates. Safe dry-run is available.",
    presentation: {
      label: { pending: "Reconciling AKS project", completed: "Reconciled AKS project" },
    },
    parameters: z.object({
      dryRun: z.boolean().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_project_reconcile", ctx);
      const report = await runProjectReconcile({
        projectId: ctx.projectId,
        dryRun: input.dryRun,
      }, ctx.signal);
      const payload = asRecord(report);
      const target = asRecord(payload.target);
      const counts = asRecord(payload.counts);
      const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts.length : 0;
      return bounded(
        `${input.dryRun ? "Проверка" : "Сверка"}: ${String(payload.from ?? "?")} → `
        + `${target.code ? `${String(target.code)} ` : ""}${String(target.name ?? "?")} (${String(target.id ?? payload.to ?? "?")}); `
        + `память ${String(counts.memories ?? 0)}, задачи ${String(counts.tasks ?? 0)}, архив ${String(counts.archived ?? 0)}`
        + `${conflicts ? `; конфликтов: ${conflicts}` : ""}`,
      );
    },
  });

  registerAgentTool({
    name: "aks_task_assign",
    description: "Assign an AKS task to a role (strategist|orchestrator|planner|architect|test-writer|implementer|verifier|researcher) or human, and/or an assignee thread/agent id. Used by the orchestrator before spawning or when switching roles.",
    presentation: {
      label: { pending: "Assigning AKS task", completed: "Assigned AKS task" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
      role: z.string().trim().min(1).max(40).optional(),
      assignee: z.string().trim().min(1).max(200).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
      expectedRevision: z.number().int().min(1).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_task_assign", ctx);
      if (!input.role && !input.assignee) throw new Error("Pass role and/or assignee to aks_task_assign.");
      const { operationId, ...rest } = input;
      const result = await knowledge({
        operation: "task_assign",
        input: omitUndefined({
          ...rest,
          operationId: operationId ?? toolCallId(ctx),
          expectedRevision: input.expectedRevision,
        }),
      }, ctx);
      return formatTaskDetail(result);
    },
  });

  registerAgentTool({
    name: "aks_project_skills_sync",
    description: "Synchronize project skills with <project>/.agents/skills and <project>/.bb/skills (BB catalog): remove old symlinks to global skills, register real project skill directories, drop missing entries.",
    presentation: {
      label: { pending: "Syncing project skills", completed: "Synced project skills" },
    },
    parameters: z.object({
      dryRun: z.boolean().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_project_skills_sync", ctx);
      const result = await knowledge({
        operation: "project_skills_sync",
        input: omitUndefined({ dryRun: input.dryRun }),
      }, ctx) as Record<string, unknown>;
      const report = asRecord(result);
      const countOf = (key: string) => Array.isArray(report[key]) ? (report[key] as unknown[]).length : 0;
      return bounded([
        `Project skills sync${input.dryRun ? " (dry run)" : ""}: ${String(report.dir ?? "—")}`,
        `removed symlinks: ${countOf("removedSymlinks")}${countOf("removedSymlinks") ? ` (${(report.removedSymlinks as unknown[]).join(", ")})` : ""}`,
        `registered: ${countOf("registered")}${countOf("registered") ? ` (${(report.registered as unknown[]).join(", ")})` : ""}`,
        `updated: ${countOf("updated")}${countOf("updated") ? ` (${(report.updated as unknown[]).join(", ")})` : ""}`,
        `removed: ${countOf("removed")}${countOf("removed") ? ` (${(report.removed as unknown[]).join(", ")})` : ""}`,
      ].join("\n"));
    },
  });

  registerAgentTool({
    name: "aks_project_adopt",
    description: "Adopt AKS in the current project: create or upgrade .ai/quality.yml, AGENTS.md and project docs, link project skills, and analyse prompt history for missing skills. Use when aks_project_status reports a missing quality.yml or an unadopted project.",
    presentation: {
      label: { pending: "Adopting AKS in project", completed: "Adopted AKS in project" },
    },
    parameters: z.object({}),
    async execute(_input, ctx) {
      await ensureToolAllowed("aks_project_adopt", ctx);
      const prompts = ctx.projectId
        ? await collectProjectPromptTexts(bb.sdk, ctx.projectId, ctx.signal).catch(() => [])
        : [];
      const result = await knowledge({ operation: "project_adopt", input: { prompts } }, ctx) as Record<string, unknown>;
      const quality = asRecord(result.quality);
      const gates = asRecord(quality.gates);
      const skillsSync = asRecord(result.skillsSync);
      const analysis = asRecord(result.skillAnalysis);
      const countOf = (source: Record<string, unknown>, key: string) =>
        Array.isArray(source[key]) ? (source[key] as unknown[]).length : 0;
      const docs = Array.isArray(result.docs) ? result.docs : [];
      return bounded([
        `AKS adopted in ${String(asRecord(result.project).code ?? asRecord(result.project).id ?? "project")}`,
        `quality.yml: ${String(quality.action ?? "kept")}${quality.file ? ` (${String(quality.file)})` : ""}`,
        `gates: TDD=${gates.tdd ? "yes" : "no"} DoR=${gates.dor ? "yes" : "no"} DoD=${gates.dod ? "yes" : "no"}`,
        `project files created: ${docs.filter((item) => asRecord(item).action === "created").length}`,
        `project skills registered: ${countOf(skillsSync, "registered")}, updated: ${countOf(skillsSync, "updated")}`,
        `prompt history: ${typeof analysis.promptsScanned === "number" ? analysis.promptsScanned : prompts.length}, skill needs: ${countOf(analysis, "needs")}`,
      ].join("\n"));
    },
  });

  async function providerInfoFor(providerId: string | undefined): Promise<Record<string, unknown> | null> {
    if (!providerId) return null;
    try {
      const providers = await bb.sdk.providers.list() as unknown as Array<Record<string, unknown>>;
      if (!Array.isArray(providers)) return null;
      return providers.map((entry) => asRecord(entry)).find((entry) => entry.id === providerId) ?? null;
    } catch {
      return null;
    }
  }

  function isOpenInteraction(raw: unknown): boolean {
    const status = asRecord(raw).status;
    return status === "pending" || status === "resolving";
  }

  function compactWorkerInteraction(raw: unknown): Record<string, unknown> {
    const entry = asRecord(raw);
    const payload = asRecord(entry.payload);
    const subject = asRecord(payload.subject);
    const kind = typeof payload.kind === "string" ? payload.kind : "unknown";
    const compact: Record<string, unknown> = {
      id: typeof entry.id === "string" ? entry.id : null,
      kind,
      status: typeof entry.status === "string" ? entry.status : null,
    };
    if (typeof entry.createdAt === "number") compact.createdAt = entry.createdAt;
    if (entry.origin && typeof entry.origin === "object") compact.origin = entry.origin;
    if (kind === "approval") {
      compact.reason = typeof payload.reason === "string" ? payload.reason : null;
      compact.availableDecisions = Array.isArray(payload.availableDecisions)
        ? payload.availableDecisions.map(String)
        : [];
      compact.subjectKind = typeof subject.kind === "string" ? subject.kind : null;
      compact.subject = subject;
      compact.summary = typeof payload.reason === "string" && payload.reason
        ? payload.reason
        : typeof subject.command === "string" && subject.command
          ? subject.command
          : typeof subject.toolName === "string" && subject.toolName
            ? subject.toolName
            : typeof subject.kind === "string"
              ? subject.kind
              : "Approval requested";
      return compact;
    }
    if (kind === "user_question") {
      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      compact.questions = questions;
      const first = asRecord(questions[0]);
      compact.summary = typeof first.prompt === "string" ? first.prompt : "User answer requested";
      return compact;
    }
    if (typeof payload.title === "string") compact.title = payload.title;
    if (payload.data !== undefined) compact.data = payload.data;
    compact.summary = typeof payload.title === "string" ? payload.title : kind;
    return compact;
  }

  async function pendingWorkerInteractions(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const rawResult = await bb.sdk.threads.interactions.list({
      threadId,
      ...(signal ? { signal } : {}),
    } as never) as unknown;
    const list = Array.isArray(rawResult)
      ? rawResult
      : Array.isArray(asRecord(rawResult).interactions)
        ? asRecord(rawResult).interactions as unknown[]
        : [];
    return list.filter(isOpenInteraction).map(compactWorkerInteraction);
  }

  function buildApprovalInteractionResolution(
    raw: unknown,
    action: "approve" | "grant" | "deny",
    scope?: "turn" | "session",
  ): Record<string, unknown> {
    const entry = asRecord(raw);
    const payload = asRecord(entry.payload);
    if (payload.kind !== "approval") {
      throw new Error(`Interaction ${String(entry.id ?? "")} has kind ${String(payload.kind ?? "unknown")}; expected an approval or permission request.`);
    }
    const subject = asRecord(payload.subject);
    const available = Array.isArray(payload.availableDecisions)
      ? payload.availableDecisions.map(String)
      : [];
    let decision: "allow_once" | "allow_for_session" | "deny";
    if (action === "deny") {
      if (!available.includes("deny")) throw new Error(`Interaction ${String(entry.id ?? "")} does not offer deny.`);
      decision = "deny";
    } else if (action === "grant") {
      if (subject.kind !== "permission_grant") {
        throw new Error(`Interaction ${String(entry.id ?? "")} is not a permission grant; use approve or deny.`);
      }
      decision = scope === "session" ? "allow_for_session" : "allow_once";
    } else if (available.includes("allow_once")) {
      decision = "allow_once";
    } else if (available.includes("allow_for_session")) {
      decision = "allow_for_session";
    } else {
      throw new Error(`Interaction ${String(entry.id ?? "")} does not offer an approval decision.`);
    }
    if (decision === "deny") return { decision: "deny" };
    let grantedPermissions: unknown = null;
    if (subject.kind === "permission_grant") {
      grantedPermissions = subject.permissions ?? null;
    } else if (decision === "allow_for_session" && (subject.kind === "command" || subject.kind === "file_change")) {
      grantedPermissions = subject.sessionGrant ?? null;
    }
    return { decision, grantedPermissions };
  }

  function buildUserAnswerInteractionResolution(
    raw: unknown,
    answersInput: unknown,
  ): Record<string, unknown> {
    const entry = asRecord(raw);
    const payload = asRecord(entry.payload);
    if (payload.kind !== "user_question") {
      throw new Error(`Interaction ${String(entry.id ?? "")} has kind ${String(payload.kind ?? "unknown")}; expected a user question.`);
    }
    const questions = Array.isArray(payload.questions) ? payload.questions.map(asRecord) : [];
    const questionById = new Map(questions.map((question) => [String(question.id ?? ""), question]));
    const provided = asRecord(answersInput ?? {});
    for (const key of Object.keys(provided)) {
      if (!questionById.has(key)) throw new Error(`Answer references unknown question '${key}'.`);
    }
    const answers: Record<string, { selected: string[]; freeText?: string }> = {};
    for (const [questionId, rawAnswer] of Object.entries(provided)) {
      const question = questionById.get(questionId)!;
      const answer = asRecord(rawAnswer);
      const selected = Array.isArray(answer.selected) ? answer.selected.map(String) : [];
      if (new Set(selected).size !== selected.length) {
        throw new Error(`Question '${questionId}' includes duplicate choices.`);
      }
      const options = Array.isArray(question.options) ? question.options.map(asRecord) : [];
      const optionValues = new Set(options.map((option) => String(option.value ?? "")));
      for (const value of selected) {
        if (!optionValues.has(value)) {
          throw new Error(`Question '${questionId}' does not offer choice '${value}'.`);
        }
      }
      if (!question.multiSelect && selected.length > 1) {
        throw new Error(`Question '${questionId}' accepts only one choice.`);
      }
      const entryAnswer: { selected: string[]; freeText?: string } = { selected };
      if (answer.freeText !== undefined) {
        const freeText = String(answer.freeText).trim();
        if (!question.allowFreeText) throw new Error(`Question '${questionId}' does not accept free text.`);
        if (!freeText) throw new Error(`Question '${questionId}' free text cannot be empty.`);
        entryAnswer.freeText = freeText;
      }
      answers[questionId] = entryAnswer;
    }
    for (const question of questions) {
      const questionId = String(question.id ?? "");
      const answer = answers[questionId];
      if (question.required && (!answer || (answer.selected.length === 0 && answer.freeText === undefined))) {
        throw new Error(`Missing answer for question '${questionId}'.`);
      }
    }
    return { kind: "user_answer", answers };
  }

  function planCommandInput(promptText: string): Array<Record<string, unknown>> {
    return [{
      type: "text",
      text: `/plan ${promptText}`,
      mentions: [{
        start: 0,
        end: "/plan".length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          source: "command",
          origin: "builtin",
          label: "plan",
          argumentHint: null,
        },
      }],
    }];
  }

  registerAgentTool({
    name: "aks_spawn_worker",
    description: "Delegate to a configured AKS assistant in a child BB thread. Uses BB threads.spawn with parent link, worktree/environment reuse, host-configured execution defaults (aks_worker_execution), durable spawn attempts and AKS worker metadata. The first input is held until task assignment is confirmed. Pass a stable attemptId to retry safely: the same key recovers an unknown spawn without creating a second thread, while a deliberate new launch uses a new attemptId. Planning and architecture delegates can work without a taskId. Read-only roles use host restrictions: OpenCode workers use the provider Plan session option, other providers start their first message with /plan. Managers delegate within their role boundaries.",
    presentation: {
      label: { pending: "Spawning AKS worker", completed: "Spawned AKS worker" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100).optional(),
      role: z.string().min(1).max(40).refine(isWorkerRole, "Unknown assistant role"),
      title: z.string().trim().min(1).max(200).optional(),
      prompt: z.string().trim().max(8000).optional(),
      attemptId: z.string().trim().min(1).max(200).optional(),
      operationId: z.string().trim().min(1).max(200).optional(),
    }),
    async execute(input, ctx) {
      const parent = await ensureToolAllowed("aks_spawn_worker", ctx);
      const child = assistants[input.role]!;
      if (child.caste === "elite" || (parent.mode === "worker" && child.caste !== "workers")) {
        throw new Error("Select an eligible delegate from the assistant catalog.");
      }
      const roleProfile = assistants[input.role]!.profile;
      const requiresTask = !["planner", "architect"].includes(roleProfile);
      if (requiresTask && !input.taskId) {
        throw new Error(`taskId is required for worker role ${input.role}`);
      }
      const taskId = input.taskId?.trim() || null;
      const attemptId = (input.attemptId?.trim() || input.operationId?.trim() || randomUUID()).slice(0, 200);
      const attemptKey = buildSpawnAttemptKey({
        projectId: ctx.projectId,
        parentThreadId: ctx.threadId,
        taskId,
        role: input.role,
        attemptId,
      });
      const assignmentRequired = Boolean(
        taskId && (roleProfile === "test-writer" || roleProfile === "implementer" || roleProfile === "verifier"),
      );
      const meta = await readThreadMetadata(ctx.threadId);
      const saved = parseExecution(meta.aksWorkerExecution) ?? {};
      const profile = await workerModelProfile(ctx.projectId, input.role);
      const configured = profile.value;
      // Changing provider without explicitly choosing a model must not copy
      // the previous provider's model, reasoning level or service tier.
      const independent = saved.providerId && saved.providerId !== configured.providerId;
      const inherited: WorkerExecution = independent ? { ...saved } : { ...configured, ...saved };
      const policy = policyForState({ mode: "worker", role: input.role });
      const execution: WorkerExecution & { permissionMode?: string } = {
        providerId: inherited.providerId,
        model: inherited.model,
        reasoningLevel: inherited.reasoningLevel,
        serviceTier: inherited.serviceTier,
        permissionMode: policy.permissionMode,
      };
      let currentThread: Record<string, unknown> = {};
      try {
        currentThread = asRecord(await bb.sdk.threads.get({ threadId: ctx.threadId }) as unknown);
      } catch { /* environment defaults to project-default */ }
      const environmentId = typeof currentThread.environmentId === "string" && currentThread.environmentId
        ? currentThread.environmentId
        : null;
      const environment = environmentId
        ? { type: "reuse", environmentId }
        : { type: "project-default" };

      const [taskResult, statusResult] = await Promise.all([
        taskId ? knowledge({ operation: "task_get", input: { taskId } }, ctx) : Promise.resolve(null),
        knowledge({ operation: "project_status", input: {} }, ctx).catch(() => null),
      ]);
      const task = taskId ? taskRecordOf(taskResult) : {};
      const status = asRecord(statusResult);
      const project = asRecord(status.project);
      const health = asRecord(status.health);
      const gates = asRecord(health.gates);
      const dorRecord = task.dor && typeof task.dor === "object" && !Array.isArray(task.dor)
        ? asRecord(task.dor)
        : {};
      const tdd = asRecord(task.tdd);
      const title = input.title?.trim() || `${taskId ?? "AKS"} · ${input.role}`;
      const dorLine = Object.keys(dorRecord).length
        ? Object.entries(dorRecord).map(([key, value]) => `${key}=${String(value)}`).join("; ")
        : "not filled";
      const disabled = disabledModules(ctx.projectId);
      const workerTools = policy.tools.filter(name => toolEnabled(name, disabled));
      const skillsEnabled = toolEnabled("aks_skills", disabled);
      const prompt = renderWorkerSpawnPrompt({
        role: input.role,
        taskId,
        projectName: String(project.name ?? ctx.projectId),
        projectCode: typeof project.code === "string" && project.code ? project.code : null,
        projectPath: typeof project.path === "string" && project.path ? project.path : null,
        gates: { tdd: Boolean(gates.tdd), dor: Boolean(gates.dor), dod: Boolean(gates.dod) },
        qualityYml: health.hasQualityFile ? String(health.qualityFile ?? "found") : "missing",
        task: taskId
          ? {
              id: String(task.id ?? taskId),
              status: String(task.status ?? "?"),
              description: String(task.description ?? ""),
              dor: dorLine,
              tddFailing: String(tdd.failing_test_exists ?? "false"),
              tddPass: String(tdd.tests_pass ?? "false"),
              tddArtifact: String(tdd.artifact_id ?? "—"),
              tddVerifier: String(asRecord(tdd.verifier).status ?? "none"),
            }
          : null,
        tools: workerTools,
        skillsEnabled,
        readOnlyMemory: policy.readOnlyMemory,
        extra: input.prompt || undefined,
      });

      // Effective provider: explicit thread execution (aks_worker_execution),
      // otherwise mode defaults, then the orchestrator thread's provider, then
      // the current execution's persisted provider.
      let resolvedProviderId: string | undefined = execution.providerId
        ?? (typeof currentThread.providerId === "string" && currentThread.providerId ? currentThread.providerId : undefined)
        ?? (await currentExecutionFor(ctx.threadId))?.providerId;
      let providerInfo = await providerInfoFor(resolvedProviderId);
      const modes = providerInfo && Array.isArray(asRecord(providerInfo.capabilities).permissionModes)
        ? (asRecord(providerInfo.capabilities).permissionModes as unknown[]).map(String)
        : null;
      // Host policy prefers Full access and falls back to the most autonomous
      // mode the provider supports; agent-supplied values are ignored.
      const spawnPermissionMode = modes === null
        ? policy.permissionMode
        : WORKER_PERMISSION_MODES.find((mode) => modes.includes(mode));
      if (spawnPermissionMode && spawnPermissionMode !== policy.permissionMode) {
        bb.log.warn(
          `AKS worker role ${input.role}: provider ${resolvedProviderId ?? "unknown"} does not support ${policy.permissionMode}; using ${spawnPermissionMode}`,
        );
      }
      let readOnlyMode: ReadOnlyMode | null = null;
      if (policy.readOnlyCode) {
        readOnlyMode = readOnlyModeForProvider(resolvedProviderId, providerInfo);
        if (!readOnlyMode) {
          // The resolved provider cannot serve a read-only worker: fall back to
          // a plan-capable provider (orchestrator thread, worker default, or any
          // host provider) instead of failing outright. An explicit
          // aks_worker_execution choice that *is* plan-capable is never touched.
          const fallback = await resolveReadOnlyProvider(
            resolvedProviderId,
            typeof currentThread.providerId === "string" && currentThread.providerId ? currentThread.providerId : undefined,
            ctx.projectId,
          );
          if (!fallback) {
            throw readOnlyProviderUnsupportedError(`role ${input.role}`, resolvedProviderId);
          }
          bb.log.warn(
            `AKS worker role ${input.role}: provider ${resolvedProviderId} is not plan-capable, using ${fallback} instead`,
          );
          resolvedProviderId = fallback;
          providerInfo = await providerInfoFor(resolvedProviderId);
          readOnlyMode = readOnlyModeForProvider(resolvedProviderId, providerInfo);
        }
      }

      const buildResult = (threadId: string, resultTitle: string): Record<string, unknown> => ({
        threadId,
        title: resultTitle,
        providerId: resolvedProviderId ?? null,
        model: execution.model ?? null,
        reasoningLevel: execution.reasoningLevel ?? null,
        serviceTier: execution.serviceTier ?? null,
        permissionMode: spawnPermissionMode ?? null,
        readOnlyCode: policy.readOnlyCode,
        readOnlyMemory: policy.readOnlyMemory,
        executionSource: Object.keys(saved).length
          ? "host"
          : Object.keys(configured).length ? "mode-default" : "bb-default",
        executionProfile: Object.keys(saved).length ? "thread" : profile.source,
        role: input.role,
        taskId,
        parentThreadId: ctx.threadId,
        assignmentError: null,
        attemptId,
        attemptKey,
      });

      const assignWorker = async (threadId: string): Promise<void> => {
        if (!taskId) return;
        if (roleProfile === "test-writer" || roleProfile === "implementer") {
          await knowledge({
            operation: "task_assign",
            input: {
              taskId,
              role: input.role,
              assignee: threadId,
              operationId: `assign:${threadId}`,
            },
          }, ctx);
        } else if (roleProfile === "verifier") {
          await knowledge({
            operation: "task_assign",
            input: {
              taskId,
              role: "verifier",
              operationId: `role:${threadId}`,
            },
          }, ctx);
        }
      };

      const failAttempt = async (
        record: SpawnAttemptRecord,
        threadId: string | null,
        errorMessage: string,
      ): Promise<never> => {
        await writeSpawnAttempt({
          ...record,
          threadId: threadId ?? record.threadId,
          status: "failed",
          error: errorMessage,
        });
        try {
          await recheckMessageDispatch();
        } catch (error) {
          bb.log.warn(`AKS spawn failure recheck failed: ${messageOf(error)}`);
        }
        throw new Error(errorMessage);
      };

      return withSpawnAttemptLock(attemptKey, async () => {
        const existing = await readSpawnAttemptByKey(attemptKey);
        let record: SpawnAttemptRecord;
        if (existing) {
          if (existing.status === "failed") {
            throw new Error(
              `AKS worker spawn attempt ${attemptId} failed earlier: ${existing.error ?? "unknown error"}. Use a new attemptId only for a deliberate new launch.`,
            );
          }
          if (existing.status === "assigned" && existing.threadId) {
            await recheckMessageDispatch();
            let workerStatus: string | null = null;
            try {
              const worker = asRecord(await bb.sdk.threads.get({ threadId: existing.threadId }) as unknown);
              workerStatus = typeof worker.status === "string" ? worker.status : null;
            } catch { /* a missing status is not a successful or completed worker */ }
            const resumeRequired = workerStatus === "error" || workerStatus === "interrupted";
            const result = {
              ...(existing.result ?? buildResult(existing.threadId, existing.title)),
              threadId: existing.threadId,
              attemptId,
              attemptKey,
              recoveredExisting: true,
              workerStatus,
              resumeRequired,
              ...(resumeRequired ? {
                nextAction: "Inspect the same worker's last result before sending a resume message. Do not start a duplicate worker or replay side effects.",
              } : !workerStatus ? {
                nextAction: "Worker status is unknown; inspect the same worker before deciding what to do next.",
              } : {}),
            };
            return bounded(JSON.stringify(result, null, 2));
          }
          record = existing;
          if (!record.threadId && record.status === "spawning") {
            let recovered: string | null = null;
            try {
              recovered = await findSpawnAttemptThread(record);
            } catch (error) {
              throw new Error(
                `AKS spawn attempt ${attemptId} could not verify BB threads after an unknown spawn outcome: ${messageOf(error)}. Retry with the same attemptId to recover; do not start a new attempt blindly.`,
              );
            }
            if (!recovered) {
              await failAttempt(
                record,
                null,
                `AKS spawn attempt ${attemptId} has an unknown outcome and no matching BB thread was found by attempt metadata; refusing to spawn a second thread blindly. Use a new attemptId only for a deliberate new launch.`,
              );
            }
            record = { ...record, threadId: recovered, status: "thread_created", error: null };
            await writeSpawnAttempt(record);
          } else if (record.status === "thread_created" && !record.threadId) {
            await failAttempt(
              record,
              null,
              `AKS spawn attempt ${attemptId} is marked thread_created but has no threadId; refusing to guess.`,
            );
          }
        } else {
          record = {
            version: 1,
            key: attemptKey,
            attemptId,
            projectId: ctx.projectId,
            parentThreadId: ctx.threadId,
            taskId,
            role: input.role,
            title,
            threadId: null,
            status: "spawning",
            error: null,
            assignmentRequired,
            result: buildResult("", title),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await writeSpawnAttempt(record);
        }

        let threadId = record.threadId;
        if (!existing) {
          const spawnArgs: Record<string, unknown> = {
            projectId: ctx.projectId,
            environment,
            parentThreadId: ctx.threadId,
            title: record.title,
            pluginMetadata: {
              aksMode: "worker",
              aksRole: input.role,
              ...(taskId ? { aksTaskId: taskId } : {}),
              ...(readOnlyMode ? { aksReadOnlyMode: readOnlyMode } : {}),
              aksSpawnAttemptKey: attemptKey,
            },
            parentNotifications: "auto",
          };
          if (resolvedProviderId) spawnArgs.providerId = resolvedProviderId;
          for (const key of ["model", "reasoningLevel", "serviceTier"] as const) {
            if (execution[key]) spawnArgs[key] = execution[key];
          }
          if (spawnPermissionMode) spawnArgs.permissionMode = spawnPermissionMode;
          if (readOnlyMode === "plan-command") {
            spawnArgs.input = planCommandInput(prompt);
          } else {
            spawnArgs.prompt = prompt;
            if (readOnlyMode === "opencode-session") spawnArgs.sessionOptions = { mode: "plan" };
          }
          try {
            const spawned = asRecord(await bb.sdk.threads.spawn(spawnArgs as never));
            threadId = typeof spawned.id === "string"
              ? spawned.id
              : typeof spawned.threadId === "string"
                ? spawned.threadId
                : "";
            if (!threadId) throw new Error("BB threads.spawn did not return a thread id");
          } catch (error) {
            const failure = messageOf(error);
            await writeSpawnAttempt({ ...record, error: `BB threads.spawn failed or timed out: ${failure}` });
            throw new Error(
              `AKS worker spawn attempt ${attemptId} did not confirm a thread (${failure}). Retry with the same attemptId to recover an existing BB thread; a new attemptId will be treated as a deliberate new launch.`,
            );
          }
          record = { ...record, threadId, status: "thread_created", error: null };
          await writeSpawnAttempt(record);
        } else if (threadId) {
          const threadMeta = await readThreadMetadata(threadId);
          if (threadMeta.aksSpawnAttemptKey !== attemptKey) {
            await failAttempt(
              record,
              threadId,
              `AKS spawn attempt ${attemptId} was recovered to thread ${threadId}, but its spawn metadata does not match; refusing to use it.`,
            );
          }
        }
        if (!threadId) {
          await failAttempt(
            record,
            null,
            `AKS spawn attempt ${attemptId} did not produce a thread id; refusing to continue.`,
          );
        }
        threadId = threadId!;

        try {
          await assignWorker(threadId);
        } catch (error) {
          const failure = messageOf(error);
          const failedError = `AKS worker spawn attempt ${attemptId} created thread ${threadId}, but task assignment failed: ${failure}. The first input remains blocked and the worker was not started.`;
          await failAttempt(record, threadId, failedError);
        }

        const existingResult = record.result && typeof record.result === "object" ? record.result : null;
        const result = {
          ...(existingResult ?? buildResult(threadId, record.title)),
          threadId,
          title: record.title,
          attemptId,
          attemptKey,
          assignmentError: null,
        };
        record = { ...record, threadId, status: "assigned", error: null, result };
        await writeSpawnAttempt(record);
        await recheckMessageDispatch();
        if (taskId) void mirrorWorkerAttach(taskId, threadId);
        return bounded(JSON.stringify(result, null, 2));
      });
    },
  });

  registerAgentTool({
    name: "aks_worker_wait",
    description: "Wait for a BB worker thread to become idle (or timeout), returning its status. Uses BB threads.wait; on timeout returns a clear error with next steps.",
    presentation: {
      label: { pending: "Waiting for AKS worker", completed: "AKS worker finished" },
    },
    parameters: z.object({
      threadId: z.string().trim().min(1).max(512),
      timeoutMs: z.number().int().min(0).max(600_000).optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_worker_wait", ctx);
      await assertWorkerSpawnAttemptReady(input.threadId);
      const timeoutMs = input.timeoutMs ?? 120_000;
      const pendingResult = (threadStatus: string | null, interactions: Array<Record<string, unknown>>) => bounded(JSON.stringify({
        threadId: input.threadId,
        matched: true,
        status: "waiting_for_interaction",
        threadStatus,
        hasPendingInteraction: true,
        count: interactions.length,
        interactions,
        nextAction: "Resolve the pending interactions with aks_worker_interactions (action=list, then approve/grant/deny/answer/respond/cancel), then call aks_worker_wait again.",
      }, null, 2));
      const readThread = async (): Promise<Record<string, unknown>> => asRecord(
        await bb.sdk.threads.get({
          threadId: input.threadId,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }).catch(() => ({})) as unknown,
      );

      const initialThread = await readThread();
      if (initialThread.hasPendingInteraction === true) {
        const interactions = await pendingWorkerInteractions(input.threadId, ctx.signal).catch(() => []);
        if (interactions.length) {
          return pendingResult(typeof initialThread.status === "string" ? initialThread.status : null, interactions);
        }
      }

      const controller = new AbortController();
      let detected: { threadStatus: string | null; interactions: Array<Record<string, unknown>> } | null = null;
      const readDetected = () => detected;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;
      const poll = async (): Promise<void> => {
        if (stopped) return;
        try {
          const thread = await readThread();
          if (thread.hasPendingInteraction === true) {
            const interactions = await pendingWorkerInteractions(input.threadId, ctx.signal);
            if (interactions.length) {
              detected = {
                threadStatus: typeof thread.status === "string" ? thread.status : null,
                interactions,
              };
              controller.abort();
              return;
            }
          }
        } catch { /* interaction polling is best effort */ }
        if (!stopped && !controller.signal.aborted) {
          timer = setTimeout(() => { void poll(); }, 2000);
          timer.unref?.();
        }
      };
      if (timeoutMs >= 2000) {
        timer = setTimeout(() => { void poll(); }, 2000);
        timer.unref?.();
      }
      try {
        const result = asRecord(await bb.sdk.threads.wait({
          threadId: input.threadId,
          timeoutMs,
          signal: controller.signal,
        } as never) as unknown);
        stopped = true;
        if (timer) clearTimeout(timer);
        const activeDetection = readDetected();
        if (activeDetection) return pendingResult(activeDetection.threadStatus, activeDetection.interactions);
        const thread = asRecord(result.thread);
        return bounded(JSON.stringify({
          threadId: input.threadId,
          matched: result.matched ?? true,
          status: typeof thread.status === "string" ? thread.status : null,
          title: typeof thread.title === "string" ? thread.title : null,
          thread: thread.id ? {
            id: String(thread.id),
            status: thread.status ?? null,
            title: thread.title ?? null,
          } : null,
        }, null, 2));
      } catch (error) {
        stopped = true;
        if (timer) clearTimeout(timer);
        const activeDetection = readDetected();
        if (activeDetection) return pendingResult(activeDetection.threadStatus, activeDetection.interactions);
        const message = messageOf(error);
        if (/timed?\s*out|timeout/i.test(message)) {
          const thread = await readThread();
          const interactions = await pendingWorkerInteractions(input.threadId, ctx.signal).catch(() => []);
          if (interactions.length) {
            return pendingResult(typeof thread.status === "string" ? thread.status : null, interactions);
          }
          throw new Error(`Worker ${input.threadId} did not finish within ${timeoutMs} ms: ${message}. Read progress with aks_worker_output or inspect the thread.`);
        }
        throw error;
      } finally {
        stopped = true;
        if (timer) clearTimeout(timer);
      }
    },
  });

  registerAgentTool({
    name: "aks_worker_interactions",
    description: "Inspect and resolve pending interactions of an AKS worker thread: action=list shows approvals, permission grants, user questions and plugin/request forms; action=approve|grant|deny|answer|respond|cancel resolves the interaction through BB threads.interactions. Orchestrator/strategist modes only.",
    presentation: {
      label: { pending: "Handling AKS worker interactions", completed: "Handled AKS worker interactions" },
    },
    parameters: z.object({
      threadId: z.string().trim().min(1).max(512),
      action: z.enum(["list", "approve", "grant", "deny", "answer", "respond", "cancel"]),
      interactionId: z.string().trim().min(1).max(512).optional(),
      scope: z.enum(["turn", "session"]).optional(),
      answers: z.record(z.string(), z.object({
        selected: z.array(z.string()).optional(),
        freeText: z.string().optional(),
      })).optional(),
      value: z.unknown().optional(),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_worker_interactions", ctx);
      await assertWorkerSpawnAttemptReady(input.threadId);
      if (input.action === "list") {
        const interactions = await pendingWorkerInteractions(input.threadId, ctx.signal);
        return bounded(JSON.stringify({
          threadId: input.threadId,
          count: interactions.length,
          interactions,
          ...(interactions.length ? {} : { message: `No pending interactions for worker ${input.threadId}.` }),
        }, null, 2));
      }
      const interactionId = input.interactionId?.trim();
      if (!interactionId) throw new Error(`interactionId is required for action ${input.action}.`);
      if (input.action === "respond") {
        if (input.value === undefined) throw new Error("value is required for action respond.");
        const updated = await bb.sdk.threads.interactions.respond({
          threadId: input.threadId,
          interactionId,
          value: input.value,
        } as never) as unknown;
        return bounded(JSON.stringify({
          ok: true,
          action: input.action,
          threadId: input.threadId,
          interaction: compactWorkerInteraction(updated),
        }, null, 2));
      }
      if (input.action === "cancel") {
        const updated = await bb.sdk.threads.interactions.cancel({
          threadId: input.threadId,
          interactionId,
        } as never) as unknown;
        return bounded(JSON.stringify({
          ok: true,
          action: input.action,
          threadId: input.threadId,
          interaction: compactWorkerInteraction(updated),
        }, null, 2));
      }
      const raw = await bb.sdk.threads.interactions.get({
        threadId: input.threadId,
        interactionId,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      } as never) as unknown;
      const resolution = input.action === "answer"
        ? buildUserAnswerInteractionResolution(raw, input.answers)
        : buildApprovalInteractionResolution(raw, input.action, input.scope);
      const updated = await bb.sdk.threads.interactions.resolve({
        threadId: input.threadId,
        interactionId,
        resolution,
      } as never) as unknown;
      return bounded(JSON.stringify({
        ok: true,
        action: input.action,
        threadId: input.threadId,
        resolution,
        interaction: compactWorkerInteraction(updated),
      }, null, 2));
    },
  });

  registerAgentTool({
    name: "aks_worker_output",
    description: "Read the bounded final output of a BB worker thread.",
    presentation: {
      label: { pending: "Reading AKS worker output", completed: "Read AKS worker output" },
    },
    parameters: z.object({
      threadId: z.string().trim().min(1).max(512),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_worker_output", ctx);
      await assertWorkerSpawnAttemptReady(input.threadId);
      const raw = await bb.sdk.threads.output({ threadId: input.threadId }) as unknown;
      const response = asRecord(raw);
      const output = typeof raw === "string" ? raw : typeof response.output === "string" ? response.output : null;
      return output && output.trim() ? bounded(output) : "No output yet.";
    },
  });

  registerAgentTool({
    name: "aks_worker_send",
    description: "Send a follow-up message to a BB worker thread through BB messaging (threads.send). Orchestrator mode only.",
    presentation: {
      label: { pending: "Messaging AKS worker", completed: "Messaged AKS worker" },
    },
    parameters: z.object({
      threadId: z.string().trim().min(1).max(512),
      message: z.string().trim().min(1).max(20_000),
    }),
    async execute(input, ctx) {
      await ensureToolAllowed("aks_worker_send", ctx);
      await assertWorkerSpawnAttemptReady(input.threadId);
      const result = asRecord(await bb.sdk.threads.send({
        threadId: input.threadId,
        input: [{ type: "text", text: input.message, mentions: [] }],
        mode: "auto",
        senderThreadId: ctx.threadId,
      } as never) as unknown);
      const delivery = typeof result.delivery === "string" ? result.delivery : "sent";
      return `Message sent to worker ${input.threadId} (${delivery}).`;
    },
  });

  registerAgentTool({
    name: "aks_worker_list",
    description: "List child worker threads of the current AKS orchestrator thread with their AKS role, taskId and status metadata.",
    presentation: {
      label: { pending: "Listing AKS workers", completed: "Listed AKS workers" },
    },
    parameters: z.object({}),
    async execute(_input, ctx) {
      await ensureToolAllowed("aks_worker_list", ctx);
      const [workers, summaryRaw] = await Promise.all([
        listWorkerThreads(ctx.threadId, ctx.projectId, ctx.signal),
        (bb.sdk.threads.childSummary({
          threadId: ctx.threadId,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }) as Promise<unknown>).catch(() => null),
      ]);
      const summary = asRecord(summaryRaw);
      const descendants = typeof summary.unarchivedDescendantCount === "number"
        ? summary.unarchivedDescendantCount
        : null;
      const extra = descendants !== null ? Math.max(0, descendants - workers.length) : 0;
      if (!workers.length && !extra) return "No worker threads for this thread.";
      const lines = workers.map((worker) =>
        `${worker.threadId} [${worker.status ?? "?"}]${worker.hasPendingInteraction ? " interaction=pending" : ""}${worker.mode ? ` mode=${worker.mode}` : ""}${worker.role ? ` role=${worker.role}` : ""}${worker.taskId ? ` task=${worker.taskId}` : ""}${worker.title ? ` — ${worker.title}` : ""}`);
      if (extra > 0) {
        lines.push(`… and ${extra} more unlisted child threads (list limit 50, total ${descendants})`);
      }
      return bounded(lines.join("\n"));
    },
  });

  // --- Dynamic per-thread tools and instructions by AKS mode/role. ---
  bb.agents.configure((context) => {
    const rawMetadata = (context.pluginMetadata ?? {}) as Record<string, unknown>;
    if (rawMetadata.aksAiHelper === true) {
      return { tools: [], skills: [] };
    }
    const state = parseThreadMetadata(rawMetadata);
    let dataDir: string | null = null;
    try {
      dataDir = bb.server.experimental_dataDir || null;
    } catch { /* bind-gated before the server is listening */ }
    const existing = collectExistingInstructionTexts(context, dataDir);
    const disabled = disabledModules(context.project.id);
    const allowed = toolsForState(state).filter(name => toolEnabled(name, disabled));
    if (disabled.size) {
      const blocks = [
        ...(disabled.has("memory") ? [] : [coreInstructionBlock()]),
        modeInstructionBlock(state),
      ].map(block => ({
        ...block,
        body: block.body.split("\n").filter(line =>
          !(line.match(/\baks_[a-z_]+/g) ?? []).some(name => !toolEnabled(name, disabled)),
        ).join("\n"),
      }));
      return {
        tools: allowed,
        skills: disabled.has("skills") ? [] : [PLUGIN_SKILL_NAME],
        instructions: renderMissingInstructionBlocks(existing, blocks),
      };
    }
    return {
      tools: toolsForState(state),
      skills: [PLUGIN_SKILL_NAME],
      instructions: renderMissingInstructionBlocks(existing, [
        coreInstructionBlock(),
        modeInstructionBlock(state),
      ]),
    };
  });

  // --- Per-project AKS context contributed into thread instructions. ---
  // The provider must be synchronous (it sits on the thread-start path), so it
  // only reads pre-built snapshots; refreshes happen asynchronously.
  type ProjectContextSnapshot = {
    title: string;
    code?: string;
    path?: string;
    gates: Record<string, unknown>;
    activeTasks: string[];
    builtAt: number;
  };
  const projectSnapshots = new Map<string, ProjectContextSnapshot>();
  const snapshotInflight = new Map<string, Promise<void>>();
  const SNAPSHOT_TTL_MS = 60_000;

  function refreshProjectSnapshot(projectId: string): Promise<void> {
    const cached = projectSnapshots.get(projectId);
    if (cached && Date.now() - cached.builtAt < SNAPSHOT_TTL_MS) return Promise.resolve();
    const inflight = snapshotInflight.get(projectId);
    if (inflight) return inflight;
    const run = (async () => {
      try {
        const statusResult = await knowledge({ operation: "project_status", input: {} }, { projectId });
        const statusObj = asRecord(statusResult);
        const projectRecord = asRecord(statusObj.project);
        const health = asRecord(statusObj.health);
        let activeTasks: string[] = [];
        try {
          const list = await knowledge({ operation: "task_list", input: {} }, { projectId });
          const rows = Array.isArray(list)
            ? list
            : Array.isArray(asRecord(list).tasks)
              ? asRecord(list).tasks as unknown[]
              : [];
          activeTasks = rows
            .map((row) => taskRecordOf(row))
            .filter((task) => !["done", "cancelled", "canceled"].includes(String(task.status ?? "")))
            .map((task) => `${String(task.id ?? "?")} [${String(task.status ?? "?")}] ${String(task.description ?? "")}`.trim())
            .slice(0, 5);
        } catch { /* task list is supplementary */ }
        projectSnapshots.set(projectId, {
          title: typeof projectRecord.name === "string" && projectRecord.name ? projectRecord.name : projectId,
          code: typeof projectRecord.code === "string" && projectRecord.code ? projectRecord.code : undefined,
          path: typeof projectRecord.path === "string" && projectRecord.path ? projectRecord.path : undefined,
          gates: asRecord(health.gates),
          activeTasks,
          builtAt: Date.now(),
        });
      } catch {
        projectSnapshots.delete(projectId);
      } finally {
        snapshotInflight.delete(projectId);
      }
    })();
    snapshotInflight.set(projectId, run);
    return run;
  }

  function invalidateProjectSnapshots(): void {
    projectSnapshots.clear();
  }

  function projectContribution(projectId: string): string | null {
    const snapshot = projectSnapshots.get(projectId);
    if (!snapshot) return null;
    return renderProjectContext({
      title: snapshot.title,
      code: snapshot.code ?? null,
      path: snapshot.path ?? null,
      activeTasks: snapshot.activeTasks,
      gates: snapshot.gates,
    });
  }

  bb.agents.contributeInstructions((context) => {
    void refreshProjectSnapshot(context.projectId);
    return projectContribution(context.projectId);
  });

  // --- Live updates: reflect BB-side thread/project changes in the UI. ---
  let dashboardChangedTimer: ReturnType<typeof setTimeout> | null = null;
  function publishDashboardChanged(): void {
    if (dashboardChangedTimer) return;
    const timer = setTimeout(() => {
      dashboardChangedTimer = null;
      safeRealtimePublish("dashboard-changed", { at: Date.now() });
    }, 1500);
    timer.unref?.();
    dashboardChangedTimer = timer;
  }

  try {
    bb.sdk.subscribe({
      event: "project:changed",
      callback: (event) => {
        invalidateProjectSnapshots();
        if (event?.id) void refreshProjectSnapshot(event.id);
        publishDashboardChanged();
      },
    });
    bb.sdk.subscribe({
      event: "thread:changed",
      callback: () => {
        // Worker status changes land here; the snapshot TTL keeps refresh cheap.
        publishDashboardChanged();
      },
    });
  } catch (error) {
    bb.log.warn(`realtime subscriptions unavailable: ${messageOf(error)}`);
  }

  bb.events.on("thread.failed", ({ thread }) => { pendingStrategyDispatch.delete(thread.id); });
  bb.events.on("thread.deleted", ({ thread }) => { pendingStrategyDispatch.delete(thread.id); });
  bb.events.on("thread.idle", async (payload) => {
    const thread = asRecord(payload?.thread);
    const threadId = typeof thread.id === "string" ? thread.id.trim() : "";
    if (!threadId) return;
    const grant = pendingStrategyDispatch.get(threadId);
    try {
      await serializeStrategyProposal(threadId, async () => {
        if (pendingStrategyDispatch.get(threadId) === grant) {
          await applyStrategyProposal(thread, payload?.lastAssistantText ?? null, grant);
        }
      });
    } catch (error) {
      bb.log.warn(`AKS strategy proposal handler failed: ${messageOf(error)}`);
    } finally {
      if (pendingStrategyDispatch.get(threadId) === grant) pendingStrategyDispatch.delete(threadId);
    }
  });

  // --- "/aks" or «используй AKS» switches the thread into orchestrator mode.
  // A composer intent is applied only from this plugin's trusted
  // experimental_submission with its exact intentId (bound to one thread), never
  // by FIFO or creation time. Spawned worker threads hold their first input
  // until the attempt's task assignment is confirmed. Read-only modes start the
  // message with /plan (or require provider-enforced Plan on OpenCode); otherwise
  // dispatch fails closed. ---
  bb.experimental_hooks.on("message.dispatch", async (context) => {
    try {
      const threadId = context.thread?.id;
      if (threadId) pendingStrategyDispatch.delete(threadId);
      if (context.initiator !== "user") return { action: "proceed" };
      if (!threadId) return { action: "proceed" };
      const blocks = context.input?.blocks;
      const text = typeof context.input?.text === "string" ? context.input.text : "";
      const explicitAks = detectExplicitAksRequest(text);
      const projectId = context.project?.id ?? context.thread?.projectId ?? null;
      if (context.project?.id && context.thread?.projectId && context.project.id !== context.thread.projectId) {
        return {
          action: "reject",
          message: `AKS project mismatch: context project ${context.project.id} does not match thread project ${context.thread.projectId}.`,
        };
      }
      let meta = await readThreadMetadataStrict(threadId);
      let state = parseThreadMetadata(meta);

      const spawnAttemptKey = typeof meta.aksSpawnAttemptKey === "string" && meta.aksSpawnAttemptKey.trim()
        ? meta.aksSpawnAttemptKey.trim()
        : "";
      if (spawnAttemptKey) {
        let record: SpawnAttemptRecord | null;
        try {
          record = await readSpawnAttemptByKey(spawnAttemptKey);
        } catch (error) {
          // Storage failure / invalid record: fail closed, never fall through
          // to an unconfirmed worker or weaken the assignment barrier.
          return { action: "reject", message: messageOf(error) };
        }
        if (!record || record.key !== spawnAttemptKey) {
          return {
            action: "reject",
            message: `AKS worker spawn attempt record is missing for thread ${threadId}; refusing to run an unconfirmed worker.`,
          };
        }
        const parentThreadId = context.parentThreadId ?? context.thread?.parentThreadId ?? null;
        const contextError = spawnAttemptContextError(record, threadId, projectId, parentThreadId);
        if (contextError) return { action: "reject", message: contextError };
        const metaMode = typeof meta.aksMode === "string" ? meta.aksMode : null;
        const metaRole = typeof meta.aksRole === "string" ? meta.aksRole : null;
        const metaTask = typeof meta.aksTaskId === "string" && meta.aksTaskId.trim() ? meta.aksTaskId.trim() : null;
        if (metaMode !== "worker" || metaRole !== record.role || metaTask !== record.taskId) {
          return {
            action: "reject",
            message: `AKS worker metadata mismatch for thread ${threadId}: expected mode=worker role=${record.role}${record.taskId ? ` task=${record.taskId}` : ""}.`,
          };
        }
        if (record.status === "failed") {
          return {
            action: "reject",
            message: `AKS worker ${threadId} did not start because assignment failed: ${record.error ?? "assignment error"}.`,
          };
        }
        if (record.status !== "assigned") {
          return {
            action: "wait",
            reason: `AKS worker assignment pending${record.taskId ? ` for ${record.taskId}` : ""}`,
          };
        }
      }

      // `bb thread spawn` (CLI/SDK) cannot seed AKS plugin metadata, so a child
      // launched directly from an AKS orchestrator or strategist used to start
      // with AKS mode off. Adopt such children as default workers before the
      // first turn runs; never override an explicit mode, a composer/plugin
      // submission, or a non-CLI/SDK origin.
      const hasExplicitMode = meta.aksMode !== undefined && meta.aksMode !== null && meta.aksMode !== "";
      if (
        !explicitAks
        && !hasExplicitMode
        && (context.origin === "cli" || context.origin === "sdk")
      ) {
        const parentThreadId = context.parentThreadId
          ?? (typeof context.thread?.parentThreadId === "string" ? context.thread.parentThreadId : null);
        if (parentThreadId && parentThreadId !== threadId) {
          const parentMeta = await readThreadMetadataStrict(parentThreadId);
          const parentMode = typeof parentMeta.aksMode === "string" ? parentMeta.aksMode : null;
          if (parentMode === "orchestrator") {
            await updateThreadMetadata(threadId, {
              set: { aksMode: "worker", aksRole: DEFAULT_WORKER_ROLE },
              remove: ["aksReadOnlyMode"],
            });
            meta = await readThreadMetadataStrict(threadId);
            state = parseThreadMetadata(meta);
            safeRealtimePublish("aks-thread-state", {
              threadId,
              mode: "worker",
              role: DEFAULT_WORKER_ROLE,
              readOnlyMode: null,
            });
          }
        }
      }

      if (explicitAks) {
        if (state.mode !== "orchestrator") {
          const remove: string[] = [];
          if (meta.aksRole !== undefined) remove.push("aksRole");
          if (meta.aksReadOnlyMode !== undefined) remove.push("aksReadOnlyMode");
          await updateThreadMetadata(threadId, {
            set: { aksMode: "orchestrator" },
            ...(remove.length ? { remove } : {}),
          });
          meta = await readThreadMetadataStrict(threadId);
          state = parseThreadMetadata(meta);
          safeRealtimePublish("aks-thread-state", {
            threadId,
            mode: "orchestrator",
            role: null,
            readOnlyMode: null,
          });
        }
      } else {
        const submission = context.experimental_submission;
        const ownSubmission = Boolean(
          submission
          && typeof submission === "object"
          && (submission as Record<string, unknown>).pluginId === bb.pluginId,
        );
        if (ownSubmission) {
          if (!projectId) throw new Error("AKS composer submission requires a project context.");
          const threadProjectId = typeof context.thread?.projectId === "string" ? context.thread.projectId : null;
          if (threadProjectId && threadProjectId !== projectId) {
            throw new Error(
              `AKS composer submission project ${projectId} does not match thread project ${threadProjectId}.`,
            );
          }
          const binding = await bindPendingThreadModeFromSubmission(projectId, threadId, submission);
          if (binding) {
            const hasMode = meta.aksMode !== undefined && meta.aksMode !== null;
            if (!hasMode) {
              const next = normalizeModeRole(binding.intent.mode, binding.intent.role);
              let readOnlyMode: ReadOnlyMode | null = null;
              if (requiresPlanMode(next)) {
                const roleLabel = next.mode === "worker" ? `worker role ${next.role}` : next.mode;
                const providerId = await threadProviderId(threadId, context.thread?.providerId);
                const providerInfo = await providerInfoFor(providerId);
                readOnlyMode = readOnlyModeForProvider(providerId, providerInfo);
                if (!readOnlyMode) throw readOnlyProviderUnsupportedError(roleLabel, providerId);
                if (readOnlyMode === "opencode-session") {
                  await enforceOpenCodePlanSession(threadId, next, providerId, providerInfo);
                }
              }
              const set: Record<string, unknown> = { aksMode: next.mode };
              const remove: string[] = [];
              if (next.mode === "worker") set.aksRole = next.role ?? DEFAULT_WORKER_ROLE;
              else remove.push("aksRole");
              if (readOnlyMode) set.aksReadOnlyMode = readOnlyMode;
              else remove.push("aksReadOnlyMode");
              await updateThreadMetadata(threadId, { set, ...(remove.length ? { remove } : {}) });
              meta = await readThreadMetadataStrict(threadId);
              state = parseThreadMetadata(meta);
              safeRealtimePublish("aks-thread-state", {
                threadId,
                mode: next.mode,
                role: next.role,
                readOnlyMode,
              });
            }
          }
        }
      }

      const activePolicy = policyForState(state);
      if (!requiresPlanMode(state)) {
        if (meta.aksReadOnlyMode !== undefined) {
          await updateThreadMetadata(threadId, { remove: ["aksReadOnlyMode"] });
          meta = await readThreadMetadataStrict(threadId);
          state = parseThreadMetadata(meta);
        }
        return { action: "proceed" };
      }
      const roleLabel = state.mode === "worker" ? `worker role ${state.role}` : state.mode;
      const providerId = (typeof context.requestedExecution?.providerId === "string" && context.requestedExecution.providerId.trim())
        || (typeof context.thread?.providerId === "string" && context.thread.providerId.trim())
        || await threadProviderId(threadId);
      const providerInfo = await providerInfoFor(providerId);
      const actualReadOnlyMode = readOnlyModeForProvider(providerId, providerInfo);
      if (!actualReadOnlyMode) throw readOnlyProviderUnsupportedError(roleLabel, providerId);
      if (meta.aksReadOnlyMode !== actualReadOnlyMode) {
        await updateThreadMetadata(threadId, { set: { aksReadOnlyMode: actualReadOnlyMode } });
        meta = await readThreadMetadataStrict(threadId);
        state = parseThreadMetadata(meta);
      }
      if (actualReadOnlyMode === "plan-command") {
        if (!hasPlanCommandMention(blocks)) {
          return {
            action: "reject",
            message: `AKS ${roleLabel} is read-only. Start the message with /plan (the composer adds it automatically) or switch to a write-capable worker role or off.`,
          };
        }
      } else {
        const planState = await providerPlanState(threadId);
        const coldPlanRequired = planState === "unreported" && providerId === "acp-opencode"
          && context.attempt === "start-turn" && await stageColdOpenCodePlan(threadId);
        if (planState !== "plan" && !coldPlanRequired) {
          return {
            action: "reject",
            message: `AKS ${roleLabel} is read-only. Plan mode is off in the current provider session — enable Plan in BB or switch to a write-capable worker role or off.`,
          };
        }
      }
      if (allowsStrategyWrite(state) && projectId && providerId && context.attempt === "start-turn") {
        const [latest] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: 1 });
        pendingStrategyDispatch.set(threadId, { projectId, providerId, blocks, afterSeq: latest?.seq ?? 0 });
      }
      if (allowsStrategyWrite(state) && projectId && providerId && context.attempt === "start-turn") {
        const [latest] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: 1 });
        pendingStrategyDispatch.set(threadId, { projectId, providerId, blocks, afterSeq: latest?.seq ?? 0 });
      }
      return { action: "proceed" };
    } catch (error) {
      const message = messageOf(error);
      bb.log.warn(`AKS mode hook failed: ${message}`);
      return {
        action: "reject",
        message: `AKS mode or read-only enforcement failed: ${message}`,
      };
    }
  });

  // --- CLI: bb aks ... ---

  const usage = [
    "Usage:",
    "  bb aks modules [profile NAME|enable ID|disable ID|reset [ID]] [--global|--project AKS_ID] [--dry-run]",
    "  bb aks status [--json]",
    "  bb aks remember <text> [--scope project|global|domain|task|agent] [--key K] [--type T] [--domain D]",
    "      [--replace --expected-revision N] [--operation-id ID] [--project ID] [--json]",
    "  bb aks recall [query] [--scope S] [--type T] [--brief] [--limit N] [--max-tokens N] [--include-proposed] [--project ID] [--json]",
    "  bb aks history [query] [--brief] [--limit N] [--max-tokens N] [--days N] [--project ID] [--json]",
    "  bb aks get <id> [--project ID] [--json]",
    "  bb aks forget <id> --expected-revision N [--project ID] [--json]",
    "  bb aks tdd-status <ID> [--project ID] [--json]",
    "  bb aks task start \"<description>\" [--tags code] [--kind code] [--role R] [--assignee ID] [--task ID] [--operation-id ID] [--project ID] [--json]",
    "  bb aks task set-dor <ID> --field F --value V [--operation-id ID] [--project ID] [--json]",
    "  bb aks task assign <ID> --role R [--assignee ID] [--project ID] [--json]",
    "  bb aks task verify <ID> [--fail] [--note TEXT] [--expected-revision N] [--operation-id ID] [--json]",
    "  bb aks task unblock|reopen <ID> [--note TEXT] [--project ID] [--json]",
    "  bb aks task report <ID> [--force] [--dry-run] [--project ID] [--json]",
    "  bb aks task list [--status S] [--project ID] [--json]",
    "  bb aks task show <ID> [--project ID] [--json]",
    "  bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--project ID] [--json]",
    "  bb aks task run <ID> --name N --command CMD [--kind test|check] [--expect pass|fail] [--reason TEXT] [--type unit|integration|e2e|contract] [--timeout MS] [--operation-id ID] [--project ID] [--json]",
    "  bb aks test record <ID> --name N --status failing|passing [--type unit|integration|e2e|contract] [--expected-revision N] [--operation-id ID] [--json]",
    "  bb aks test repair <ID> [--error TEXT] [--limit N] [--operation-id ID] [--json]",
    "  bb aks test coverage <ID> --percent N [--operation-id ID] [--json]",
    "  bb aks test mutation <ID> --score N [--operation-id ID] [--json]",
    "  bb aks test status <ID> [--json]",
    "  bb aks check record <ID> --name N --status passed|failed [--command CMD] [--output TEXT] [--operation-id ID] [--json]",
    "  bb aks check status <ID> [--json]",
    "  bb aks retro [--project ID] [--json]",
    "  bb aks strategy create --title T [--vision V] [--value V] [--differentiation D] [--goals \"A|B\"] [--metrics \"quality=8\"] [--guardrails \"coverage>=80\"] [--horizon H] [--json]",
    "  bb aks strategy list [--status S] [--json]",
    "  bb aks strategy show <id> [--json]",
    "  bb aks plan create --title T --goal G [--strategy ID] [--scope S] [--assumptions A] [--risks R] [--rollback B] [--status S] [--json]",
    "  bb aks plan list [--status S] [--strategy ID] [--json]",
    "  bb aks plan show <id> [--json]",
    "  bb aks cycle start --hypothesis H [--kind strategy|planning|implementation] [--plan ID] [--strategy ID] [--task ID] [--baseline \"score=7\"] [--guardrails \"coverage>=80\"] [--parent ID] [--json]",
    "  bb aks cycle close <id> [--evaluation \"score=8\"] [--verdict keep|iterate|revert|stop] [--note TEXT] [--json]",
    "  bb aks cycle list|status [--kind K] [--plan ID] [--strategy ID] [--task ID] [--patience N] [--min-delta N] [--all] [--json]",
    "  bb aks cycle show <id> [--json]",
    "  bb aks decision create --key K --title T --options \"A|B\" [--context C] [--blocking] [--scope project|global] [--json]",
    "  bb aks decision list [--status S] [--all] [--json]",
    "  bb aks decision resolve <id> --choice N --rationale R [--json]",
    "  bb aks decision reopen <id> [--note TEXT] [--json]",
    "  bb aks project status [--project ID] [--json]",
    "  bb aks project rebind --to <aksProjectId> [--external ID] [--dry-run] [--project ID] [--json]",
    "  bb aks project reconcile [--all] [--dry-run] [--project ID] [--json]",
    "  bb aks skills list [--all] [--json]",
    "  bb aks skills search <query> [--online] [--json]",
    "  bb aks skills get <name> [--json]",
    "  bb aks skills draft --name <slug> --description \"Use when ...\" --body <text> [--json]",
    "  bb aks skills promote|archive <name> [--json]",
    "  bb aks skills sync [--dry-run] [--offline] [--update] [--json]",
    "  bb aks skills project list [--all] [--json]",
    "  bb aks skills project draft --name <slug> --description \"Use when ...\" --body <text> [--json]",
    "  bb aks skills project promote|archive <name> [--json]",
    "  bb aks skills project sync [--dry-run] [--json]",
  ].join("\n");

  const valueOptions = new Set([
    "key", "title", "scope", "type", "domain", "operation-id", "expected-revision",
    "confidence", "limit", "max-tokens", "days", "project", "thread", "id",
    "description", "body", "name", "score", "task",
    "value", "status", "percent", "error", "note", "to", "external", "server",
    "kind", "field", "tags", "tag", "role", "assignee", "command", "output",
    "expect", "reason", "timeout",
    "vision", "value", "differentiation", "goals", "metrics", "guardrails", "horizon", "owner",
    "strategy", "goal", "scope", "assumptions", "risks", "rollback",
    "plan", "hypothesis", "baseline", "evaluation", "verdict", "patience", "min-delta", "parent",
    "context", "options", "choice", "rationale",
  ]);
  const booleanOptions = new Set([
    "json", "brief", "replace", "include-proposed", "help",
    "global", "all", "online", "dry-run", "offline", "update", "report",
    "force", "fail", "blocking",
  ]);

  function parseCli(argv: string[]): {
    command?: string;
    positionals: string[];
    values: Record<string, string>;
    flags: Set<string>;
  } {
    const positionals: string[] = [];
    const values: Record<string, string> = {};
    const flags = new Set<string>();
    let command: string | undefined;
    for (let index = 0; index < argv.length; index += 1) {
      const token = argv[index]!;
      if (token.startsWith("--")) {
        const body = token.slice(2);
        const eq = body.indexOf("=");
        const name = eq >= 0 ? body.slice(0, eq) : body;
        const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
        if (booleanOptions.has(name)) {
          if (inline !== undefined) throw new Error(`Option --${name} does not take a value`);
          flags.add(name);
          continue;
        }
        if (!valueOptions.has(name)) throw new Error(`Unknown option --${name}`);
        const value = inline ?? argv[++index];
        if (value === undefined || value.startsWith("--")) {
          throw new Error(`Option --${name} requires a value`);
        }
        values[name] = value;
        continue;
      }
      if (command === undefined) command = token;
      else positionals.push(token);
    }
    return { command, positionals, values, flags };
  }

  function parseIntOption(values: Record<string, string>, name: string, min: number, max: number): number | undefined {
    if (values[name] === undefined) return undefined;
    const parsed = Number(values[name]);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new Error(`--${name} must be an integer in ${min}..${max}`);
    }
    return parsed;
  }

  function parseNumberOption(values: Record<string, string>, name: string, min: number, max: number): number | undefined {
    if (values[name] === undefined) return undefined;
    const parsed = Number(values[name]);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      throw new Error(`--${name} must be a number in ${min}..${max}`);
    }
    return parsed;
  }

  function cliOperationId(values: Record<string, string>): string {
    return values["operation-id"] ?? randomUUID();
  }

  function cliContext(ctx: PluginCliContext, values: Record<string, string>) {
    return {
      projectId: ctx.projectId ?? values.project ?? null,
      threadId: ctx.threadId ?? values.thread ?? null,
      signal: ctx.signal,
    };
  }

  function json(value: unknown): string {
    return JSON.stringify(value, null, 2);
  }

  bb.cli.register({
    name: "aks",
    summary: "Use AKS durable memory, project history, and activation diagnostics",
    commands: [
      { name: "modules", summary: "Inspect or change module profiles", usage: "bb aks modules [profile NAME|enable ID|disable ID|reset [ID]] [--global|--project AKS_ID] [--dry-run]" },
      { name: "assistants", summary: "List AKS roles or print a role prompt", usage: "bb aks assistants list|prompt [role] [--json]" },
      { name: "status", summary: "Show activation, memory host, and conflict state", usage: "bb aks status [--json]" },
      { name: "remember", summary: "Save durable memory", usage: "bb aks remember <text> [options]" },
      { name: "recall", summary: "Search durable memory", usage: "bb aks recall [query] [options]" },
      { name: "history", summary: "Search project history in AKS and BB", usage: "bb aks history [query] [options]" },
      { name: "get", summary: "Read one memory by id", usage: "bb aks get <id> [--json]" },
      { name: "forget", summary: "Soft-delete one memory", usage: "bb aks forget <id> --expected-revision N [--json]" },
      { name: "tdd-status", summary: "Show TDD/DoD status for a task", usage: "bb aks tdd-status <ID> [--json]" },
      { name: "task", summary: "Start, assign, inspect, verify, unblock, report and close a task through TDD/DoD gates", usage: "bb aks task <start|assign|set-dor|verify|unblock|reopen|report|list|show|done> [options]" },
      { name: "test", summary: "Record tests, repairs, coverage, mutation and TDD status", usage: "bb aks test <record|repair|coverage|mutation|status> [options]" },
      { name: "check", summary: "Record static analysis and security checks and show check status", usage: "bb aks check <record|status> [options]" },
      { name: "retro", summary: "Show project quality retrospective", usage: "bb aks retro [--json]" },
      { name: "strategy", summary: "Create, list or read project strategies", usage: "bb aks strategy <create|list|show> [options]" },
      { name: "plan", summary: "Create, list or read project plans", usage: "bb aks plan <create|list|show> [options]" },
      { name: "cycle", summary: "Run development cycles and check the stop rule", usage: "bb aks cycle <start|close|list|show|status> [options]" },
      { name: "decision", summary: "Create, list, resolve or reopen project decisions", usage: "bb aks decision <create|list|resolve|reopen> [options]" },
      { name: "project", summary: "Inspect project binding health and rebind to a canonical AKS project", usage: "bb aks project <status|rebind> [options]" },
      { name: "skills", summary: "List, search, read, draft, promote, archive and sync AKS global or project skills", usage: "bb aks skills <list|search|get|draft|promote|archive|sync|project> [options]" },
    ],
    async run(argv, ctx): Promise<PluginCliResult> {
      const jsonOutput = argv.includes("--json");
      try {
        const { command, positionals, values, flags } = parseCli(argv);
        if (!command || command === "help" || flags.has("help")) {
          return { exitCode: 0, stdout: usage };
        }
        const context = cliContext(ctx, values);
        switch (command) {
          case "modules": {
            if (flags.has("global") && values.project || positionals.length && !flags.has("global") && !values.project) {
              throw new Error("Choose --global or --project AKS_ID");
            }
            const input = moduleRequest.parse({ args: positionals, project: values.project, preview: flags.has("dry-run") });
            return { exitCode: 0, stdout: json(await manageModules(input)) };
          }
          case "status": {
            const status = publicStatus(await ensureActivation({ force: true }));
            return {
              exitCode: status.ready ? 0 : 1,
              stdout: jsonOutput
                ? json(status)
                : [
                    `AKS: ${status.state}`,
                    `Memory host: ${status.hostId || "unknown"}`,
                    `Core API: ${status.coreApiVersion ?? "unknown"}`,
                    `Conflicts disabled: ${status.conflictsDisabled.length ? status.conflictsDisabled.join(", ") : "none"}`,
                    ...(status.error ? [`Error: ${status.error}`] : []),
                  ].join("\n"),
            };
          }
          case "remember": {
            const text = positionals.join(" ").trim();
            if (!text) throw new Error("remember requires memory text");
            const scope = values.scope ?? "project";
            if (!MEMORY_SCOPES.includes(scope as never)) {
              throw new Error(`--scope must be one of ${MEMORY_SCOPES.join(", ")}`);
            }
            const type = values.type;
            if (type && !MEMORY_TYPES.includes(type as never)) {
              throw new Error(`--type must be one of ${MEMORY_TYPES.join(", ")}`);
            }
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            let confidence: number | undefined;
            if (values.confidence !== undefined) {
              confidence = Number(values.confidence);
              if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
                throw new Error("--confidence must be a number in 0..1");
              }
            }
            const operationId = cliOperationId(values);
            const input = omitUndefined({
              text,
              key: values.key,
              title: values.title,
              scope,
              type,
              domain: values.domain,
              replace: flags.has("replace") || undefined,
              expectedRevision,
              operationId,
              status: undefined,
              confidence,
            });
            const result = await knowledge({ operation: "remember", input }, context) as Record<string, unknown>;
            return {
              exitCode: 0,
              stdout: jsonOutput
                ? json(operationJson(result, operationId))
                : `${formatRememberResult(result)}\noperationId: ${operationId}`,
            };
          }
          case "recall": {
            const input = omitUndefined({
              query: positionals.join(" ").trim() || undefined,
              scope: values.scope,
              type: values.type,
              brief: flags.has("brief") || undefined,
              limit: parseIntOption(values, "limit", 1, 50),
              maxTokens: parseIntOption(values, "max-tokens", 1, 4000),
              includeProposed: flags.has("include-proposed") || undefined,
            });
            const result = await knowledge({ operation: "recall", input }, context) as { text?: string };
            return {
              exitCode: 0,
              stdout: jsonOutput ? json(result) : (result.text ?? "Nothing found."),
            };
          }
          case "history": {
            const text = await historyTool({
              query: positionals.join(" ").trim() || undefined,
              brief: flags.has("brief") || undefined,
              limit: parseIntOption(values, "limit", 1, 50),
              maxTokens: parseIntOption(values, "max-tokens", 1, 4000),
              days: parseIntOption(values, "days", 1, 36_500),
            }, context);
            return {
              exitCode: 0,
              stdout: jsonOutput ? json({ text }) : text,
            };
          }
          case "get": {
            if (positionals.length !== 1) throw new Error("get requires exactly one memory id");
            const result = await knowledge({ operation: "get", input: { id: positionals[0] } }, context) as Record<string, unknown> | null;
            if (!result) return { exitCode: 1, stderr: "Memory not found or not visible in this project context." };
            return { exitCode: 0, stdout: jsonOutput ? json(result) : formatMemory(result) };
          }
          case "forget": {
            if (positionals.length !== 1) throw new Error("forget requires exactly one memory id");
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            if (expectedRevision === undefined) {
              throw new Error("forget requires --expected-revision N");
            }
            const result = await knowledge({
              operation: "forget",
              input: { id: positionals[0], expectedRevision },
            }, context);
            return { exitCode: 0, stdout: jsonOutput ? json(result) : `Forgot ${positionals[0]}` };
          }
          case "tdd-status": {
            const taskId = positionals[0] ?? values.task;
            if (!taskId) throw new Error("tdd-status requires a task id");
            const result = await knowledge({
              operation: "tdd_status",
              input: { taskId },
            }, context) as Record<string, unknown>;
            return {
              exitCode: 0,
              stdout: jsonOutput ? json(result) : formatTddStatus(result),
            };
          }
          case "task": {
            const action = positionals[0];
            if (!action) throw new Error("task requires an action: start|set-dor|verify|unblock|reopen|report|list|show|done");
            const rest = positionals.slice(1);
            const taskId = rest[0] ?? values.task;
            const operationId = cliOperationId(values);
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            if (action === "start") {
              const description = values.description ?? rest.join(" ").trim();
              if (!description) throw new Error("task start requires a description");
              const rawTags = values.tags ?? values.tag;
              const tags = rawTags ? rawTags.split(/[,\s]+/u).filter(Boolean) : undefined;
              const input = omitUndefined({
                description,
                tags,
                taskId: values.task,
                kind: values.kind,
                role: values.role,
                assignee: values.assignee,
                operationId,
                expectedRevision,
              });
              const result = await knowledge({ operation: "task_start", input }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "assign") {
              if (!taskId) throw new Error("task assign requires a task id");
              const role = values.role ?? rest[1];
              if (!role && !values.assignee) throw new Error("task assign requires --role R (and optional --assignee ID)");
              const result = await knowledge({
                operation: "task_assign",
                input: omitUndefined({
                  taskId,
                  role,
                  assignee: values.assignee,
                  operationId,
                  expectedRevision,
                }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "set-dor") {
              if (!taskId) throw new Error("task set-dor requires a task id");
              const field = values.field ?? rest[1];
              const value = values.value ?? rest.slice(values.field ? 1 : 2).join(" ").trim();
              if (!field || !value) throw new Error("task set-dor requires --field and --value");
              const result = await knowledge({
                operation: "task_set_dor",
                input: omitUndefined({ taskId, field, value, operationId, expectedRevision }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "verify") {
              if (!taskId) throw new Error("task verify requires a task id");
              const result = await knowledge({
                operation: "task_verify",
                input: omitUndefined({
                  taskId,
                  fail: flags.has("fail") || undefined,
                  note: values.note,
                  role: "verifier",
                  operationId,
                  expectedRevision,
                }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "unblock" || action === "reopen") {
              if (!taskId) throw new Error(`task ${action} requires a task id`);
              const result = await knowledge({
                operation: action === "unblock" ? "task_unblock" : "task_reopen",
                input: omitUndefined({ taskId, note: values.note, operationId, expectedRevision }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "report") {
              if (!taskId) throw new Error("task report requires a task id");
              const result = await knowledge({
                operation: "task_report",
                input: omitUndefined({
                  taskId,
                  force: flags.has("force") || undefined,
                  dryRun: flags.has("dry-run") || undefined,
                  operationId,
                  expectedRevision,
                }),
              }, context) as Record<string, unknown>;
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `Report ${String(result.relative ?? result.file ?? taskId)}: ${String(result.action ?? "kept")}${result.dryRun ? " (dry run)" : ""}\noperationId: ${operationId}`,
              };
            }
            if (action === "run") {
              if (!taskId) throw new Error("task run requires a task id");
              const name = values.name ?? rest[1];
              const command = values.command;
              if (!name) throw new Error("task run requires --name");
              if (!command) throw new Error("task run requires --command");
              const expect = values.expect ?? "pass";
              if (expect !== "pass" && expect !== "fail") throw new Error("--expect must be pass or fail");
              const kind = values.kind ?? "test";
              if (kind !== "test" && kind !== "check") throw new Error("--kind must be test or check");
              if (expect === "fail" && !values.reason) throw new Error("--reason is required for expect=fail (RED)");
              const result = await knowledge({
                operation: "task_run",
                input: omitUndefined({
                  taskId,
                  name,
                  kind,
                  type: values.type,
                  command,
                  expect,
                  reason: values.reason,
                  timeoutMs: parseIntOption(values, "timeout", 1, 3_600_000),
                  operationId,
                  expectedRevision,
                }),
              }, context) as Record<string, unknown>;
              const run = asRecord(result.run);
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `Run ${String(run.run_id ?? "?")}: ${run.valid ? (run.expected === "fail" ? "RED" : run.kind === "check" ? "passed" : "GREEN") : "INVALID"} (${String(run.kind ?? kind)} ${String(run.name ?? name)}, exit ${run.exit_code ?? "—"})\n${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "list") {
              const result = await knowledge({
                operation: "task_list",
                input: omitUndefined({ status: values.status }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(result) : formatTaskList(result),
              };
            }
            if (action === "show") {
              if (!taskId) throw new Error("task show requires a task id");
              const result = await knowledge({ operation: "task_get", input: { taskId } }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(result) : formatTaskDetail(result),
              };
            }
            if (action === "done") {
              if (!taskId) throw new Error("task done requires a task id");
              const score = parseIntOption(values, "score", 0, 10);
              if (values.score !== undefined && score === undefined) throw new Error("--score must be an integer in 0..10");
              const input = omitUndefined({
                taskId,
                score,
                report: flags.has("report") || undefined,
                operationId,
                expectedRevision,
              });
              const result = await knowledge({ operation: "task_done", input }, context) as { task?: { id?: string; status?: string; score?: number | null } };
              const task = result.task;
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `Task ${task?.id ?? taskId}: ${task?.status ?? "done"}${task?.score === null || task?.score === undefined ? "" : `, score ${task.score}/10`}\noperationId: ${operationId}`,
              };
            }
            throw new Error(`Unknown task action: ${action}`);
          }
          case "test": {
            const action = positionals[0];
            if (!action) throw new Error("test requires an action: record|repair|coverage|mutation|status");
            const rest = positionals.slice(1);
            const taskId = rest[0] ?? values.task;
            const operationId = cliOperationId(values);
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            if (action === "status") {
              if (!taskId) throw new Error("test status requires a task id");
              const result = await knowledge({ operation: "tdd_status", input: { taskId } }, context) as Record<string, unknown>;
              return { exitCode: 0, stdout: jsonOutput ? json(result) : formatTddStatus(result) };
            }
            if (action === "record") {
              if (!taskId) throw new Error("test record requires a task id");
              const name = values.name ?? rest[1];
              const status = values.status ?? rest[2];
              if (!name || !status) throw new Error("test record requires --name and --status failing|passing");
              if (status !== "failing" && status !== "passing") throw new Error("--status must be failing or passing");
              const result = await knowledge({
                operation: "task_record_test",
                input: omitUndefined({ taskId, name, status, type: values.type, operationId, expectedRevision }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "repair") {
              if (!taskId) throw new Error("test repair requires a task id");
              const limit = parseIntOption(values, "limit", 1, 20);
              const result = await knowledge({
                operation: "task_repair",
                input: omitUndefined({ taskId, error: values.error, limit, operationId, expectedRevision }),
              }, context);
              return {
                exitCode: 0,
                stdout: jsonOutput ? json(operationJson(result, operationId)) : `${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            if (action === "coverage") {
              if (!taskId) throw new Error("test coverage requires a task id");
              const percent = parseNumberOption(values, "percent", 0, 100);
              if (percent === undefined) throw new Error("test coverage requires --percent N");
              const result = await knowledge({
                operation: "task_coverage",
                input: omitUndefined({ taskId, percent, operationId, expectedRevision }),
              }, context) as Record<string, unknown>;
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `${formatTaskDetail(result)}\ncoverage: ${String(result.coverage_percent ?? percent)}%\noperationId: ${operationId}`,
              };
            }
            if (action === "mutation") {
              if (!taskId) throw new Error("test mutation requires a task id");
              const score = parseNumberOption(values, "score", 0, 100);
              if (score === undefined) throw new Error("test mutation requires --score N");
              const result = await knowledge({
                operation: "task_mutation",
                input: omitUndefined({ taskId, score, operationId, expectedRevision }),
              }, context) as Record<string, unknown>;
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `${formatTaskDetail(result)}\nmutation: ${String(result.mutation_score ?? score)}\noperationId: ${operationId}`,
              };
            }
            throw new Error(`Unknown test action: ${action}`);
          }
          case "check": {
            const action = positionals[0] ?? "status";
            const rest = positionals.slice(1);
            const taskId = rest[0] ?? values.task;
            const operationId = cliOperationId(values);
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            if (!taskId) throw new Error(`check ${action} requires a task id`);
            if (action === "status") {
              const result = await knowledge({ operation: "tdd_status", input: { taskId } }, context) as Record<string, unknown>;
              if (jsonOutput) return { exitCode: 0, stdout: json(result) };
              const checks = Array.isArray(result.checks) ? result.checks as Array<Record<string, unknown>> : [];
              const lines = checks.length
                ? checks.map((entry) => `${String(entry.name)}: ${String(entry.status)}${entry.command ? ` (${String(entry.command)})` : ""}`)
                : ["No checks recorded."];
              return { exitCode: 0, stdout: lines.join("\n") };
            }
            if (action === "record") {
              const name = values.name ?? rest[1];
              const status = values.status ?? rest[2];
              if (!name || !status) throw new Error("check record requires --name and --status passed|failed");
              if (status !== "passed" && status !== "failed") throw new Error("--status must be passed or failed");
              const result = await knowledge({
                operation: "task_check",
                input: omitUndefined({
                  taskId,
                  name,
                  status,
                  command: values.command,
                  output: values.output,
                  operationId,
                  expectedRevision,
                }),
              }, context) as Record<string, unknown>;
              const check = asRecord(result.check);
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(operationJson(result, operationId))
                  : `Check ${String(check.name ?? name)}: ${String(check.status ?? status)} recorded for ${taskId}\n${formatTaskDetail(result)}\noperationId: ${operationId}`,
              };
            }
            throw new Error(`Unknown check action: ${action}`);
          }
          case "retro": {
            const result = await knowledge({ operation: "retro", input: {} }, context);
            return { exitCode: 0, stdout: jsonOutput ? json(result) : formatRetro(result) };
          }
          case "project": {
            const action = positionals[0] ?? "status";
            if (action === "status" || action === "info") {
              const result = await knowledge({ operation: "project_status", input: {} }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : formatProjectStatus(result) };
            }
            if (action === "rebind") {
              const explicitProject = values.project ?? null;
              const projectId = explicitProject ?? ctx.projectId ?? values.external ?? null;
              const external = values.external ?? explicitProject ?? ctx.projectId ?? null;
              if (!external && !projectId) {
                throw new Error("project rebind requires project context or --external <id>");
              }
              const result = await projectsBindingAction({
                projectId: projectId ?? undefined,
                externalProjectId: external ?? undefined,
                action: "rebind",
                aksProjectId: values.to,
                dryRun: flags.has("dry-run"),
              }, ctx.signal);
              if (!result.ok) {
                return {
                  exitCode: 1,
                  ...(jsonOutput ? { stdout: json(result) } : {}),
                  stderr: result.message,
                };
              }
              return { exitCode: 0, stdout: jsonOutput ? json(result) : result.message };
            }
            if (action === "reconcile" || action === "repair") {
              const all = flags.has("all");
              const dryRun = flags.has("dry-run");
              const projectId = values.project ?? ctx.projectId ?? null;
              if (!all && !projectId) {
                throw new Error("project reconcile requires --all or a project context/--project <id>");
              }
              const report = await runProjectReconcile(
                { projectId: all ? null : projectId, all, dryRun },
                ctx.signal,
              );
              if (jsonOutput) return { exitCode: 0, stdout: json(report) };
              const totals = asRecord(report.totals);
              const projects = Array.isArray(report.projects)
                ? report.projects as Array<Record<string, unknown>>
                : [];
              const interesting = projects.filter((entry) => {
                const counts = asRecord(entry.counts);
                return Number(counts.memories ?? 0) + Number(counts.tasks ?? 0) + Number(counts.archived ?? 0) > 0
                  || (Array.isArray(entry.conflicts) && entry.conflicts.length > 0)
                  || Boolean(entry.error);
              });
              const lines = [
                `${dryRun ? "Проверка" : "Сверка"} проектов AKS: проверено ${Number(totals.projects ?? projects.length)}; перенесено память ${Number(totals.memories ?? 0)}, задачи ${Number(totals.tasks ?? 0)}; архивировано дублей ${Number(totals.archived ?? 0)}; конфликтов ${Number(totals.conflicts ?? 0)}`,
              ];
              for (const entry of (all ? interesting : projects)) {
                const target = asRecord(entry.target);
                const counts = asRecord(entry.counts);
                const conflicts = Array.isArray(entry.conflicts) ? entry.conflicts.length : 0;
                lines.push(
                  `- ${String(entry.projectId ?? "?")}: ${String(entry.from ?? "?")} → `
                  + `${target.code ? `${String(target.code)} ` : ""}${String(target.name ?? entry.to ?? "?")} (${String(target.id ?? entry.to ?? "?")})`
                  + `; память ${Number(counts.memories ?? 0)}, задачи ${Number(counts.tasks ?? 0)}, архив ${Number(counts.archived ?? 0)}`
                  + `${conflicts ? `; конфликтов: ${conflicts}` : ""}${entry.error ? `; ошибка: ${String(entry.error)}` : ""}`,
                );
              }
              return { exitCode: 0, stdout: lines.join("\n") };
            }
            throw new Error(`Unknown project action: ${action}`);
          }
          case "skills": {
            const action = positionals[0] ?? "list";
            const rest = positionals.slice(1);
            if (action === "list") {
              const result = await globalKnowledge(
                { operation: "skills_list", input: { all: flags.has("all") } },
                context.signal,
              ) as { skills?: Array<Record<string, unknown>> };
              const rows = result.skills ?? [];
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(result)
                  : rows.length
                    ? rows.map((skill) => `${String(skill.name)} [${String(skill.status)}/${String(skill.origin)}] — ${String(skill.description ?? "")}`).join("\n")
                    : "No skills.",
              };
            }
            if (action === "search") {
              const query = rest.join(" ").trim();
              if (!query) throw new Error("skills search requires a query");
              const result = await globalKnowledge(
                { operation: "skills_search", input: { query, online: flags.has("online") } },
                context.signal,
              ) as {
                local?: Array<Record<string, unknown>>;
                online?: { output?: string; error?: string } | null;
              };
              if (jsonOutput) return { exitCode: 0, stdout: json(result) };
              const lines = (result.local ?? []).map((skill) => `[active] ${String(skill.name)} — ${String(skill.description ?? "")}`);
              if (result.online?.output) {
                lines.push("", "Online suggestions (ask before installing):", result.online.output);
              } else if (result.online?.error) {
                lines.push("", `Online search unavailable: ${result.online.error}`);
              }
              return { exitCode: 0, stdout: lines.length ? lines.join("\n") : "Nothing found." };
            }
            if (action === "get") {
              const name = values.name ?? rest[0];
              if (!name) throw new Error("skills get requires a skill name");
              const result = await globalKnowledge(
                { operation: "skills_get", input: { name } },
                context.signal,
              ) as { content?: string } | null;
              if (!result) return { exitCode: 1, stderr: `Active skill not found: ${name}` };
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(result.content ?? "") };
            }
            if (action === "draft") {
              const name = values.name ?? rest[0];
              const description = values.description;
              const body = values.body;
              if (!name || !description || !body) {
                throw new Error("skills draft requires --name, --description and --body");
              }
              const result = await globalKnowledge(
                { operation: "skills_draft", input: { name, description, body, source: "bb-cli" } },
                context.signal,
              ) as { errors?: string[]; name?: string; existed?: boolean };
              if (result.errors?.length) {
                return { exitCode: 1, stderr: `Draft not created: ${result.errors.join("; ")}` };
              }
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(result)
                  : `Draft skill ${result.name} ${result.existed ? "updated" : "created"}. A person must review and promote it.`,
              };
            }
            if (action === "promote" || action === "archive") {
              const name = values.name ?? rest[0];
              if (!name) throw new Error(`skills ${action} requires a skill name`);
              const result = await globalKnowledge(
                { operation: "skills_transition", input: { name, action } },
                context.signal,
              );
              return {
                exitCode: 0,
                stdout: jsonOutput
                  ? json(result)
                  : `Skill ${name}: ${action === "promote" ? "activated" : "archived"}`,
              };
            }
            if (action === "project") {
              const sub = rest[0] ?? "list";
              const projectArgs = rest.slice(1);
              if (sub === "list") {
                const result = await knowledge(
                  { operation: "project_skills_list", input: { all: flags.has("all") } },
                  context,
                ) as { global?: Array<Record<string, unknown>>; project?: Array<Record<string, unknown>>; conflicts?: unknown[] };
                if (jsonOutput) return { exitCode: 0, stdout: json(result) };
                const lines = [
                  ...(result.global ?? []).map((skill) => `[global] ${String(skill.name)} [${String(skill.status)}/${String(skill.origin)}] — ${String(skill.description ?? "")}`),
                  ...(result.project ?? []).map((skill) => `[project] ${String(skill.name)} [${String(skill.status)}/${String(skill.origin)}] — ${String(skill.description ?? "")}`),
                ];
                return { exitCode: 0, stdout: lines.length ? lines.join("\n") : "No skills." };
              }
              if (sub === "draft") {
                const name = values.name ?? projectArgs[0];
                const description = values.description;
                const body = values.body;
                if (!name || !description || !body) {
                  throw new Error("skills project draft requires --name, --description and --body");
                }
                const result = await knowledge(
                  { operation: "project_skill_draft", input: { name, description, body, source: "bb-cli" } },
                  context,
                ) as { skill?: { name?: string }; existed?: boolean };
                return {
                  exitCode: 0,
                  stdout: jsonOutput
                    ? json(result)
                    : `Draft project skill ${result.skill?.name ?? name} ${result.existed ? "updated" : "created"}. A person must review and promote it.`,
                };
              }
              if (sub === "promote" || sub === "archive") {
                const name = values.name ?? projectArgs[0];
                if (!name) throw new Error(`skills project ${sub} requires a skill name`);
                const result = await knowledge(
                  { operation: "project_skill_transition", input: { name, action: sub } },
                  context,
                );
                return {
                  exitCode: 0,
                  stdout: jsonOutput
                    ? json(result)
                    : `Project skill ${name}: ${sub === "promote" ? "activated" : "archived"}`,
                };
              }
              if (sub === "sync") {
                const result = await knowledge(
                  { operation: "project_skills_sync", input: { dryRun: flags.has("dry-run") } },
                  context,
                ) as Record<string, unknown>;
                return { exitCode: 0, stdout: jsonOutput ? json(result) : `Project skills sync: ${String(result.dir ?? "—")}` };
              }
              throw new Error(`Unknown skills project action: ${sub}`);
            }
            if (action === "sync") {
              const result = await globalKnowledge(
                {
                  operation: "skills_sync",
                  input: {
                    dryRun: flags.has("dry-run"),
                    offline: flags.has("offline"),
                    update: flags.has("update"),
                  },
                },
                context.signal,
              ) as {
                ok?: boolean;
                installed?: unknown[];
                updated?: unknown[];
                kept?: unknown[];
                errors?: string[];
              };
              if (jsonOutput) return { exitCode: result.ok === false ? 1 : 0, stdout: json(result) };
              const lines = [
                `Installed: ${result.installed?.length ?? 0}`,
                `Updated: ${result.updated?.length ?? 0}`,
                `Actual: ${result.kept?.length ?? 0}`,
                ...(result.errors?.length ? [`Errors: ${result.errors.join("; ")}`] : []),
              ];
              return { exitCode: result.ok === false ? 1 : 0, stdout: lines.join("\n") };
            }
            throw new Error(`Unknown skills action: ${action}`);
          }
          case "strategy": {
            const action = positionals[0] ?? "list";
            const rest = positionals.slice(1);
            if (action === "create") {
              const result = await knowledge({
                operation: "strategy_create",
                input: omitUndefined({
                  title: values.title,
                  vision: values.vision,
                  valueProposition: values.value,
                  differentiation: values.differentiation,
                  goals: values.goals,
                  metrics: values.metrics,
                  guardrails: values.guardrails,
                  horizon: values.horizon,
                  owner: values.owner,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Strategy created: ${String(asRecord(asRecord(result).strategy).title ?? "")}` };
            }
            if (action === "list") {
              const result = await knowledge({
                operation: "strategy_list",
                input: omitUndefined({ status: values.status }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(result) };
            }
            if (action === "show" || action === "get") {
              const id = parseIntOption(values, "id", 1, 1_000_000) ?? Number(rest[0]);
              if (!Number.isInteger(id) || id < 1) throw new Error("strategy show requires an id");
              const result = await knowledge({ operation: "strategy_get", input: { id } }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(asRecord(result).title ?? "") };
            }
            throw new Error(`Unknown strategy action: ${action}`);
          }
          case "plan": {
            const action = positionals[0] ?? "list";
            const rest = positionals.slice(1);
            if (action === "create") {
              const result = await knowledge({
                operation: "plan_create",
                input: omitUndefined({
                  strategyId: parseIntOption(values, "strategy", 1, 1_000_000),
                  title: values.title,
                  goal: values.goal,
                  scope: values.scope,
                  assumptions: values.assumptions,
                  risks: values.risks,
                  rollbackPlan: values.rollback,
                  status: values.status,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Plan created: ${String(asRecord(asRecord(result).plan).title ?? "")}` };
            }
            if (action === "list") {
              const result = await knowledge({
                operation: "plan_list",
                input: omitUndefined({
                  status: values.status,
                  strategyId: parseIntOption(values, "strategy", 1, 1_000_000),
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(result) };
            }
            if (action === "show" || action === "get") {
              const id = parseIntOption(values, "id", 1, 1_000_000) ?? Number(rest[0]);
              if (!Number.isInteger(id) || id < 1) throw new Error("plan show requires an id");
              const result = await knowledge({ operation: "plan_get", input: { id } }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(asRecord(result).title ?? "") };
            }
            throw new Error(`Unknown plan action: ${action}`);
          }
          case "cycle": {
            const action = positionals[0] ?? "list";
            const rest = positionals.slice(1);
            if (action === "start") {
              const result = await knowledge({
                operation: "cycle_start",
                input: omitUndefined({
                  kind: values.kind,
                  strategyId: parseIntOption(values, "strategy", 1, 1_000_000),
                  planId: parseIntOption(values, "plan", 1, 1_000_000),
                  taskId: values.task,
                  hypothesis: values.hypothesis,
                  baseline: values.baseline,
                  guardrails: values.guardrails,
                  parentCycleId: parseIntOption(values, "parent", 1, 1_000_000),
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Cycle #${String(asRecord(asRecord(result).cycle).id ?? "?")} started` };
            }
            if (action === "close") {
              const id = parseIntOption(values, "id", 1, 1_000_000) ?? Number(rest[0]);
              if (!Number.isInteger(id) || id < 1) throw new Error("cycle close requires an id");
              const result = await knowledge({
                operation: "cycle_close",
                input: omitUndefined({
                  id, evaluation: values.evaluation, verdict: values.verdict, note: values.note,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Cycle #${id}: ${String(asRecord(asRecord(result).cycle).verdict ?? "")}` };
            }
            if (action === "list") {
              const result = await knowledge({
                operation: "cycle_list",
                input: omitUndefined({
                  kind: values.kind,
                  strategyId: parseIntOption(values, "strategy", 1, 1_000_000),
                  planId: parseIntOption(values, "plan", 1, 1_000_000),
                  taskId: values.task,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(result) };
            }
            if (action === "status") {
              const result = await knowledge({
                operation: "cycle_status",
                input: omitUndefined({
                  kind: values.kind,
                  strategyId: parseIntOption(values, "strategy", 1, 1_000_000),
                  planId: parseIntOption(values, "plan", 1, 1_000_000),
                  taskId: values.task,
                  patience: parseIntOption(values, "patience", 1, 100),
                  minDelta: parseNumberOption(values, "min-delta", 0, 1_000_000),
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : formatCycleStatus(result) };
            }
            if (action === "show" || action === "get") {
              const id = parseIntOption(values, "id", 1, 1_000_000) ?? Number(rest[0]);
              if (!Number.isInteger(id) || id < 1) throw new Error("cycle show requires an id");
              const result = await knowledge({ operation: "cycle_get", input: { id } }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(asRecord(result).id ?? "") };
            }
            throw new Error(`Unknown cycle action: ${action}`);
          }
          case "decision": {
            const action = positionals[0] ?? "list";
            const rest = positionals.slice(1);
            if (action === "create") {
              const result = await knowledge({
                operation: "decision_create",
                input: omitUndefined({
                  scope: values.scope,
                  key: values.key,
                  title: values.title,
                  context: values.context,
                  options: values.options,
                  blocking: flags.has("blocking") || undefined,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Decision m_${String(asRecord(asRecord(result).memory).id ?? "?")} created` };
            }
            if (action === "list") {
              const result = await knowledge({
                operation: "decision_list",
                input: omitUndefined({ status: values.status, all: flags.has("all") || undefined }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : String(result) };
            }
            if (action === "resolve" || action === "reopen") {
              const id = values.id ?? rest[0];
              if (!id) throw new Error(`decision ${action} requires an id`);
              const result = await knowledge({
                operation: action === "resolve" ? "decision_resolve" : "decision_reopen",
                input: omitUndefined({
                  id,
                  choice: parseIntOption(values, "choice", 1, 100),
                  rationale: values.rationale,
                  note: values.note,
                }),
              }, context);
              return { exitCode: 0, stdout: jsonOutput ? json(result) : `Decision m_${String(asRecord(asRecord(result).decision).memory_id ?? "?")}: ${String(asRecord(asRecord(result).decision).status ?? "")}` };
            }
            throw new Error(`Unknown decision action: ${action}`);
          }
          case "assistants": {
            const action = positionals[0] ?? "list";
            if (action === "list") {
              const rows = Object.entries(assistants).map(([id, role]) => `${id} [${role.caste}] ${role.boundaries}`);
              return { exitCode: 0, stdout: jsonOutput ? json(assistants) : rows.join("\n") };
            }
            if (action === "prompt") {
              const role = positionals[1] ?? DEFAULT_ROLE;
              const definition = assistants[role];
              if (!definition) throw new Error(`Unknown assistant role: ${role}`);
              return { exitCode: 0, stdout: jsonOutput ? json({ role: definition }) : definition.mode };
            }
            throw new Error(`Expected assistants list|prompt [role], got ${action}`);
          }
          default:
            throw new Error(`Unknown command: ${command}`);
        }
      } catch (error) {
        const message = messageOf(error);
        return {
          exitCode: 1,
          ...(jsonOutput ? { stdout: json({ ok: false, error: message }) } : {}),
          stderr: message,
        };
      }
    },
  });

  // --- Automatic project conflict sweep: repairs worktree duplicates,
  // stale bindings and empty duplicate records every five minutes without
  // user interaction. Safe by design: task conflicts are reported, not forced. ---
  bb.background.schedule("aks-project-reconcile", "*/5 * * * *", async () => {
    try {
      const values = await settings.get();
      if (values.autoHealProjects === false) return;
      const state = await ensureActivation();
      if (state.state !== "ready") return;
      const report = await runProjectReconcile({ all: true });
      const totals = asRecord(report.totals);
      if (Number(totals.archived ?? 0) || Number(totals.memories ?? 0) || Number(totals.tasks ?? 0)) {
        bb.log.info(`project reconcile sweep: ${JSON.stringify(totals)}`);
      }
    } catch (error) {
      bb.log.warn(`project reconcile sweep failed: ${messageOf(error)}`);
    }
  });

  bb.onDispose(() => {
    bb.log.info("disposed");
  });
}
