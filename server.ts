// bb-plugin-aks — AKS as BB's single durable memory system.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  defineRpcContract,
  type BbPluginApi,
  type PluginCliContext,
  type PluginCliResult,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./contract";
import { activate, findConflicts } from "./lib/activation";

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
const TOOL_INSTRUCTIONS = {
  recall: "AKS is this BB installation's single durable memory. Use aks_recall before asking the user to repeat a known project decision, rule, or preference; use aks_remember for confirmed durable facts, decisions, rules, feedback, and preferences. Do not duplicate memory in another store. Scope project is the default; global requires explicit scope=\"global\".",
  remember: "Store only durable knowledge the user confirmed or a verified project decision. Keep one fact per memory with a stable key. Replace an existing memory only with its current expectedRevision; read it with aks_get first.",
  history: "Use aks_history for past discussions outside current context. BB results are filtered to the current project, and the response notes when BB search returned a partial page.",
  skills: "Use aks_skills to inspect active AKS skills shared by agents before inventing a new procedure. After a repeatable multi-step procedure not covered by an active skill, create a draft with action=\"draft\"; drafts are inactive until a person promotes them. Online search results are suggestions only — ask the user before installing external skills or sources.",
  tdd: "Use aks_tdd_status to inspect failing_test_exists, tests_pass, mutation_score and repair_attempts for an AKS task before claiming it is ready. Use aks_task_done only after TDD, DoD, verifier and human review gates pass; it rejects incomplete work and is idempotent with operationId.",
} as const;

export const activationStatusSchema = z.object({
  state: z.enum(["pending", "ready", "error"]),
  ready: z.boolean(),
  hostId: z.string(),
  coreApiVersion: z.number().int().nullable(),
  conflictsDisabled: z.array(z.string()),
  pendingConflicts: z.array(z.string()),
  error: z.string().nullable(),
});

export const settingsSchema = z.object({
  autoDisableConflicts: z.boolean(),
  extraConflictingPlugins: z.string(),
  memoryHostId: z.string(),
  aksHome: z.string(),
});

const dashboardSchema = z.object({
  generatedAt: z.string(),
  activation: activationStatusSchema,
  settings: settingsSchema,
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
  projects: z.array(z.object({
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
  })),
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
    usageCount: z.number(),
    successCount: z.number(),
    failureCount: z.number(),
    lastUsedAt: z.number().nullable(),
    updatedAt: z.number(),
  })),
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
    toolInstructionsChars: z.number(),
    toolInstructionsTokens: z.number(),
    alwaysOnTokens: z.number(),
    recallMaxTokens: z.number(),
    historyMaxTokens: z.number(),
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
  "generatedAt" | "activation" | "settings" | "loadError" | "projects" | "prompts" | "context"
> & {
  projects: HostProject[];
};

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
  settings_update: {
    input: settingsSchema.partial().strict(),
    output: z.object({
      settings: settingsSchema,
      activation: activationStatusSchema,
    }),
  },
  skills_sync: {
    input: z.object({ dryRun: z.boolean().optional(), offline: z.boolean().optional(), update: z.boolean().optional() }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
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
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(180),
      body: z.string().trim().min(40).max(8000),
    }).strict(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
});

interface ActivationState {
  state: "pending" | "ready" | "error";
  hostId: string;
  coreApiVersion: number | null;
  conflictsDisabled: string[];
  pendingConflicts: string[];
  error: string | null;
  updatedAt: string;
}

const EMPTY_ACTIVATION: ActivationState = {
  state: "pending",
  hostId: "",
  coreApiVersion: null,
  conflictsDisabled: [],
  pendingConflicts: [],
  error: null,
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
  const lines = [
    `TDD status ${String(result.task_id ?? "unknown")}${result.required ? " (required)" : ""}`,
    `failing_test_exists: ${String(result.failing_test_exists)}`,
    `tests_pass: ${String(result.tests_pass)}`,
    `mutation_score: ${result.mutation_score === null || result.mutation_score === undefined ? "null" : String(result.mutation_score)}`,
    `repair_attempts: ${String(result.repair_attempts ?? 0)}`,
    `coverage_percent: ${result.coverage_percent === null || result.coverage_percent === undefined ? "null" : String(result.coverage_percent)}`,
    `verifier: ${(result.verifier as { status?: string } | null)?.status ?? "none"}`,
    `score_penalty: ${String(result.score_penalty ?? 0)}`,
    `adjusted_score: ${String(result.adjusted_score ?? 10)}`,
  ];
  const issues = Array.isArray(result.issues) ? result.issues : [];
  lines.push(`issues: ${issues.length ? issues.join("; ") : "none"}`);
  return bounded(lines.join("\n"));
}

function normalizePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/[\\/]+$/u, "");
  return trimmed || null;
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

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const settings = bb.settings.define({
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
    bb.realtime.publish("activation-changed", publicStatus(next));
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
    };
  }

  function settingsPublic(values: Awaited<ReturnType<typeof settings.get>>): PluginSettingsValues {
    return {
      autoDisableConflicts: values.autoDisableConflicts,
      extraConflictingPlugins: values.extraConflictingPlugins,
      memoryHostId: values.memoryHostId,
      aksHome: values.aksHome,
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

  let skillTextCache: string | undefined;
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

  async function contextStats(
    recallMaxTokens: number,
    historyMaxTokens: number,
  ): Promise<DashboardData["context"]> {
    const skillText = await readSkillText();
    const summary = skillSummaryFromText(skillText);
    const toolInstructionsChars = Object.values(TOOL_INSTRUCTIONS)
      .reduce((sum, value) => sum + value.length, 0);
    const skillSummaryTokens = Math.ceil(summary.length / 4);
    const toolInstructionsTokens = Math.ceil(toolInstructionsChars / 4);
    return {
      skillName: PLUGIN_SKILL_NAME,
      skillChars: skillText.length,
      skillTokens: Math.ceil(skillText.length / 4),
      skillSummaryChars: summary.length,
      skillSummaryTokens,
      toolCount: 5,
      toolInstructionsChars,
      toolInstructionsTokens,
      alwaysOnTokens: skillSummaryTokens + toolInstructionsTokens,
      recallMaxTokens,
      historyMaxTokens,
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

    return {
      generatedAt: new Date().toISOString(),
      activation,
      settings: settingsView,
      loadError,
      storage: hostData.storage,
      config: hostData.config,
      counts: hostData.counts,
      history: hostData.history,
      memoryTypes: hostData.memoryTypes,
      memoryScopes: hostData.memoryScopes,
      projects: decorateProjects(hostData.projects, bbProjects, serverId),
      tasks: hostData.tasks,
      memories: hostData.memories,
      skills: hostData.skills,
      prompts,
      context: await contextStats(
        hostData.config.recallMaxTokens,
        hostData.config.historyMaxTokens,
      ),
    };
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
      bb.sdk.projects.get({ projectId }) as Promise<{ name?: string }>,
    ]);
    if (!config.serverId) throw new Error("BB server identity is unavailable");
    const threadId = context.threadId ?? undefined;
    let taskId = context.taskId;
    if (!taskId && threadId && String((request.input as Record<string, unknown> | undefined)?.scope ?? "").split(",").includes("task")) {
      const metadata = await bb.sdk.threads.getPluginMetadata({ threadId }) as Record<string, unknown>;
      if (typeof metadata.taskId === "string" && metadata.taskId.trim()) taskId = metadata.taskId;
    }
    const response = await host.call(
      "knowledge",
      {
        home: target.home,
        request: omitUndefined({
          ...request,
          serverId: config.serverId,
          externalProjectId: projectId,
          projectName: project.name || projectId,
          threadId,
          taskId,
        }),
      } as never,
      {
        hostId: target.hostId,
        ...(context.signal ? { signal: context.signal } : {}),
      },
    );
    return response.result;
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

  bb.rpc.register(rpcContract, {
    activation_status: async () => publicStatus(await ensureActivation()),
    activation_refresh: async () => publicStatus(await ensureActivation({ force: true })),
    dashboard: async (_input, context) => buildDashboard(context?.experimental_signal),
    settings_update: async (input) => {
      const next = await settings.experimental_set(input);
      const activation = await ensureActivation({ force: true });
      return {
        settings: settingsPublic(next),
        activation: publicStatus(activation),
      };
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
        };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    },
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
      await ensureActivation({ force: true });
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60_000);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        if (signal.aborted) break;
        await ensureActivation({ force: true });
      }
    },
  });

  // --- Agent tools: one explicit AKS tool set, no automatic context dump. ---

  bb.agents.registerTool({
    name: "aks_recall",
    description: "Search AKS durable memory for the current project. Returns bounded memory cards; use aks_get for full text.",
    instructions: TOOL_INSTRUCTIONS.recall,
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
      const result = await knowledge(
        { operation: "recall", input: omitUndefined(input) },
        ctx,
      ) as { text?: string };
      return bounded(result.text ?? "Nothing found.");
    },
  });

  bb.agents.registerTool({
    name: "aks_remember",
    description: "Save a confirmed durable fact, decision, rule, feedback, preference, or lesson to AKS memory. Idempotent when operationId is reused with the same input.",
    instructions: TOOL_INSTRUCTIONS.remember,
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
      const { operationId, ...rest } = input;
      const result = await knowledge(
        {
          operation: "remember",
          input: omitUndefined({ ...rest, operationId: operationId ?? ctx.callId }),
        },
        ctx,
      ) as Record<string, unknown>;
      return formatRememberResult(result);
    },
  });

  bb.agents.registerTool({
    name: "aks_get",
    description: "Read one AKS memory record in full by id (for example m_12).",
    parameters: z.object({ id: z.string().trim().min(1).max(100) }),
    async execute({ id }, ctx) {
      const result = await knowledge({ operation: "get", input: { id } }, ctx) as Record<string, unknown> | null;
      if (!result) return "Memory not found or not visible in this project context.";
      return formatMemory(result);
    },
  });

  bb.agents.registerTool({
    name: "aks_history",
    description: "Search historical discussions for the current project across AKS external history and BB conversations. Returns source details and thread links when available.",
    instructions: TOOL_INSTRUCTIONS.history,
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
      return historyTool(input, ctx);
    },
  });

  bb.agents.registerTool({
    name: "aks_skills",
    description: "Work with AKS skills shared across agents: list or search active skills, read one skill, or create a draft skill after a repeatable multi-step procedure. Drafts stay inactive until a person promotes them.",
    instructions: TOOL_INSTRUCTIONS.skills,
    presentation: {
      label: { pending: "Reading AKS skills", completed: "Read AKS skills" },
    },
    parameters: z.object({
      action: z.enum(["list", "search", "get", "draft"]),
      query: z.string().trim().max(500).optional(),
      online: z.boolean().optional(),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().trim().min(1).max(180).optional(),
      body: z.string().trim().min(1).max(8000).optional(),
    }),
    async execute(input, ctx) {
      if (input.action === "list" || input.action === "search") {
        const result = await globalKnowledge({
          operation: input.action === "list" ? "skills_list" : "skills_search",
          input: omitUndefined({
            query: input.query,
            online: input.action === "search" ? input.online : undefined,
          }),
        }, ctx.signal) as {
          skills?: Array<{ name: string; description?: string; status?: string }>;
          local?: Array<{ name: string; description?: string }>;
          online?: { output?: string; error?: string; skipped?: boolean } | null;
        };
        const rows = input.action === "list" ? result.skills ?? [] : result.local ?? [];
        const lines = rows.length
          ? rows.map((skill) => `${skill.name} — ${skill.description ?? ""}`.trim())
          : ["No active skills found."];
        if (input.action === "search" && input.online === true && result.online) {
          if (result.online.output) {
            lines.push("", "Online suggestions (ask the user before installing):", result.online.output);
          } else if (result.online.error) {
            lines.push("", `Online search unavailable: ${result.online.error}`);
          }
        }
        return bounded(lines.join("\n"));
      }
      if (input.action === "get") {
        if (!input.name) return "Skill name is required. Use action=\"list\" or \"search\" first.";
        const result = await globalKnowledge({
          operation: "skills_get",
          input: { name: input.name },
        }, ctx.signal) as { content?: string } | null;
        if (!result) return `Active skill not found: ${input.name}`;
        return bounded(result.content ?? "");
      }
      if (!input.name || !input.description || !input.body) {
        return "Draft requires name, description (\"Use when …\") and body.";
      }
      const result = await globalKnowledge({
        operation: "skills_draft",
        input: {
          name: input.name,
          description: input.description,
          body: input.body,
          source: "bb-agent",
        },
      }, ctx.signal) as { errors?: string[]; name?: string; existed?: boolean };
      if (result.errors?.length) return `Draft not created: ${result.errors.join("; ")}`;
      return `Draft skill ${result.name} ${result.existed ? "updated" : "created"}. A person must review and promote it before it becomes active.`;
    },
  });

  bb.agents.registerTool({
    name: "aks_tdd_status",
    description: "Show TDD/DoD status for an AKS task: failing_test_exists, tests_pass, mutation_score, repair_attempts, coverage, verifier and issues.",
    instructions: TOOL_INSTRUCTIONS.tdd,
    presentation: {
      label: { pending: "Reading AKS TDD status", completed: "Read AKS TDD status" },
    },
    parameters: z.object({
      taskId: z.string().trim().min(1).max(100),
    }),
    async execute({ taskId }, ctx) {
      const result = await knowledge(
        { operation: "tdd_status", input: { taskId } },
        ctx,
      ) as Record<string, unknown>;
      return formatTddStatus(result);
    },
  });

  bb.agents.registerTool({
    name: "aks_task_done",
    description: "Close an AKS task after TDD/DoD gates pass. Rejects work without a failing test red phase, passing tests, report, verifier or required human approval. Idempotent with operationId; expectedRevision guards stale writes.",
    instructions: TOOL_INSTRUCTIONS.tdd,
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
      const { operationId, ...rest } = input;
      const result = await knowledge(
        {
          operation: "task_done",
          input: omitUndefined({ ...rest, operationId: operationId ?? ctx.callId }),
        },
        ctx,
      ) as { task?: { id?: string; status?: string; score?: number | null } };
      const task = result.task;
      return bounded(
        `Task ${task?.id ?? input.taskId}: ${task?.status ?? "done"}`
        + (task?.score === null || task?.score === undefined ? "" : `, score ${task.score}/10`),
      );
    },
  });

  // --- CLI: bb aks ... ---

  const usage = [
    "Usage:",
    "  bb aks status [--json]",
    "  bb aks remember <text> [--scope project|global|domain|task|agent] [--key K] [--type T] [--domain D]",
    "      [--replace --expected-revision N] [--operation-id ID] [--project ID] [--json]",
    "  bb aks recall [query] [--scope S] [--type T] [--brief] [--limit N] [--max-tokens N] [--include-proposed] [--project ID] [--json]",
    "  bb aks history [query] [--brief] [--limit N] [--max-tokens N] [--days N] [--project ID] [--json]",
    "  bb aks get <id> [--project ID] [--json]",
    "  bb aks forget <id> --expected-revision N [--project ID] [--json]",
    "  bb aks tdd-status <ID> [--project ID] [--json]",
    "  bb aks task done <ID> [--score N] [--report] [--expected-revision N] [--operation-id ID] [--project ID] [--json]",
    "  bb aks skills list [--all] [--json]",
    "  bb aks skills search <query> [--online] [--json]",
    "  bb aks skills get <name> [--json]",
    "  bb aks skills draft --name <slug> --description \"Use when ...\" --body <text> [--json]",
    "  bb aks skills promote|archive <name> [--json]",
    "  bb aks skills sync [--dry-run] [--offline] [--update] [--json]",
  ].join("\n");

  const valueOptions = new Set([
    "key", "title", "scope", "type", "domain", "operation-id", "expected-revision",
    "confidence", "limit", "max-tokens", "days", "project", "thread", "id",
    "description", "body", "name", "score", "task",
  ]);
  const booleanOptions = new Set([
    "json", "brief", "replace", "include-proposed", "help",
    "all", "online", "dry-run", "offline", "update", "report",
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
      { name: "status", summary: "Show activation, memory host, and conflict state", usage: "bb aks status [--json]" },
      { name: "remember", summary: "Save durable memory", usage: "bb aks remember <text> [options]" },
      { name: "recall", summary: "Search durable memory", usage: "bb aks recall [query] [options]" },
      { name: "history", summary: "Search project history in AKS and BB", usage: "bb aks history [query] [options]" },
      { name: "get", summary: "Read one memory by id", usage: "bb aks get <id> [--json]" },
      { name: "forget", summary: "Soft-delete one memory", usage: "bb aks forget <id> --expected-revision N [--json]" },
      { name: "tdd-status", summary: "Show TDD/DoD status for a task", usage: "bb aks tdd-status <ID> [--json]" },
      { name: "task", summary: "Close a task through TDD/DoD gates", usage: "bb aks task done <ID> [options]" },
      { name: "skills", summary: "List, search, read, draft, promote, archive and sync AKS skills", usage: "bb aks skills <list|search|get|draft|promote|archive|sync> [options]" },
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
            const input = omitUndefined({
              text,
              key: values.key,
              title: values.title,
              scope,
              type,
              domain: values.domain,
              replace: flags.has("replace") || undefined,
              expectedRevision,
              operationId: values["operation-id"] ?? randomUUID(),
              status: undefined,
              confidence,
            });
            const result = await knowledge({ operation: "remember", input }, context) as Record<string, unknown>;
            return {
              exitCode: 0,
              stdout: jsonOutput ? json(result) : formatRememberResult(result),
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
            if (action !== "done") throw new Error("task supports only: done <ID> [options]");
            const taskId = positionals[1] ?? values.task;
            if (!taskId) throw new Error("task done requires a task id");
            const score = parseIntOption(values, "score", 0, 10);
            if (values.score !== undefined && score === undefined) throw new Error("--score must be an integer in 0..10");
            const expectedRevision = parseIntOption(values, "expected-revision", 1, 1_000_000);
            const input = omitUndefined({
              taskId,
              score,
              report: flags.has("report") || undefined,
              operationId: values["operation-id"] ?? randomUUID(),
              expectedRevision,
            });
            const result = await knowledge({ operation: "task_done", input }, context) as { task?: { id?: string; status?: string; score?: number | null } };
            const task = result.task;
            return {
              exitCode: 0,
              stdout: jsonOutput
                ? json(result)
                : `Task ${task?.id ?? taskId}: ${task?.status ?? "done"}${task?.score === null || task?.score === undefined ? "" : `, score ${task.score}/10`}`,
            };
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

  bb.onDispose(() => {
    bb.log.info("disposed");
  });
}
