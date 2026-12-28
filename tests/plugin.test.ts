import { link, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "../host";
import server from "../server";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function completedPlanEvents(blocks: unknown[], reply: string, status = "completed") {
  const scope = { kind: "turn", turnId: "turn-astra" };
  return [
    { seq: 1, type: "client/turn/requested", scope: { kind: "thread" },
      data: { requestId: "req-astra", initiator: "user", input: blocks } },
    { seq: 2, type: "turn/input/accepted", scope, data: { clientRequestId: "req-astra" } },
    { seq: 3, type: "item/completed", scope, data: { item: { type: "agentMessage", text: reply } } },
    { seq: 4, type: "turn/completed", scope, data: { status } },
  ];
}

async function setup(options: {
  plugins?: Array<{ id: string; enabled: boolean }>;
  settings?: Record<string, unknown>;
  failPrepare?: () => Error | null;
  failKnowledge?: (request: Record<string, any>) => Error | null;
  bbProjects?: unknown[];
  bbSkills?: Array<{ name: string; description: string }>;
  prompts?: unknown[];
  projects?: {
    promptHistory?: (args: any) => unknown;
  };
  threadProjectId?: string;
  threadEnvironmentId?: string | null;
  environmentPaths?: Record<string, string>;
  threadMetadata?: Record<string, Record<string, unknown>>;
  providers?: unknown[];
  failPluginMetadata?: (args: { threadId: string }) => Error | null;
  threads?: {
    events?: { list: (args: any) => unknown };
    get?: (args: any) => unknown;
    getPluginMetadata?: (args: any) => unknown;
    list?: (args: any) => unknown;
    wait?: (args: any) => unknown;
    output?: (args: any) => unknown;
    send?: (args: any) => unknown;
    update?: (args: any) => unknown;
    experimental_headState?: (args: any) => unknown;
    spawn?: (args: any) => unknown;
    defaultExecutionOptions?: (args: any) => unknown;
    childSummary?: (args: any) => unknown;
    interactions?: {
      list?: (args: any) => unknown;
      get?: (args: any) => unknown;
      resolve?: (args: any) => unknown;
      respond?: (args: any) => unknown;
      cancel?: (args: any) => unknown;
    };
  };
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "bb-aks-plugin-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bbHome = join(root, "bb-home");
  const previousBbHome = process.env.AKS_BB_HOME;
  process.env.AKS_BB_HOME = bbHome;
  cleanups.push(async () => {
    if (previousBbHome === undefined) delete process.env.AKS_BB_HOME;
    else process.env.AKS_BB_HOME = previousBbHome;
  });
  const hostHarness = experimental_createHostEntryHarness(hostEntry, {
    experimental_paths: {
      dataDir: join(root, "host-data"),
      tempDir: join(root, "host-temp"),
    },
  });
  cleanups.push(() => hostHarness.experimental_dispose());

  const plugins = (options.plugins ?? []).map((plugin) => ({ ...plugin }));
  const disabled: string[] = [];
  const disable = vi.fn(async ({ pluginId }: { pluginId: string }) => {
    disabled.push(pluginId);
    const found = plugins.find((plugin) => plugin.id === pluginId);
    if (found) found.enabled = false;
    return { id: pluginId, enabled: false };
  });
  const prepared: unknown[] = [];
  const hostCalls: Array<{ method: string; input: unknown; hostId: string }> = [];
  const threadMetadata = new Map<string, Record<string, unknown>>(
    Object.entries(options.threadMetadata ?? {}).map(([id, meta]) => [id, { ...meta }]),
  );
  const spawnedThreads: Array<Record<string, unknown>> = [];
  const realtimeSubscriptions: Array<{ event: string; callback: (event: unknown) => void }> = [];
  let spawnSequence = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "aks",
    agentSkillIds: ["aks-memory"],
    settings: { aksHome: join(root, "aks-home"), ...options.settings },
    sdk: {
      system: {
        config: async () => ({
          serverId: "srv_test",
          primaryHostId: "host_primary",
        }),
      },
      subscribe: ({ event, callback }: { event: string; callback: (event: unknown) => void }) => {
        realtimeSubscriptions.push({ event, callback });
        return () => {};
      },
      providers: {
        list: async () => options.providers ?? [
          ...["provider_default", "claude", "codex", "current-provider"].map((id) => ({
            id,
            available: true,
            capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
            composerActions: [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }],
          })),
          {
            id: "acp-opencode",
            available: true,
            capabilities: { permissionModes: ["accept-edits", "full"] },
            composerActions: [],
          },
        ],
      },
      skills: { list: async () => ({ skills: options.bbSkills ?? [] }) },
      plugins: {
        list: async () => ({ plugins }),
        disable,
      },
      projects: {
        get: async ({ projectId }: { projectId: string }) => {
          const found = (options.bbProjects ?? []).find((item) => (
            item && typeof item === "object" && (item as { id?: unknown }).id === projectId
          ));
          return found ?? {
            id: projectId,
            name: `Project ${projectId}`,
          };
        },
        list: async () => options.bbProjects ?? [],
        promptHistory: async (args: any) => {
          if (options.projects?.promptHistory) return options.projects.promptHistory(args);
          return (options.prompts ?? []).filter((entry: any) => entry?.projectId === args.projectId);
        },
      },
      experimental_promptHistory: {
        list: async () => ({
          entries: options.prompts ?? [],
          nextCursor: null,
        }),
      },
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => ({
          id: environmentId,
          path: options.environmentPaths?.[environmentId] ?? null,
        }),
      },
      threads: {
        events: options.threads?.events,
        get: async ({ threadId }: { threadId: string }) => {
          if (options.threads?.get) return options.threads.get({ threadId });
          return {
            id: threadId,
            projectId: options.threadProjectId ?? "proj_default",
            environmentId: options.threadEnvironmentId ?? null,
            providerId: "provider_default",
            title: `Thread ${threadId}`,
            status: "idle",
            parentThreadId: null,
          };
        },
        getPluginMetadata: async ({ threadId }: { threadId: string }) => {
          const failure = options.failPluginMetadata?.({ threadId });
          if (failure) throw failure;
          if (options.threads?.getPluginMetadata) return options.threads.getPluginMetadata({ threadId });
          return { ...(threadMetadata.get(threadId) ?? {}) };
        },
        updatePluginMetadata: async ({
          threadId,
          set,
          remove,
        }: { threadId: string; set?: Record<string, unknown>; remove?: string[] }) => {
          const next = { ...(threadMetadata.get(threadId) ?? {}) };
          if (set) Object.assign(next, set);
          for (const key of remove ?? []) delete next[key];
          threadMetadata.set(threadId, next);
          return { ...next };
        },
        update: async (args: any) => {
          if (options.threads?.update) return options.threads.update(args);
          return { ok: true, ...args };
        },
        experimental_headState: async (args: any) => {
          if (options.threads?.experimental_headState) return options.threads.experimental_headState(args);
          return { sessionOptions: [] };
        },
        experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            metadata: { ...(threadMetadata.get(threadId) ?? {}) },
          })),
        }),
        list: async (args: any) => {
          if (options.threads?.list) return options.threads.list(args);
          return [];
        },
        defaultExecutionOptions: async (args: any) => {
          if (options.threads?.defaultExecutionOptions) return options.threads.defaultExecutionOptions(args);
          return null;
        },
        spawn: async (args: any) => {
          spawnSequence += 1;
          const threadId = `thr_worker_${spawnSequence}`;
          spawnedThreads.push({ ...args, threadId });
          if (options.threads?.spawn) return options.threads.spawn({ ...args, threadId });
          return {
            id: threadId,
            ...args,
            status: "idle",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
        wait: async (args: any) => {
          if (options.threads?.wait) return options.threads.wait(args);
          return {
            matched: true,
            target: { kind: "status", status: "idle" },
            thread: { id: args.threadId, status: "idle", title: `Thread ${args.threadId}` },
            threadId: args.threadId,
          };
        },
        childSummary: async (args: any) => {
          if (options.threads?.childSummary) return options.threads.childSummary(args);
          return { nonDeletedChildCount: 0, unarchivedDescendantCount: 0 };
        },
        output: async (args: any) => {
          if (options.threads?.output) return options.threads.output(args);
          return { output: `Output from ${args.threadId}` };
        },
        send: async (args: any) => {
          if (options.threads?.send) return options.threads.send(args);
          return { delivery: "sent" };
        },
        interactions: {
          list: async (args: any) => {
            if (options.threads?.interactions?.list) return options.threads.interactions.list(args);
            return [];
          },
          get: async (args: any) => {
            if (options.threads?.interactions?.get) return options.threads.interactions.get(args);
            const listed = options.threads?.interactions?.list
              ? await options.threads.interactions.list({ threadId: args.threadId })
              : [];
            const found = Array.isArray(listed)
              ? listed.find((item: any) => item?.id === args.interactionId)
              : undefined;
            if (!found) throw new Error(`Interaction ${args.interactionId} not found`);
            return found;
          },
          resolve: async (args: any) => {
            if (options.threads?.interactions?.resolve) return options.threads.interactions.resolve(args);
            return { id: args.interactionId, status: "resolved", resolution: args.resolution };
          },
          respond: async (args: any) => {
            if (options.threads?.interactions?.respond) return options.threads.interactions.respond(args);
            return { id: args.interactionId, status: "resolved" };
          },
          cancel: async (args: any) => {
            if (options.threads?.interactions?.cancel) return options.threads.interactions.cancel(args);
            return { id: args.interactionId, status: "interrupted" };
          },
        },
        search: async ({ query }: { query: string }) => ({
          active: {
            total: 1,
            totalCapped: false,
            results: [
              {
                thread: {
                  id: "thr_hist",
                  projectId: "proj_a",
                  title: `Conversation about ${query}`,
                },
                matches: [{ text: `We discussed ${query}` }],
              },
              {
                thread: { id: "thr_other", projectId: "proj_other", title: "Other" },
                matches: [{ text: "foreign project" }],
              },
            ],
          },
          archived: { total: 0, totalCapped: false, results: [] },
        }),
      },
    },
    experimental_callHostRpc: async (call) => {
      hostCalls.push({ method: call.method, input: call.input, hostId: call.hostId });
      const failure = call.method === "prepare" ? options.failPrepare?.() : null;
      if (failure) throw failure;
      if (call.method === "knowledge") {
        const request = (call.input as { request?: Record<string, any> })?.request;
        const knowledgeFailure = request ? options.failKnowledge?.(request) : null;
        if (knowledgeFailure) throw knowledgeFailure;
      }
      return hostHarness.experimental_call(call.method, call.input as never, {
        ...(call.signal ? { signal: call.signal } : {}),
      });
    },
  });
  await server(bb);
  cleanups.push(() => harness.lifecycle.dispose());
  const setThreadMetadata = (threadId: string, patch: Record<string, unknown>) => {
    const next = { ...(threadMetadata.get(threadId) ?? {}), ...patch };
    threadMetadata.set(threadId, next);
    return next;
  };
  const setThreadMode = (threadId: string, mode: string, extra: Record<string, unknown> = {}) => {
    const next: Record<string, unknown> = { ...(threadMetadata.get(threadId) ?? {}), aksMode: mode, ...extra };
    if (mode === "off") delete next.aksRole;
    threadMetadata.set(threadId, next);
    return next;
  };
  return {
    root, bbHome, plugins, disabled, disable, hostHarness, hostCalls, bb, harness,
    threadMetadata, spawnedThreads, setThreadMetadata, setThreadMode, realtimeSubscriptions,
  };
}

function agentConfigContext(
  pluginMetadata: Record<string, unknown> = {},
  options: { providerId?: string; environmentPath?: string } = {},
) {
  return {
    pluginMetadata,
    thread: { id: "thr_mode", title: null, parentThreadId: null, sourceThreadId: null },
    project: { id: "proj_mode", kind: "standard", name: "Mode", gitRemoteUrl: null },
    environment: options.environmentPath
      ? {
        id: "env_mode",
        name: "Mode env",
        path: options.environmentPath,
        branchName: null,
        workspaceProvisionType: null,
      }
      : null,
    host: null,
    provider: {
      id: options.providerId ?? "claude",
      model: "sonnet",
      capabilities: { supportsNativeUserQuestion: false },
    },
    origin: { kind: null, pluginId: null },
  } as never;
}

describe("AKS plugin activation", () => {
  it("prepares the runtime and disables a conflicting memory plugin on first enable", async () => {
    const ctx = await setup({
      plugins: [
        { id: "aks", enabled: true },
        { id: "memory", enabled: true },
        { id: "memory-notes", enabled: true },
        { id: "bb--memory", enabled: true },
      ],
    });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status).toMatchObject({
      state: "ready",
      ready: true,
      hostId: "host_primary",
      coreApiVersion: 1,
      conflictsDisabled: ["memory", "bb--memory"],
      error: null,
    });
    expect(ctx.disabled).toEqual(["memory", "bb--memory"]);
    expect(ctx.hostCalls[0]).toMatchObject({ method: "prepare", hostId: "host_primary" });
    const installed = await readFile(
      join(ctx.root, "host-data", "runtime", "node_modules", "yaml", "package.json"),
      "utf8",
    );
    expect(installed).toContain('"name": "yaml"');
  });

  it("disables the duplicate standalone AKS MCP for OpenCode provider threads when ready", async () => {
    const ctx = await setup();
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status.ready).toBe(true);
    const env = await ctx.harness.inspection.resolveProviderEnv("acp-opencode", {
      threadId: "thr_mcp",
      projectId: "proj_mcp",
      hostId: "host_primary",
    });
    expect(env).toEqual([
      expect.objectContaining({
        name: "AKS_MCP_DISABLE",
        value: "1",
      }),
    ]);
    const other = await ctx.harness.inspection.resolveProviderEnv("claude-code", {
      threadId: "thr_mcp",
      projectId: "proj_mcp",
      hostId: "host_primary",
    });
    expect(other).toEqual([]);
  });

  it("does not disable the standalone AKS MCP when activation failed", async () => {
    const ctx = await setup({ failPrepare: () => new Error("host offline") });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status.ready).toBe(false);
    const env = await ctx.harness.inspection.resolveProviderEnv("acp-opencode", {
      threadId: "thr_mcp",
      projectId: "proj_mcp",
      hostId: "host_primary",
    });
    expect(env).toEqual([]);
  });

  it("leaves memory enabled when runtime preparation fails, then retries successfully", async () => {
    let offline = true;
    const ctx = await setup({
      plugins: [{ id: "memory", enabled: true }],
      failPrepare: () => (offline ? new Error("host offline") : null),
    });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status).toMatchObject({ state: "error", ready: false, conflictsDisabled: [] });
    expect(status.error).toContain("host offline");
    expect(ctx.disable).not.toHaveBeenCalled();

    offline = false;
    const retried = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(retried).toMatchObject({
      state: "ready",
      ready: true,
      conflictsDisabled: ["memory"],
    });
    expect(ctx.disabled).toEqual(["memory"]);
  });

  it("disables explicitly configured extra providers but not similarly named plugins", async () => {
    const ctx = await setup({
      plugins: [
        { id: "custom-memory", enabled: true },
        { id: "memory-profiler", enabled: true },
      ],
      settings: { extraConflictingPlugins: "custom-memory, memory-profiler" },
    });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status.conflictsDisabled).toEqual(["custom-memory", "memory-profiler"]);
  });

  it("fails closed with a clear diagnostic when a conflict cannot be disabled", async () => {
    const ctx = await setup({
      plugins: [{ id: "memory", enabled: true }],
      settings: { autoDisableConflicts: false },
    });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status).toMatchObject({ state: "error", ready: false });
    expect(status.error).toContain("memory");
    expect(ctx.disable).not.toHaveBeenCalled();
  });

  it("keeps tools and CLI from writing while a conflicting provider is unresolved", async () => {
    const ctx = await setup({
      plugins: [{ id: "memory", enabled: true }],
      settings: { autoDisableConflicts: false },
    });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "must not write", key: "guard" },
      { projectId: "proj_guard", threadId: "thr_guard" },
    )).rejects.toThrow(/memory/);
  });
});

describe("AKS dashboard", () => {
  it("does not republish activation when status is read without changes", async () => {
    const ctx = await setup();
    const first = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(first.ready).toBe(true);
    const signals = ctx.harness.inspection.realtimeSignals.length;
    await ctx.harness.behavior.callRpc("activation_status", null);
    await ctx.harness.behavior.callRpc("activation_status", null);
    expect(ctx.harness.inspection.realtimeSignals.length).toBe(signals);
  });

  it("routes all memory and skill host calls through configured memoryHostId", async () => {
    const ctx = await setup({ settings: { memoryHostId: "host_memory" } });
    const status = await ctx.harness.behavior.callRpc("activation_status", null);
    expect(status).toMatchObject({ ready: true, hostId: "host_memory" });
    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Central memory host routing", key: "memory.host" },
      { projectId: "proj_memory", threadId: "thr_memory" },
    );
    await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "list" },
      { projectId: "proj_memory", threadId: "thr_memory" },
    );
    expect(ctx.hostCalls.length).toBeGreaterThan(0);
    expect(ctx.hostCalls.every((call) => call.hostId === "host_memory")).toBe(true);
  });

  it("returns storage, project, task, prompt, context stats and updates settings", async () => {
    const ctx = await setup({
      bbProjects: [
        {
          id: "proj_demo",
          name: "Demo BB",
          gitRemoteUrl: "https://github.com/acme/demo.git",
          sources: [{ path: "/tmp/demo" }],
        },
      ],
      prompts: [
        {
          id: "p1",
          createdAt: 1000,
          projectId: "proj_demo",
          input: [{ type: "text", text: "Fix the failing build" }, { type: "localImage", path: "x.png" }],
        },
        {
          id: "p2",
          createdAt: 2000,
          projectId: "proj_demo",
          input: [{ type: "text", text: "Fix   the failing build" }],
        },
        {
          id: "p3",
          createdAt: 3000,
          projectId: "proj_demo",
          input: [{ type: "text", text: "Write release notes" }],
        },
      ],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Dashboard memory example", key: "dashboard.example" },
      { projectId: "proj_demo", threadId: "thr_demo" },
    );
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const project = db.prepare("SELECT project_id FROM integration_projects WHERE external_project_id = 'proj_demo'").get() as { project_id: string };
    db.prepare("UPDATE projects SET name = ?, code = ?, path = ?, remote = ? WHERE id = ?")
      .run("Demo", "DEM", "/tmp/demo", "https://github.com/acme/demo.git", project.project_id);
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, score, created_at, updated_at)
      VALUES('DEM-1', ?, 1, 'Dashboard task', 'done', 8, 1000, 2000)`).run(project.project_id);
    db.prepare(`INSERT INTO skills(name, path, origin, status, scope, description, created_at, updated_at)
      VALUES('demo-skill', '/tmp/demo/skill', 'user', 'active', 'global', 'Demo skill', 1000, 2000)`).run();
    db.close();

    const data = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(data.activation.ready).toBe(true);
    expect(data.storage.totalBytes).toBeGreaterThan(0);
    expect(data.context.skillTokens).toBeGreaterThan(0);
    expect(data.context.alwaysOnTokens).toBeGreaterThan(0);
    expect(data.counts.tasks).toBe(1);
    expect(data.counts.memories).toBe(1);
    expect(data.tasks[0]).toMatchObject({ id: "DEM-1", status: "done", score: 8 });
    expect(data.skills.find((skill: { name: string }) => skill.name === "demo-skill")).toMatchObject({ status: "active" });
    expect(data.skills.find((skill: { name: string }) => skill.name === "tdd-protocol")).toMatchObject({ status: "active" });
    const demo = data.projects.find((p: { name: string }) => p.name === "Demo");
    expect(demo).toMatchObject({
      code: "DEM",
      memoryCount: 1,
      taskCount: 1,
      bbProjectId: "proj_demo",
      repoUrl: "https://github.com/acme/demo",
      repoLabel: "GitHub",
    });
    expect(data.prompts.total).toBe(3);
    expect(data.prompts.unique).toBe(2);
    expect(data.prompts.withAttachments).toBe(1);
    expect(data.prompts.items[0].count).toBe(2);
    expect(data.prompts.items[0].projectNames).toEqual(["Demo BB"]);

    const updated = await ctx.harness.behavior.callRpc("settings_update", {
      autoDisableConflicts: false,
      extraConflictingPlugins: "custom-memory",
      memoryHostId: "",
      aksHome: join(ctx.root, "aks-home"),
    }) as Record<string, any>;
    expect(updated.settings).toMatchObject({
      autoDisableConflicts: false,
      extraConflictingPlugins: "custom-memory",
    });
    expect(updated.activation.ready).toBe(true);
    const refreshed = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(refreshed.settings.autoDisableConflicts).toBe(false);
  });
});

describe("AKS agent tools and CLI", () => {
  it("stores, recalls, isolates projects, and reports history through one runtime", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const saved = await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      {
        text: "Release color is violet",
        key: "release.color",
        operationId: "write-1",
        type: "decision",
      },
      { projectId: "proj_a", threadId: "thr_a", callId: "call_1" },
    );
    expect(String(saved)).toContain("m_");
    const retried = await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      {
        text: "Release color is violet",
        key: "release.color",
        operationId: "write-1",
        type: "decision",
      },
      { projectId: "proj_a", threadId: "thr_a", callId: "call_1" },
    );
    expect(retried).toBe(saved);

    const recalled = await ctx.harness.behavior.callAgentTool(
      "aks_recall",
      { query: "violet", brief: true },
      { projectId: "proj_a", threadId: "thr_a" },
    );
    expect(String(recalled)).toContain("release.color");
    const isolated = await ctx.harness.behavior.callAgentTool(
      "aks_recall",
      { query: "violet" },
      { projectId: "proj_b", threadId: "thr_b" },
    );
    expect(String(isolated)).not.toContain("release.color");

    const history = await ctx.harness.behavior.callAgentTool(
      "aks_history",
      { query: "violet" },
      { projectId: "proj_a", threadId: "thr_a" },
    );
    expect(String(history)).toContain("thr_hist");
    expect(String(history)).not.toContain("thr_other");
  });

  it("manages project skills through agent tools and CLI while keeping global skills human-only", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-skills-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_skills", name: "Skills BB", sources: [{ path: workspace }] }],
    });
    ctx.setThreadMode("thr_skills", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const context = { projectId: "proj_skills", threadId: "thr_skills" };

    const drafted = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      {
        action: "draft",
        name: "release-check",
        description: "Use when preparing a project release.",
        body: "1. Run the full test suite.\n2. Update the changelog.\n3. Tag the release.",
      },
      context,
    );
    expect(String(drafted)).toMatch(/Draft project skill release-check created/);
    const file = join(workspace, ".agents", "skills", "release-check", "SKILL.md");
    expect(await readFile(file, "utf8")).toContain("Run the full test suite");
    const dashboard = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(dashboard.skills.find((skill: { name: string }) => skill.name === "release-check")).toMatchObject({
      scope: "project",
      projectName: "Skills BB",
      status: "draft",
    });
    const allGlobal = await ctx.harness.behavior.runCli(["skills", "list", "--all", "--json"]);
    expect(allGlobal.exitCode).toBe(0);
    expect(JSON.parse(allGlobal.stdout).skills.some((skill: { name: string }) => skill.name === "release-check")).toBe(false);

    const hidden = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "search", query: "release" },
      context,
    );
    expect(String(hidden)).not.toContain("release-check");
    const projectList = await ctx.harness.behavior.runCli(
      ["skills", "project", "list", "--all", "--json"],
      context,
    );
    expect(projectList.exitCode).toBe(0);
    expect(JSON.parse(projectList.stdout).project).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "release-check", status: "draft", scope: "project" }),
    ]));

    const promoted = await ctx.harness.behavior.runCli(
      ["skills", "project", "promote", "release-check", "--json"],
      context,
    );
    expect(promoted.exitCode).toBe(0);
    const read = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "get", name: "release-check" },
      context,
    );
    expect(String(read)).toContain("[project] release-check");
    expect(String(read)).toContain("Run the full test suite");
    const found = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "search", query: "release" },
      context,
    );
    expect(String(found)).toContain("[project] release-check");
    const listed = await ctx.harness.behavior.callAgentTool("aks_skills", { action: "list" }, context);
    expect(String(listed)).toContain("[global] tdd-protocol");
    expect(String(listed)).toContain("[project] release-check");

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "archive", name: "tdd-protocol" },
      context,
    )).rejects.toThrow(/Global skills are managed by the human/);

    const invalid = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "draft", name: "bad-skill", description: "no trigger", body: "too short" },
      context,
    );
    expect(String(invalid)).toMatch(/Draft not created/);

    // Project sync removes old links to global active skills and keeps real project dirs.
    const globalActive = join(ctx.root, "aks-home", "config", "skills", "active", "tdd-protocol");
    const linked = join(workspace, ".agents", "skills", "linked-global");
    await symlink(globalActive, linked);
    const synced = await ctx.harness.behavior.callAgentTool("aks_project_skills_sync", {}, context);
    expect(String(synced)).toContain("removed symlinks: 1");
    await expect(lstat(linked)).rejects.toThrow();
    const syncedRpc = await ctx.harness.behavior.callRpc("project_skills_sync", { projectId: "proj_skills" }) as Record<string, any>;
    expect(syncedRpc.ok).toBe(true);
    expect(syncedRpc.message).toContain("Навыки проекта синхронизированы");
    const registered = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "list", query: "release-check" },
      context,
    );
    expect(String(registered)).toContain("release-check");

    // Global skills stay manageable by humans through the existing CLI.
    const globalDraft = await ctx.harness.behavior.runCli([
      "skills", "draft", "--name", "global-check",
      "--description", "Use when checking global skills.",
      "--body", "1. Verify the global skill draft is listed.\n2. Promote and archive it as a human.",
      "--json",
    ]);
    expect(globalDraft.exitCode).toBe(0);
    expect(JSON.parse(globalDraft.stdout).name).toBe("global-check");
  });

  it("turns the skills router on and off from plugin settings and exposes category browsing through aks_skills", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-router-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_router", name: "Router BB", sources: [{ path: workspace }] }],
    });
    ctx.setThreadMode("thr_router", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const context = { projectId: "proj_router", threadId: "thr_router" };
    const bbSkills = join(ctx.bbHome, ".bb", "skills");
    await ctx.harness.behavior.callRpc("skills_sync", {});
    expect(fsSyncExists(join(bbSkills, "tdd-protocol"))).toBe(true);

    const drafted = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      {
        action: "draft",
        name: "router-project-skill",
        description: "Use when checking project-local skills in router mode.",
        body: "1. Open the project skill.\n2. Verify the router hides direct links.\n3. Report the category.",
      },
      context,
    );
    expect(String(drafted)).toMatch(/Draft project skill router-project-skill created/);
    await ctx.harness.behavior.runCli(["skills", "project", "promote", "router-project-skill", "--json"], context);
    await ctx.harness.behavior.callAgentTool("aks_project_skills_sync", {}, context);
    expect(fsSyncExists(join(workspace, ".bb", "skills", "router-project-skill"))).toBe(true);

    const enabled = await ctx.harness.behavior.callRpc("skills_router_update", { enabled: true }) as Record<string, any>;
    expect(enabled.ok).toBe(true);
    expect(enabled.enabled).toBe(true);
    expect(readdirSyncSafe(bbSkills)).toEqual(["skill-router"]);
    expect(fsSyncExists(join(workspace, ".bb", "skills", "router-project-skill"))).toBe(false);
    expect(fsSyncExists(join(bbSkills, "tdd-protocol"))).toBe(false);
    const dashboard = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(dashboard.settings.skillsRouterEnabled).toBe(true);
    expect(dashboard.skillsRouterStats).toMatchObject({
      managedSkills: expect.any(Number),
      totalSkills: expect.any(Number),
      savingsPercent: expect.any(Number),
      savingsTokens: expect.any(Number),
    });
    expect(dashboard.skillsRouterStats.managedSkills).toBeGreaterThan(0);
    const stats = dashboard.skillsRouterStats;
    const saved = Math.max(0, stats.managedTokens - stats.routerOverheadTokens);
    expect(stats.baselineTokens).toBeGreaterThan(0);
    expect(stats.savingsTokens).toBe(saved);
    expect(stats.savingsPercent).toBe(Math.round(100 * saved / stats.baselineTokens));

    const categories = await ctx.harness.behavior.callAgentTool("aks_skills", { action: "categories" }, context);
    expect(String(categories)).toContain("testing");
    expect(String(categories)).toContain("workflow");
    const testing = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "list", category: "testing" },
      context,
    );
    expect(String(testing)).toContain("tdd-protocol");
    expect(String(testing)).not.toContain("task-protocol");
    const fetched = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "get", name: "tdd-protocol" },
      context,
    );
    expect(String(fetched)).toContain("[global]");
    expect(String(fetched)).toContain("category: testing");

    const disabled = await ctx.harness.behavior.callRpc("skills_router_update", { enabled: false }) as Record<string, any>;
    expect(disabled.ok).toBe(true);
    expect(disabled.enabled).toBe(false);
    expect(fsSyncExists(join(bbSkills, "skill-router"))).toBe(false);
    expect(fsSyncExists(join(bbSkills, "tdd-protocol"))).toBe(true);
  });

  it("compares savings against the same large AKS catalog even if BB reports a small filtered list", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-router-stats-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_router_stats", name: "Router stats", sources: [{ path: workspace }] }],
      bbSkills: [{ name: "third-party", description: "Independent BB skill" }],
    });
    const project = "proj_router_stats";
    ctx.setThreadMode("thr_router_stats", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("project_adopt", { projectId: project });
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      const insert = db.prepare("INSERT INTO skills(name,path,origin,status,description,category,created_at,updated_at) VALUES(?,?,'agent','active',?,?,0,0)");
      const categories = ["testing", "backend", "frontend", "documentation", "workflow", "product"];
      for (let i = 0; i < 56; i++) {
        const name = "qa-managed-" + i;
        insert.run(name, join(ctx.root, name, "SKILL.md"),
          "A synthetic project skill with a moderately sized description to make a comparable catalog using mock data only.",
          categories[i % categories.length]);
      }
    } finally { db.close(); }
    const result = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    const n = result.skillsRouterStats;
    expect(n.managedSkills).toBeGreaterThanOrEqual(56);
    expect(n.totalSkills).toBe(n.managedSkills + 1);
    expect(n.baselineTokens).toBe(n.managedTokens);
    expect(n.savingsTokens).toBeGreaterThan(0);
    expect(n.savingsPercent).toBe(Math.round(100 * n.savingsTokens / n.managedTokens));
    expect(n.savingsPercent).toBeGreaterThan(0);
    expect(n.savingsPercent).toBeLessThanOrEqual(100);
  });

  it("exposes the same operations via bb aks CLI with a trusted project context", async () => {
    const ctx = await setup();
    const status = await ctx.harness.behavior.runCli(["status", "--json"]);
    expect(status.exitCode).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ state: "ready", coreApiVersion: 1 });

    const saved = await ctx.harness.behavior.runCli(
      ["remember", "Use shared", "tests", "--key", "tests.run", "--json"],
      { projectId: "proj_cli", threadId: "thr_cli" },
    );
    expect(saved.exitCode).toBe(0);
    expect(JSON.parse(saved.stdout).memory.key).toBe("tests.run");

    const recalled = await ctx.harness.behavior.runCli(
      ["recall", "shared", "--brief", "--json"],
      { projectId: "proj_cli", threadId: "thr_cli" },
    );
    expect(recalled.exitCode).toBe(0);
    expect(recalled.stdout).toContain("tests.run");

    const missingContext = await ctx.harness.behavior.runCli(["recall", "shared"]);
    expect(missingContext.exitCode).toBe(1);
    expect(missingContext.stderr).toContain("project context");
  });

  it("lists AKS roles and prints role prompts through bb aks assistants", async () => {
    const ctx = await setup();
    const list = await ctx.harness.behavior.runCli(["assistants", "list"]);
    expect(list.exitCode).toBe(0);
    for (const role of ["strategist", "orchestrator", "planner", "architect", "test-writer", "implementer", "verifier", "researcher"]) {
      expect(list.stdout).toContain(role);
    }
    expect(list.stdout).toContain("[elite]");
    expect(list.stdout).toContain("[management]");
    expect(list.stdout).toContain("[workers]");

    const defaultPrompt = await ctx.harness.behavior.runCli(["assistants", "prompt"]);
    expect(defaultPrompt.exitCode).toBe(0);
    expect(defaultPrompt.stdout).toMatch(/Role: orchestrator \| Caste: management/);

    const workerPrompt = await ctx.harness.behavior.runCli(["assistants", "prompt", "implementer"]);
    expect(workerPrompt.exitCode).toBe(0);
    expect(workerPrompt.stdout).toMatch(/Role: implementer \| Caste: workers/);

    const jsonList = await ctx.harness.behavior.runCli(["assistants", "list", "--json"]);
    expect(jsonList.exitCode).toBe(0);
    expect(JSON.parse(jsonList.stdout)).toMatchObject({ orchestrator: { caste: "management" } });
  });

  it("exposes TDD status, blocks done without passing tests and deduplicates task operations", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-tdd-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await mkdtemp(join(tempRoot, "ws-"));
    await writeFile(join(workspace, "README.md"), "tdd workspace\n");
    const ctx = await setup({
      threadMetadata: {
        thr_tdd_writer: { aksMode: "worker", aksRole: "test-writer", aksTaskId: "TDD-1" },
        thr_tdd_impl: { aksMode: "worker", aksRole: "implementer", aksTaskId: "TDD-1" },
      },
    });
    ctx.setThreadMode("thr_tdd", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callAgentTool(
      "aks_recall",
      { query: "bind project" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const binding = db.prepare(
      "SELECT project_id FROM integration_projects WHERE external_project_id = 'proj_tdd'",
    ).get() as { project_id: string };
    db.prepare("UPDATE projects SET path = ? WHERE id = ?").run(workspace, binding.project_id);
    const now = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TDD-1', ?, 1, 'Plugin TDD task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(binding.project_id, now, now);
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TDD-2', ?, 2, 'Plugin blocked task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(binding.project_id, now, now);
    db.close();

    const statusText = await ctx.harness.behavior.callAgentTool(
      "aks_tdd_status",
      { taskId: "TDD-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    // Legacy status claims do not satisfy hardened evidence gates.
    expect(String(statusText)).toContain("failing_test_exists: false");
    expect(String(statusText)).toContain("tests_pass: false");
    expect(String(statusText)).toContain("mutation_score: null");
    expect(String(statusText)).toContain("repair_attempts: 0");

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    )).rejects.toThrow(/tests_pass|failing_test_exists/);

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-2", operationId: "done-op-2" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    )).rejects.toThrow(/tests_pass|failing_test_exists/);

    const cliBlocked = await ctx.harness.behavior.runCli(
      ["task", "done", "TDD-2", "--json"],
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(cliBlocked.exitCode).toBe(1);
    expect(cliBlocked.stderr).toMatch(/tests_pass|failing_test_exists/);
    const cliStatus = await ctx.harness.behavior.runCli(
      ["tdd-status", "TDD-1", "--json"],
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(cliStatus.exitCode).toBe(0);
    expect(JSON.parse(cliStatus.stdout)).toMatchObject({
      failing_test_exists: false,
      tests_pass: false,
      mutation_score: null,
      repair_attempts: 0,
    });

    const writerContext = { projectId: "proj_tdd", threadId: "thr_tdd_writer" };
    const implContext = { projectId: "proj_tdd", threadId: "thr_tdd_impl" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId: "TDD-1",
        name: "plugin.test",
        kind: "test",
        expect: "fail",
        reason: "tdd red",
        command: "node -e \"console.error('tdd red'); process.exit(1)\"",
      },
      writerContext,
    );
    const redStatus = await ctx.harness.behavior.callAgentTool(
      "aks_tdd_status",
      { taskId: "TDD-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(redStatus)).toContain("failing_test_exists: true");
    expect(String(redStatus)).toContain("tests_pass: false");

    await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId: "TDD-1",
        name: "plugin.test",
        kind: "test",
        expect: "pass",
        command: "node -e \"console.log('tdd green')\"",
      },
      implContext,
    );
    const green = await ctx.harness.behavior.callAgentTool(
      "aks_tdd_status",
      { taskId: "TDD-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(green)).toContain("failing_test_exists: true");
    expect(String(green)).toContain("tests_pass: true");

    const dbRevision = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const current = dbRevision.prepare("SELECT revision FROM tasks WHERE id = 'TDD-1'").get() as { revision: number };
    dbRevision.close();

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: current.revision + 10, operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    )).rejects.toThrow(/revision/i);

    const first = await ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: current.revision, operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(first)).toContain("TDD-1: done");
    const retried = await ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: current.revision, operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(retried).toBe(first);

    const db3 = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const doneEvents = db3.prepare(
      "SELECT COUNT(*) AS count FROM task_events WHERE task_id = 'TDD-1' AND action = 'status:done'",
    ).get() as { count: number };
    const opCount = db3.prepare("SELECT COUNT(*) AS count FROM task_operations").get() as { count: number };
    db3.close();
    expect(doneEvents.count).toBe(1);
    // Two evidence runs plus the single deduplicated close operation.
    expect(opCount.count).toBe(3);
  });

});

async function createWorkspace(root: string, name = "workspace") {
  const workspace = await mkdtemp(join(root, `${name}-`));
  await mkdir(join(workspace, ".ai"), { recursive: true });
  await writeFile(join(workspace, ".ai", "quality.yml"), [
    "quality_level: 1",
    "pass: 5",
    "tdd:",
    "  enabled: true",
    "  required: true",
    "  applies_to: [code]",
    "dor:",
    "  enabled: true",
    "  applies_to: [code]",
    "  required:",
    "    - acceptance_criteria",
    "    - test_plan",
    "dod:",
    "  enabled: true",
    "  applies_to: [code]",
    "  require_tests: true",
    "  coverage_min: 80",
    "  require_report: true",
    "  require_verifier: true",
    "checks:",
    "  lint: \"npm run lint\"",
    "human_review_required_for: []",
    "",
  ].join("\n"));
  return realpath(workspace);
}

function insertProject(root: string, project: {
  id: string;
  name: string;
  path: string | null;
  code?: string | null;
  remote?: string | null;
}) {
  const db = new DatabaseSync(join(root, "aks-home", "data", "aks.db"));
  const now = Date.now();
  try {
    db.prepare(`INSERT INTO projects(id, name, code, path, remote, domains, created_at, last_seen)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(project.id, project.name, project.code ?? null, project.path, project.remote ?? null, "[]", now, now);
  } finally {
    db.close();
  }
}

