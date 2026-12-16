import { mkdtemp, readFile, rm } from "node:fs/promises";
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

async function setup(options: {
  plugins?: Array<{ id: string; enabled: boolean }>;
  settings?: Record<string, unknown>;
  failPrepare?: () => Error | null;
  bbProjects?: unknown[];
  prompts?: unknown[];
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "bb-aks-plugin-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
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
  const { bb, harness } = createFakePluginHost({
    pluginId: "aks",
    settings: { aksHome: join(root, "aks-home"), ...options.settings },
    sdk: {
      system: {
        config: async () => ({
          serverId: "srv_test",
          primaryHostId: "host_primary",
        }),
      },
      plugins: {
        list: async () => ({ plugins }),
        disable,
      },
      projects: {
        get: async ({ projectId }: { projectId: string }) => ({
          id: projectId,
          name: `Project ${projectId}`,
        }),
        list: async () => options.bbProjects ?? [],
      },
      experimental_promptHistory: {
        list: async () => ({
          entries: options.prompts ?? [],
          nextCursor: null,
        }),
      },
      threads: {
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
      return hostHarness.experimental_call(call.method, call.input as never, {
        ...(call.signal ? { signal: call.signal } : {}),
      });
    },
  });
  await server(bb);
  cleanups.push(() => harness.lifecycle.dispose());
  return { root, plugins, disabled, disable, hostHarness, hostCalls, bb, harness };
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
    expect(data.skills[0]).toMatchObject({ name: "demo-skill", status: "active" });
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

  it("creates skill drafts, keeps them inactive, promotes and reads them through tools and CLI", async () => {
    const ctx = await setup();
    expect((await ctx.harness.behavior.callRpc("activation_status", null)).ready).toBe(true);
    const drafted = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      {
        action: "draft",
        name: "release-check",
        description: "Use when preparing a project release.",
        body: "1. Run the full test suite.\n2. Update the changelog.\n3. Tag the release.",
      },
      { projectId: "proj_skills", threadId: "thr_skills" },
    );
    expect(String(drafted)).toMatch(/draft.*created/i);

    const all = await ctx.harness.behavior.runCli(["skills", "list", "--all", "--json"]);
    expect(all.exitCode).toBe(0);
    expect(JSON.parse(all.stdout).skills).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "release-check", status: "draft" }),
    ]));
    const active = await ctx.harness.behavior.runCli(["skills", "list", "--json"]);
    expect(JSON.parse(active.stdout).skills.some((skill: { name: string }) => skill.name === "release-check")).toBe(false);
    const hidden = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "search", query: "release" },
      { projectId: "proj_skills", threadId: "thr_skills" },
    );
    expect(String(hidden)).not.toContain("release-check");
    const getDraft = await ctx.harness.behavior.runCli(["skills", "get", "release-check"]);
    expect(getDraft.exitCode).toBe(1);

    const promoted = await ctx.harness.behavior.runCli(["skills", "promote", "release-check", "--json"]);
    expect(promoted.exitCode).toBe(0);
    const read = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "get", name: "release-check" },
      { projectId: "proj_skills", threadId: "thr_skills" },
    );
    expect(String(read)).toContain("Run the full test suite");
    const found = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "search", query: "release" },
      { projectId: "proj_skills", threadId: "thr_skills" },
    );
    expect(String(found)).toContain("release-check");

    const synced = await ctx.harness.behavior.runCli(["skills", "sync", "--dry-run", "--offline", "--json"]);
    expect(synced.exitCode).toBe(0);
    expect(JSON.parse(synced.stdout).sources.some((source: { name: string }) => source.name === "aks")).toBe(true);

    const invalid = await ctx.harness.behavior.callAgentTool(
      "aks_skills",
      { action: "draft", name: "bad-skill", description: "no trigger", body: "too short" },
      { projectId: "proj_skills", threadId: "thr_skills" },
    );
    expect(String(invalid)).toMatch(/Draft not created/);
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

  it("exposes TDD status, blocks done without passing tests and deduplicates task operations", async () => {
    const ctx = await setup();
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
    const now = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TDD-1', ?, 1, 'Plugin TDD task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(binding.project_id, now, now);
    db.prepare(`INSERT INTO task_tests(task_id, name, status, ever_failed, created_at, updated_at)
      VALUES('TDD-1', 'plugin.test', 'failing', 1, ?, ?)`).run(now, now);
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TDD-2', ?, 2, 'Plugin blocked task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(binding.project_id, now, now);
    db.prepare(`INSERT INTO task_tests(task_id, name, status, ever_failed, created_at, updated_at)
      VALUES('TDD-2', 'blocked.test', 'failing', 1, ?, ?)`).run(now, now);
    db.close();

    const statusText = await ctx.harness.behavior.callAgentTool(
      "aks_tdd_status",
      { taskId: "TDD-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(statusText)).toContain("failing_test_exists: true");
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
    )).rejects.toThrow(/tests_pass/);

    const cliBlocked = await ctx.harness.behavior.runCli(
      ["task", "done", "TDD-2", "--json"],
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(cliBlocked.exitCode).toBe(1);
    expect(cliBlocked.stderr).toMatch(/tests_pass/);
    const cliStatus = await ctx.harness.behavior.runCli(
      ["tdd-status", "TDD-1", "--json"],
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(cliStatus.exitCode).toBe(0);
    expect(JSON.parse(cliStatus.stdout)).toMatchObject({
      failing_test_exists: true,
      tests_pass: false,
      mutation_score: null,
      repair_attempts: 0,
    });

    const db2 = new DatabaseSync(join(ctx.root, "aks-home", "data", "aks.db"));
    db2.prepare("UPDATE task_tests SET status = 'passing', updated_at = ? WHERE task_id = 'TDD-1'").run(Date.now());
    db2.close();
    const green = await ctx.harness.behavior.callAgentTool(
      "aks_tdd_status",
      { taskId: "TDD-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(green)).toContain("tests_pass: true");

    await expect(ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: 999, operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    )).rejects.toThrow(/revision/i);

    const first = await ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: 1, operationId: "done-op-1" },
      { projectId: "proj_tdd", threadId: "thr_tdd" },
    );
    expect(String(first)).toContain("TDD-1: done");
    const retried = await ctx.harness.behavior.callAgentTool(
      "aks_task_done",
      { taskId: "TDD-1", expectedRevision: 1, operationId: "done-op-1" },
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
    expect(opCount.count).toBe(1);
  });
});