function bindingFor(root: string, externalProjectId: string) {
  const db = new DatabaseSync(join(root, "aks-home", "data", "aks.db"));
  try {
    return db.prepare(
      "SELECT project_id FROM integration_projects WHERE server_id = 'srv_test' AND external_project_id = ?",
    ).get(externalProjectId) as { project_id: string } | undefined;
  } finally {
    db.close();
  }
}

describe("AKS project context, lifecycle tools and skills sync", () => {
  it("binds a BB project with a source path to the canonical AKS project and shows health", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-workspace-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [
        {
          id: "proj_canon",
          name: "Canonical BB",
          gitRemoteUrl: "https://github.com/acme/canon.git",
          sources: [{ path: workspace }],
        },
      ],
    });
    ctx.setThreadMode("thr_canon", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, {
      id: "p_canon",
      name: "Canonical",
      path: workspace,
      code: "CAN",
      remote: "https://github.com/acme/canon.git",
    });

    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Canonical binding fact", key: "binding.canonical" },
      { projectId: "proj_canon", threadId: "thr_canon" },
    );

    expect(bindingFor(ctx.root, "proj_canon")?.project_id).toBe("p_canon");
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const ids = (db.prepare("SELECT id FROM projects ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id);
    db.close();
    expect(ids).toEqual(["p_canon"]);

    const dashboard = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    const project = dashboard.projects.find((item: { id: string }) => item.id === "p_canon");
    expect(project).toMatchObject({
      code: "CAN",
      path: workspace,
      bound: true,
      bbProjectId: "proj_canon",
      bbProjectName: "Canonical BB",
      health: {
        hasPath: true,
        hasCode: true,
        hasQualityFile: true,
        duplicate: false,
        gates: { tdd: true, dor: true, dod: true },
      },
    });
    expect(project.health.warnings).toEqual([]);

    const status = await ctx.harness.behavior.callAgentTool(
      "aks_project_status",
      {},
      { projectId: "proj_canon", threadId: "thr_canon" },
    );
    expect(String(status)).toContain("Project Canonical (p_canon)");
    expect(String(status)).toContain("code: CAN");
    expect(String(status)).toContain("quality.yml: found");
  });

  it("adopts a BB project with quality gates, docs, project skills and history-based skill needs", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-adopt-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "adopt");
    await rm(join(workspace, ".ai", "quality.yml"), { force: true });
    const existingSkill = join(workspace, ".agents", "skills", "deploy-check", "SKILL.md");
    await mkdir(join(workspace, ".agents", "skills", "deploy-check"), { recursive: true });
    await writeFile(existingSkill, [
      "---",
      "name: deploy-check",
      "description: \"Use when deploying the project to production\"",
      "---",
      "",
      "Run checks before deploying the project.",
      "",
    ].join("\n"));
    await writeFile(join(workspace, "AGENTS.md"), [
      "<!-- bb-project-folders:agents:start -->",
      "# Правила",
      "",
      "- Будь вежлив.",
      "<!-- bb-project-folders:agents:end -->",
      "",
    ].join("\n"));
    const ctx = await setup({
      bbProjects: [{ id: "proj_adopt", name: "Adopt BB", sources: [{ path: workspace }] }],
      prompts: [
        { id: "a1", createdAt: 1, projectId: "proj_adopt", input: [{ type: "text", text: "Задеплой релиз на production" }] },
        { id: "a2", createdAt: 2, projectId: "proj_adopt", input: [{ type: "text", text: "Подготовь deploy проекта" }] },
        { id: "a3", createdAt: 3, projectId: "proj_adopt", input: [{ type: "text", text: "Поправь интерфейс кнопки AKS" }] },
        { id: "a4", createdAt: 4, projectId: "proj_adopt", input: [{ type: "text", text: "Сделай попап интерфейса компактным" }] },
        { id: "a5", createdAt: 5, projectId: "proj_other", input: [{ type: "text", text: "Поправь интерфейс другого проекта" }] },
      ],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);

    const adopted = await ctx.harness.behavior.callRpc("project_adopt", {
      projectId: "proj_adopt",
      threadId: "thr_adopt",
    }) as Record<string, any>;
    expect(adopted.ok).toBe(true);
    expect(adopted.message).toContain("AKS внедрён в проект");
    expect(adopted.message).toContain("quality.yml создан");
    expect(adopted.message).toMatch(/TDD=да/);
    const result = adopted.result as Record<string, any>;
    expect(result.project).toMatchObject({ name: "Adopt BB", code: "ADO", path: workspace });
    expect(result.quality).toMatchObject({
      exists: true,
      adopted: true,
      action: "created",
      gates: { tdd: true, dor: true, dod: true },
    });
    const quality = await readFile(join(workspace, ".ai", "quality.yml"), "utf8");
    expect(quality).toContain("tdd:");
    expect(quality).toContain("quality_gates:");
    expect(await readFile(join(workspace, ".ai", "INDEX.md"), "utf8")).toContain("Knowledge map");
    expect(await readFile(join(workspace, "AGENTS.md"), "utf8")).toContain("Project code: `ADO`");
    expect(result.skillsSync.registered).toContain("deploy-check");
    expect(result.skillAnalysis.promptsScanned).toBe(4);
    // Per-project/section rules from the project-folders plugin are read and
    // reported (and inform the skill analysis) instead of being ignored.
    expect(result.skillAnalysis.projectRulesChars).toBeGreaterThan(0);
    // Prompt analysis reads the per-project history endpoint, not the shared
    // experimental history scanned and filtered on the client.
    expect(ctx.harness.inspection.sdk.callsTo("projects.promptHistory")[0]?.[0]).toMatchObject({
      projectId: "proj_adopt",
      limit: 400,
    });
    const deployNeed = result.skillAnalysis.needs.find((need: { id: string }) => need.id === "deploy");
    expect(deployNeed?.coveredBy).toContain("deploy-check");
    const frontendNeed = result.skillAnalysis.needs.find((need: { id: string }) => need.id === "frontend");
    expect(frontendNeed?.coveredBy).not.toContain("design-direction");
    expect(result.skillAnalysis.draftsCreated).toContain("project-frontend-ui");
    expect(result.skillAnalysis.draftsCreated).not.toContain("project-deploy");
    const draft = await readFile(
      join(workspace, ".agents", "skills", "project-frontend-ui", "SKILL.md"),
      "utf8",
    );
    expect(draft).toContain("Use when changing frontend UI, components or styles");
    // BB reads project skills from .bb/skills, so an active project skill must be linked there.
    const bbProjectSkillLink = join(workspace, ".bb", "skills", "deploy-check");
    expect((await lstat(bbProjectSkillLink)).isSymbolicLink()).toBe(true);
  });

  it("falls back to the shared prompt history when the per-project endpoint fails", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-prompt-fallback-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "adopt");
    await rm(join(workspace, ".ai", "quality.yml"), { force: true });
    const ctx = await setup({
      bbProjects: [{ id: "proj_adopt", name: "Adopt BB", sources: [{ path: workspace }] }],
      projects: {
        promptHistory: async () => {
          throw new Error("per-project history unavailable");
        },
      },
      prompts: [
        { id: "b1", createdAt: 1, projectId: "proj_adopt", input: [{ type: "text", text: "Задеплой релиз на production" }] },
        { id: "b2", createdAt: 2, projectId: "proj_other", input: [{ type: "text", text: "Чужой промпт" }] },
      ],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const adopted = await ctx.harness.behavior.callRpc("project_adopt", {
      projectId: "proj_adopt",
    }) as Record<string, any>;
    expect(adopted.ok).toBe(true);
    expect((adopted.result as Record<string, any>).skillAnalysis.promptsScanned).toBe(1);
  });

  it("contributes per-project AKS context into thread instructions and reacts to BB realtime", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-contribute-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "contribute");
    const ctx = await setup({
      bbProjects: [{ id: "proj_snap", name: "Snap BB", sources: [{ path: workspace }] }],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_snap", name: "Snap", code: "SNP", path: workspace });
    const bound = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "bind",
      projectId: "proj_snap",
      aksProjectId: "p_snap",
    }) as Record<string, any>;
    expect(bound.ok).toBe(true);

    const provider = ctx.harness.inspection.registrations.instructionProvider as
      ((context: { threadId: string; projectId: string }) => string | null) | null;
    expect(provider).toBeTypeOf("function");
    // No snapshot yet: the synchronous provider contributes nothing (the first
    // call schedules the asynchronous snapshot build).
    expect(provider!({ threadId: "thr_snap", projectId: "proj_snap" })).toBeNull();

    // The snapshot materializes asynchronously and the context appears.
    await vi.waitFor(() => {
      expect(provider!({ threadId: "thr_snap", projectId: "proj_snap" })).toContain("code SNP");
    }, { timeout: 5000 });
    const contributed = String(provider!({ threadId: "thr_snap", projectId: "proj_snap" }));
    expect(contributed).toContain("### AKS project context");
    expect(contributed).toContain("Active AKS tasks: none");

    // BB realtime changes flow into dashboard refresh notifications.
    expect(ctx.realtimeSubscriptions.map((item) => item.event)).toEqual(
      expect.arrayContaining(["project:changed", "thread:changed"]),
    );
    const threadChanged = ctx.realtimeSubscriptions.find((item) => item.event === "thread:changed");
    threadChanged?.callback({ entity: "thread", id: "thr_snap", changes: ["status-changed"] });
    await vi.waitFor(() => {
      expect(ctx.harness.inspection.realtimeSignals.some(
        (signal: { channel: string }) => signal.channel === "dashboard-changed",
      )).toBe(true);
    }, { timeout: 5000 });
  });

  it("keeps deferred live-update publishes best-effort after the handle goes stale", async () => {
    const ctx = await setup();
    const threadChanged = ctx.realtimeSubscriptions.find((item) => item.event === "thread:changed");
    expect(threadChanged).toBeDefined();
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => { uncaught.push(error); };
    process.on("uncaughtException", onUncaught);
    try {
      // A reload/disable poisons the API handle; the debounced publish timer
      // must swallow the stale-handle error instead of escaping uncaught.
      await ctx.harness.lifecycle.dispose();
      threadChanged!.callback({ entity: "thread", id: "thr_stale", changes: ["status-changed"] });
      await new Promise((resolve) => { setTimeout(resolve, 1700); });
    } finally {
      process.off("uncaughtException", onUncaught);
    }
    expect(uncaught).toEqual([]);
    expect(ctx.harness.inspection.realtimeSignals.some(
      (signal: { channel: string }) => signal.channel === "dashboard-changed",
    )).toBe(false);
  });

  it("mirrors AKS tasks into the native BB Tasks tracker when enabled", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-mirror-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "mirror");
    await rm(join(workspace, ".ai", "quality.yml"), { force: true });
    // Fake bb CLI on PATH: records invocations, answers tasks calls with JSON.
    const fakeDir = join(tempRoot, "fake-bb");
    await mkdir(fakeDir, { recursive: true });
    const cliLog = join(tempRoot, "bb-cli.log");
    await writeFile(join(fakeDir, "bb"), [
      "#!/bin/sh",
      `echo "$*" >> "${cliLog}"`,
      'case "$*" in',
      '  "tasks project list --json") echo \'{"projects":[]}\';;',
      '  "tasks project create"*) echo \'{"project":{"id":"tp1","prefix":"MIR"}}\';;',
      '  "tasks create"*) echo \'{"task":{"key":"MIR-1","id":"t1"}}\';;',
      '  *) echo \'{}\';;',
      "esac",
    ].join("\n"), { mode: 0o755 });
    const previousPath = process.env.PATH ?? "";
    process.env.PATH = `${fakeDir}:${previousPath}`;
    cleanups.push(async () => {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    });

    const ctx = await setup({
      settings: { mirrorBbTasks: true },
      bbProjects: [{ id: "proj_mirror", name: "Mirror BB", sources: [{ path: workspace }] }],
      threadMetadata: {
        thr_mirror_writer: { aksMode: "worker", aksRole: "test-writer", aksTaskId: "MIR-1" },
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_mirror", name: "Mirror", code: "MIR", path: workspace });
    const bound = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "bind",
      projectId: "proj_mirror",
      aksProjectId: "p_mirror",
    }) as Record<string, any>;
    expect(bound.ok).toBe(true);
    let mirrorCallSequence = 0;
    const context = {
      projectId: "proj_mirror",
      threadId: "thr_mirror",
      get callId() {
        mirrorCallSequence += 1;
        return `mirror-call-${mirrorCallSequence}`;
      },
    };
    ctx.setThreadMode("thr_mirror", "orchestrator");

    let taskId = "";
    try {
      await ctx.harness.behavior.callAgentTool(
        "aks_task_start",
        { description: "Mirror me into BB Tasks", operationId: "mirror-start-blocked" },
        context,
      );
      throw new Error("expected task_start to block on gates");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const match = message.match(/\b[A-Z]{3}-\d+\b/);
      expect(match).toBeTruthy();
      taskId = match![0];
    }
    await ctx.harness.behavior.callAgentTool(
      "aks_task_set_dor",
      { taskId, field: "acceptance_criteria", value: "Mirrored into BB Tasks" },
      context,
    );
    await ctx.harness.behavior.callAgentTool(
      "aks_task_set_dor",
      { taskId, field: "test_plan", value: "fake bb CLI records the mirror" },
      context,
    );
    await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId,
        name: "mirror.test",
        kind: "test",
        expect: "fail",
        reason: "mirror red",
        command: "node -e \"console.error('mirror red'); process.exit(1)\"",
        operationId: "mirror-red",
      },
      { projectId: "proj_mirror", threadId: "thr_mirror_writer" },
    );
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Mirror me into BB Tasks", taskId, operationId: "mirror-start" },
      context,
    );
    expect(String(started)).toContain("in_progress");
    // The mirror resolved a tracker project, created the BB task and updated
    // its status through the bb CLI.
    await vi.waitFor(async () => {
      const log = await readFile(cliLog, "utf8");
      expect(log).toContain("tasks project create");
      expect(log).toContain("tasks create");
      expect(log).toContain("--title MIR-1 Mirror me into BB Tasks");
      expect(log).toContain("tasks update MIR-1 --status in_progress");
    }, { timeout: 10000 });
  });

  it("exposes project adoption as an orchestrator tool", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-adopt-tool-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "adopt-tool");
    const ctx = await setup({
      bbProjects: [{ id: "proj_adopt_tool", name: "Adopt Tool BB", sources: [{ path: workspace }] }],
    });
    ctx.setThreadMode("thr_adopt_tool", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_adopt_tool", name: "Adopt Tool", path: workspace, code: "ADO" });

    const result = await ctx.harness.behavior.callAgentTool(
      "aks_project_adopt",
      {},
      { projectId: "proj_adopt_tool", threadId: "thr_adopt_tool" },
    );
    expect(String(result)).toContain("AKS adopted in ADO");
    expect(String(result)).toContain("quality.yml");
    expect(String(result)).toContain("gates: TDD=");
  });

  it("uses the thread workspace path for reports while keeping the canonical binding", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-workspace-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const checkout = await createWorkspace(tempRoot, "checkout");
    const worktree = await createWorkspace(tempRoot, "worktree");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ws", name: "Workspace BB", sources: [{ path: checkout }] }],
      threadEnvironmentId: "env_ws",
      environmentPaths: { env_ws: worktree },
    });
    ctx.setThreadMode("thr_ws", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_ws", name: "Workspace", path: checkout, code: "WSP" });
    let callSequence = 0;
    const context = {
      projectId: "proj_ws",
      threadId: "thr_ws",
      get callId() {
        callSequence += 1;
        return `ws-call-${callSequence}`;
      },
    };

    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Workspace task", tags: ["docs"] },
      context,
    );
    expect(String(started)).toContain("WSP-1");
    await ctx.harness.behavior.callAgentTool("aks_task_report", { taskId: "WSP-1" }, context);

    expect(await readFile(join(worktree, ".ai", "reports", "WSP-1.md"), "utf8")).toContain("# WSP-1");
    await expect(readFile(join(checkout, ".ai", "reports", "WSP-1.md"), "utf8")).rejects.toThrow();
    expect(bindingFor(ctx.root, "proj_ws")?.project_id).toBe("p_ws");
  });

  it("does not report a false duplicate from a thread workspace in another project", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-dup-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const checkout = await createWorkspace(tempRoot, "checkout");
    const other = await createWorkspace(tempRoot, "other");
    const ctx = await setup({
      bbProjects: [{ id: "proj_dup", name: "Dup BB", sources: [{ path: checkout }] }],
      threadProjectId: "proj_dup",
      threadEnvironmentId: "env_dup",
      environmentPaths: { env_dup: other },
    });
    ctx.setThreadMode("thr_dup", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_main", name: "Main", path: checkout, code: "MAN" });
    insertProject(ctx.root, { id: "p_other", name: "Other", path: other, code: "OTH" });

    // The thread workspace points at the other project's checkout; the status
    // must still judge duplicates by the canonical project record.
    const state = await ctx.harness.behavior.callRpc("aks_thread_state", { threadId: "thr_dup" }) as Record<string, any>;
    expect(state.project).toMatchObject({
      id: "proj_dup",
      aksProjectId: "p_main",
      bbProjectId: "proj_dup",
      code: "MAN",
      hostId: "host_primary",
    });
    expect(state.project.duplicates).toEqual([]);

    const status = await ctx.harness.behavior.callAgentTool(
      "aks_project_status",
      {},
      { projectId: "proj_dup", threadId: "thr_dup" },
    );
    expect(String(status)).not.toContain("Duplicate");
  });

  it("dedupes a worktree project into the canonical code project and archives empty duplicates", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-dedupe-talasus-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "talasus");
    const worktree = join(
      tempRoot,
      ".bb/plugins/environment-git-worktree/host-data/worktrees/thr_wt-1/talasus",
    );
    const ctx = await setup({
      bbProjects: [{
        id: "proj_tal",
        name: "talasus",
        sources: [{ path: workspace }],
        gitRemoteUrl: "git@gitlab.lanatm.ru:internal_it/talasus-group/talasus.git",
      }],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_work", name: "talasus", path: worktree });
    insertProject(ctx.root, { id: "p_empty", name: "talasus", path: `${worktree}-2` });
    insertProject(ctx.root, {
      id: "p_canon",
      name: "talasus",
      code: "TAL",
      path: workspace,
      remote: "git@gitlab.lanatm.ru:internal_it/talasus-group/talasus.git",
    });
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      db.prepare("INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES(?,?,?)")
        .run("srv_test", "proj_tal", "p_work");
      const now = Date.now();
      for (const key of ["tal.memory.one", "tal.memory.two"]) {
        db.prepare(`INSERT INTO memories(scope, project_id, type, key, title, body, status, confidence,
          evidence_count, success_count, failure_count, created_at, updated_at, revision, hash)
          VALUES('project', ?, 'fact', ?, ?, 'body', 'active', 0.9, 1, 0, 0, ?, ?, 1, ?)`)
          .run("p_work", key, key, now, now, key);
      }
      db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at, revision)
        VALUES('TAL-1', 'p_work', 1, 'Talos task', 'done', ?, ?, 1)`).run(now, now);
    } finally {
      db.close();
    }

    const preview = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "dedupe",
      projectId: "proj_tal",
      dryRun: true,
    }) as Record<string, any>;
    expect(preview.ok).toBe(true);
    expect(preview.message).toContain("перенести память 2, задачи 1");
    expect(preview.message).toContain("TAL talasus (p_canon)");
    expect(preview.message).toContain("архивировать дублей: 2");
    const check = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      expect((check.prepare("SELECT project_id FROM integration_projects WHERE server_id='srv_test' AND external_project_id='proj_tal'").get() as { project_id: string }).project_id).toBe("p_work");
      expect((check.prepare("SELECT COUNT(*) AS n FROM memories WHERE project_id='p_work'").get() as { n: number }).n).toBe(2);
    } finally {
      check.close();
    }

    const applied = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "dedupe",
      projectId: "proj_tal",
    }) as Record<string, any>;
    expect(applied.ok).toBe(true);
    expect(applied.message).toContain("Дубль убран: перенесено память 2, задачи 1");
    expect(applied.message).toContain("архивировано дублей: 2");

    const verify = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      expect((verify.prepare("SELECT project_id FROM integration_projects WHERE server_id='srv_test' AND external_project_id='proj_tal'").get() as { project_id: string }).project_id).toBe("p_canon");
      expect((verify.prepare("SELECT COUNT(*) AS n FROM memories WHERE project_id='p_canon'").get() as { n: number }).n).toBe(2);
      expect((verify.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_id='p_canon'").get() as { n: number }).n).toBe(1);
      const work = verify.prepare("SELECT archived_at FROM projects WHERE id='p_work'").get() as { archived_at: number | null };
      const empty = verify.prepare("SELECT archived_at FROM projects WHERE id='p_empty'").get() as { archived_at: number | null };
      const canon = verify.prepare("SELECT archived_at FROM projects WHERE id='p_canon'").get() as { archived_at: number | null };
      expect(work.archived_at).toBeTruthy();
      expect(empty.archived_at).toBeTruthy();
      expect(canon.archived_at).toBeNull();
    } finally {
      verify.close();
    }

    const state = await ctx.harness.behavior.callRpc("project_state", { projectId: "proj_tal" }) as Record<string, any>;
    expect(state).toMatchObject({
      aksProjectId: "p_canon",
      code: "TAL",
      path: workspace,
      duplicates: [],
    });
  });

  it("serializes duplicate projects without a code as null JSON", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-dup-code-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "dup-code");
    const ctx = await setup({
      bbProjects: [{ id: "proj_dup_code", name: "Dup Code BB", sources: [{ path: workspace }] }],
      threadProjectId: "proj_dup_code",
    });
    ctx.setThreadMode("thr_dup_code", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_dup_main", name: "Dup Code", path: workspace, code: "DPC" });
    insertProject(ctx.root, { id: "p_dup_copy", name: "Dup Code", path: null, code: null });

    const state = await ctx.harness.behavior.callRpc("aks_thread_state", { threadId: "thr_dup_code" }) as Record<string, any>;
    expect(state.project.duplicates).toEqual([{ id: "p_dup_copy", name: "Dup Code", code: null }]);
    const project = await ctx.harness.behavior.callRpc("project_state", { projectId: "proj_dup_code" }) as Record<string, any>;
    expect(project.duplicates).toEqual([{ id: "p_dup_copy", name: "Dup Code", code: null }]);
  });

  it("reports a pathless binding clearly and refuses gated task operations", async () => {
    const ctx = await setup();
    ctx.setThreadMode("thr_pathless", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const context = { projectId: "proj_pathless", threadId: "thr_pathless" };
    const status = await ctx.harness.behavior.callAgentTool("aks_project_status", {}, context);
    expect(String(status)).toContain("has no path");
    expect(String(status)).toContain("quality.yml: missing");

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Task without project path" },
      context,
    )).rejects.toThrow(/has no path.*Bind BB project source path/i);
  });

  it("runs the full task lifecycle through BB tools on a temp AKS home", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-lifecycle-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [
        {
          id: "proj_life",
          name: "Lifecycle BB",
          sources: [{ path: workspace }],
        },
      ],
      threadMetadata: {
        thr_life_writer: { aksMode: "worker", aksRole: "test-writer", aksTaskId: "LIF-1" },
        thr_life_impl: { aksMode: "worker", aksRole: "implementer", aksTaskId: "LIF-1" },
        thr_life_verifier: { aksMode: "worker", aksRole: "verifier", aksTaskId: "LIF-1" },
      },
    });
    ctx.setThreadMode("thr_life", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, {
      id: "p_life",
      name: "Lifecycle",
      path: workspace,
      code: "LIF",
    });
    let callSequence = 0;
    const context = {
      projectId: "proj_life",
      threadId: "thr_life",
      get callId() {
        callSequence += 1;
        return `life-call-${callSequence}`;
      },
    };

    let taskId = "";
    try {
      await ctx.harness.behavior.callAgentTool(
        "aks_task_start",
        { description: "Lifecycle task", operationId: "life-start-blocked" },
        context,
      );
      throw new Error("expected task_start to block");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("DoR incomplete");
      expect(message).toContain("TDD violation");
      const match = message.match(/\b[A-Z]{3}-\d+\b/);
      expect(match).toBeTruthy();
      taskId = match![0];
    }
    expect(taskId).toBe("LIF-1");

    const dorOne = await ctx.harness.behavior.callAgentTool(
      "aks_task_set_dor",
      { taskId, field: "acceptance_criteria", value: "Task closes only after all gates pass" },
      context,
    );
    expect(String(dorOne)).toContain("acceptance_criteria=");
    await ctx.harness.behavior.callAgentTool(
      "aks_task_set_dor",
      { taskId, field: "test_plan", value: "RED then GREEN unit test" },
      context,
    );

    const writerContext = { projectId: "proj_life", threadId: "thr_life_writer" };
    const implContext = { projectId: "proj_life", threadId: "thr_life_impl" };
    const red = await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId,
        name: "lifecycle.test",
        kind: "test",
        expect: "fail",
        reason: "lifecycle red",
        command: "node -e \"console.error('lifecycle red'); process.exit(1)\"",
        operationId: "life-red",
      },
      writerContext,
    );
    expect(String(red)).toContain("RED");

    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Lifecycle task", taskId, operationId: "life-start" },
      context,
    );
    expect(String(started)).toContain(`${taskId} in_progress`);

    const green = await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId,
        name: "lifecycle.test",
        kind: "test",
        expect: "pass",
        command: "node -e \"console.log('lifecycle green')\"",
        operationId: "life-green",
      },
      implContext,
    );
    expect(String(green)).toContain("GREEN");
    expect(String(green)).toContain("tests_pass=true");

    const metrics = await ctx.harness.behavior.callAgentTool(
      "aks_task_metrics",
      { taskId, coveragePercent: 85, mutationScore: 70, operationId: "life-metrics" },
      implContext,
    );
    expect(String(metrics)).toContain("coverage: 85%");
    expect(String(metrics)).toContain("mutation: 70");

    const check = await ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      {
        taskId,
        name: "lint",
        kind: "check",
        expect: "pass",
        command: "node -e \"console.log('lint ok')\"",
        operationId: "life-check",
      },
      implContext,
    );
    expect(String(check)).toContain("GREEN");
    expect(String(check)).toContain("checks_passed=true");

    const report = await ctx.harness.behavior.callAgentTool(
      "aks_task_report",
      { taskId },
      context,
    );
    expect(String(report)).toContain(".ai/reports/LIF-1.md");
    const reportFile = join(workspace, ".ai", "reports", "LIF-1.md");
    expect(await readFile(reportFile, "utf8")).toContain("# LIF-1");
    await writeFile(reportFile, [
      "# LIF-1. Lifecycle task",
      "",
      "## What we did",
      "RED: lifecycle.test failed before implementation.",
      "GREEN: lifecycle.test passes after implementation.",
      "",
      "## Result",
      "All checks pass.",
      "",
    ].join("\n"));

    await ctx.harness.behavior.callAgentTool(
      "aks_task_assign",
      { taskId, role: "implementer", assignee: "thr_life_impl", operationId: "life-assign" },
      context,
    );
    const verifyContext = {
      projectId: "proj_life",
      threadId: "thr_life_verifier",
      callId: "life-verify-call",
    };
    const verified = await ctx.harness.behavior.callAgentTool(
      "aks_task_verify",
      { taskId, note: "independent verification", operationId: "life-verify" },
      verifyContext,
    );
    expect(String(verified)).toContain("verification: pass (verifier)");

    const done = await ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId, operationId: "life-done" },
      context,
    );
    expect(String(done)).toContain(`${taskId}: done`);

    // A closed task must reject late TDD writes in the core BB actually runs.
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_record_test",
      { taskId, name: "late.test", status: "passing" },
      implContext,
    )).rejects.toThrow(/closed task/);

    const tdd = await ctx.harness.behavior.callAgentTool("aks_tdd_status", { taskId }, context);
    expect(String(tdd)).toContain("failing_test_exists: true");
    expect(String(tdd)).toContain("tests_pass: true");
    expect(String(tdd)).toContain("mutation_score: 70");
    expect(String(tdd)).toContain("coverage_percent: 85");
    expect(String(tdd)).toContain("verifier: pass");

    const retro = await ctx.harness.behavior.callAgentTool("aks_retro", {}, context);
    expect(String(retro)).toContain("Retro project LIF");
    expect(String(retro)).toContain("tdd_required: 1, adherent: 1");

    const list = await ctx.harness.behavior.callAgentTool("aks_task_list", {}, context);
    expect(String(list)).toContain(`${taskId} done Lifecycle task`);

    const cliList = await ctx.harness.behavior.runCli(
      ["task", "list", "--json"],
      { projectId: "proj_life", threadId: "thr_life" },
    );
    expect(cliList.exitCode).toBe(0);
    expect(JSON.parse(cliList.stdout)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: taskId, status: "done" }),
    ]));
    const cliShow = await ctx.harness.behavior.runCli(
      ["task", "show", taskId, "--json"],
      { projectId: "proj_life", threadId: "thr_life" },
    );
    expect(cliShow.exitCode).toBe(0);
    expect(JSON.parse(cliShow.stdout)).toMatchObject({ id: taskId, status: "done" });
    const cliRetro = await ctx.harness.behavior.runCli(
      ["retro", "--json"],
      { projectId: "proj_life", threadId: "thr_life" },
    );
    expect(cliRetro.exitCode).toBe(0);
    expect(JSON.parse(cliRetro.stdout)).toMatchObject({ project: "LIF", tasks: 1 });
  }, 45000);

  it("exposes strategy, plan, cycle and decision tools with blocking decision enforcement", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-strategy-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "strategy");
    const ctx = await setup({
      bbProjects: [{ id: "proj_strategy", name: "Strategy BB", sources: [{ path: workspace }] }],
    });
    ctx.setThreadMode("thr_strategy", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_strategy", name: "Strategy", path: workspace, code: "STR" });
    const context = { projectId: "proj_strategy", threadId: "thr_strategy" };
    const strategistContext = { projectId: "proj_strategy", threadId: "thr_strategist" };
    ctx.setThreadMode("thr_strategist", "strategist");

    await expect(ctx.harness.behavior.callAgentTool("aks_strategy", {action:"create", title:"Forbidden"}, strategistContext)).rejects.toThrow(/not available/i);
    const created = await ctx.harness.behavior.callRpc("planning_action", {
      projectId: "proj_strategy", action: "strategy_create", input: {title: "Direction", vision: "Shared memory"},
    });
    expect(created.ok).toBe(true);
    const strategies = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_strategy", { action: "list" }, context,
    )));
    expect(strategies).toHaveLength(1);
    const strategyId = strategies[0].id as number;

    const plannerContext = { ...context, threadId: "thr_planner" };
    ctx.setThreadMode("thr_planner", "worker", { aksRole: "planner" });
    const planText = await ctx.harness.behavior.callAgentTool(
      "aks_plan",
      { action: "create", strategyId, title: "MVP plan", goal: "Ship cycles", rollbackPlan: "revert cycle" },
      plannerContext,
    );
    expect(String(planText)).toContain("MVP plan");
    const plans = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_plan", { action: "list", strategyId }, context,
    )));
    expect(plans).toHaveLength(1);
    const planId = plans[0].id as number;

    const cycleText = await ctx.harness.behavior.callAgentTool(
      "aks_cycle",
      {
        action: "start", kind: "implementation", planId, hypothesis: "Cycle improves quality",
        baseline: "score=7;coverage=88", guardrails: ["coverage>=80"],
      },
      context,
    );
    expect(String(cycleText)).toContain("open");
    const cycles = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_cycle", { action: "list", planId }, context,
    )));
    expect(cycles).toHaveLength(1);
    const closedText = await ctx.harness.behavior.callAgentTool(
      "aks_cycle",
      {
        action: "close", id: cycles[0].id, evaluation: "score=8;coverage=90", verdict: "keep", note: "improved",
      },
      context,
    );
    expect(String(closedText)).toContain("closed");
    const cycleStatusText = await ctx.harness.behavior.callAgentTool(
      "aks_cycle", { action: "status", planId }, context,
    );
    expect(String(cycleStatusText)).toContain("Recommended: iterate");

    const decisionText = await ctx.harness.behavior.callAgentTool(
      "aks_decision",
      {
        action: "create", key: "storage", title: "Choose storage", options: ["SQLite", "Postgres"], blocking: true,
      },
      context,
    );
    expect(String(decisionText)).toContain("Choose storage");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Storage task", kind: "docs" },
      context,
    )).rejects.toThrow(/blocking decision.*Choose storage/i);
    const decisions = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_decision", { action: "list" }, context,
    )));
    expect(decisions).toHaveLength(1);
    await ctx.harness.behavior.callAgentTool(
      "aks_decision",
      { action: "resolve", id: `m_${decisions[0].memory_id}`, choice: 1, rationale: "Local-first" },
      context,
    );
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Storage task", kind: "docs", operationId: "strategy-task-start" },
      context,
    );
    expect(String(started)).toContain("STR-1");

    const cliStrategy = await ctx.harness.behavior.runCli(
      ["strategy", "list", "--json"],
      context,
    );
    expect(cliStrategy.exitCode).toBe(0);
    expect(JSON.parse(cliStrategy.stdout)).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Direction" }),
    ]));

    const planning = await ctx.harness.behavior.callRpc("planning_state", {
      projectId: "proj_strategy",
    }) as Record<string, any>;
    expect(planning.strategies).toHaveLength(1);
    expect(planning.plans).toHaveLength(1);
    expect(planning.cycles).toHaveLength(1);
    expect(planning.cycleStatus).toMatchObject({ recommended: "iterate", last_cycle_id: cycles[0].id });
    expect(planning.decisions).toHaveLength(1);
    const uiDecision = await ctx.harness.behavior.callRpc("planning_action", {
      projectId: "proj_strategy",
      action: "decision_create",
      input: { key: "ui", title: "UI decision", options: ["A", "B"] },
    }) as Record<string, any>;
    expect(uiDecision.ok).toBe(true);
    const planningAfter = await ctx.harness.behavior.callRpc("planning_state", {
      projectId: "proj_strategy",
    }) as Record<string, any>;
    expect(planningAfter.decisions.some((decision: { title: string }) => decision.title === "UI decision")).toBe(true);
  }, 45000);

  it("syncs internal skills during activation and links them into the BB skills catalog", async () => {
    const ctx = await setup();
    const status = await ctx.harness.behavior.callRpc("activation_status", null) as Record<string, any>;
    expect(status).toMatchObject({ state: "ready", ready: true, skillsSyncError: null });
    expect(typeof status.skillsSyncedAt).toBe("string");

    const skillsDir = join(ctx.bbHome, ".bb", "skills");
    for (const name of ["tdd-protocol", "tdd-test-writer", "tdd-implementer", "verifier", "quality-gate"]) {
      const link = join(skillsDir, name);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readlink(link)).toContain(join("aks-home", "config", "skills", "system", name));
    }

    const synced = await ctx.harness.behavior.callRpc("skills_sync", { offline: true, update: false }) as Record<string, any>;
    expect(synced.ok).toBe(true);
    expect(Array.isArray(synced.installed)).toBe(true);
    expect(Array.isArray(synced.updated)).toBe(true);
    expect(Array.isArray(synced.kept)).toBe(true);
    expect(Array.isArray(synced.errors)).toBe(true);
    expect(synced.errors).toEqual([]);
    expect(synced.kept).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "tdd-protocol" }),
    ]));
  });

  it("ships a valid aks-memory skill manifest that BB can inject", async () => {
    const content = await readFile(new URL("../skills/aks-memory/SKILL.md", import.meta.url), "utf8");
    const match = content.match(/^---\n([\s\S]*?)\n---\n/);
    expect(match).toBeTruthy();
    const frontmatter = match![1];
    expect(frontmatter).toMatch(/^name: aks-memory$/m);
    const description = frontmatter.match(/^description: (.+)$/m)?.[1] ?? "";
    expect(description.startsWith('"') || description.startsWith("'") || description.startsWith(">") || description.startsWith("|")).toBe(true);
  });

  it("supports projects_binding list/rebind and moves duplicate project data to the canonical project", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-rebind-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [
        { id: "proj_move", name: "Moving BB" },
        { id: "proj_bind", name: "Bind by path", sources: [{ path: workspace }] },
      ],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Memory to move on rebind", key: "rebind.move" },
      { projectId: "proj_move", threadId: "thr_move" },
    );
    const oldProject = bindingFor(ctx.root, "proj_move")?.project_id;
    expect(oldProject).toMatch(/^bb_/);
    insertProject(ctx.root, {
      id: "p_target",
      name: "Target",
      path: workspace,
      code: "TGT",
    });

    const listed = await ctx.harness.behavior.callRpc("projects_binding", { action: "list" }) as Record<string, any>;
    expect(listed.ok).toBe(true);
    expect(listed.projects.some((project: { id: string }) => project.id === "p_target")).toBe(true);
    expect(listed.bbProjects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "proj_move", name: "Moving BB" }),
    ]));

    const dry = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "rebind",
      projectId: "proj_move",
      aksProjectId: "p_target",
      dryRun: true,
    }) as Record<string, any>;
    expect(dry.ok).toBe(true);
    expect(dry.result).toMatchObject({
      dryRun: true,
      from: oldProject,
      to: "p_target",
      counts: { memories: 1, tasks: 0 },
    });
    expect(bindingFor(ctx.root, "proj_move")?.project_id).toBe(oldProject);

    const applied = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "rebind",
      projectId: "proj_move",
      aksProjectId: "p_target",
    }) as Record<string, any>;
    expect(applied.ok).toBe(true);
    expect(applied.result).toMatchObject({
      from: oldProject,
      to: "p_target",
      moved: { memories: 1, tasks: 0 },
    });
    expect(bindingFor(ctx.root, "proj_move")?.project_id).toBe("p_target");

    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const memory = db.prepare("SELECT project_id FROM memories WHERE key = 'rebind.move'").get() as { project_id: string };
    db.close();
    expect(memory.project_id).toBe("p_target");
    const recalled = await ctx.harness.behavior.callAgentTool(
      "aks_recall",
      { query: "Memory to move", brief: true },
      { projectId: "proj_move", threadId: "thr_move" },
    );
    expect(String(recalled)).toContain("rebind.move");

    const boundByPath = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "bind",
      projectId: "proj_bind",
      dryRun: true,
    }) as Record<string, any>;
    expect(boundByPath.ok).toBe(true);
    expect(boundByPath.result).toMatchObject({ to: "p_target" });
  });

  it("keeps an existing BB binding when the project path belongs to another AKS project", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-stable-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const bbProject: { id: string; name: string; sources: Array<{ path: string }> } = {
      id: "proj_stable",
      name: "Stable BB",
      sources: [],
    };
    const ctx = await setup({ bbProjects: [bbProject] });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const context = { projectId: "proj_stable", threadId: "thr_stable" };

    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Memory before the path appeared", key: "stable.before", operationId: "stable-before" },
      context,
    );
    const initial = bindingFor(ctx.root, "proj_stable")?.project_id;
    expect(initial).toMatch(/^bb_/);

    insertProject(ctx.root, {
      id: "p_path_owner",
      name: "Path owner",
      path: workspace,
      code: "PAT",
    });
    bbProject.sources.push({ path: workspace });

    // The path now belongs to p_path_owner, but the existing binding must win.
    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Memory after the path appeared", key: "stable.after", operationId: "stable-after" },
      context,
    );
    expect(bindingFor(ctx.root, "proj_stable")?.project_id).toBe(initial);
    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      const moved = db.prepare("SELECT COUNT(*) AS n FROM memories WHERE project_id = 'p_path_owner'").get() as { n: number };
      expect(moved.n).toBe(0);
    } finally {
      db.close();
    }
  });

  it("repairs a pathless binding from the BB source path instead of failing", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-repair-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const bbProject: { id: string; name: string; sources: Array<{ path: string }> } = {
      id: "proj_repair",
      name: "Repair BB",
      sources: [],
    };
    const ctx = await setup({ bbProjects: [bbProject] });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_empty", name: "Empty", path: null, code: "EMP" });

    const bound = await ctx.harness.behavior.callRpc("projects_binding", {
      action: "bind",
      projectId: "proj_repair",
      aksProjectId: "p_empty",
    }) as Record<string, any>;
    expect(bound.ok).toBe(true);
    expect(bindingFor(ctx.root, "proj_repair")?.project_id).toBe("p_empty");

    bbProject.sources.push({ path: workspace });
    await ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "Memory for a repaired project", key: "repair.path" },
      { projectId: "proj_repair", threadId: "thr_repair" },
    );

    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    try {
      const project = db.prepare("SELECT path FROM projects WHERE id = 'p_empty'").get() as { path: string | null } | undefined;
      expect(project?.path).toBe(workspace);
    } finally {
      db.close();
    }
    expect(bindingFor(ctx.root, "proj_repair")?.project_id).toBe("p_empty");
  });
});


describe("AKS modes, roles and BB thread orchestration", () => {
  it("adds AKS instruction blocks once and skips core when the agent already has AKS rules", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);

    const noFiles = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "provider_default" }),
    );
    const text = String(noFiles.instructions ?? "");
    expect(text.match(/<!-- aks:block:core:v1:start -->/g)).toHaveLength(1);
    expect(text.match(/<!-- aks:block:mode:orchestrator:v3:start -->/g)).toHaveLength(1);

    const again = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "provider_default" }),
    );
    expect(again.instructions).toBe(text);

    await mkdir(join(ctx.bbHome, ".bb"), { recursive: true });
    await writeFile(
      join(ctx.bbHome, ".bb", "AGENTS.md"),
      "<!-- aks:managed:start -->\n# AKS: memory and work\n- rule\n<!-- aks:managed:end -->\n",
    );
    const bbRules = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "provider_default" }),
    );
    expect(bbRules.instructions).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(bbRules.instructions).toContain("<!-- aks:block:mode:orchestrator:v3:start -->");
    await rm(join(ctx.bbHome, ".bb", "AGENTS.md"));

    await mkdir(join(ctx.bbHome, ".claude"), { recursive: true });
    await writeFile(
      join(ctx.bbHome, ".claude", "CLAUDE.md"),
      "<!-- aks:managed:start -->\n# AKS: memory and work\n- rule\n<!-- aks:managed:end -->\n",
    );
    const claude = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "claude" }),
    );
    expect(claude.instructions).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(claude.instructions).toContain("<!-- aks:block:mode:orchestrator:v3:start -->");

    const manifestRules = join(ctx.bbHome, "custom-agent-rules.md");
    await mkdir(join(ctx.bbHome, ".config", "aks", "agents"), { recursive: true });
    await writeFile(manifestRules, "# AKS: memory and work\n- installed for custom agent\n");
    await writeFile(
      join(ctx.bbHome, ".config", "aks", "agents", "custom.json"),
      JSON.stringify({ name: "custom", rules: manifestRules }),
    );
    const customProvider = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "strategist" }, { providerId: "custom-agent" }),
    );
    expect(customProvider.instructions).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(customProvider.instructions).toContain("<!-- aks:block:mode:strategist:v4:start -->");

    // A substring match must not steal "pi" from an unrelated provider id.
    await mkdir(join(ctx.bbHome, ".pi"), { recursive: true });
    await writeFile(join(ctx.bbHome, ".pi", "AGENTS.md"), "# AKS: memory and work\n");
    const anthropic = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "anthropic" }),
    );
    expect(anthropic.instructions).toContain("<!-- aks:block:core:v1:start -->");

    const workspace = join(ctx.root, "workspace_mode");
    await mkdir(join(workspace, ".bb"), { recursive: true });
    await writeFile(
      join(workspace, ".bb", "AGENTS.md"),
      "<!-- aks:block:core:v1:start -->\nCore\n<!-- aks:block:core:v1:end -->\n",
    );
    const workspaceCore = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "verifier" }, {
        providerId: "provider_default",
        environmentPath: workspace,
      }),
    );
    expect(workspaceCore.instructions).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(workspaceCore.instructions).toContain("<!-- aks:block:mode:worker:verifier:v2:start -->");
    expect(workspaceCore.instructions).not.toContain("<!-- aks:block:mode:orchestrator:v3:start -->");
  });

  it("keeps per-tool instructions unique and reports their actual volume", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const tools = ctx.harness.inspection.registrations.agentTools;
    const withInstructions = tools.filter((tool) => Boolean(tool.instructions));
    const texts = withInstructions.map((tool) => String(tool.instructions));
    expect(new Set(texts).size).toBe(texts.length);
    expect(withInstructions.length).toBeLessThanOrEqual(12);
    const totalChars = texts.reduce((sum, value) => sum + value.length, 0);
    expect(totalChars).toBeLessThan(8000);

    const data = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(data.context.toolInstructionsChars).toBe(totalChars);
    expect(data.context.toolInstructionsTokens).toBe(Math.ceil(totalChars / 4));

    const orchestrator = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }, { providerId: "provider_default" }),
    );
    const selectedTexts = orchestrator.tools
      .filter((tool) => Boolean(tool.instructions))
      .map((tool) => String(tool.instructions));
    expect(new Set(selectedTexts).size).toBe(selectedTexts.length);
  });

  it("filters tools and instructions per mode/role and switches mode by RPC and message hook", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);

    const off = await ctx.harness.behavior.resolveAgentConfiguration(agentConfigContext({}));
    const offTools = off.tools.map((tool) => tool.name);
    expect(offTools).toEqual(expect.arrayContaining([
      "aks_recall", "aks_remember", "aks_get", "aks_history", "aks_skills", "aks_mode_enter",
    ]));
    expect(offTools).not.toContain("aks_task_start");
    expect(offTools).not.toContain("aks_spawn_worker");
    expect(off.instructions).toMatch(/AKS mode: off/);
    expect(off.instructions).toMatch(/NOT the AKS orchestrator/);
    expect(off.instructions).not.toMatch(/grill-me|aks_spawn_worker/);

    const orchestrator = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }),
    );
    const orchestrationTools = orchestrator.tools.map((tool) => tool.name);
    expect(orchestrationTools).toEqual(expect.arrayContaining([
      "aks_task_start", "aks_task_done", "aks_task_assign",
      "aks_project_skills_sync", "aks_spawn_worker", "aks_worker_wait",
      "aks_worker_output", "aks_worker_send", "aks_worker_list",
      "aks_worker_interactions", "aks_retro",
    ]));
    expect(orchestrationTools).not.toContain("aks_mode_enter");
    expect(orchestrationTools).not.toContain("aks_task_verify");
    expect(orchestrationTools).not.toContain("aks_task_run");
    expect(orchestrationTools).not.toContain("aks_task_record_test");
    expect(orchestrationTools).not.toContain("aks_task_metrics");
    expect(orchestrationTools).not.toContain("aks_task_check");
    expect(orchestrator.instructions).toMatch(/ask-me/);
    expect(orchestrator.instructions).toMatch(/aks_spawn_worker/);
    expect(orchestrator.instructions).toMatch(/субагент|subagent/i);
    expect(orchestrator.instructions).toMatch(/does not force Plan mode/i);
    expect(orchestrator.instructions).toMatch(/never force Plan mode/i);
    expect(orchestrator.instructions).not.toMatch(/NEVER ask the user to leave Plan mode/i);
    expect(orchestrator.instructions).toMatch(/«сделай/);
    expect(orchestrator.instructions).toMatch(/aks_spawn_worker/);
    expect(orchestrator.instructions).toMatch(/ready information/i);
    expect(orchestrator.instructions).toMatch(/delegation remains the preferred/i);
    expect(orchestrator.instructions).toMatch(/aks_worker_interactions/);
    expect(orchestrator.instructions).toMatch(/supervis|monitor/i);
    expect(orchestrator.instructions).toMatch(/interactions?|pending/i);
    expect(orchestrator.instructions).not.toMatch(/write the production code/i);

    const testWriter = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "test-writer", aksTaskId: "MOD-1" }),
    );
    const writerTools = testWriter.tools.map((tool) => tool.name);
    expect(writerTools).toEqual(expect.arrayContaining([
      "aks_recall", "aks_task_get", "aks_task_list", "aks_project_status",
      "aks_task_record_test", "aks_skills",
    ]));
    expect(writerTools).not.toContain("aks_task_start");
    expect(writerTools).not.toContain("aks_task_done");
    expect(writerTools).not.toContain("aks_task_metrics");
    expect(writerTools).not.toContain("aks_spawn_worker");
    expect(writerTools).not.toContain("aks_worker_interactions");
    expect(testWriter.instructions).toContain("MOD-1");
    expect(testWriter.instructions).toMatch(/NOT the AKS orchestrator/);
    expect(testWriter.instructions).not.toMatch(/grill-me|Launch them ONLY with aks_spawn_worker/);
    expect(testWriter.instructions).toMatch(/RED/);
    expect(testWriter.instructions).toMatch(/не пиши production|never write production/i);

    const implementer = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "implementer", aksTaskId: "MOD-1" }),
    );
    const implementerTools = implementer.tools.map((tool) => tool.name);
    expect(implementerTools).toEqual(expect.arrayContaining([
      "aks_task_get", "aks_tdd_status", "aks_task_record_test", "aks_task_metrics", "aks_task_report",
    ]));
    expect(implementerTools).not.toContain("aks_task_verify");
    expect(implementerTools).not.toContain("aks_task_done");
    expect(implementer.instructions).toMatch(/verifier/i);

    const verifier = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "verifier", aksTaskId: "MOD-1" }),
    );
    const verifierTools = verifier.tools.map((tool) => tool.name);
    expect(verifierTools).toEqual(expect.arrayContaining([
      "aks_task_get", "aks_tdd_status", "aks_task_verify", "aks_project_status",
    ]));
    expect(verifierTools).not.toContain("aks_task_done");
    expect(verifierTools).not.toContain("aks_task_record_test");
    expect(verifierTools).not.toContain("aks_task_start");
    expect(verifierTools).not.toContain("aks_remember");
    expect(verifier.instructions).toMatch(/fail=true/);

    const researcher = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "researcher" }),
    );
    const researcherTools = researcher.tools.map((tool) => tool.name);
    expect(researcherTools).toEqual(expect.arrayContaining(["aks_recall", "aks_skills", "aks_project_status"]));
    expect(researcherTools).not.toContain("aks_task_start");
    expect(researcherTools).not.toContain("aks_task_verify");
    expect(researcherTools).not.toContain("aks_remember");
    expect(researcherTools).not.toContain("aks_strategy");

    const strategist = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "strategist" }),
    );
    const strategistTools = strategist.tools.map((tool) => tool.name);
    expect(strategistTools).toContain("aks_recall");
    expect(strategistTools).not.toContain("aks_strategy_file");
    for (const tool of ["aks_remember","aks_task_done","aks_spawn_worker","aks_strategy"]) {
      expect(strategistTools).not.toContain(tool);
    }
    expect(strategist.instructions).toContain("Главный Стратег проекта (Astra)");
    expect(strategist.instructions).toContain("STRATEGY.md");
    expect(strategist.instructions).toContain("Plan");
    expect(strategist.instructions).toContain("Директива Планировщику");
    expect(strategist.instructions).not.toMatch(/aks_spawn_worker|aks_worker_interactions|aks_task_start|aks_cycle/);

    const defaultWorker = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker" }),
    );
    const defaultWorkerTools = defaultWorker.tools.map((tool) => tool.name);
    expect(defaultWorkerTools).toEqual(expect.arrayContaining(["aks_task_run", "aks_task_report"]));
    expect(defaultWorker.instructions).toMatch(/implementer/i);

    const planner = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "planner" }),
    );
    const plannerTools = planner.tools.map((tool) => tool.name);
    expect(plannerTools).toEqual(expect.arrayContaining([
      "aks_plan", "aks_strategy", "aks_cycle", "aks_task_start", "aks_task_set_dor",
      "aks_task_assign",
    ]));
    expect(plannerTools).not.toContain("aks_task_done");
    expect(plannerTools).toContain("aks_spawn_worker");
    expect(planner.instructions).toMatch(/planner|планиров/i);
    expect(planner.instructions).toMatch(/DoR/);

    ctx.setThreadMode("thr_verifier_direct", "worker", { aksRole: "verifier", aksTaskId: "MOD-1" });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_remember",
      { text: "verifier must not write memory", key: "verifier.blocked" },
      { projectId: "proj_mode", threadId: "thr_verifier_direct" },
    )).rejects.toThrow(/not available/i);

    // RPC toggles mode and persists metadata.
    const on = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(on.ok).toBe(true);
    expect(on.state).toMatchObject({ threadId: "thr_rpc", mode: "orchestrator", role: null });
    expect(ctx.threadMetadata.get("thr_rpc")?.aksMode).toBe("orchestrator");
    const offAgain = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc",
      mode: "off",
    }) as Record<string, any>;
    expect(offAgain.ok).toBe(true);
    expect(offAgain.state).toMatchObject({ threadId: "thr_rpc", mode: "off", role: null });
    expect(ctx.threadMetadata.get("thr_rpc")?.aksMode).toBe("off");

    const workerViaRpc = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc",
      mode: "worker",
      role: "verifier",
    }) as Record<string, any>;
    expect(workerViaRpc.ok).toBe(true);
    expect(workerViaRpc.state).toMatchObject({ threadId: "thr_rpc", mode: "worker", role: "verifier" });
    expect(ctx.threadMetadata.get("thr_rpc")).toMatchObject({ aksMode: "worker", aksRole: "verifier" });
    const defaultWorkerViaRpc = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc_default",
      mode: "worker",
    }) as Record<string, any>;
    expect(defaultWorkerViaRpc.ok).toBe(true);
    expect(defaultWorkerViaRpc.state).toMatchObject({ threadId: "thr_rpc_default", mode: "worker", role: "implementer" });
    expect(ctx.threadMetadata.get("thr_rpc_default")).toMatchObject({ aksMode: "worker", aksRole: "implementer" });
    const strategistViaRpc = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc_strategist",
      mode: "strategist",
    }) as Record<string, any>;
    expect(strategistViaRpc.ok).toBe(true);
    expect(strategistViaRpc.state).toMatchObject({ threadId: "thr_rpc_strategist", mode: "strategist", role: null });
    expect(ctx.threadMetadata.get("thr_rpc_strategist")).toMatchObject({ aksMode: "strategist" });
    ctx.setThreadMode("thr_rpc", "orchestrator");
    const switched = await ctx.harness.behavior.callRpc("aks_thread_mode", { threadId: "thr_rpc", mode: "strategist" });
    expect(switched).toMatchObject({ ok: true, state: { mode: "strategist", role: null } });
    expect(ctx.threadMetadata.get("thr_rpc")?.aksMode).toBe("strategist");
    const orchestratorAgain = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_rpc",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(orchestratorAgain.state).toMatchObject({ threadId: "thr_rpc", mode: "orchestrator", role: null });
    expect(ctx.threadMetadata.get("thr_rpc")?.aksRole).toBeUndefined();

    // message.dispatch hook switches the thread for an explicit user request.
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const planBlocks = (text: string) => [{
      type: "text",
      text: `/plan ${text}`,
      mentions: [{
        start: 0,
        end: 5,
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
    const hookContext = (text: string, initiator = "user", threadId = "thr_hook", withPlan = false) => ({
      initiator,
      input: { text, blocks: withPlan ? planBlocks(text) : [] },
      thread: { id: threadId },
    } as never);
    // Explicit /aks binds the mode to this specific thread and does not force
    // Plan mode or reject a normal message.
    const plainAks = await hook!(hookContext("/aks почини сборку")) as Record<string, any>;
    expect(plainAks).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_hook")?.aksMode).toBe("orchestrator");
    expect(ctx.threadMetadata.get("thr_hook")?.aksReadOnlyMode).toBeUndefined();
    expect(await hook!(hookContext("/aks почини сборку", "user", "thr_hook_ru", true))).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_hook_ru")?.aksMode).toBe("orchestrator");
    expect(await hook!(hookContext("используй AKS и покажи задачи", "user", "thr_hook_ru2", true))).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_hook_ru2")?.aksMode).toBe("orchestrator");
    expect(await hook!(hookContext("/aks", "agent", "thr_agent"))).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_agent")).toBe(false);
    // Quoted or code text is not an explicit AKS command.
    expect(await hook!(hookContext("В документации написано \"используй AKS\" и `/aks`", "user", "thr_quoted")))
      .toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_quoted")).toBe(false);
    // An active orchestrator allows normal messages: Plan mode is optional and
    // controlled by the user in BB.
    expect(await hook!(hookContext("поменяй файл", "user", "thr_hook_ru"))).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_hook_ru")?.aksReadOnlyMode).toBeUndefined();

    // aks_mode_enter is an always-available fallback tool and clears stale
    // read-only metadata when switching to orchestrator.
    ctx.setThreadMode("thr_fallback", "off", { aksReadOnlyMode: "plan-command" });
    const entered = await ctx.harness.behavior.callAgentTool(
      "aks_mode_enter",
      {},
      { projectId: "proj_mode", threadId: "thr_fallback" },
    );
    expect(String(entered)).toMatch(/orchestrator mode enabled/i);
    expect(ctx.threadMetadata.get("thr_fallback")?.aksMode).toBe("orchestrator");
    expect(ctx.threadMetadata.get("thr_fallback")?.aksReadOnlyMode).toBeUndefined();
  });

  it("adopts CLI/SDK-spawned children of an AKS orchestrator as workers instead of leaving them AKS off", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    ctx.setThreadMode("thr_orch_adopt", "orchestrator");
    ctx.setThreadMode("thr_strategist_adopt", "strategist");
    ctx.setThreadMode("thr_plain_parent", "off");
    const dispatch = (
      threadId: string,
      options: {
        origin?: string;
        parentThreadId?: string | null;
        threadParentThreadId?: string | null;
      } = {},
    ) => hook!({
      initiator: "user",
      input: { text: "Ты — воркер реализации в BB. Работай в worktree.", blocks: [] },
      project: { id: "proj_adopt", kind: "standard", name: "Adopt", gitRemoteUrl: null },
      thread: {
        id: threadId,
        projectId: "proj_adopt",
        providerId: "provider_default",
        parentThreadId: options.threadParentThreadId ?? options.parentThreadId ?? null,
      },
      parentThreadId: options.parentThreadId ?? null,
      origin: options.origin ?? "cli",
      queuedMessages: [],
    } as never);

    // The CLI cannot pass plugin metadata, so a child of an AKS orchestrator
    // must still start in worker mode (default role implementer) instead of off.
    expect(await dispatch("thr_cli_worker", { parentThreadId: "thr_orch_adopt" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_cli_worker")).toMatchObject({
      aksMode: "worker",
      aksRole: "implementer",
    });
    expect(ctx.threadMetadata.get("thr_cli_worker")?.aksReadOnlyMode).toBeUndefined();
    // Astra cannot delegate.
    expect(await dispatch("thr_sdk_worker", { origin: "sdk", parentThreadId: "thr_strategist_adopt" }))
      .toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_sdk_worker")?.aksMode).toBeUndefined();
    // Repeated dispatch is idempotent and keeps any later explicit role/mode.
    ctx.setThreadMetadata("thr_cli_worker", { aksRole: "test-writer" });
    const before = { ...ctx.threadMetadata.get("thr_cli_worker") };
    expect(await dispatch("thr_cli_worker", { parentThreadId: "thr_orch_adopt" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_cli_worker")).toEqual(before);
    // App composer children keep their own pending mode flow; explicit off,
    // non-AKS parents and unrelated threads are never adopted.
    expect(await dispatch("thr_app_child", { origin: "app", parentThreadId: "thr_orch_adopt" }))
      .toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_app_child")).toBe(false);
    ctx.setThreadMode("thr_explicit_off", "off");
    expect(await dispatch("thr_explicit_off", { parentThreadId: "thr_orch_adopt" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_explicit_off")?.aksMode).toBe("off");
    expect(await dispatch("thr_plain_child", { parentThreadId: "thr_plain_parent" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_plain_child")).toBe(false);
    expect(await dispatch("thr_root_cli")).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_root_cli")).toBe(false);
  });

  it("forces plan mode metadata for strategist and read-only worker roles but not orchestrator", async () => {
    const ctx = await setup({
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_plan_sync",
          environmentId: null,
          providerId: "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const strategist = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plan_sync",
      mode: "strategist",
    }) as Record<string, any>;
    expect(strategist.ok).toBe(true);
    expect(strategist.state).toMatchObject({
      threadId: "thr_plan_sync", mode: "strategist", role: null, readOnlyCode: true,
    });
    expect(ctx.threadMetadata.get("thr_plan_sync")).toMatchObject({
      aksMode: "strategist", aksReadOnlyMode: "opencode-session",
    });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toEqual([
      [{ threadId: "thr_plan_sync", sessionOptions: { mode: "plan" } }],
    ]);

    const orchestrator = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plan_sync",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(orchestrator.ok).toBe(true);
    expect(orchestrator.state).toMatchObject({
      threadId: "thr_plan_sync", mode: "orchestrator", role: null, readOnlyCode: false,
    });
    expect(ctx.threadMetadata.get("thr_plan_sync")?.aksReadOnlyMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(1);

    const planner = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plan_sync",
      mode: "worker",
      role: "planner",
    }) as Record<string, any>;
    expect(planner.ok).toBe(true);
    expect(planner.state).toMatchObject({
      threadId: "thr_plan_sync", mode: "worker", role: "planner", readOnlyCode: true,
    });
    expect(ctx.threadMetadata.get("thr_plan_sync")).toMatchObject({
      aksMode: "worker", aksRole: "planner", aksReadOnlyMode: "opencode-session",
    });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toEqual([
      [{ threadId: "thr_plan_sync", sessionOptions: { mode: "plan" } }],
      [{ threadId: "thr_plan_sync", sessionOptions: { mode: "plan" } }],
    ]);

    const worker = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plan_sync",
      mode: "worker",
    }) as Record<string, any>;
    expect(worker.ok).toBe(true);
    expect(worker.state).toMatchObject({
      threadId: "thr_plan_sync", mode: "worker", role: "implementer", readOnlyCode: false,
    });
    expect(ctx.threadMetadata.get("thr_plan_sync")).toMatchObject({
      aksMode: "worker", aksRole: "implementer",
    });
    expect(ctx.threadMetadata.get("thr_plan_sync")?.aksReadOnlyMode).toBeUndefined();
    // Switching away from a read-only role clears AKS metadata but does not
    // toggle the provider session mode chosen/forced on the thread.
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(2);
  });

  it("uses OpenCode Plan session options for manual read-only mode and stages Plan on a cold thread", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    let failFirst = true;
    const ctx = await setup({
      providers: [{
        id: "acp-opencode",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "full"] },
        composerActions: [],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_manual_oc",
          environmentId: null,
          providerId: "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
        update: async (args: any) => {
          updateCalls.push({ ...args });
          if (failFirst) {
            failFirst = false;
            throw new Error('This thread\'s agent has not reported any session options, so "mode" cannot be set.');
          }
          return { ok: true, ...args };
        },
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const verifier = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_manual_oc",
      mode: "worker",
      role: "verifier",
    }) as Record<string, any>;
    expect(verifier.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_manual_oc")).toMatchObject({
      aksMode: "worker", aksRole: "verifier", aksReadOnlyMode: "opencode-session",
    });
    expect(updateCalls).toEqual([
      { threadId: "thr_manual_oc", sessionOptions: { mode: "plan" } },
      { threadId: "thr_manual_oc", initialOpenCodePlan: true },
    ]);
    const orchestrator = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_manual_oc",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(orchestrator.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_manual_oc")?.aksReadOnlyMode).toBeUndefined();
    expect(updateCalls).toHaveLength(2);
  });

  it("keeps strategist read-only on dispatch and writes only root STRATEGY.md from its structured proposal", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-strategist-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "strategist-workspace");
    let rows: Record<string, unknown>[] = [];
    const ctx = await setup({
      bbProjects: [{ id: "proj_astra", name: "Astra BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_astra",
      environmentPaths: { env_astra: workspace },
      threads: {
        events: { list: async () => rows },
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_astra",
          environmentId: "env_astra",
          providerId: "claude",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_astra", "strategist", { aksReadOnlyMode: "plan-command" });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_astra", name: "Astra", path: workspace, code: "AST" });
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const hookContext = (blocks: unknown[]) => ({
      initiator: "user",
      attempt: "start-turn",
      input: { text: "обнови стратегию", blocks },
      project: { id: "proj_astra", kind: "standard", name: "Astra BB", gitRemoteUrl: null },
      thread: { id: "thr_astra", projectId: "proj_astra", providerId: "claude" },
    } as never);
    const planBlocks = [{
      type: "text",
      text: "/plan обнови стратегию",
      mentions: [{
        start: 0, end: 5,
        resource: {
          kind: "command", trigger: "/", name: "plan", source: "command",
          origin: "builtin", label: "plan", argumentHint: null,
        },
      }],
    }];

    // Without /plan the strategist is rejected: direct file edits are blocked by the host.
    const rejected = await hook!(hookContext([])) as Record<string, any>;
    expect(rejected.action).toBe("reject");
    expect(String(rejected.message)).toMatch(/read-only/i);
    expect(await hook!(hookContext(planBlocks))).toEqual({ action: "proceed" });

    const content = "# STRATEGY.md — Мастер-стратегия проекта\n\n**Текущий этап — 1.**\n";
    const reply = ["<!-- aks:strategy-proposal:v1:start -->", content, "<!-- aks:strategy-proposal:v1:end -->"].join("\n");
    rows = completedPlanEvents(planBlocks, reply);
    await ctx.harness.emitThreadEvent("thread.idle", {
      thread: {
        id: "thr_astra", projectId: "proj_astra", environmentId: "env_astra",
        providerId: "claude", status: "idle", createdAt: 1, statusChangedAt: 1, updatedAt: 1,
      },
      lastAssistantText: reply,
    });
    expect(await readFile(join(workspace, "STRATEGY.md"), "utf8")).toBe(content);

    // The model-facing mutating tool is gone; only the trusted idle handoff writes.
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_strategy_file",
      { content },
      { projectId: "proj_astra", threadId: "thr_astra" },
    )).rejects.toThrow(/not available|no agent tool/i);
    expect(await readFile(join(workspace, "STRATEGY.md"), "utf8")).toBe(content);

    // Other roles never receive the strategist proposal path.
    ctx.setThreadMode("thr_astra_orch", "orchestrator");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_strategy_file",
      { content },
      { projectId: "proj_astra", threadId: "thr_astra_orch" },
    )).rejects.toThrow(/not available|no agent tool/i);
  });

  it("rejects manual read-only modes on a provider without Plan support and does not force Plan for orchestrator", async () => {
    const ctx = await setup({
      providers: [{
        id: "plain-provider",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "full"] },
        composerActions: [],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_manual_plain",
          environmentId: null,
          providerId: "plain-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await expect(ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_manual_plain",
      mode: "worker",
      role: "verifier",
    })).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.threadMetadata.get("thr_manual_plain")?.aksMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);

    const orchestrator = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_manual_plain",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(orchestrator.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_manual_plain")).toMatchObject({ aksMode: "orchestrator" });
    expect(ctx.threadMetadata.get("thr_manual_plain")?.aksReadOnlyMode).toBeUndefined();
    await expect(ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_manual_plain",
      mode: "strategist",
    })).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.threadMetadata.get("thr_manual_plain")).toMatchObject({ aksMode: "orchestrator" });
    expect(ctx.threadMetadata.get("thr_manual_plain")?.aksReadOnlyMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);
  });

  it("fails closed for read-only roles on codex while keeping orchestrator and claude-code strategist working", async () => {
    const planAction = [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }];
    const ctx = await setup({
      providers: [
        {
          id: "codex",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
          composerActions: planAction,
        },
        {
          id: "claude-code",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
          composerActions: planAction,
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_codex_ro",
          environmentId: null,
          providerId: threadId.startsWith("thr_codex") ? "codex" : "claude-code",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);

    // codex + strategist: refused as a provider without enforced Plan.
    await expect(ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_codex_strategist",
      mode: "strategist",
    })).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.threadMetadata.get("thr_codex_strategist")).toBeUndefined();

    // codex + read-only worker: refused.
    await expect(ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_codex_planner",
      mode: "worker",
      role: "planner",
    })).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.threadMetadata.get("thr_codex_planner")).toBeUndefined();

    // codex + orchestrator: allowed, no read-only metadata.
    const orchestrator = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_codex_orchestrator",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(orchestrator.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_codex_orchestrator")).toMatchObject({ aksMode: "orchestrator" });
    expect(ctx.threadMetadata.get("thr_codex_orchestrator")?.aksReadOnlyMode).toBeUndefined();

    // claude-code + strategist: allowed with plan-command.
    const strategist = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_claude_strategist",
      mode: "strategist",
    }) as Record<string, any>;
    expect(strategist.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_claude_strategist")).toMatchObject({
      aksMode: "strategist",
      aksReadOnlyMode: "plan-command",
    });

    // Stale read-only metadata on a codex thread cannot bypass dispatch
    // rejection even with /plan; claude-code strategist with /plan proceeds.
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    ctx.setThreadMode("thr_codex_stale_strategist", "strategist", { aksReadOnlyMode: "plan-command" });
    ctx.setThreadMode("thr_codex_stale_planner", "worker", {
      aksRole: "planner",
      aksReadOnlyMode: "plan-command",
    });
    const planBlocks = [{
      type: "text",
      text: "/plan привет",
      mentions: [{
        start: 0, end: 5,
        resource: {
          kind: "command", trigger: "/", name: "plan", source: "command",
          origin: "builtin", label: "plan", argumentHint: null,
        },
      }],
    }];
    const dispatch = (threadId: string, blocks: unknown[], providerId: string) => hook!({
      initiator: "user",
      input: { text: "привет", blocks },
      project: { id: "proj_codex_ro", kind: "standard", name: "Codex RO", gitRemoteUrl: null },
      thread: { id: threadId, projectId: "proj_codex_ro", providerId },
    } as never) as Promise<Record<string, any>>;
    for (const threadId of ["thr_codex_stale_strategist", "thr_codex_stale_planner"]) {
      for (const blocks of [[], planBlocks]) {
        const rejected = await dispatch(threadId, blocks, "codex");
        expect(rejected.action).toBe("reject");
        expect(String(rejected.message)).toMatch(/no read-only plan mode|plan-capable/i);
      }
    }
    expect(await dispatch("thr_claude_strategist", planBlocks, "claude-code"))
      .toEqual({ action: "proceed" });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);
  });

  it("applies OpenCode Plan session options from a pending composer mode and rejects unsupported providers", async () => {
    const ctx = await setup({
      providers: [
        {
          id: "acp-opencode",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
        {
          id: "plain-provider",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_pending_plan",
          environmentId: null,
          providerId: threadId.includes("plain") ? "plain-provider" : "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
        experimental_headState: async ({ threadId }: { threadId: string }) => ({
          sessionOptions: threadId === "thr_pending_oc"
            ? [{ id: "mode", type: "select", label: "Mode", value: "plan", pendingValue: null, values: [] }]
            : [],
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    await ctx.harness.behavior.callRpc("aks_thread_pending_mode", {
      projectId: "proj_pending_plan",
      mode: "worker",
      role: "verifier",
      intentId: "oc-verifier-intent",
    });
    const accepted = await hook!({
      initiator: "user",
      input: { text: "привет", blocks: [] },
      project: { id: "proj_pending_plan", kind: "standard", name: "Pending Plan", gitRemoteUrl: null },
      thread: { id: "thr_pending_oc", projectId: "proj_pending_plan", providerId: "acp-opencode" },
      experimental_submission: { pluginId: "aks", data: { intentId: "oc-verifier-intent" } },
    } as never) as Record<string, any>;
    expect(accepted).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_pending_oc")).toMatchObject({
      aksMode: "worker",
      aksRole: "verifier",
      aksReadOnlyMode: "opencode-session",
    });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toEqual([
      [{ threadId: "thr_pending_oc", sessionOptions: { mode: "plan" } }],
    ]);

    await ctx.harness.behavior.callRpc("aks_thread_pending_mode", {
      projectId: "proj_pending_plan",
      mode: "worker",
      role: "verifier",
      intentId: "plain-verifier-intent",
    });
    const rejected = await hook!({
      initiator: "user",
      input: { text: "привет", blocks: [] },
      project: { id: "proj_pending_plan", kind: "standard", name: "Pending Plan", gitRemoteUrl: null },
      thread: { id: "thr_pending_plain", projectId: "proj_pending_plan", providerId: "plain-provider" },
      experimental_submission: { pluginId: "aks", data: { intentId: "plain-verifier-intent" } },
    } as never) as Record<string, any>;
    expect(rejected.action).toBe("reject");
    expect(String(rejected.message)).toMatch(/no read-only plan mode|plan-capable/i);
    expect(ctx.threadMetadata.get("thr_pending_plain")?.aksMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(1);
  });

  it("allows the first strategist OpenCode dispatch only when BB has staged its enforced initial Plan", async () => {
    const updates: Array<Record<string, unknown>> = [];
    let stageDenied = false;
    const ctx = await setup({
      providers: [{ id: "acp-opencode", available: true, capabilities: { permissionModes: ["accept-edits", "full"] }, composerActions: [] }],
      threads: {
        events: { list: async () => [] },
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId, projectId: "proj_cold_astra", environmentId: null, providerId: "acp-opencode",
          title: threadId, status: "pending", parentThreadId: null,
        }),
        experimental_headState: async () => ({ sessionOptions: [] }),
        update: async (args: any) => {
          updates.push(args);
          if (args.sessionOptions) throw new Error('This thread\'s agent has not reported any session options, so "mode" cannot be set.');
          if (stageDenied) throw new Error("Initial Plan can only be changed before the first OpenCode session starts.");
          return { ok: true };
        },
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"]!;
    async function send(threadId: string, intentId: string) {
      await ctx.harness.behavior.callRpc("aks_thread_pending_mode", { projectId: "proj_cold_astra", mode: "strategist", intentId });
      return hook({ initiator: "user", attempt: "start-turn", input: { text: "hello", blocks: [{ type: "text", text: "hello", mentions: [] }] },
        project: { id: "proj_cold_astra", kind: "standard", name: "Cold", gitRemoteUrl: null },
        thread: { id: threadId, projectId: "proj_cold_astra", providerId: "acp-opencode" },
        experimental_submission: { pluginId: "aks", data: { intentId } },
      } as never);
    }
    expect(await send("thr_cold_ok", "cold-ok")).toEqual({ action: "proceed" });
    expect(updates).toContainEqual({ threadId: "thr_cold_ok", initialOpenCodePlan: true });
    stageDenied = true;
    expect(await send("thr_cold_denied", "cold-denied")).toMatchObject({ action: "reject" });
  });

  it("requires /plan for read-only worker roles on a plan-command provider without changing session options", async () => {
    const ctx = await setup({
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_plan_guard",
          environmentId: null,
          providerId: "claude",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    ctx.setThreadMode("thr_plan_guard", "worker", {
      aksRole: "planner",
      aksReadOnlyMode: "plan-command",
    });
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const dispatch = (blocks: unknown[]) => hook!({
      initiator: "user",
      input: { text: "привет", blocks },
      project: { id: "proj_plan_guard", kind: "standard", name: "Guard", gitRemoteUrl: null },
      thread: { id: "thr_plan_guard", projectId: "proj_plan_guard", providerId: "claude" },
    } as never) as Promise<Record<string, any>>;
    const planBlocks = [{
      type: "text",
      text: "/plan привет",
      mentions: [{
        start: 0, end: 5,
        resource: {
          kind: "command", trigger: "/", name: "plan", source: "command",
          origin: "builtin", label: "plan", argumentHint: null,
        },
      }],
    }];

    const rejected = await dispatch([]);
    expect(rejected.action).toBe("reject");
    expect(String(rejected.message)).toMatch(/\/plan/i);
    expect(await dispatch(planBlocks)).toEqual({ action: "proceed" });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);
  });

  it("fails closed when stale aksReadOnlyMode disagrees with the actual provider or Plan session", async () => {
    const planHead = {
      sessionOptions: [{ id: "mode", type: "select", label: "Mode", value: "plan", pendingValue: null, values: [] }],
    };
    const buildHead = {
      sessionOptions: [{ id: "mode", type: "select", label: "Mode", value: "build", pendingValue: null, values: [] }],
    };
    const ctx = await setup({
      providers: [
        {
          id: "acp-opencode",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
        {
          id: "claude",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }],
        },
      ],
      threadMetadata: {
        thr_oc_build: {
          aksMode: "worker",
          aksRole: "verifier",
          aksTaskId: "V-1",
          aksReadOnlyMode: "opencode-session",
        },
        thr_oc_plan: {
          aksMode: "worker",
          aksRole: "verifier",
          aksTaskId: "V-2",
          aksReadOnlyMode: "opencode-session",
        },
        thr_oc_stale_plan: {
          aksMode: "worker",
          aksRole: "planner",
          aksReadOnlyMode: "plan-command",
        },
      },
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_stale_ro",
          environmentId: null,
          providerId: threadId === "thr_plan_command" ? "claude" : "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
        experimental_headState: async ({ threadId }: { threadId: string }) => (
          threadId === "thr_oc_plan" ? planHead : buildHead
        ),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const planBlocks = [{
      type: "text",
      text: "/plan привет",
      mentions: [{
        start: 0, end: 5,
        resource: {
          kind: "command", trigger: "/", name: "plan", source: "command",
          origin: "builtin", label: "plan", argumentHint: null,
        },
      }],
    }];
    const providerFor = (threadId: string) => threadId === "thr_plan_command" ? "claude" : "acp-opencode";
    const dispatch = (threadId: string, blocks: unknown[]) => hook!({
      initiator: "user",
      input: { text: "привет", blocks },
      project: { id: "proj_stale_ro", kind: "standard", name: "Stale ReadOnly", gitRemoteUrl: null },
      thread: { id: threadId, projectId: "proj_stale_ro", providerId: providerFor(threadId) },
    } as never) as Promise<Record<string, any>>;

    // A read-only verifier whose OpenCode session moved from Plan to Build
    // must not proceed on stale opencode-session metadata, even with /plan.
    for (const blocks of [[], planBlocks]) {
      const rejected = await dispatch("thr_oc_build", blocks);
      expect(rejected.action).toBe("reject");
      expect(String(rejected.message)).toMatch(/read-only|plan/i);
    }
    // No automatic Plan switch or reset of the user's session choice.
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);

    // An explicitly selected Plan session stays untouched and needs no /plan.
    expect(await dispatch("thr_oc_plan", [])).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_oc_plan")).toMatchObject({
      aksRole: "verifier",
      aksReadOnlyMode: "opencode-session",
    });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);

    // Stale plan-command metadata cannot override the actual OpenCode session.
    const staleOpenCode = await dispatch("thr_oc_stale_plan", planBlocks);
    expect(staleOpenCode.action).toBe("reject");
    expect(ctx.threadMetadata.get("thr_oc_stale_plan")?.aksReadOnlyMode).toBe("opencode-session");

    // Stale opencode-session metadata cannot bypass /plan on a plan-command provider.
    ctx.setThreadMode("thr_plan_command", "worker", {
      aksRole: "verifier",
      aksReadOnlyMode: "opencode-session",
    });
    const missingPlan = await dispatch("thr_plan_command", []);
    expect(missingPlan.action).toBe("reject");
    expect(String(missingPlan.message)).toMatch(/\/plan/i);
    expect(ctx.threadMetadata.get("thr_plan_command")?.aksReadOnlyMode).toBe("plan-command");
    expect(await dispatch("thr_plan_command", planBlocks)).toEqual({ action: "proceed" });
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);
  });

  it("fails closed when plugin metadata cannot be read for worker guards and dispatch", async () => {
    const ctx = await setup({
      threadMetadata: { thr_meta_orchestrator: { aksMode: "orchestrator" } },
      failPluginMetadata: ({ threadId }) => (
        threadId === "thr_meta_worker"
          ? new Error("plugin metadata backend unavailable")
          : null
      ),
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const context = { projectId: "proj_default", threadId: "thr_meta_orchestrator" };
    for (const [toolName, input, sdkMethod] of [
      ["aks_worker_send", { threadId: "thr_meta_worker", message: "hello" }, "threads.send"],
      ["aks_worker_wait", { threadId: "thr_meta_worker", timeoutMs: 10 }, "threads.wait"],
      ["aks_worker_output", { threadId: "thr_meta_worker" }, "threads.output"],
      ["aks_worker_interactions", { threadId: "thr_meta_worker", action: "list" }, "threads.interactions.list"],
    ] as const) {
      await expect(ctx.harness.behavior.callAgentTool(toolName, input, context))
        .rejects.toThrow(/plugin metadata backend unavailable/i);
      expect(ctx.harness.inspection.sdk.callsTo(sdkMethod)).toHaveLength(0);
    }
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const decision = await hook!({
      initiator: "user",
      input: { text: "привет", blocks: [] },
      project: { id: "proj_default", kind: "standard", name: "Default", gitRemoteUrl: null },
      thread: { id: "thr_meta_worker", projectId: "proj_default", providerId: "claude" },
    } as never) as Record<string, any>;
    expect(decision.action).toBe("reject");
    expect(String(decision.message)).toMatch(/plugin metadata backend unavailable/i);
  });

  it("binds pending mode only through a trusted plugin submission, never FIFO by creation time", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const planBlocks = (text: string) => [{
      type: "text",
      text: `/plan ${text}`,
      mentions: [{
        start: 0,
        end: 5,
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
    const dispatch = (
      threadId: string,
      options: {
        projectId?: string;
        createdAt?: number;
        intentId?: string;
        pluginId?: string;
        text?: string;
        withPlan?: boolean;
      } = {},
    ) => hook!({
      initiator: "user",
      input: {
        text: options.text ?? "привет",
        blocks: options.withPlan === false ? [] : planBlocks(options.text ?? "привет"),
      },
      project: {
        id: options.projectId ?? "proj_pending",
        kind: "standard",
        name: "Pending",
        gitRemoteUrl: null,
      },
      thread: {
        id: threadId,
        createdAt: options.createdAt ?? Date.now(),
        projectId: options.projectId ?? "proj_pending",
      },
      queuedMessages: [],
      ...(options.intentId
        ? { experimental_submission: { pluginId: options.pluginId ?? "aks", data: { intentId: options.intentId } } }
        : {}),
    } as never);
    const chosen = await ctx.harness.behavior.callRpc("aks_thread_pending_mode", {
      projectId: "proj_pending",
      mode: "orchestrator",
      intentId: "intent-a",
    }) as Record<string, any>;
    expect(chosen.ok).toBe(true);
    const chosenAt = chosen.state.updatedAt as number;

    // A thread created after the choice stays off without a trusted submission
    // bound to this exact thread: no FIFO or creation-time guessing.
    expect(await dispatch("thr_plain", { createdAt: chosenAt + 1000 })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_plain")).toBe(false);
    expect((await ctx.harness.behavior.callRpc("aks_thread_pending_state", { projectId: "proj_pending" })).mode)
      .toBe("orchestrator");

    // Foreign plugin submissions are ignored; a mismatched project is rejected
    // before any model call and leaves metadata untouched.
    expect(await dispatch("thr_foreign", {
      pluginId: "other-plugin",
      intentId: "intent-a",
      withPlan: true,
    })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.has("thr_foreign")).toBe(false);
    const wrongProject = await dispatch("thr_wrong_project", {
      projectId: "proj_other",
      intentId: "intent-a",
    }) as Record<string, any>;
    expect(wrongProject.action).toBe("reject");
    expect(ctx.threadMetadata.has("thr_wrong_project")).toBe(false);

    // The trusted submission binds the intent to this exact thread even when
    // its creation timestamp is older than the selection.
    expect(await dispatch("thr_bound", { createdAt: 1, intentId: "intent-a" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_bound")).toMatchObject({
      aksMode: "orchestrator",
    });
    expect(ctx.threadMetadata.get("thr_bound")?.aksRole).toBeUndefined();
    expect(ctx.threadMetadata.get("thr_bound")?.aksReadOnlyMode).toBeUndefined();
    const boundMetadata = { ...ctx.threadMetadata.get("thr_bound") };

    // Repeating the dispatch for the same thread is idempotent.
    expect(await dispatch("thr_bound", { createdAt: 1, intentId: "intent-a" })).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_bound")).toEqual(boundMetadata);

    // Another thread cannot steal an intent already bound to thr_bound.
    const stolen = await dispatch("thr_thief", {
      intentId: "intent-a",
      withPlan: true,
    }) as Record<string, any>;
    expect(stolen.action).toBe("reject");
    expect(String(stolen.message)).toMatch(/bound|another thread/i);
    expect(ctx.threadMetadata.has("thr_thief")).toBe(false);

    // Unknown intent fails before the model call.
    const unknown = await dispatch("thr_unknown_intent", {
      intentId: "missing",
      withPlan: true,
    }) as Record<string, any>;
    expect(unknown.action).toBe("reject");
    expect(ctx.threadMetadata.has("thr_unknown_intent")).toBe(false);
  });

  it("binds two concurrent plugin-submitted threads to their own intents in any arrival order", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const planBlocks = (text: string) => [{
      type: "text",
      text: `/plan ${text}`,
      mentions: [{
        start: 0,
        end: 5,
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
    for (const [intentId, mode, role] of [
      ["intent-a", "orchestrator", undefined],
      ["intent-b", "worker", "implementer"],
    ] as const) {
      await ctx.harness.behavior.callRpc("aks_thread_pending_mode", {
        projectId: "proj_race",
        mode,
        ...(role ? { role } : {}),
        intentId,
      });
    }
    const dispatch = (threadId: string, intentId: string, createdAt: number) => hook!({
      initiator: "user",
      input: { text: "привет", blocks: planBlocks("привет") },
      project: { id: "proj_race", kind: "standard", name: "Race", gitRemoteUrl: null },
      thread: { id: threadId, createdAt, projectId: "proj_race" },
      queuedMessages: [],
      experimental_submission: { pluginId: "aks", data: { intentId } },
    } as never);
    const [b, a] = await Promise.all([
      dispatch("thr_race_b", "intent-b", 2),
      dispatch("thr_race_a", "intent-a", 1),
    ]);
    expect(a).toEqual({ action: "proceed" });
    expect(b).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_race_a")).toMatchObject({
      aksMode: "orchestrator",
    });
    expect(ctx.threadMetadata.get("thr_race_a")?.aksReadOnlyMode).toBeUndefined();
    expect(ctx.threadMetadata.get("thr_race_b")).toMatchObject({
      aksMode: "worker",
      aksRole: "implementer",
    });
    const aBefore = { ...ctx.threadMetadata.get("thr_race_a") };
    const bBefore = { ...ctx.threadMetadata.get("thr_race_b") };
    await Promise.all([
      dispatch("thr_race_a", "intent-a", 1),
      dispatch("thr_race_b", "intent-b", 2),
    ]);
    expect(ctx.threadMetadata.get("thr_race_a")).toEqual(aBefore);
    expect(ctx.threadMetadata.get("thr_race_b")).toEqual(bBefore);
  });

  it("allows orchestrator mode on any provider without forcing plan mode and hides evidence tools", async () => {
    const ctx = await setup({
      providers: [{ id: "plain-provider", available: true, capabilities: { permissionModes: ["full"] }, composerActions: [] }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_orch",
          environmentId: null,
          providerId: "plain-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const switched = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plain",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(switched.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_plain")).toMatchObject({
      aksMode: "orchestrator",
    });
    expect(ctx.threadMetadata.get("thr_plain")?.aksReadOnlyMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);

    const orchestrator = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }),
    );
    const tools = orchestrator.tools.map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining(["aks_task_start", "aks_task_done", "aks_spawn_worker"]));
    expect(tools).not.toContain("aks_task_run");
    expect(tools).not.toContain("aks_task_record_test");
    expect(tools).not.toContain("aks_task_metrics");
    expect(tools).not.toContain("aks_task_check");
    expect(tools).not.toContain("aks_task_verify");
    expect(orchestrator.instructions).toMatch(/does not force Plan mode/i);
    expect(orchestrator.instructions).toMatch(/never force Plan mode/i);
    expect(orchestrator.instructions).not.toMatch(/NEVER ask the user to leave Plan mode/i);
    expect(orchestrator.instructions).not.toMatch(/write the production code/i);

    ctx.setThreadMode("thr_plain_orch", "orchestrator");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_run",
      { taskId: "X-1", name: "x", command: "echo hi" },
      { projectId: "proj_ro_orch", threadId: "thr_plain_orch" },
    )).rejects.toThrow(/not available/i);
  });

  it("does not require /plan for orchestrator on any provider and clears stale read-only metadata", async () => {
    const ctx = await setup({
      providers: [{
        id: "plain-provider",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
        composerActions: [],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_plain",
          environmentId: null,
          providerId: "plain-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const switched = await ctx.harness.behavior.callRpc("aks_thread_mode", {
      threadId: "thr_plain",
      mode: "orchestrator",
    }) as Record<string, any>;
    expect(switched.ok).toBe(true);
    expect(ctx.threadMetadata.get("thr_plain")?.aksMode).toBe("orchestrator");
    expect(ctx.threadMetadata.get("thr_plain")?.aksReadOnlyMode).toBeUndefined();

    ctx.setThreadMode("thr_plain", "orchestrator", { aksReadOnlyMode: "plan-command" });
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    const accepted = await hook!({
      initiator: "user",
      input: { text: "привет", blocks: [] },
      project: { id: "proj_plain", kind: "standard", name: "Plain", gitRemoteUrl: null },
      thread: { id: "thr_plain", projectId: "proj_plain", providerId: "plain-provider" },
    } as never) as Record<string, any>;
    expect(accepted).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_plain")?.aksReadOnlyMode).toBeUndefined();
    expect(ctx.harness.inspection.sdk.callsTo("threads.update")).toHaveLength(0);
  });

  it("holds the worker's first input until task assignment is confirmed, then releases it", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-order-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const decisions: Array<Record<string, any>> = [];
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const spawnContext = (args: Record<string, any>, threadId: string, blocks: unknown[]) => ({
      initiator: "user",
      input: {
        text: (blocks as Array<Record<string, any>>)
          .filter((block) => block.type === "text")
          .map((block) => String(block.text ?? ""))
          .join("\n"),
        blocks,
      },
      project: { id: args.projectId, kind: "standard", name: "Orchestrate BB", gitRemoteUrl: null },
      thread: {
        id: threadId,
        projectId: args.projectId,
        parentThreadId: args.parentThreadId,
        createdAt: Date.now(),
        status: "pending",
      },
      parentThreadId: args.parentThreadId,
      attempt: "start-turn",
      senderThreadId: null,
      experimental_submission: null,
      origin: "plugin",
      originPluginId: "aks",
      queuedMessages: [],
    } as never);
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          const threadId = String(args.threadId);
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          const hook = ctxRef!.harness.inspection.registrations.hooks["message.dispatch"];
          const blocks = Array.isArray(args.input)
            ? args.input as unknown[]
            : [{ type: "text", text: String(args.prompt ?? "") }];
          decisions.push(await hook!(spawnContext(args, threadId, blocks)) as Record<string, any>);
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker spawn gating", kind: "docs", role: "orchestrator", operationId: "spawn-order-start" },
      context,
    );
    expect(String(started)).toContain("ORC-1");

    const spawnedText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      {
        taskId: "ORC-1",
        role: "implementer",
        attemptId: "attempt-order-1",
        prompt: "Keep RED/GREEN evidence.",
      },
      context,
    );
    const spawned = JSON.parse(String(spawnedText)) as Record<string, any>;
    expect(spawned).toMatchObject({
      threadId: "thr_worker_1",
      attemptId: "attempt-order-1",
      role: "implementer",
      taskId: "ORC-1",
    });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ action: "wait" });
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(ctx.harness.recheckCount).toBeGreaterThanOrEqual(1);
    const task = await ctx.harness.behavior.callAgentTool("aks_task_get", { taskId: "ORC-1" }, context);
    expect(String(task)).toContain("role=implementer");
    expect(String(task)).toContain("assignee=thr_worker_1");

    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
    const blocks = Array.isArray(spawnArgs.input)
      ? spawnArgs.input as unknown[]
      : [{ type: "text", text: String(spawnArgs.prompt ?? "") }];
    const reattempt = await hook!(spawnContext(spawnArgs, "thr_worker_1", blocks));
    expect(reattempt).toEqual({ action: "proceed" });
  });

  it("does not dispatch or report success when task_assign fails for a spawned worker", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-fail-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const decisions: Array<Record<string, any>> = [];
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const dispatchContext = (args: Record<string, any>, threadId: string, blocks: unknown[]) => ({
      initiator: "user",
      input: {
        text: (blocks as Array<Record<string, any>>)
          .filter((block) => block.type === "text")
          .map((block) => String(block.text ?? ""))
          .join("\n"),
        blocks,
      },
      project: { id: args.projectId, kind: "standard", name: "Orchestrate BB", gitRemoteUrl: null },
      thread: {
        id: threadId,
        projectId: args.projectId,
        parentThreadId: args.parentThreadId,
        createdAt: Date.now(),
        status: "pending",
      },
      parentThreadId: args.parentThreadId,
      attempt: "start-turn",
      senderThreadId: null,
      experimental_submission: null,
      origin: "plugin",
      originPluginId: "aks",
      queuedMessages: [],
    } as never);
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      failKnowledge: (request) => (
        request.operation === "task_assign"
          ? new Error("assignment storage unavailable")
          : null
      ),
      threads: {
        spawn: async (args: any) => {
          const threadId = String(args.threadId);
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          const hook = ctxRef!.harness.inspection.registrations.hooks["message.dispatch"];
          const blocks = Array.isArray(args.input)
            ? args.input as unknown[]
            : [{ type: "text", text: String(args.prompt ?? "") }];
          decisions.push(await hook!(dispatchContext(args, threadId, blocks)) as Record<string, any>);
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker assignment failure", kind: "docs", role: "orchestrator", operationId: "spawn-fail-start" },
      context,
    );

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-fail-1" },
      context,
    )).rejects.toThrow(/assignment storage unavailable|assignment.*failed/i);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ action: "wait" });
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(ctx.harness.recheckCount).toBeGreaterThanOrEqual(1);

    // The reassessment rejects the held first input instead of invoking the model.
    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
    const blocks = Array.isArray(spawnArgs.input)
      ? spawnArgs.input as unknown[]
      : [{ type: "text", text: String(spawnArgs.prompt ?? "") }];
    const afterFailure = await hook!(dispatchContext(spawnArgs, "thr_worker_1", blocks)) as Record<string, any>;
    expect(afterFailure.action).toBe("reject");
    expect(String(afterFailure.message)).toMatch(/assignment storage unavailable|assignment.*failed/i);

    // Retrying the same attempt is an explicit failure, not a second spawn.
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-fail-1" },
      context,
    )).rejects.toThrow(/assignment storage unavailable|failed/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
  });

  it("recovers a thread after an unknown spawn outcome by attempt metadata without spawning twice", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-recover-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const createdRows: Array<Record<string, unknown>> = [];
    let spawnCount = 0;
    let failFirstSpawn = true;
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          spawnCount += 1;
          const threadId = String(args.threadId);
          createdRows.push({
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            originPluginId: "aks",
            title: args.title,
            status: "pending",
          });
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          if (failFirstSpawn) {
            failFirstSpawn = false;
            throw new Error("timed out waiting for threads.spawn response");
          }
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
        list: async ({ projectId, parentThreadId }: any) => createdRows.filter((row) => (
          (!projectId || row.projectId === projectId)
          && (!parentThreadId || row.parentThreadId === parentThreadId)
        )),
      },
    });
    ctxRef = ctx;
    const decoyTitle = "ORC-1 · implementer";
    createdRows.push({
      id: "thr_decoy",
      projectId: "proj_orch",
      parentThreadId: "thr_orch",
      originPluginId: "aks",
      title: decoyTitle,
      status: "pending",
    });
    ctx.threadMetadata.set("thr_decoy", {
      aksMode: "worker",
      aksRole: "implementer",
      aksTaskId: "ORC-1",
      aksSpawnAttemptKey: "different-attempt",
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker recovery", kind: "docs", role: "orchestrator", operationId: "spawn-recover-start" },
      context,
    );

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-recover-1", title: decoyTitle },
      context,
    )).rejects.toThrow(/timed out|timeout/i);
    expect(spawnCount).toBe(1);

    const recoveredText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-recover-1", title: decoyTitle },
      context,
    );
    const recovered = JSON.parse(String(recoveredText)) as Record<string, any>;
    expect(recovered).toMatchObject({
      threadId: "thr_worker_1",
      attemptId: "attempt-recover-1",
      role: "implementer",
      taskId: "ORC-1",
    });
    expect(spawnCount).toBe(1);
    const task = await ctx.harness.behavior.callAgentTool("aks_task_get", { taskId: "ORC-1" }, context);
    expect(String(task)).toContain("assignee=thr_worker_1");

    // A deliberate new attempt gets a new ID and may create a new thread.
    const secondText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-recover-2", title: decoyTitle },
      context,
    );
    const second = JSON.parse(String(secondText)) as Record<string, any>;
    expect(second.attemptId).toBe("attempt-recover-2");
    expect(second.threadId).toBe("thr_worker_2");
    expect(second.threadId).not.toBe(recovered.threadId);
    expect(spawnCount).toBe(2);
  });

  it("collapses parallel spawn retries with the same key into one thread and one first dispatch", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-parallel-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          const threadId = String(args.threadId);
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          await new Promise((resolve) => setTimeout(resolve, 40));
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker parallel spawn", kind: "docs", role: "orchestrator", operationId: "spawn-parallel-start" },
      context,
    );

    const input = {
      taskId: "ORC-1",
      role: "implementer",
      attemptId: "attempt-parallel-1",
    } as const;
    const [first, second] = await Promise.all([
      ctx.harness.behavior.callAgentTool("aks_spawn_worker", input, context),
      ctx.harness.behavior.callAgentTool("aks_spawn_worker", input, context),
    ]);
    const firstResult = JSON.parse(String(first)) as Record<string, any>;
    const secondResult = JSON.parse(String(second)) as Record<string, any>;
    expect(firstResult.threadId).toBe("thr_worker_1");
    expect(secondResult.threadId).toBe("thr_worker_1");
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    const assignCalls = ctx.hostCalls.filter((call) => (
      call.method === "knowledge"
      && (call.input as { request?: Record<string, unknown> })?.request?.operation === "task_assign"
    ));
    expect(assignCalls).toHaveLength(1);
  });

  it("reports an interrupted assigned worker on retry, reusing its ID without replaying work", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-interrupted-worker-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    let status = "idle";
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: { get: async ({ threadId }) => ({
        id: threadId, projectId: "proj_orch", environmentId: "env_orch",
        parentThreadId: threadId === "thr_worker_1" ? "thr_orch" : null,
        status: threadId === "thr_worker_1" ? status : "idle",
      }) },
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool("aks_task_start", {
      description: "Interrupted worker recovery", kind: "docs", role: "orchestrator", operationId: "interrupted-start",
    }, context);
    const input = { taskId: "ORC-1", role: "implementer", attemptId: "interrupted-attempt" };
    const first = JSON.parse(String(await ctx.harness.behavior.callAgentTool("aks_spawn_worker", input, context)));
    expect(first.threadId).toBe("thr_worker_1");
    status = "error";
    const retry = JSON.parse(String(await ctx.harness.behavior.callAgentTool("aks_spawn_worker", input, context)));
    expect(retry).toMatchObject({
      threadId: first.threadId, recoveredExisting: true, workerStatus: "error", resumeRequired: true,
    });
    expect(retry.nextAction).toMatch(/inspect.*same worker/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
  });

  it("restores an in-flight spawn attempt from storage after a server restart", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-restart-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const createdRows: Array<Record<string, unknown>> = [];
    let spawnCount = 0;
    let failFirstSpawn = true;
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          spawnCount += 1;
          const threadId = String(args.threadId);
          createdRows.push({
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            originPluginId: "aks",
            title: args.title,
            status: "pending",
          });
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          if (failFirstSpawn) {
            failFirstSpawn = false;
            throw new Error("timed out waiting for threads.spawn response");
          }
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
        list: async ({ projectId, parentThreadId }: any) => createdRows.filter((row) => (
          (!projectId || row.projectId === projectId)
          && (!parentThreadId || row.parentThreadId === parentThreadId)
        )),
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker restart recovery", kind: "docs", role: "orchestrator", operationId: "spawn-restart-start" },
      context,
    );

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-restart-1" },
      context,
    )).rejects.toThrow(/timed out|timeout/i);
    expect(spawnCount).toBe(1);

    const restarted = await ctx.harness.lifecycle.reload(server);
    cleanups.push(() => restarted.harness.lifecycle.dispose());
    const restartedText = await restarted.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-restart-1" },
      context,
    );
    const restartedResult = JSON.parse(String(restartedText)) as Record<string, any>;
    expect(restartedResult).toMatchObject({
      threadId: "thr_worker_1",
      attemptId: "attempt-restart-1",
    });
    expect(spawnCount).toBe(1);

    const newAttemptText = await restarted.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-restart-2" },
      context,
    );
    const newAttempt = JSON.parse(String(newAttemptText)) as Record<string, any>;
    expect(newAttempt).toMatchObject({
      threadId: "thr_worker_2",
      attemptId: "attempt-restart-2",
    });
    expect(spawnCount).toBe(2);
  });

  it("does not spawn a duplicate thread when reading the spawn attempt fails on retry", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-kv-fail-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    let spawnCount = 0;
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          spawnCount += 1;
          const threadId = String(args.threadId);
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker spawn kv failure", kind: "docs", role: "orchestrator", operationId: "spawn-kv-fail-start" },
      context,
    );

    const firstText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-fail-1" },
      context,
    );
    const first = JSON.parse(String(firstText)) as Record<string, any>;
    expect(first.threadId).toBe("thr_worker_1");
    expect(spawnCount).toBe(1);

    // Simulate a storage outage on the retry read of the existing attempt.
    const kv = ctx.bb.storage.kv as unknown as {
      get: (key: string) => Promise<unknown>;
      set: (key: string, value: unknown) => Promise<unknown>;
      list: (prefix?: string) => Promise<string[]>;
    };
    const originalGet = kv.get;
    kv.get = async (key: string) => {
      if (key.startsWith("spawn-attempt:")) throw new Error("simulated kv outage");
      return originalGet(key);
    };
    try {
      await expect(ctx.harness.behavior.callAgentTool(
        "aks_spawn_worker",
        { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-fail-1" },
        context,
      )).rejects.toThrow(/spawn attempt storage read failed.*same attemptId.*no new thread was spawned/i);
      expect(spawnCount).toBe(1);
      expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);

      // Other readers must block on the failed read, not treat it as "no record".
      await expect(ctx.harness.behavior.callAgentTool(
        "aks_worker_wait",
        { threadId: "thr_worker_1" },
        context,
      )).rejects.toThrow(/spawn attempt storage read failed/i);

      const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
      const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
      const blocks = Array.isArray(spawnArgs.input)
        ? spawnArgs.input as unknown[]
        : [{ type: "text", text: String(spawnArgs.prompt ?? "") }];
      const dispatch = await hook!({
        initiator: "user",
        input: {
          text: (blocks as Array<Record<string, any>>)
            .filter((block) => block.type === "text")
            .map((block) => String(block.text ?? ""))
            .join("\n"),
          blocks,
        },
        project: { id: spawnArgs.projectId, kind: "standard", name: "Orchestrate BB", gitRemoteUrl: null },
        thread: {
          id: "thr_worker_1",
          projectId: spawnArgs.projectId,
          parentThreadId: spawnArgs.parentThreadId,
          status: "pending",
        },
        parentThreadId: spawnArgs.parentThreadId,
        attempt: "start-turn",
      } as never) as Record<string, any>;
      expect(dispatch.action).toBe("reject");
      expect(String(dispatch.message)).toMatch(/spawn attempt storage read failed/i);
    } finally {
      kv.get = originalGet;
    }

    // After storage recovery the same attemptId returns the original thread, no new spawn,
    // and the failed read did not poison the record as failed.
    const recoveredText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-fail-1" },
      context,
    );
    const recovered = JSON.parse(String(recoveredText)) as Record<string, any>;
    expect(recovered).toMatchObject({ threadId: "thr_worker_1", attemptId: "attempt-kv-fail-1" });
    expect(spawnCount).toBe(1);
  });

  it("does not spawn a duplicate thread when the stored spawn attempt record is invalid", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-spawn-kv-invalid-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    let spawnCount = 0;
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        spawn: async (args: any) => {
          spawnCount += 1;
          return {
            id: String(args.threadId),
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "pending",
            title: args.title ?? `Worker ${args.threadId}`,
          };
        },
      },
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker spawn invalid record", kind: "docs", role: "orchestrator", operationId: "spawn-kv-invalid-start" },
      context,
    );
    const firstText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-invalid-1" },
      context,
    );
    expect(JSON.parse(String(firstText)).threadId).toBe("thr_worker_1");
    expect(spawnCount).toBe(1);

    const kv = ctx.bb.storage.kv as unknown as {
      get: (key: string) => Promise<unknown>;
      set: (key: string, value: unknown) => Promise<unknown>;
      list: (prefix?: string) => Promise<string[]>;
    };
    const storageKeys = await kv.list("spawn-attempt:");
    expect(storageKeys).toHaveLength(1);
    const storageKey = storageKeys[0]!;
    const originalRecord = await kv.get(storageKey);
    await kv.set(storageKey, { junk: true });

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-invalid-1" },
      context,
    )).rejects.toThrow(/invalid.*attempt record|attempt record.*invalid/i);
    expect(spawnCount).toBe(1);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);

    // Restoring the record recovers the original thread without a poisoned failed state.
    await kv.set(storageKey, originalRecord);
    const recoveredText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "attempt-kv-invalid-1" },
      context,
    );
    expect(JSON.parse(String(recoveredText))).toMatchObject({
      threadId: "thr_worker_1",
      attemptId: "attempt-kv-invalid-1",
    });
    expect(spawnCount).toBe(1);
  });

  it("isolates project model overrides and restores inherited defaults on clear", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-project-mode-defaults-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const first = await createWorkspace(tempRoot, "first");
    const second = await createWorkspace(tempRoot, "second");
    const ctx = await setup({
      bbProjects: [
        { id: "proj_first", name: "First", sources: [{ path: first }] },
        { id: "proj_second", name: "Second", sources: [{ path: second }] },
      ],
    });
    const global = {
      worker: { providerId: "claude", model: "sonnet" },
      orchestrator: { providerId: "codex", model: "gpt-5" },
    };
    const custom = { worker: { providerId: "codex", model: "gpt-5-mini" } };
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { defaults: global });
    expect(await ctx.harness.behavior.callRpc("aks_mode_defaults_update", {
      projectId: "proj_first", defaults: custom,
    })).toEqual({ ok: true, defaults: custom });
    expect(await ctx.harness.behavior.callRpc("aks_mode_defaults_project", {
      projectId: "proj_first",
    })).toMatchObject({ overrides: custom, defaults: { ...global, ...custom } });
    expect(await ctx.harness.behavior.callRpc("aks_mode_defaults_project", {
      projectId: "proj_second",
    })).toMatchObject({ overrides: {}, defaults: global });
    expect(await ctx.harness.behavior.callRpc("project_state", {
      projectId: "proj_first",
    })).toMatchObject({ modeDefaults: { ...global, ...custom } });
    expect(await ctx.harness.behavior.callRpc("project_state", {
      projectId: "proj_second",
    })).toMatchObject({ modeDefaults: global });
    expect(await ctx.harness.behavior.callRpc("dashboard", null)).toMatchObject({ modeDefaults: global });
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_first", defaults: {} });
    expect(await ctx.harness.behavior.callRpc("aks_mode_defaults_project", {
      projectId: "proj_first",
    })).toMatchObject({ overrides: {}, defaults: global });
  });

  it("uses project and role model priority and passes the selected pair to BB spawn", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-role-mode-defaults-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_roles", name: "Roles BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_roles",
    });
    ctx.setThreadMode("thr_roles", "orchestrator");
    const context = { projectId: "proj_roles", threadId: "thr_roles" };
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { defaults: {
      worker: { providerId: "claude", model: "fixture-global" },
      "worker:verifier": { providerId: "codex", model: "fixture-global-review" },
    } });
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_roles", defaults: {
      worker: { providerId: "claude", model: "fixture-project" },
      "worker:implementer": { providerId: "codex", model: "fixture-project-build" },
    } });
    insertProject(ctx.root, { id: "p_roles", name: "Roles", path: workspace, code: "ROL" });
    await ctx.harness.behavior.callAgentTool("aks_task_start", {
      description: "Synthetic role choices", kind: "docs", role: "orchestrator", operationId: "role-model-task",
    }, context);
    async function spawn(role: "implementer" | "verifier" | "planner", attemptId: string) {
      return JSON.parse(String(await ctx.harness.behavior.callAgentTool("aks_spawn_worker", {
        ...(role === "planner" ? {} : { taskId: "ROL-1" }), role, attemptId,
      }, context)));
    }
    expect(await spawn("implementer", "role-build")).toMatchObject({
      providerId: "codex", model: "fixture-project-build", executionProfile: "project-role",
    });
    expect(await spawn("verifier", "role-review")).toMatchObject({
      providerId: "claude", model: "fixture-project", executionProfile: "project-mode", readOnlyCode: true,
    });
    let calls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(calls[0]![0]).toMatchObject({ providerId: "codex", model: "fixture-project-build" });
    expect(calls[1]![0]).toMatchObject({ providerId: "claude", model: "fixture-project" });
    const project = await ctx.harness.behavior.callRpc("project_state", { projectId: "proj_roles" }) as Record<string, any>;
    expect(project.modeDefaults["worker:verifier"]).toEqual({ providerId: "claude", model: "fixture-project" });
    ctx.setThreadMode("thr_roles", "orchestrator", { aksWorkerExecution: { providerId: "current-provider" } });
    expect(await spawn("planner", "role-explicit-provider")).toMatchObject({
      providerId: "current-provider", model: null, executionProfile: "thread",
    });
    calls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(calls[2]![0]).toMatchObject({ providerId: "current-provider" });
    expect((calls[2]![0] as Record<string, unknown>).model).toBeUndefined();
  });

  it("applies configured default provider/model per mode to spawned worker threads and project state", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-mode-defaults-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const modeExecutionDefaults = {
      worker: {
        providerId: "claude",
        model: "sonnet",
        reasoningLevel: "high",
        serviceTier: "fast",
      },
      orchestrator: {
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
      },
    };
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const savedDefaults = await ctx.harness.behavior.callRpc("aks_mode_defaults_update", {
      defaults: modeExecutionDefaults,
    }) as Record<string, any>;
    expect(savedDefaults).toEqual({ ok: true, defaults: modeExecutionDefaults });
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };
    const projectState = await ctx.harness.behavior.callRpc("project_state", { projectId: "proj_orch" }) as Record<string, any>;
    expect(projectState.modeDefaults).toEqual(modeExecutionDefaults);
    const dashboardState = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(dashboardState.modeDefaults).toEqual(modeExecutionDefaults);
    expect(dashboardState.settings.modeExecutionDefaults).toBeUndefined();

    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Worker mode defaults", kind: "docs", role: "orchestrator", operationId: "mode-default-start" },
      context,
    );
    const spawnedText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer", attemptId: "mode-default-attempt" },
      context,
    );
    const spawned = JSON.parse(String(spawnedText)) as Record<string, any>;
    expect(spawned).toMatchObject({
      role: "implementer",
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      serviceTier: "fast",
      executionSource: "mode-default",
    });
    const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
    expect(spawnArgs).toMatchObject({
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
  });

  it("spawns workers through BB threads.spawn, assigns task roles, waits and messages them", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-orchestrate-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_orch", name: "Orchestrate BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_orch",
      threads: {
        list: async ({ parentThreadId }: { parentThreadId?: string }) =>
          parentThreadId === "thr_orch"
            ? [{ id: "thr_worker_1", title: "Implement task", status: "idle", parentThreadId: "thr_orch" }]
            : [],
        childSummary: async ({ threadId }: { threadId: string }) =>
          threadId === "thr_orch"
            ? { nonDeletedChildCount: 1, unarchivedDescendantCount: 53 }
            : { nonDeletedChildCount: 0, unarchivedDescendantCount: 0 },
        defaultExecutionOptions: async () => ({
          providerId: "current-provider",
          model: "current-model",
          reasoningLevel: "medium",
          serviceTier: "default",
          permissionMode: "auto",
          source: "project-default",
        }),
      },
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    ctx.setThreadMetadata("thr_worker_1", {
      aksMode: "worker",
      aksRole: "implementer",
      aksTaskId: "ORC-1",
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_orch", name: "Orchestrate", path: workspace, code: "ORC" });
    const context = { projectId: "proj_orch", threadId: "thr_orch" };

    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Orchestrate worker threads", kind: "docs", role: "orchestrator", operationId: "orch-start" },
      context,
    );
    expect(String(started)).toContain("ORC-1");
    expect(String(started)).toContain("role=orchestrator");

    // Host execution defaults are chosen on the host (RPC from the UI);
    // model arguments supplied by the orchestrator agent are ignored.
    await ctx.harness.behavior.callRpc("aks_worker_execution", {
      threadId: "thr_orch",
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
    });
    const spawnedText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      {
        taskId: "ORC-1",
        role: "implementer",
        providerId: "ignored-provider",
        model: "ignored-model",
        reasoningLevel: "ignored",
        title: "Implement ORC-1",
        prompt: "Keep RED/GREEN evidence.",
      },
      context,
    );
    const spawned = JSON.parse(String(spawnedText)) as Record<string, any>;
    expect(spawned).toMatchObject({
      threadId: "thr_worker_1",
      role: "implementer",
      taskId: "ORC-1",
      parentThreadId: "thr_orch",
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      permissionMode: "full",
      readOnlyCode: false,
      readOnlyMemory: false,
      executionSource: "host",
    });
    const spawnCalls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as Record<string, any>;
    expect(spawnArgs).toMatchObject({
      projectId: "proj_orch",
      environment: { type: "reuse", environmentId: "env_orch" },
      parentThreadId: "thr_orch",
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      permissionMode: "full",
      title: "Implement ORC-1",
      parentNotifications: "auto",
      pluginMetadata: { aksMode: "worker", aksRole: "implementer", aksTaskId: "ORC-1" },
      origin: "plugin",
      originPluginId: "aks",
    });
    expect(spawnArgs.prompt).toContain("ORC-1");
    expect(spawnArgs.prompt).toContain("Orchestrate worker threads");
    expect(spawnArgs.prompt).toContain("You are an AKS worker");
    expect(spawnArgs.prompt).toContain("aks_task_record_test");
    expect(spawnArgs.prompt).toContain("Project skills");
    expect(spawnArgs.prompt).toMatch(/subagents/);

    const taskAfterAssign = await ctx.harness.behavior.callAgentTool("aks_task_get", { taskId: "ORC-1" }, context);
    expect(String(taskAfterAssign)).toContain("role=implementer");
    expect(String(taskAfterAssign)).toContain("assignee=thr_worker_1");

    // Verifier spawn: inherits host execution defaults, is forced into the
    // provider's read-only plan mode and keeps the implementer as assignee.
    const verifierText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "verifier" },
      context,
    );
    const verifierSpawn = JSON.parse(String(verifierText)) as Record<string, any>;
    expect(verifierSpawn).toMatchObject({
      threadId: "thr_worker_2",
      role: "verifier",
      providerId: "claude",
      model: "sonnet",
      readOnlyCode: true,
      readOnlyMemory: true,
      executionSource: "host",
    });
    const verifierSpawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[1]![0] as Record<string, any>;
    expect(verifierSpawnArgs).toMatchObject({
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      permissionMode: "full",
    });
    expect(verifierSpawnArgs.prompt).toBeUndefined();
    expect(Array.isArray(verifierSpawnArgs.input)).toBe(true);
    const planInput = verifierSpawnArgs.input[0] as Record<string, any>;
    expect(planInput.text.startsWith("/plan ")).toBe(true);
    expect(planInput.mentions[0].resource).toMatchObject({ kind: "command", name: "plan", origin: "builtin" });
    const taskAfterVerifyAssign = await ctx.harness.behavior.callAgentTool("aks_task_get", { taskId: "ORC-1" }, context);
    expect(String(taskAfterVerifyAssign)).toContain("role=verifier");
    expect(String(taskAfterVerifyAssign)).toContain("assignee=thr_worker_1");

    // Saved execution defaults apply to later worker spawns.
    const saved = await ctx.harness.behavior.callRpc("aks_worker_execution", {
      threadId: "thr_orch",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
    }) as Record<string, any>;
    expect(saved.executionDefaults).toMatchObject({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
    expect(saved.currentExecution).toMatchObject({
      providerId: "current-provider",
      model: "current-model",
      reasoningLevel: "medium",
    });
    const writerText = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "test-writer" },
      context,
    );
    const writerSpawn = JSON.parse(String(writerText)) as Record<string, any>;
    expect(writerSpawn).toMatchObject({
      threadId: "thr_worker_3",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      executionSource: "host",
    });
    const writerArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[2]![0] as Record<string, any>;
    expect(writerArgs).toMatchObject({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
    });

    const waitedText = await ctx.harness.behavior.callAgentTool(
      "aks_worker_wait",
      { threadId: "thr_worker_1", timeoutMs: 5000 },
      context,
    );
    expect(JSON.parse(String(waitedText))).toMatchObject({
      threadId: "thr_worker_1",
      status: "idle",
      matched: true,
    });
    expect(ctx.harness.inspection.sdk.callsTo("threads.wait")[0]?.[0]).toMatchObject({
      threadId: "thr_worker_1",
      timeoutMs: 5000,
    });

    const output = await ctx.harness.behavior.callAgentTool(
      "aks_worker_output",
      { threadId: "thr_worker_1" },
      context,
    );
    expect(String(output)).toBe("Output from thr_worker_1");

    const sent = await ctx.harness.behavior.callAgentTool(
      "aks_worker_send",
      { threadId: "thr_worker_1", message: "Please add RED evidence." },
      context,
    );
    expect(String(sent)).toContain("Message sent to worker thr_worker_1");
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")[0]?.[0]).toMatchObject({
      threadId: "thr_worker_1",
      input: [{ type: "text", text: "Please add RED evidence.", mentions: [] }],
      mode: "auto",
      senderThreadId: "thr_orch",
    });

    const listed = await ctx.harness.behavior.callAgentTool("aks_worker_list", {}, context);
    expect(String(listed)).toContain("thr_worker_1");
    expect(String(listed)).toContain("role=implementer");
    expect(String(listed)).toContain("task=ORC-1");
    // childSummary reveals descendants beyond the 50-row list limit.
    expect(String(listed)).toContain("and 52 more unlisted child threads");
    expect(ctx.harness.inspection.sdk.callsTo("threads.childSummary")[0]?.[0]).toMatchObject({
      threadId: "thr_orch",
    });

    const state = await ctx.harness.behavior.callRpc("aks_thread_state", { threadId: "thr_orch" }) as Record<string, any>;
    expect(state).toMatchObject({ threadId: "thr_orch", mode: "orchestrator" });
    expect(state.workerThreads).toEqual(expect.arrayContaining([
      expect.objectContaining({ threadId: "thr_worker_1", role: "implementer", taskId: "ORC-1" }),
    ]));
    expect(state.executionDefaults).toMatchObject({ providerId: "codex", model: "gpt-5" });
    expect(state.currentExecution).toMatchObject({ providerId: "current-provider", model: "current-model" });

    // Orchestration tools refuse non-orchestrator threads.
    ctx.setThreadMode("thr_worker_1", "worker", { aksRole: "verifier", aksTaskId: "ORC-1" });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ORC-1", role: "implementer" },
      { projectId: "proj_orch", threadId: "thr_worker_1" },
    )).rejects.toThrow(/not available|orchestrator/i);
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_worker_wait",
      { threadId: "thr_worker_1" },
      { projectId: "proj_orch", threadId: "thr_worker_1" },
    )).rejects.toThrow(/not available|orchestrator/i);
    // Verifier cannot call task_done even if it tries directly.
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "ORC-1" },
      { projectId: "proj_orch", threadId: "thr_worker_1" },
    )).rejects.toThrow(/not available/i);
  });

  it("reports a clear timeout error from aks_worker_wait", async () => {
    const ctx = await setup({
      threads: {
        wait: async () => {
          throw new Error("Timed out waiting for thread thr_slow to reach status idle.");
        },
      },
    });
    ctx.setThreadMode("thr_timeout", "orchestrator");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_worker_wait",
      { threadId: "thr_slow", timeoutMs: 100 },
      { projectId: "proj_default", threadId: "thr_timeout" },
    )).rejects.toThrow(/did not finish within 100 ms.*aks_worker_output/);
  });

  it("refuses aks_worker_send until the spawn attempt is assigned and sends once assigned", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-send-guard-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    let ctxRef: Awaited<ReturnType<typeof setup>> | null = null;
    const ctx = await setup({
      bbProjects: [{ id: "proj_send", name: "Send guard BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_send",
      threads: {
        spawn: async (args: any) => {
          const threadId = String(args.threadId);
          ctxRef!.threadMetadata.set(threadId, { ...(args.pluginMetadata ?? {}) });
          return {
            id: threadId,
            projectId: args.projectId,
            parentThreadId: args.parentThreadId,
            status: "idle",
            title: args.title ?? `Worker ${threadId}`,
          };
        },
      },
    });
    ctxRef = ctx;
    ctx.setThreadMode("thr_send_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_send", name: "Send guard", path: workspace, code: "SND" });
    const context = { projectId: "proj_send", threadId: "thr_send_orch" };
    const spawned = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { role: "planner", attemptId: "send-guard-attempt" },
      context,
    ))) as Record<string, any>;
    const threadId = String(spawned.threadId);

    const kv = ctx.bb.storage.kv as unknown as {
      get: (key: string) => Promise<unknown>;
      set: (key: string, value: unknown) => Promise<unknown>;
      list: (prefix?: string) => Promise<string[]>;
    };
    const storageKeys = await kv.list("spawn-attempt:");
    expect(storageKeys).toHaveLength(1);
    const storageKey = storageKeys[0]!;
    const originalRecord = await kv.get(storageKey) as Record<string, unknown>;
    expect(originalRecord).toMatchObject({ status: "assigned", threadId });

    await kv.set(storageKey, { ...originalRecord, status: "spawning" });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_worker_send",
      { threadId, message: "pending attempt" },
      context,
    )).rejects.toThrow(/has not confirmed its assignment/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);

    await kv.set(storageKey, { ...originalRecord, status: "failed", error: "assignment failed" });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_worker_send",
      { threadId, message: "failed attempt" },
      context,
    )).rejects.toThrow(/did not start/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);

    await kv.set(storageKey, originalRecord);
    const sent = await ctx.harness.behavior.callAgentTool(
      "aks_worker_send",
      { threadId, message: "assigned attempt" },
      context,
    );
    expect(String(sent)).toContain(`Message sent to worker ${threadId}`);
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);
    expect(ctx.harness.inspection.sdk.callsTo("threads.send")[0]?.[0]).toMatchObject({
      threadId,
      input: [{ type: "text", text: "assigned attempt", mentions: [] }],
      mode: "auto",
      senderThreadId: "thr_send_orch",
    });
  });
});

describe("AKS task scope metadata regression", () => {
  it("isolates task-scope memory for two worker threads in one project", async () => {
    const ctx = await setup({
      threadMetadata: {
        thr_a: { aksMode: "worker", aksRole: "implementer", aksTaskId: "MEM-1" },
        thr_b: { aksMode: "worker", aksRole: "implementer", aksTaskId: "MEM-2" },
      },
    });
    const a = { projectId: "proj_same", threadId: "thr_a" };
    const b = { projectId: "proj_same", threadId: "thr_b" };
    await ctx.harness.behavior.callAgentTool("aks_remember", {
      text: "aurorawidget alpha", key: "shared.fixture", scope: "task",
    }, a);
    await ctx.harness.behavior.callAgentTool("aks_remember", {
      text: "aurorawidget beta", key: "shared.fixture", scope: "task",
    }, b);
    const recalled = await ctx.harness.behavior.callAgentTool("aks_recall", {
      query: "aurorawidget", scope: "task",
    }, b);
    expect(String(recalled)).toContain("aurorawidget beta");
    expect(String(recalled)).not.toContain("aurorawidget alpha");
  });

  it("spawns a read-only verifier on a plan-command provider with /plan in its first message", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro", name: "Readonly BB", sources: [{ path: workspace }] }],
      providers: [{
        id: "plain-provider",
        available: true,
        capabilities: { permissionModes: ["full"] },
        composerActions: [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro",
          environmentId: null,
          providerId: "plain-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_ro", name: "Readonly", path: workspace, code: "ROV" });
    const context = { projectId: "proj_ro", threadId: "thr_ro" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only verifier", kind: "docs", operationId: "ro-start" },
      context,
    );
    expect(String(started)).toContain("ROV-1");
    const spawned = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROV-1", role: "verifier", permissionMode: "full" },
      context,
    );
    expect(String(spawned)).toContain("thr_worker_1");
    const spawnCalls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as Record<string, any>;
    expect(spawnArgs.sessionOptions).toBeUndefined();
    expect(spawnArgs.prompt).toBeUndefined();
    expect(spawnArgs.pluginMetadata).toMatchObject({
      aksMode: "worker",
      aksRole: "verifier",
      aksTaskId: "ROV-1",
      aksReadOnlyMode: "plan-command",
    });
    expect(spawnArgs.input).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringMatching(/^\/plan /u),
        mentions: [
          expect.objectContaining({
            start: 0,
            end: 5,
            resource: expect.objectContaining({ kind: "command", name: "plan" }),
          }),
        ],
      }),
    ]);
  });

  it("rejects a read-only verifier spawn on a provider without Plan support", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-unsupported-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-unsupported");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_bad", name: "Readonly Unsupported", sources: [{ path: workspace }] }],
      providers: [{
        id: "plain-provider",
        available: true,
        capabilities: { permissionModes: ["full"] },
        composerActions: [],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_bad",
          environmentId: null,
          providerId: "plain-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro_bad", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_ro_bad", name: "Readonly Unsupported", path: workspace, code: "ROB" });
    const context = { projectId: "proj_ro_bad", threadId: "thr_ro_bad" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only verifier without Plan", kind: "docs", operationId: "ro-bad-start" },
      context,
    );
    expect(String(started)).toContain("ROB-1");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROB-1", role: "verifier" },
      context,
    )).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("spawns a read-only verifier on OpenCode with the Plan session option and allows dispatch without /plan", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-opencode-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-open");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_oc", name: "Readonly OpenCode", sources: [{ path: workspace }] }],
      providers: [{
        id: "acp-opencode",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "full"] },
        composerActions: [],
      }],
      threadMetadata: {
        thr_ro_oc_dispatch: {
          aksMode: "worker",
          aksRole: "verifier",
          aksReadOnlyMode: "opencode-session",
        },
      },
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_oc",
          environmentId: null,
          providerId: "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
        experimental_headState: async () => ({
          sessionOptions: [{ id: "mode", type: "select", label: "Mode", value: "plan", pendingValue: null, values: [] }],
        }),
      },
    });
    ctx.setThreadMode("thr_ro_oc_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_ro_oc", name: "Readonly OpenCode", path: workspace, code: "ROC" });
    const context = { projectId: "proj_ro_oc", threadId: "thr_ro_oc_orch" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only OpenCode verifier", kind: "docs", operationId: "ro-oc-start" },
      context,
    );
    expect(String(started)).toContain("ROC-1");
    const spawned = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROC-1", role: "verifier" },
      context,
    );
    expect(String(spawned)).toContain("thr_worker_1");
    const spawnCalls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as Record<string, any>;
    expect(spawnArgs.sessionOptions).toEqual({ mode: "plan" });
    expect(spawnArgs.input).toBeUndefined();
    expect(spawnArgs.prompt).toContain("role verifier");
    expect(spawnArgs.pluginMetadata).toMatchObject({
      aksMode: "worker",
      aksRole: "verifier",
      aksTaskId: "ROC-1",
      aksReadOnlyMode: "opencode-session",
    });

    const hook = ctx.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).toBeTruthy();
    const allowed = await hook!({
      initiator: "user",
      input: { text: "проверь задачу", blocks: [] },
      project: { id: "proj_ro_oc", kind: "standard", name: "Readonly OpenCode", gitRemoteUrl: null },
      thread: { id: "thr_ro_oc_dispatch", projectId: "proj_ro_oc", providerId: "acp-opencode" },
    } as never) as Record<string, any>;
    expect(allowed).toEqual({ action: "proceed" });
    expect(ctx.threadMetadata.get("thr_ro_oc_dispatch")).toMatchObject({
      aksRole: "verifier",
      aksReadOnlyMode: "opencode-session",
    });
  });

  it("falls back from a non-plan role default to the orchestrator's plan-capable provider for a read-only worker", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-fallback-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-fallback");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_fb", name: "Readonly Fallback", sources: [{ path: workspace }] }],
      providers: [
        {
          id: "acp-omp",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
        {
          id: "acp-opencode",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_fb",
          environmentId: null,
          providerId: "acp-opencode",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro_fb", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    // Role-specific default points at acp-omp (no plan); orchestrator thread runs acp-opencode (plan via session option).
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_ro_fb", defaults: {
      "worker:verifier": { providerId: "acp-omp" },
    } });
    insertProject(ctx.root, { id: "p_ro_fb", name: "Readonly Fallback", path: workspace, code: "ROF" });
    const context = { projectId: "proj_ro_fb", threadId: "thr_ro_fb" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only fallback", kind: "docs", role: "orchestrator", operationId: "ro-fb-start" },
      context,
    );
    expect(String(started)).toContain("ROF-1");
    const spawned = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROF-1", role: "verifier", attemptId: "ro-fb-attempt-1" },
      context,
    );
    expect(String(spawned)).toContain("thr_worker_1");
    expect(JSON.parse(String(spawned))).toMatchObject({
      providerId: "acp-opencode",
      role: "verifier",
      taskId: "ROF-1",
      readOnlyCode: true,
    });
    const spawnCalls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as Record<string, any>;
    expect(spawnArgs.providerId).toBe("acp-opencode");
    expect(spawnArgs.sessionOptions).toEqual({ mode: "plan" });
    expect(spawnArgs.pluginMetadata).toMatchObject({
      aksMode: "worker",
      aksRole: "verifier",
      aksTaskId: "ROF-1",
      aksReadOnlyMode: "opencode-session",
    });
  });

  it("rejects a read-only worker spawn when no plan-capable provider exists anywhere", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-none-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-none");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_none", name: "Readonly None", sources: [{ path: workspace }] }],
      providers: [
        {
          id: "acp-omp",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
        {
          id: "plain-provider",
          available: true,
          capabilities: { permissionModes: ["full"] },
          composerActions: [],
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_none",
          environmentId: null,
          providerId: "acp-omp",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro_none", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_ro_none", defaults: {
      "worker:verifier": { providerId: "acp-omp" },
    } });
    insertProject(ctx.root, { id: "p_ro_none", name: "Readonly None", path: workspace, code: "RON" });
    const context = { projectId: "proj_ro_none", threadId: "thr_ro_none" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only no provider", kind: "docs", role: "orchestrator", operationId: "ro-none-start" },
      context,
    );
    expect(String(started)).toContain("RON-1");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "RON-1", role: "verifier" },
      context,
    )).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("rejects a read-only worker spawn on codex without spawning", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-codex-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-codex");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_codex", name: "Readonly Codex", sources: [{ path: workspace }] }],
      providers: [{
        id: "codex",
        available: true,
        capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
        composerActions: [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }],
      }],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_codex",
          environmentId: null,
          providerId: "codex",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro_codex", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_ro_codex", defaults: {
      "worker:verifier": { providerId: "codex" },
    } });
    insertProject(ctx.root, { id: "p_ro_codex", name: "Readonly Codex", path: workspace, code: "ROC" });
    const context = { projectId: "proj_ro_codex", threadId: "thr_ro_codex" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Read-only codex", kind: "docs", role: "orchestrator", operationId: "ro-codex-start" },
      context,
    );
    expect(String(started)).toContain("ROC-1");
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROC-1", role: "verifier" },
      context,
    )).rejects.toThrow(/no read-only plan mode|plan-capable/i);
    expect(ctx.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("does not enforce plan mode for implementer/test-writer on a non-plan provider", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-readonly-implementer-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "readonly-implementer");
    const ctx = await setup({
      bbProjects: [{ id: "proj_ro_impl", name: "Readonly Implementer", sources: [{ path: workspace }] }],
      providers: [
        {
          id: "acp-omp",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "full"] },
          composerActions: [],
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_ro_impl",
          environmentId: null,
          providerId: "acp-omp",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_ro_impl", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", { projectId: "proj_ro_impl", defaults: {
      "worker:implementer": { providerId: "acp-omp" },
    } });
    insertProject(ctx.root, { id: "p_ro_impl", name: "Readonly Implementer", path: workspace, code: "ROI" });
    const context = { projectId: "proj_ro_impl", threadId: "thr_ro_impl" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Implementer not read-only", kind: "docs", role: "orchestrator", operationId: "ro-impl-start" },
      context,
    );
    expect(String(started)).toContain("ROI-1");
    const spawned = await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "ROI-1", role: "implementer", attemptId: "ro-impl-attempt-1" },
      context,
    );
    expect(String(spawned)).toContain("thr_worker_1");
    expect(JSON.parse(String(spawned))).toMatchObject({
      providerId: "acp-omp",
      role: "implementer",
      taskId: "ROI-1",
      readOnlyCode: false,
    });
    const spawnCalls = ctx.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as Record<string, any>;
    expect(spawnArgs.providerId).toBe("acp-omp");
    expect(spawnArgs.sessionOptions).toBeUndefined();
    expect(spawnArgs.input).toBeUndefined();
  });

  it("spawns workers with Full access and falls back by provider permission mode capability", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-full-access-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "full-access");
    const ctx = await setup({
      bbProjects: [{ id: "proj_pmd", name: "Permission Modes BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_pmd",
      providers: [
        {
          id: "full-provider",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
          composerActions: [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }],
        },
        {
          id: "auto-provider",
          available: true,
          capabilities: { permissionModes: ["accept-edits", "auto"] },
          composerActions: [],
        },
        {
          id: "edits-provider",
          available: true,
          capabilities: { permissionModes: ["accept-edits"] },
          composerActions: [],
        },
        {
          id: "unreported-provider",
          available: true,
          capabilities: {},
          composerActions: [],
        },
      ],
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_pmd",
          environmentId: "env_pmd",
          providerId: "full-provider",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        }),
      },
    });
    ctx.setThreadMode("thr_pmd", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_pmd", name: "Permission Modes", path: workspace, code: "PMD" });
    const context = { projectId: "proj_pmd", threadId: "thr_pmd" };
    const started = await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Permission mode fallback", kind: "docs", role: "orchestrator", operationId: "pmd-start" },
      context,
    );
    expect(String(started)).toContain("PMD-1");

    const cases = [
      { providerId: "full-provider", expected: "full" },
      { providerId: "auto-provider", expected: "auto" },
      { providerId: "edits-provider", expected: "accept-edits" },
      { providerId: "unreported-provider", expected: "full" },
    ] as const;
    for (const entry of cases) {
      await ctx.harness.behavior.callRpc("aks_worker_execution", {
        threadId: "thr_pmd",
        providerId: entry.providerId,
        model: null,
        reasoningLevel: null,
        serviceTier: null,
      });
      const spawned = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
        "aks_spawn_worker",
        { taskId: "PMD-1", role: "implementer", attemptId: `pmd-${entry.providerId}` },
        context,
      ))) as Record<string, any>;
      expect(spawned.permissionMode).toBe(entry.expected);
      const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn").at(-1)?.[0] as Record<string, any>;
      expect(spawnArgs.permissionMode).toBe(entry.expected);
    }
  });

  it("lists and resolves pending worker interactions through AKS tools", async () => {
    const approval = {
      id: "int_approval",
      status: "pending",
      createdAt: 10,
      payload: {
        kind: "approval",
        reason: "Run the test suite",
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
        subject: {
          kind: "command",
          itemId: "item_1",
          command: "npm test",
          cwd: "/workspace",
          actions: [],
          sessionGrant: { fileSystem: null, network: { enabled: true } },
        },
      },
    };
    const permission = {
      id: "int_permission",
      status: "pending",
      createdAt: 11,
      payload: {
        kind: "approval",
        reason: "Need workspace write access",
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
        subject: {
          kind: "permission_grant",
          itemId: "item_2",
          toolName: "bash",
          permissions: { fileSystem: { read: ["/workspace"], write: ["/workspace"] }, network: { enabled: true } },
        },
      },
    };
    const question = {
      id: "int_question",
      status: "pending",
      createdAt: 12,
      payload: {
        kind: "user_question",
        questions: [{
          id: "q1",
          prompt: "Which suite should run?",
          shortLabel: "Suite",
          allowFreeText: true,
          multiSelect: false,
          required: true,
          options: [
            { label: "Unit", value: "unit" },
            { label: "Full", value: "full" },
          ],
        }],
      },
    };
    const plugin = {
      id: "int_plugin",
      status: "pending",
      createdAt: 13,
      payload: { kind: "plugin", title: "Confirm deployment", data: { env: "staging" } },
      origin: { kind: "plugin", pluginId: "deploy", rendererId: "confirm" },
    };
    const interactions = [approval, permission, question, plugin];
    const list = vi.fn(async () => interactions);
    const get = vi.fn(async ({ interactionId }: { interactionId: string }) => {
      const found = interactions.find((entry) => entry.id === interactionId);
      if (!found) throw new Error(`Interaction ${interactionId} not found`);
      return found;
    });
    const resolve = vi.fn(async (args: any) => ({ id: args.interactionId, status: "resolved", resolution: args.resolution }));
    const respond = vi.fn(async (args: any) => ({ id: args.interactionId, status: "resolved" }));
    const cancel = vi.fn(async (args: any) => ({ id: args.interactionId, status: "interrupted" }));
    const ctx = await setup({
      threadMetadata: { thr_int_orch: { aksMode: "orchestrator" } },
      threads: { interactions: { list, get, resolve, respond, cancel } },
    });
    const context = { projectId: "proj_default", threadId: "thr_int_orch" };

    const listed = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "list" },
      context,
    ))) as Record<string, any>;
    expect(listed.count).toBe(4);
    expect(listed.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "int_approval", kind: "approval", status: "pending" }),
      expect.objectContaining({ id: "int_question", kind: "user_question", status: "pending" }),
    ]));
    expect(listed.interactions.find((entry: any) => entry.id === "int_approval")?.subject?.command).toBe("npm test");
    expect(listed.interactions.find((entry: any) => entry.id === "int_question")?.questions?.[0]?.prompt)
      .toBe("Which suite should run?");

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "approve", interactionId: "int_approval" },
      context,
    );
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({
      threadId: "thr_worker_int",
      interactionId: "int_approval",
      resolution: { decision: "allow_once", grantedPermissions: null },
    }));

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "grant", interactionId: "int_permission", scope: "session" },
      context,
    );
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({
      threadId: "thr_worker_int",
      interactionId: "int_permission",
      resolution: { decision: "allow_for_session", grantedPermissions: permission.payload.subject.permissions },
    }));

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "deny", interactionId: "int_approval" },
      context,
    );
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({
      resolution: { decision: "deny" },
    }));

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      {
        threadId: "thr_worker_int",
        action: "answer",
        interactionId: "int_question",
        answers: { q1: { selected: ["unit"], freeText: "Keep it fast" } },
      },
      context,
    );
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({
      interactionId: "int_question",
      resolution: { kind: "user_answer", answers: { q1: { selected: ["unit"], freeText: "Keep it fast" } } },
    }));

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "respond", interactionId: "int_plugin", value: { approve: true } },
      context,
    );
    expect(respond).toHaveBeenLastCalledWith(expect.objectContaining({
      threadId: "thr_worker_int",
      interactionId: "int_plugin",
      value: { approve: true },
    }));

    await ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "cancel", interactionId: "int_plugin" },
      context,
    );
    expect(cancel).toHaveBeenLastCalledWith(expect.objectContaining({
      threadId: "thr_worker_int",
      interactionId: "int_plugin",
    }));

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_worker_interactions",
      { threadId: "thr_worker_int", action: "list" },
      { projectId: "proj_default", threadId: "thr_int_worker" },
    )).rejects.toThrow(/not available|mode is off/i);
  });

  it("returns pending worker interactions from aks_worker_wait instead of waiting for a timeout", async () => {
    const pending = [{
      id: "int_wait",
      status: "pending",
      createdAt: 20,
      payload: {
        kind: "approval",
        reason: "Allow shell command",
        availableDecisions: ["allow_once", "deny"],
        subject: {
          kind: "command",
          itemId: "item_wait",
          command: "npm test",
          cwd: "/workspace",
          actions: [],
          sessionGrant: null,
        },
      },
    }];
    const wait = vi.fn(async () => await new Promise(() => {}));
    const ctx = await setup({
      threadMetadata: { thr_wait_orch: { aksMode: "orchestrator" } },
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_default",
          environmentId: null,
          providerId: "provider_default",
          title: `Thread ${threadId}`,
          status: "active",
          hasPendingInteraction: threadId === "thr_wait_busy",
          parentThreadId: null,
        }),
        wait,
        interactions: { list: vi.fn(async () => pending) },
      },
    });
    const started = Date.now();
    const result = JSON.parse(String(await ctx.harness.behavior.callAgentTool(
      "aks_worker_wait",
      { threadId: "thr_wait_busy", timeoutMs: 30_000 },
      { projectId: "proj_default", threadId: "thr_wait_orch" },
    ))) as Record<string, any>;
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result).toMatchObject({
      threadId: "thr_wait_busy",
      status: "waiting_for_interaction",
      hasPendingInteraction: true,
    });
    expect(result.interactions).toEqual([
      expect.objectContaining({ id: "int_wait", kind: "approval", status: "pending" }),
    ]);
    expect(result.nextAction).toMatch(/aks_worker_interactions/);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe("AKS tracker integrations", () => {
  it("exposes tracker RPCs and agent tools with write-only token, queued sync drained by background worker and confirmed resolve", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-trackers-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "trackers");
    const ctx = await setup({
      bbProjects: [{ id: "proj_trk", name: "Trackers BB", sources: [{ path: workspace }] }],
      threadMetadata: {
        thr_trk_orch: { aksMode: "orchestrator" },
        thr_trk_ver: { aksMode: "worker", aksRole: "verifier" },
        thr_trk_impl: { aksMode: "worker", aksRole: "implementer", aksTaskId: "TRK-1" },
      },
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_trk", name: "Trackers", path: workspace, code: "TRK" });
    await ctx.harness.behavior.callAgentTool(
      "aks_recall",
      { query: "bind tracker project" },
      { projectId: "proj_trk", threadId: "thr_trk_orch" },
    );
    expect(bindingFor(ctx.root, "proj_trk")?.project_id).toBe("p_trk");

    const token = "pat-plugin-write-only-token-778899";
    const added = await ctx.harness.behavior.callRpc("tracker_account_add", {
      id: "local-jira",
      name: "Local Jira",
      provider: "jira",
      baseUrl: "https://jira.example.test",
      authKind: "pat",
      token,
      confirm: true,
    }) as Record<string, any>;
    expect(added.ok).toBe(true);
    expect(added.result?.account ?? added.account).toMatchObject({
      id: "local-jira",
      secret_ref: "AKS_TRACKER_LOCAL_JIRA",
    });
    expect(JSON.stringify(added)).not.toContain(token);
    const secretFile = join(ctx.root, "aks-home", "config", "secrets.env");
    expect((await lstat(secretFile)).mode & 0o777).toBe(0o600);
    expect(await readFile(secretFile, "utf8")).toContain(token);
    const dbCheck = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const accountRows = dbCheck.prepare("SELECT * FROM tracker_accounts").all();
    expect(JSON.stringify(accountRows)).not.toContain(token);
    expect(accountRows[0]).toMatchObject({ id: "local-jira", secret_ref: "AKS_TRACKER_LOCAL_JIRA" });
    dbCheck.close();

    const bound = await ctx.harness.behavior.callRpc("tracker_bind", {
      trackerId: "local-jira",
      project: "TRK",
      externalProjectKey: "EXT",
      direction: "both",
      importPolicy: "backlog",
      confirm: true,
    }) as Record<string, any>;
    expect(bound.ok).toBe(true);

    const db = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const binding = db.prepare("SELECT id FROM tracker_projects WHERE tracker_id = 'local-jira'").get() as { id: number };
    const timestamp = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TRK-1', 'p_trk', 1, 'Tracked plugin task', 'in_progress', '[]', 0, '{}', ?, ?, 1)`)
      .run(timestamp, timestamp);
    const snapshot = JSON.stringify({
      version: 2,
      remote_version: "v1",
      base: {
        local: { description: "Base text", status: "in_progress" },
        remote: { description: "Base text", status: "In Progress" },
      },
    });
    const linkInfo = db.prepare(`INSERT INTO task_tracker_links(
        task_id, tracker_project_id, external_id, external_key, external_url, remote_version,
        sync_snapshot, sync_state, last_synced_at, created_at, updated_at
      ) VALUES('TRK-1', ?, '20001', 'EXT-123', 'https://jira.example.test/browse/EXT-123', 'v1', ?, 'linked', ?, ?, ?)`)
      .run(binding.id, snapshot, timestamp, timestamp, timestamp);
    const linkId = Number(linkInfo.lastInsertRowid);
    db.prepare(`INSERT INTO tracker_outbox(
        tracker_project_id, task_id, link_id, operation, dedupe_key, payload, status, attempts,
        available_at, created_at, updated_at
      ) VALUES(?, 'TRK-1', ?, 'update_fields', 'pending:TRK-1', '{"summary":"Tracked plugin task"}', 'pending', 0, ?, ?, ?)`)
      .run(binding.id, linkId, timestamp, timestamp, timestamp);
    db.prepare(`INSERT INTO tracker_outbox(
        tracker_project_id, task_id, link_id, operation, dedupe_key, payload, status, attempts,
        available_at, last_error, created_at, updated_at
      ) VALUES(?, 'TRK-1', ?, 'comment', 'failed:TRK-1', '{"body":"note"}', 'failed', 1, ?, 'HTTP 500 from Jira', ?, ?)`)
      .run(binding.id, linkId, timestamp, timestamp, timestamp);
    const descConflict = db.prepare(`INSERT INTO tracker_conflicts(
        link_id, field, type, base_value, local_value, remote_value, status, created_at
      ) VALUES(?, 'description', 'diverged', 'Base text', 'Local edit', 'Remote edit', 'open', ?)`)
      .run(linkId, timestamp);
    const statusConflict = db.prepare(`INSERT INTO tracker_conflicts(
        link_id, field, type, base_value, local_value, remote_value, status, created_at
      ) VALUES(?, 'status', 'diverged', 'in_progress', 'in_progress', 'Done', 'open', ?)`)
      .run(linkId, timestamp);
    db.close();

    const status = await ctx.harness.behavior.callRpc("tracker_status", { project: "TRK" }) as Record<string, any>;
    expect(status.accounts).toHaveLength(1);
    expect(status.bindings[0]).toMatchObject({
      project: "TRK",
      external_project_key: "EXT",
      direction: "both",
      import: "backlog",
    });
    expect(status.bindings[0].counts).toMatchObject({ pending: 1, failed: 1, conflicts: 2 });
    expect(status.bindings[0].outbox).toMatchObject({ pending: 1, failed: 1 });
    expect(status.links[0]).toMatchObject({
      task_id: "TRK-1",
      external_key: "EXT-123",
      external_url: "https://jira.example.test/browse/EXT-123",
      sync_state: "linked",
    });
    expect(status.tasks[0]).toMatchObject({ id: "TRK-1", status: "in_progress" });
    expect(JSON.stringify(status)).not.toContain(token);

    const conflicts = await ctx.harness.behavior.callRpc("tracker_conflicts", { project: "TRK" }) as Record<string, any>;
    expect(conflicts.conflicts).toHaveLength(2);

    const orchestratorConfig = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "orchestrator" }),
    );
    const orchestratorTools = orchestratorConfig.tools.map((tool) => tool.name);
    expect(orchestratorTools).toEqual(expect.arrayContaining([
      "aks_tracker_status", "aks_tracker_sync", "aks_tracker_resolve_conflict",
    ]));
    const verifierConfig = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "worker", aksRole: "verifier" }),
    );
    const verifierTools = verifierConfig.tools.map((tool) => tool.name);
    expect(verifierTools).toContain("aks_tracker_status");
    expect(verifierTools).not.toContain("aks_tracker_sync");
    expect(verifierTools).not.toContain("aks_tracker_resolve_conflict");

    const statusTool = await ctx.harness.behavior.callAgentTool(
      "aks_tracker_status",
      { project: "TRK" },
      { projectId: "proj_trk", threadId: "thr_trk_orch" },
    );
    expect(String(statusTool)).toContain("EXT-123");
    expect(String(statusTool)).toContain("pending 1");
    expect(String(statusTool)).not.toContain(token);
    const verifierStatus = await ctx.harness.behavior.callAgentTool(
      "aks_tracker_status",
      { project: "TRK" },
      { projectId: "proj_trk", threadId: "thr_trk_ver" },
    );
    expect(String(verifierStatus)).toContain("EXT-123");

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_tracker_sync",
      { project: "TRK", direction: "push" },
      { projectId: "proj_trk", threadId: "thr_trk_impl" },
    )).rejects.toThrow(/not available|not allowed/i);

    const started = Date.now();
    const syncText = await ctx.harness.behavior.callAgentTool(
      "aks_tracker_sync",
      { project: "TRK", direction: "push" },
      { projectId: "proj_trk", threadId: "thr_trk_orch" },
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(String(syncText)).toMatch(/queued/i);
    const rpcSync = await ctx.harness.behavior.callRpc("tracker_sync", {
      project: "TRK",
      direction: "push",
    }) as Record<string, any>;
    expect(rpcSync).toMatchObject({ ok: true, message: expect.any(String) });
    expect(rpcSync.message).toMatch(/поставлена в очередь.*job #\d+.*результат появится после обработки/i);
    expect(rpcSync.result).toMatchObject({ ok: true, queued: true, status: "queued", mechanism: "background-worker" });
    const jobsDb = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    const queuedJobs = jobsDb.prepare("SELECT status FROM jobs WHERE kind = 'aks-tracker-sync'").all() as Array<{ status: string }>;
    jobsDb.close();
    // RPC fires the background worker fire-and-forget, so by assertion time a
    // job may already be claimed/running/finished instead of still queued.
    expect(queuedJobs.length).toBeGreaterThanOrEqual(1);
    expect(queuedJobs.every((job) => ["queued", "running", "ok", "error"].includes(job.status))).toBe(true);

    const failedRpcResolve = await ctx.harness.behavior.callRpc("tracker_resolve", {
      conflictId: Number(descConflict.lastInsertRowid),
      choice: "local",
      confirm: false,
    }) as Record<string, any>;
    expect(failedRpcResolve.ok).toBe(false);
    expect(failedRpcResolve.message).toMatch(/confirm/i);

    const resolvedRpc = await ctx.harness.behavior.callRpc("tracker_resolve", {
      conflictId: Number(descConflict.lastInsertRowid),
      choice: "local",
      note: "keep local",
      confirm: true,
    }) as Record<string, any>;
    expect(resolvedRpc.ok).toBe(true);
    expect(resolvedRpc.result?.conflict).toMatchObject({ status: "resolved", resolution: "local" });

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_tracker_resolve_conflict",
      {
        conflictId: Number(statusConflict.lastInsertRowid),
        resolution: "local",
        note: "keep progress",
        confirm: false,
      },
      { projectId: "proj_trk", threadId: "thr_trk_orch" },
    )).rejects.toThrow(/confirm/i);
    const resolvedTool = await ctx.harness.behavior.callAgentTool(
      "aks_tracker_resolve_conflict",
      {
        conflictId: Number(statusConflict.lastInsertRowid),
        resolution: "local",
        note: "keep progress",
        confirm: true,
      },
      { projectId: "proj_trk", threadId: "thr_trk_orch" },
    );
    expect(String(resolvedTool)).toMatch(/resolved|local/i);
    const remaining = await ctx.harness.behavior.callRpc("tracker_conflicts", { project: "TRK" }) as Record<string, any>;
    expect(remaining.conflicts).toHaveLength(0);

    const testMissing = await ctx.harness.behavior.callRpc("tracker_test", { accountId: "missing" }) as Record<string, any>;
    expect(testMissing.ok).toBe(false);
    expect(testMissing.message).toMatch(/not found/i);

    const numbering = await ctx.harness.behavior.callRpc("numbering_get", { project: "TRK" }) as Record<string, any>;
    expect(numbering).toMatchObject({ project: "TRK", next_number: 2, max_task_number: 1 });
    const numberingDenied = await ctx.harness.behavior.callRpc("numbering_set", {
      project: "TRK",
      start: 5001,
      confirm: false,
    }) as Record<string, any>;
    expect(numberingDenied.ok).toBe(false);
    const numberingSet = await ctx.harness.behavior.callRpc("numbering_set", {
      project: "TRK",
      start: 5001,
      confirm: true,
    }) as Record<string, any>;
    expect(numberingSet.ok).toBe(true);
    expect(numberingSet.result).toMatchObject({ project: "TRK", next_number: 5001 });
  });
});

function fsSyncExists(file: string): boolean {
  return existsSync(file);
}

function readdirSyncSafe(dir: string): string[] {
  return readdirSync(dir).sort();
}

it("shares module configuration between bb aks CLI and the panel", async () => {
  const ctx = await setup();
  const api = ctx.harness.behavior;
  const result = await api.runCli(["modules", "profile", "Minimal", "--global"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(await api.callRpc("modules", { args: [], preview: false })).toMatchObject({ profile: "Minimal" });
  const minimal = await api.resolveAgentConfiguration(agentConfigContext({ aksMode: "orchestrator" }));
  expect(minimal.tools.map(tool => tool.name).sort()).toEqual(["aks_get", "aks_recall", "aks_remember"]);
  expect(minimal.instructions).not.toContain("aks_spawn_worker");
  expect(minimal.instructions).not.toContain("aks_skills");
  await api.runCli(["modules", "reset", "--global", "--dry-run"]);
  expect((await api.resolveAgentConfiguration(agentConfigContext({ aksMode: "orchestrator" }))).tools).toHaveLength(3);
  await api.runCli(["modules", "reset", "--global"]);
  expect((await api.resolveAgentConfiguration(agentConfigContext({ aksMode: "orchestrator" }))).tools.length).toBeGreaterThan(3);
  expect((await api.runCli(["modules", "reset"])).exitCode).not.toBe(0);
});

it("removes module tools and instructions from agent configuration when a module is disabled", async () => {
  const ctx = await setup();
  const api = ctx.harness.behavior;
  const mode = agentConfigContext({ aksMode: "orchestrator" });
  const full = await api.resolveAgentConfiguration(mode);
  const fullTools = full.tools.map(tool => tool.name);
  expect(fullTools).toEqual(expect.arrayContaining([
    "aks_recall", "aks_skills", "aks_spawn_worker", "aks_tracker_status",
  ]));
  expect(full.instructions).toContain("aks_spawn_worker");
  expect(full.instructions).toContain("aks_skills");

  await api.callRpc("modules", { args: ["disable", "skills"], preview: false });
  const noSkills = await api.resolveAgentConfiguration(mode);
  expect(noSkills.tools.map(tool => tool.name)).not.toContain("aks_skills");
  expect(noSkills.instructions).not.toContain("aks_skills");
  expect(noSkills.skills ?? []).not.toContain("aks-memory");

  await api.callRpc("modules", { args: ["disable", "orchestrator"], preview: false });
  const noOrchestrator = await api.resolveAgentConfiguration(mode);
  expect(noOrchestrator.tools.map(tool => tool.name)).not.toContain("aks_spawn_worker");
  expect(noOrchestrator.instructions).not.toContain("aks_spawn_worker");

  await api.callRpc("modules", { args: ["disable", "integrations"], preview: false });
  const noIntegrations = await api.resolveAgentConfiguration(mode);
  expect(noIntegrations.tools.map(tool => tool.name).some(name => name.includes("tracker"))).toBe(false);
  expect(noIntegrations.instructions).not.toContain("aks_tracker_status");

  await api.callRpc("modules", { args: ["disable", "memory"], preview: false });
  const noMemory = await api.resolveAgentConfiguration(mode);
  expect(noMemory.tools.map(tool => tool.name)).not.toContain("aks_recall");
  expect(noMemory.tools.map(tool => tool.name)).not.toContain("aks_spawn_worker");
  expect(noMemory.instructions).toContain("STRATEGY.md");
  const astra = await api.resolveAgentConfiguration(agentConfigContext({ aksMode: "strategist" }));
  expect(astra.instructions).toContain("## Иерархия и соблюдение стратегии");
  // memory is disabled here, so its dependent modules (tasks -> strategy) are
  // suspended and the strategist write-tool line is filtered out as unavailable.
  expect(astra.instructions).not.toContain("aks_strategy_file");

  await api.callRpc("modules", { args: ["reset"], preview: false });
  const restoredAstra = await api.resolveAgentConfiguration(agentConfigContext({ aksMode: "strategist" }));
  expect(restoredAstra.instructions).toContain("Единственный артефакт");
  expect(restoredAstra.instructions).toContain("aks:strategy-proposal:v1:start");
  const restored = await api.resolveAgentConfiguration(mode);
  expect(restored.tools.map(tool => tool.name)).toEqual(fullTools);
});

it("omits Skills from the spawned worker prompt when the skills module is disabled", async () => {
  const ctx = await setup();
  const api = ctx.harness.behavior;
  ctx.setThreadMode("thr_spawn_skills", "orchestrator");
  expect((await api.callRpc("activation_status", null)).ready).toBe(true);
  await api.callRpc("modules", { args: [], preview: false });
  await api.callRpc("modules", { args: ["disable", "skills"], preview: false });
  const context = { projectId: "proj_mode", threadId: "thr_spawn_skills" };
  await api.callAgentTool(
    "aks_spawn_worker",
    { role: "planner", attemptId: "skills-disabled-prompt" },
    context,
  );
  const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
  const promptText = Array.isArray(spawnArgs.input)
    ? (spawnArgs.input as Array<Record<string, any>>)
      .filter((block) => block.type === "text")
      .map((block) => String(block.text ?? ""))
      .join("\n")
    : String(spawnArgs.prompt ?? "");
  expect(promptText).toContain("Available AKS tools:");
  expect(promptText).toContain("aks_plan");
  expect(promptText).not.toContain("aks_skills");
  expect(promptText).not.toContain("Project skills:");
  await api.callRpc("modules", { args: ["reset"], preview: false });
});

it("keeps Skills in the spawned worker prompt when the skills module is enabled", async () => {
  const ctx = await setup();
  const api = ctx.harness.behavior;
  ctx.setThreadMode("thr_spawn_skills", "orchestrator");
  expect((await api.callRpc("activation_status", null)).ready).toBe(true);
  await api.callRpc("modules", { args: [], preview: false });
  const context = { projectId: "proj_mode", threadId: "thr_spawn_skills" };
  await api.callAgentTool(
    "aks_spawn_worker",
    { role: "planner", attemptId: "skills-enabled-prompt" },
    context,
  );
  const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
  const promptText = Array.isArray(spawnArgs.input)
    ? (spawnArgs.input as Array<Record<string, any>>)
      .filter((block) => block.type === "text")
      .map((block) => String(block.text ?? ""))
      .join("\n")
    : String(spawnArgs.prompt ?? "");
  expect(promptText).toContain("Available AKS tools:");
  expect(promptText).toContain("aks_skills");
  expect(promptText).toContain("Project skills: inspect them through aks_skills");
});


describe("AKS memory editing from UI", () => {
  it("updates memory content with revision checks and returns editable body", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-memory-edit-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "memory-edit");
    const ctx = await setup({
      bbProjects: [{ id: "proj_edit", name: "Edit BB", sources: [{ path: workspace }] }],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_edit", name: "Edit", path: workspace, code: "EDT" });
    const context = { projectId: "proj_edit", threadId: "thr_edit" };
    await ctx.harness.behavior.callAgentTool("aks_remember", {
      text: "Исходное содержание записи.",
      key: "ui.edit",
      status: "proposed",
    }, context);
    await ctx.harness.behavior.callAgentTool("aks_remember", {
      text: "Глобальная запись для редактирования.",
      key: "ui.edit.global",
      scope: "global",
    }, context);
    const before = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    const memory = before.memories.find((item: { key: string }) => item.key === "ui.edit");
    expect(memory).toMatchObject({
      title: "Исходное содержание записи.",
      body: "Исходное содержание записи.",
      revision: 1,
      status: "proposed",
    });
    const saved = await ctx.harness.behavior.callRpc("memory_update", {
      id: memory.id,
      text: "Обновлённое содержание записи.",
      expectedRevision: 1,
      projectId: "proj_edit",
    }) as Record<string, any>;
    expect(saved).toMatchObject({
      ok: true,
      memory: {
        id: memory.id,
        title: "Обновлённое содержание записи.",
        body: "Обновлённое содержание записи.",
        revision: 2,
        status: "active",
      },
    });
    const stale = await ctx.harness.behavior.callRpc("memory_update", {
      id: memory.id,
      text: "Устаревшее изменение.",
      expectedRevision: 1,
      projectId: "proj_edit",
    }) as Record<string, any>;
    expect(stale.ok).toBe(false);
    expect(stale.message).toMatch(/revision/i);
    const globalMemory = before.memories.find((item: { key: string }) => item.key === "ui.edit.global");
    const globalSaved = await ctx.harness.behavior.callRpc("memory_update", {
      id: globalMemory.id,
      text: "Обновлённая глобальная запись.",
      expectedRevision: globalMemory.revision,
      projectId: "proj_edit",
    }) as Record<string, any>;
    expect(globalSaved).toMatchObject({
      ok: true,
      memory: { title: "Обновлённая глобальная запись.", body: "Обновлённая глобальная запись.", revision: 2 },
    });
    const after = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(after.memories.find((item: { id: number }) => item.id === memory.id)).toMatchObject({
      title: "Обновлённое содержание записи.",
      body: "Обновлённое содержание записи.",
      revision: 2,
    });
    const deleted = await ctx.harness.behavior.callRpc("memory_delete", {
      id: memory.id,
      expectedRevision: 2,
      projectId: "proj_edit",
    }) as Record<string, any>;
    expect(deleted).toEqual({ ok: true, message: "Запись памяти удалена" });
    const staleDelete = await ctx.harness.behavior.callRpc("memory_delete", {
      id: memory.id,
      expectedRevision: 2,
      projectId: "proj_edit",
    }) as Record<string, any>;
    expect(staleDelete.ok).toBe(false);
    expect(staleDelete.message).toMatch(/revision/i);
    const afterDelete = await ctx.harness.behavior.callRpc("dashboard", null) as Record<string, any>;
    expect(afterDelete.memories.find((item: { id: number }) => item.id === memory.id)).toMatchObject({
      status: "archived",
      revision: 3,
    });
  });
});

describe("AKS skill AI updates", () => {
  it("generates description and body through a hidden agent using dialog mode defaults without saving", async () => {
    let spawnArgs: Record<string, any> | null = null;
    let prompt = "";
    const ctx = await setup({
      bbProjects: [{ id: "proj_ai", name: "AI Project", sources: [{ path: "/tmp/ai" }] }],
      threadProjectId: "proj_ai",
      threadEnvironmentId: "env_ai",
      environmentPaths: { env_ai: "/tmp/ai" },
      threads: {
        spawn: (args: any) => {
          spawnArgs = args;
          prompt = String(args.prompt ?? "");
          return { id: "thr_ai_helper", status: "running", title: args.title };
        },
        output: () => ({
          output: [
            "<<<AKS_DESCRIPTION>>>",
            "Use when checking release readiness with the AI helper.",
            "<<<AKS_BODY>>>",
            "## Порядок действий",
            "1. Проверьте список изменений.",
            "2. Запустите тесты и зафиксируйте результат.",
            "<<<AKS_END>>>",
          ].join("\n"),
        }),
      },
    });
    await ctx.harness.behavior.callRpc("aks_mode_defaults_update", {
      defaults: { worker: { providerId: "claude", model: "sonnet-ai", reasoningLevel: "high" } },
    });
    const result = await ctx.harness.behavior.callRpc("skills_ai_update", {
      target: "skill",
      name: "release-check",
      description: "Use when checking release.",
      body: "1. Старый шаг.",
      projectId: "proj_ai",
      threadId: "thr_parent",
    }) as Record<string, any>;
    expect(result).toMatchObject({
      ok: true,
      target: "skill",
      description: "Use when checking release readiness with the AI helper.",
      body: expect.stringContaining("## Порядок действий"),
      providerId: "claude",
      model: "sonnet-ai",
    });
    expect(spawnArgs).toMatchObject({
      projectId: "proj_ai",
      providerId: "claude",
      model: "sonnet-ai",
      reasoningLevel: "high",
      visibility: "hidden",
      environment: { type: "reuse", environmentId: "env_ai" },
    });
    expect(prompt).toContain("release-check");
    expect(prompt).toContain("1. Старый шаг.");
    expect(prompt).toContain("<<<AKS_BODY>>>");
    expect(ctx.hostCalls.some((call) => (
      (call.input as { request?: { operation?: string } } | null)?.request?.operation === "skills_draft"
    ))).toBe(false);
  });

  it("updates only the requested body and reports malformed agent output", async () => {
    let reply = "<<<AKS_BODY>>>\n## Только содержимое\n1. Обновите шаг и проверьте результат.\n<<<AKS_END>>>";
    const ctx = await setup({
      bbProjects: [{ id: "proj_ai", name: "AI Project", sources: [{ path: "/tmp/ai" }] }],
      threads: {
        spawn: (args: any) => ({ id: "thr_ai_body", status: "running", title: args.title }),
        output: () => ({ output: reply }),
      },
    });
    const result = await ctx.harness.behavior.callRpc("skills_ai_update", {
      target: "body",
      name: "release-check",
      description: "Use when checking release.",
      body: "Старое содержимое",
      projectId: "proj_ai",
    }) as Record<string, any>;
    expect(result).toMatchObject({
      ok: true,
      target: "body",
      body: "## Только содержимое\n1. Обновите шаг и проверьте результат.",
    });
    expect(result.description).toBeUndefined();

    reply = "Ответ без нужных маркеров";
    const malformed = await ctx.harness.behavior.callRpc("skills_ai_update", {
      target: "skill",
      name: "release-check",
      description: "Use when checking release.",
      body: "Старое содержимое",
      projectId: "proj_ai",
    }) as Record<string, any>;
    expect(malformed.ok).toBe(false);
    expect(malformed.message).toMatch(/формат|маркер|описание/i);
  });

  it("enforces the 180-char description and 40..8000 body limits for project skills", async () => {
    let reply = `<<<AKS_DESCRIPTION>>>\n${"a".repeat(181)}\n<<<AKS_END>>>`;
    const ctx = await setup({
      bbProjects: [{ id: "proj_ai", name: "AI Project", sources: [{ path: "/tmp/ai" }] }],
      threads: {
        spawn: (args: any) => ({ id: "thr_ai_limit", status: "running", title: args.title }),
        output: () => ({ output: reply }),
      },
    });
    const baseInput = {
      target: "description",
      name: "project-check",
      description: "Use when checking a project skill.",
      body: "1. Run the checks.\n2. Review the result and record it for the project.",
      skillScope: "project",
      projectId: "proj_ai",
    };
    const tooLongDescription = await ctx.harness.behavior.callRpc("skills_ai_update", baseInput) as Record<string, any>;
    expect(tooLongDescription.ok).toBe(false);
    expect(tooLongDescription.message).toMatch(/180/);

    reply = "<<<AKS_DESCRIPTION>>>\nОписание без триггера\n<<<AKS_END>>>";
    const missingTrigger = await ctx.harness.behavior.callRpc("skills_ai_update", baseInput) as Record<string, any>;
    expect(missingTrigger.ok).toBe(false);
    expect(missingTrigger.message).toMatch(/триггер/i);

    reply = `<<<AKS_BODY>>>\n${"a".repeat(8001)}\n<<<AKS_END>>>`;
    const tooLongBody = await ctx.harness.behavior.callRpc("skills_ai_update", {
      ...baseInput,
      target: "body",
    }) as Record<string, any>;
    expect(tooLongBody.ok).toBe(false);
    expect(tooLongBody.message).toMatch(/8000/);
  });
});

describe("system prompt snapshots via the harness (before refactor)", () => {
  it("keeps per-tool instruction texts byte-identical", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const instructions = Object.fromEntries(
      ctx.harness.inspection.registrations.agentTools
        .filter((tool) => Boolean(tool.instructions))
        .map((tool) => [tool.name, String(tool.instructions)]),
    );
    expect(Object.keys(instructions).sort()).toMatchSnapshot("tool-instruction-names");
    expect(instructions).toMatchSnapshot("tool-instructions");
  });

  it("keeps the worker spawn prompt byte-identical", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-snap-spawn-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot);
    const ctx = await setup({
      bbProjects: [{ id: "proj_snap_spawn", name: "Snapshot BB", sources: [{ path: workspace }] }],
      threadEnvironmentId: "env_snap",
    });
    ctx.setThreadMode("thr_orch", "orchestrator");
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_snap", name: "Snapshot", path: workspace, code: "SNP" });
    const context = { projectId: "proj_snap_spawn", threadId: "thr_orch" };
    await ctx.harness.behavior.callAgentTool(
      "aks_task_start",
      { description: "Snapshot spawn prompt", kind: "docs", role: "orchestrator", operationId: "snap-spawn-start" },
      context,
    );
    await ctx.harness.behavior.callAgentTool(
      "aks_spawn_worker",
      { taskId: "SNP-1", role: "implementer", prompt: "Keep RED/GREEN evidence." },
      context,
    );
    const spawnArgs = ctx.harness.inspection.sdk.callsTo("threads.spawn")[0]![0] as Record<string, any>;
    expect(String(spawnArgs.prompt).split(workspace).join("<workspace>"))
      .toMatchSnapshot("worker-spawn-prompt");
  });

  it("keeps AI-helper prompts byte-identical for every target", async () => {
    const ctx = await setup({
      bbProjects: [{ id: "proj_ai", name: "AI Project", sources: [{ path: "/tmp/ai" }] }],
      threadProjectId: "proj_ai",
      threads: {
        spawn: (args: any) => ({ id: `thr_ai_${String(args.title)}`, status: "running", title: args.title }),
        output: () => ({ output: "<<<AKS_END>>>" }),
      },
    });
    for (const target of ["description", "body", "skill"] as const) {
      await ctx.harness.behavior.callRpc("skills_ai_update", {
        target,
        name: "release-check",
        description: "Use when checking release.",
        body: "1. Старый шаг.",
        skillScope: "project",
        projectId: "proj_ai",
      });
    }
    const prompts = ctx.harness.inspection.sdk.callsTo("threads.spawn")
      .map((call) => String((call[0] as Record<string, any>).prompt ?? ""));
    expect(prompts).toHaveLength(3);
    expect(prompts).toMatchSnapshot("skill-ai-prompts");
  });

  it("keeps the contributed project context byte-identical", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-snap-context-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "ctx");
    const ctx = await setup({
      bbProjects: [{ id: "proj_snap_ctx", name: "Context BB", sources: [{ path: workspace }] }],
    });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_ctx", name: "Context", code: "CTX", path: workspace });
    await ctx.harness.behavior.callRpc("projects_binding", {
      action: "bind",
      projectId: "proj_snap_ctx",
      aksProjectId: "p_ctx",
    });
    const provider = ctx.harness.inspection.registrations.instructionProvider as
      ((context: { threadId: string; projectId: string }) => string | null) | null;
    expect(provider).toBeTypeOf("function");
    provider!({ threadId: "thr_ctx", projectId: "proj_snap_ctx" });
    await vi.waitFor(() => {
      expect(provider!({ threadId: "thr_ctx", projectId: "proj_snap_ctx" })).toContain("code CTX");
    }, { timeout: 5000 });
    const contributed = String(provider!({ threadId: "thr_ctx", projectId: "proj_snap_ctx" }));
    expect(contributed.split(workspace).join("<workspace>")).toMatchSnapshot("project-context");
  });
});

describe("strategist structured proposal handoff", () => {
  const proposalText = (content: string) => [
    "Стратегия сформирована.",
    "<!-- aks:strategy-proposal:v1:start -->",
    content,
    "<!-- aks:strategy-proposal:v1:end -->",
  ].join("\n");

  const astraThread = (overrides: Record<string, unknown> = {}) => ({
    id: "thr_astra",
    projectId: "proj_astra",
    environmentId: "env_astra",
    providerId: "claude",
    title: "Astra",
    status: "idle",
    parentThreadId: null,
    createdAt: 1,
    statusChangedAt: 100,
    updatedAt: 100,
    ...overrides,
  });

  async function astraFixture(options: {
    files?: Record<string, string>;
    threadMetadata?: Record<string, unknown>;
    threadsGet?: (args: { threadId: string }) => unknown;
  } = {}) {
    const tempRoot = await mkdtemp(join(tmpdir(), "bb-aks-astra-proposal-"));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));
    const workspace = await createWorkspace(tempRoot, "astra-workspace");
    for (const [name, content] of Object.entries(options.files ?? {})) {
      await writeFile(join(workspace, name), content);
    }
    let rows: Record<string, unknown>[] = [];
    const ctx = await setup({
      bbProjects: [{ id: "proj_astra", name: "Astra BB", sources: [{ path: workspace }] }],
      threadProjectId: "proj_astra",
      threadEnvironmentId: "env_astra",
      environmentPaths: { env_astra: workspace },
      threadMetadata: { thr_astra: options.threadMetadata ?? {} },
      threads: {
        events: { list: async () => rows },
        get: options.threadsGet ?? (async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          projectId: "proj_astra",
          environmentId: "env_astra",
          providerId: "claude",
          title: `Thread ${threadId}`,
          status: "idle",
          parentThreadId: null,
        })),
      },
    });
    ctx.setThreadMode("thr_astra", "strategist", { aksReadOnlyMode: "plan-command" });
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    insertProject(ctx.root, { id: "p_astra", name: "Astra", path: workspace, code: "AST" });
    async function approveTurn(reply: string, status = "completed") {
      rows = [];
      const blocks = [{ type: "text", text: "/plan strategy", mentions: [
        { resource: { kind: "command", name: "plan" } },
      ] }];
      const dispatch = ctx.harness.inspection.registrations.hooks["message.dispatch"]!;
      expect(await dispatch({ initiator: "user", attempt: "start-turn", thread: astraThread(),
        project: { id: "proj_astra" }, input: { blocks, text: "/plan strategy" } } as never))
        .toEqual({ action: "proceed" });
      rows = completedPlanEvents(blocks, reply, status);
    }
    return { ctx, tempRoot, workspace, approveTurn };
  }

  const strategyWriteCalls = (ctx: Awaited<ReturnType<typeof setup>>) => ctx.hostCalls.filter((call) => {
    const request = (call.input as { request?: Record<string, unknown> })?.request;
    return call.method === "knowledge" && request?.operation === "strategy_file_write";
  });

  it("saves a real unique strategy from thread.idle through the runtime and leaves control files untouched", async () => {
    const { ctx, workspace, approveTurn } = await astraFixture({
      files: {
        "CONTROL.txt": "control file must stay unchanged",
        "README.md": "project readme",
        "STRATEGY.md": "old strategy",
      },
    });
    const unique = "# STRATEGY.md — Мастер-стратегия проекта\n\n**Текущий этап — 7 (UNIQUE 9f3a).**\n\n## 1. Главная цель и ценность (North Star)\nУникальный текст стратегии.\n";
    await approveTurn(proposalText(unique));
    const result = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread(),
      lastAssistantText: proposalText(unique),
    });
    expect(result.errors).toEqual([]);
    expect(await readFile(join(workspace, "STRATEGY.md"), "utf8")).toBe(unique);
    expect(await readFile(join(workspace, "CONTROL.txt"), "utf8")).toBe("control file must stay unchanged");
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe("project readme");
    expect(readdirSync(workspace).sort()).toEqual([".ai", "CONTROL.txt", "README.md", "STRATEGY.md"]);

    const calls = strategyWriteCalls(ctx);
    expect(calls).toHaveLength(1);
    const request = (calls[0].input as { request: Record<string, any> }).request;
    expect(request).toMatchObject({
      operation: "strategy_file_write",
      input: { content: unique },
      role: "strategist",
      path: workspace,
      workspacePath: workspace,
    });
    expect(request.input).toEqual({ content: unique });
    expect(request.taskId).toBeUndefined();
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksMode: "strategist",
      aksReadOnlyMode: "plan-command",
      aksStrategyProposalLast: {
        status: "written",
        turnId: "turn-astra",
        path: "STRATEGY.md",
        bytes: Buffer.byteLength(unique, "utf8"),
      },
    });
  });

  it("requires a successful completion before accepting an approved Plan response", async () => {
    const { ctx, approveTurn } = await astraFixture();
    const reply = proposalText("# Strategy");
    await approveTurn(reply, "failed");
    await ctx.harness.emitThreadEvent("thread.idle", { thread: astraThread(), lastAssistantText: reply });
    expect(strategyWriteCalls(ctx)).toHaveLength(0);
  });

  it("rejects foreign project and foreign task bindings without writing", async () => {
    const { ctx, workspace } = await astraFixture();
    const unique = "# STRATEGY.md\n\nforeign project attempt";
    const foreign = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread({ projectId: "proj_other" }),
      lastAssistantText: proposalText(unique),
    });
    expect(foreign.errors).toEqual([]);
    expect(strategyWriteCalls(ctx)).toHaveLength(0);
    await expect(readFile(join(workspace, "STRATEGY.md"), "utf8")).rejects.toThrow();
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksStrategyProposalLast: { status: "rejected", error: expect.stringMatching(/project/i) },
    });

    ctx.setThreadMode("thr_astra", "strategist", { aksReadOnlyMode: "plan-command", aksTaskId: "AKS-999" });
    const taskBound = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread({ statusChangedAt: 101, updatedAt: 101 }),
      lastAssistantText: proposalText(unique),
    });
    expect(taskBound.errors).toEqual([]);
    expect(strategyWriteCalls(ctx)).toHaveLength(0);
    await expect(readFile(join(workspace, "STRATEGY.md"), "utf8")).rejects.toThrow();
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksStrategyProposalLast: { status: "rejected", error: expect.stringMatching(/task/i) },
    });
  });

  it("ignores proposals from wrong roles and never exposes a model-facing write tool", async () => {
    const { ctx, workspace } = await astraFixture();
    const unique = "# STRATEGY.md\n\nwrong role attempt";
    ctx.setThreadMode("thr_astra", "orchestrator");
    await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread(),
      lastAssistantText: proposalText(unique),
    });
    ctx.setThreadMode("thr_astra", "worker", { aksRole: "verifier", aksTaskId: "AKS-1" });
    await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread({ statusChangedAt: 102, updatedAt: 102 }),
      lastAssistantText: proposalText(unique),
    });
    expect(strategyWriteCalls(ctx)).toHaveLength(0);
    await expect(readFile(join(workspace, "STRATEGY.md"), "utf8")).rejects.toThrow();

    const strategist = await ctx.harness.behavior.resolveAgentConfiguration(
      agentConfigContext({ aksMode: "strategist" }),
    );
    const tools = strategist.tools.map((tool) => tool.name);
    expect(tools).not.toContain("aks_strategy_file");
    expect(tools).not.toContain("aks_remember");
    expect(tools).not.toContain("aks_task_start");
    expect(strategist.instructions).toContain("aks:strategy-proposal:v1:start");
    expect(strategist.instructions).toContain("STRATEGY.md");
    expect(strategist.instructions).toContain("Plan");
    ctx.setThreadMode("thr_astra", "strategist", { aksReadOnlyMode: "plan-command" });
    await expect(ctx.harness.behavior.callAgentTool(
      "aks_strategy_file",
      { content: unique },
      { projectId: "proj_astra", threadId: "thr_astra" },
    )).rejects.toThrow(/not available|no agent tool/i);
  });

  it("rejects symlink and hardlink targets through the runtime and keeps outside files intact", async () => {
    const { ctx, tempRoot, workspace, approveTurn } = await astraFixture();
    const outside = join(tempRoot, "outside.md");
    await writeFile(outside, "outside stays untouched");
    await symlink(outside, join(workspace, "STRATEGY.md"));
    const unique = "# STRATEGY.md\n\nsymlink attempt";
    await approveTurn(proposalText(unique));
    const linked = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread(),
      lastAssistantText: proposalText(unique),
    });
    expect(linked.errors).toEqual([]);
    expect(await readFile(outside, "utf8")).toBe("outside stays untouched");
    expect((await lstat(join(workspace, "STRATEGY.md"))).isSymbolicLink()).toBe(true);
    expect(strategyWriteCalls(ctx)).toHaveLength(1);
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksStrategyProposalLast: { status: "rejected", error: expect.stringMatching(/symlink/i) },
    });

    await rm(join(workspace, "STRATEGY.md"));
    await link(outside, join(workspace, "STRATEGY.md"));
    await approveTurn(proposalText("# STRATEGY.md\n\nhardlink attempt"));
    const hard = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread({ statusChangedAt: 103, updatedAt: 103 }),
      lastAssistantText: proposalText("# STRATEGY.md\n\nhardlink attempt"),
    });
    expect(hard.errors).toEqual([]);
    expect(await readFile(outside, "utf8")).toBe("outside stays untouched");
    expect(strategyWriteCalls(ctx)).toHaveLength(2);
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksStrategyProposalLast: { status: "rejected", error: expect.stringMatching(/hard link/i) },
    });
  });

  it("rejects malformed or forged proposals and deduplicates replayed idle events", async () => {
    const { ctx, workspace, approveTurn } = await astraFixture();
    const invalid = await ctx.harness.emitThreadEvent("thread.idle", {
      thread: astraThread(),
      lastAssistantText: `${proposalText("# one")}\n${proposalText("# two")}`,
    });
    expect(invalid.errors).toEqual([]);
    expect(strategyWriteCalls(ctx)).toHaveLength(0);
    await expect(readFile(join(workspace, "STRATEGY.md"), "utf8")).rejects.toThrow();
    expect(ctx.threadMetadata.get("thr_astra")).toMatchObject({
      aksStrategyProposalLast: { status: "rejected", error: expect.stringMatching(/exactly one/i) },
    });

    const unique = "# STRATEGY.md\n\nunique replay content\n";
    await approveTurn(proposalText(unique));
    const payload = {
      thread: astraThread({ statusChangedAt: 200, updatedAt: 200 }),
      lastAssistantText: proposalText(unique),
    };
    await ctx.harness.emitThreadEvent("thread.idle", payload);
    await ctx.harness.emitThreadEvent("thread.idle", { ...payload, thread: astraThread({ statusChangedAt: 201 }) });
    expect(strategyWriteCalls(ctx)).toHaveLength(1);
    expect(await readFile(join(workspace, "STRATEGY.md"), "utf8")).toBe(unique);
  });
});
