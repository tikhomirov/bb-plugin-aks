import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runKnowledge } from "../lib/runtime";
import { hostContract } from "../contract";

const dirs: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "aks-runtime-"));
  dirs.push(root);
  return { runtimeDir: join(root, "runtime"), home: join(root, "memory"), node: process.execPath };
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe("managed AKS on a clean machine", () => {
  it("accepts cycle budget and Cloud read on the versioned BB host contract", () => {
    for (const [operation, input] of [
      ["cycle_budget_set", { taskId: "QA-1", maxCycles: 3 }],
      ["tracker_cloud_read", { accountId: "qa-cloud", reference: "QA-1" }],
    ] as const) {
      expect(hostContract.knowledge.input.safeParse({ request: { operation, input } }).success).toBe(true);
    }
    expect(hostContract.knowledge.input.safeParse({ request: { operation: "not-an-operation" } }).success).toBe(false);
  });

  it("installs without global AKS, reuses data, isolates projects and rejects stale writes", async () => {
    const config = await fixture();
    const call = (operation: string, input = {}, project = "p1") => runKnowledge(config, {
      operation, input, serverId: "server", externalProjectId: project, projectName: project,
      threadId: "thread1",
    });
    expect(await call("status")).toMatchObject({ apiVersion: 1 });
    const saved = await call("remember", { text: "The release color is violet", key: "release.color", operationId: "one" });
    const retry = await call("remember", { text: "The release color is violet", key: "release.color", operationId: "one" });
    expect(retry).toEqual(saved);
    expect(JSON.stringify(await call("recall", { query: "violet" }))).toContain("violet");
    expect(JSON.stringify(await call("recall", { query: "violet" }, "p2"))).not.toContain("release.color");
    await expect(call("remember", { text: "red", key: "release.color", replace: true, expectedRevision: 999 }))
      .rejects.toThrow();
    expect(await readFile(join(config.home, "data", "aks.db"))).toBeTruthy();
  });
  it("returns memory graph and semantic settings through the runtime", async () => {
    const config = await fixture();
    const call = (operation: string, input = {}) => runKnowledge(config, { operation, input });
    await runKnowledge(config, {
      operation: "remember", input: { text: "Graph runtime fact", key: "graph.fact" },
      serverId: "server", externalProjectId: "graph-project", projectName: "Graph", threadId: "t",
    });
    const graph = await call("graph", { limit: 100 });
    expect(graph.nodes.some((node: any) => node.label === "Graph runtime fact")).toBe(true);
    expect(graph.stats.memory.active).toBeGreaterThanOrEqual(1);
    const status = await call("semantic_status");
    expect(status).toMatchObject({ enabled: false, provider: "command" });
    const updated = await call("semantic_update", {
      enabled: true, provider: "command", cmd: `${process.execPath} -e "process.stdout.write('[1,0]')"`, model: "m", dimensions: 2,
    });
    expect(updated).toMatchObject({ enabled: true, model: "m", cmd: expect.stringContaining(process.execPath) });
    const reindexed = await call("semantic_reindex", {});
    expect(reindexed.indexed).toBeGreaterThanOrEqual(1);
  });
  it("normalizes legacy ISO timestamps in graph nodes", async () => {
    const config = await fixture();
    const saved = await runKnowledge(config, {
      operation: "remember", input: { text: "ISO graph fact", key: "graph.iso" },
      serverId: "server", externalProjectId: "graph-project", projectName: "Graph", threadId: "t",
    }) as { memory?: { project_id?: string } };
    const projectId = saved.memory?.project_id;
    expect(projectId).toBeTruthy();
    const db = new DatabaseSync(join(config.home, "data", "aks.db"));
    db.prepare("INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?)")
      .run("GRA-ISO-1", projectId, 9901, "ISO task", "done", "2026-12-15T10:00:00Z", "2026-12-16T10:00:00Z");
    db.close();
    const graph = await runKnowledge(config, { operation: "graph", input: { limit: 100 } }) as { nodes: Array<{ id: string; updated_at: unknown }> };
    const node = graph.nodes.find((entry) => entry.id === "task:GRA-ISO-1");
    expect(node).toBeTruthy();
    expect(typeof node?.updated_at).toBe("number");
  });
  it("host role policy makes verifier memory read-only while allowing reads and the verdict", async () => {
    const config = await fixture();
    const base = { serverId: "server", externalProjectId: "verifier-project", projectName: "Verifier", threadId: "thread-verifier" };
    await runKnowledge(config, {
      ...base, operation: "remember", input: { text: "Implementer fact", key: "fact" },
    });
    await expect(runKnowledge(config, {
      ...base, role: "verifier", operation: "remember", input: { text: "Verifier write", key: "fact" },
    })).rejects.toThrow(/read-only.*remember/i);
    await expect(runKnowledge(config, {
      ...base, role: "verifier", operation: "forget", input: { id: "m_1", expectedRevision: 1 },
    })).rejects.toThrow(/read-only.*forget/i);
    expect(JSON.stringify(await runKnowledge(config, {
      ...base, role: "verifier", operation: "recall", input: { query: "Implementer" },
    }))).toContain("Implementer fact");
    await expect(runKnowledge(config, {
      ...base, role: "researcher", operation: "remember", input: { text: "Researcher write", key: "fact" },
    })).rejects.toThrow(/read-only/i);
  });
  it("lets strategist write only root STRATEGY.md through strategy_file_write", async () => {
    const config = await fixture();
    const workspace = await mkdtemp(join(tmpdir(), "aks-strategist-file-"));
    dirs.push(workspace);
    const base = {
      serverId: "server", externalProjectId: "strategist-file", projectName: "Strategist",
      threadId: "thr-astra", path: workspace, code: "AST",
    };
    const call = (operation: string, input: Record<string, unknown> = {}, role = "strategist") => runKnowledge(config, {
      ...base, role, operation, input,
    }) as Promise<Record<string, any>>;
    const content = "# STRATEGY.md — Мастер-стратегия проекта\n\n**Текущий этап — 1.**\n";
    expect(await call("strategy_file_write", { content })).toEqual({
      path: "STRATEGY.md", bytes: Buffer.byteLength(content, "utf8"),
    });
    expect(await readFile(join(workspace, "STRATEGY.md"), "utf8")).toBe(content);
    await expect(call("strategy_file_write", { content, path: join(workspace, "other.md") }))
      .rejects.toThrow(/Unsupported parameter: path/);
    await expect(readFile(join(workspace, "other.md"), "utf8")).rejects.toThrow();
    for (const role of ["orchestrator", "planner", "architect", "test-writer", "implementer", "verifier", "researcher"]) {
      await expect(call("strategy_file_write", { content }, role)).rejects.toThrow(/not allowed/i);
    }
  });
  it("runs strategy, plan and cycle API and blocks tasks by open blocking decisions", async () => {
    const config = await fixture();
    const workspace = await mkdtemp(join(tmpdir(), "aks-strategy-work-"));
    dirs.push(workspace);
    const base = {
      serverId: "server", externalProjectId: "strategy-project", projectName: "Strategy",
      threadId: "thread-strategist", role: "strategist", path: workspace, code: "STR",
    };
    const call = (operation: string, input: Record<string, unknown> = {}, role = "orchestrator") => runKnowledge(config, {
      ...base, role, operation, input,
    }) as Promise<Record<string, any>>;
    await expect(call("strategy_create", {}, "strategist")).rejects.toThrow(/read-only/i);
    const strategy = await call("strategy_create", {
      title: "Shared direction", vision: "Local-first memory",
      goals: ["Adoption"], metrics: ["quality=8"], guardrails: ["coverage>=80"],
    }, "human");
    expect(strategy.strategy.project_id).toBeTruthy();
    const plan = await call("plan_create", {
      strategyId: strategy.strategy.id, title: "MVP", goal: "Ship cycles", rollbackPlan: "revert",
    }, "planner");
    expect(plan.plan.strategy_id).toBe(strategy.strategy.id);
    const cycle = await call("cycle_start", {
      kind: "implementation", planId: plan.plan.id, hypothesis: "Cycle improves quality",
      baseline: "score=7;coverage=88", guardrails: ["coverage>=80"],
    });
    const closed = await call("cycle_close", {
      id: cycle.cycle.id, evaluation: "score=8;coverage=90", verdict: "keep", note: "improved",
    });
    expect(closed.cycle.improvement).toBe(3);
    const status = await call("cycle_status", { planId: plan.plan.id });
    expect(status).toMatchObject({ recommended: "iterate", last_cycle_id: cycle.cycle.id });
    expect(await call("strategy_list")).toHaveLength(1);
    expect(await call("plan_list")).toHaveLength(1);
    expect(await call("cycle_list")).toHaveLength(1);

    await expect(call("strategy_create", { title: "Forbidden" }, "researcher"))
      .rejects.toThrow(/not allowed/i);

    const decision = await call("decision_create", {
      key: "storage", title: "Choose storage", options: ["SQLite", "Postgres"], blocking: true,
    });
    await expect(call("task_start", { description: "Storage task", kind: "docs" }, "orchestrator"))
      .rejects.toThrow(/blocking decision.*Choose storage/i);
    await call("decision_resolve", {
      id: `m_${decision.memory.id}`, choice: 1, rationale: "Local-first",
    }, "orchestrator");
    const started = await call("task_start", { description: "Storage task", kind: "docs" }, "orchestrator");
    expect(started.status).toBe("in_progress");
  });
  it("lets a human set a durable task cycle limit and refuses an additional worker cycle", async () => {
    const config = await fixture();
    const workspace = await mkdtemp(join(tmpdir(), "aks-cycle-budget-"));
    dirs.push(workspace);
    const base = { serverId: "server", externalProjectId: "budget-project", projectName: "Budget", path: workspace, code: "BUD" };
    const call = (operation: "task_start" | "cycle_start" | "cycle_close" | "cycle_status" | "cycle_budget_set",
                  input: Record<string, unknown>, role?: string) =>
      runKnowledge(config, { ...base, role, operation, input }) as Promise<Record<string, any>>;
    const task = await call("task_start", { description: "Synthetic cycle budget", kind: "docs" }, "orchestrator");
    const taskId = (task.task ?? task).id;
    const input = { taskId, maxCycles: 2 };
    await expect(call("cycle_budget_set", input, "orchestrator")).rejects.toThrow(/not allowed/);
    expect(await call("cycle_budget_set", input)).toMatchObject({ taskId, maxCycles: 2, used: 0 });
    for (const [i, kind] of ["implementation", "planning"].entries()) {
      const { cycle } = await call("cycle_start", { taskId, kind, hypothesis: "Work " + i, baseline: { score: i } }, "orchestrator");
      await call("cycle_close", { id: cycle.id, evaluation: { score: i + 1 } }, "orchestrator");
    }
    await expect(call("cycle_start", { taskId, kind: "strategy", hypothesis: "Beyond budget" }, "orchestrator"))
      .rejects.toThrow(/budget exhausted/i);
    expect(await call("cycle_status", { taskId, kind: "strategy" }, "orchestrator")).toMatchObject({
      recommended: "stop", budget: { maxCycles: 2, used: 2, remaining: 0 },
    });
  }, 30_000);
  it("evaluates lower latency as better and refuses a fourth run in the bundled runtime", async () => {
    const config = await fixture();
    const workspace = await mkdtemp(join(tmpdir(), "aks-cycle-release-"));
    dirs.push(workspace);
    const base = {
      serverId: "server", externalProjectId: "cycle-release", projectName: "Cycle",
      threadId: "cycle-thread", path: workspace, code: "CYC",
    };
    const call = (operation: "cycle_start" | "cycle_close" | "cycle_status" | "cycle_list",
                  input: Record<string, unknown> = {}, role = "orchestrator") =>
      runKnowledge(config, { ...base, role, operation, input }) as Promise<Record<string, any>>;
    const scope = { kind: "implementation", hypothesis: "Check latency direction" };
    for (const [iteration, before, after, improvement] of [[1, 150, 100, 50], [2, 100, 145, 0], [3, 145, 145, 0]]) {
      const { cycle } = await call("cycle_start", { ...scope, baseline: { latency: before } });
      expect(cycle.iteration).toBe(iteration);
      const closed = await call("cycle_close", { id: cycle.id, evaluation: { latency: after } });
      expect(closed.cycle).toMatchObject({ improvement, metrics_delta: { latency: after - before } });
    }
    expect(await call("cycle_status", { kind: scope.kind })).toMatchObject({
      recommended: "stop", no_improvement_streak: 2,
    });
    for (const role of ["orchestrator", "human"]) {
      await expect(call("cycle_start", scope, role)).rejects.toThrow(/stop rule.*no improvement/i);
    }
    expect(await call("cycle_list", { kind: scope.kind })).toHaveLength(3);
  }, 30_000);
  it("times out a hung runtime request and reports in-flight aborts", async () => {
    const config = await fixture();
    const scriptRoot = await mkdtemp(join(tmpdir(), "aks-hang-"));
    dirs.push(scriptRoot);
    const sleeper = join(scriptRoot, "sleep-forever.sh");
    await writeFile(sleeper, "#!/bin/sh\nexec sleep 5\n");
    await chmod(sleeper, 0o755);
    await expect(runKnowledge({ ...config, node: sleeper, timeoutMs: 80 }, {
      operation: "status",
    })).rejects.toThrow(/timed out/i);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    await expect(runKnowledge({ ...config, node: sleeper, signal: controller.signal }, {
      operation: "status",
    })).rejects.toThrow(/aborted/i);
  });
  it("reports missing Node instead of silently opening another storage", async () => {
    const config = await fixture();
    await expect(runKnowledge({ ...config, node: "/not-installed/node" }, {
      operation: "status", input: {}, serverId: "server", externalProjectId: "p", projectName: "p", threadId: "t",
    })).rejects.toThrow();
  });
});

it("previews profiles, enforces module dependencies and restores inherited access", async () => {
  const config = await fixture();
  const modules = (args: string[], preview = false) => runKnowledge(config, { operation: "modules", input: { args, preview } });
  expect((await modules(["profile", "Minimal"], true)).tools).toHaveLength(3);
  expect((await modules([])).profile).toBe("Legacy");
  await modules(["profile", "Minimal"]);
  await expect(runKnowledge(config, { operation: "skills_categories" })).rejects.toThrow(/disabled/);
  await modules(["reset"]);
  expect((await modules([])).tools).toHaveLength(14);
});

it("enforces module state for graph and semantic operations without blocking the dashboard", async () => {
  const config = await fixture();
  const modules = (args: string[], preview = false) => runKnowledge(config, { operation: "modules", input: { args, preview } });
  await modules(["disable", "analytics"]);
  await expect(runKnowledge(config, { operation: "graph", input: {} })).rejects.toThrow(/Module disabled: analytics/);
  await expect(runKnowledge(config, { operation: "dashboard", input: {} })).resolves.toBeTruthy();
  await modules(["enable", "analytics"]);
  await expect(runKnowledge(config, { operation: "graph", input: {} })).resolves.toBeTruthy();
  await modules(["disable", "models"]);
  await expect(runKnowledge(config, { operation: "semantic_status", input: {} })).rejects.toThrow(/Module disabled: models/);
  await expect(runKnowledge(config, { operation: "semantic_update", input: { enabled: false } }))
    .rejects.toThrow(/Module disabled: models/);
  await modules(["enable", "models"]);
  await expect(runKnowledge(config, { operation: "semantic_status", input: {} })).resolves.toBeTruthy();
});

it("Skills module toggle detaches and restores managed agent links in the bundled runtime", async () => {
  const config = await fixture();
  const userHome = await mkdtemp(join(tmpdir(), "aks-runtime-user-home-"));
  dirs.push(userHome);
  const opencodeSkills = join(userHome, ".config", "opencode", "skills");
  await mkdir(opencodeSkills, { recursive: true });
  const base = { serverId: "server", externalProjectId: "skills-module", projectName: "Skills", threadId: "thread-skills" };
  const call = (operation: string, input: Record<string, unknown> = {}) => runKnowledge(config, { ...base, operation, input });
  await call("skills_draft", {
    name: "runtime-skill",
    description: "Use when checking managed agent skill links across module toggles",
    body: "1. Keep the skill file and SQLite row.\n2. Remove and restore the managed symlink.",
  });
  await call("skills_transition", { name: "runtime-skill", action: "promote" });
  const db = new DatabaseSync(join(config.home, "data", "aks.db"), { readOnly: true });
  const row = db.prepare("SELECT path FROM skills WHERE name = ?").get("runtime-skill") as { path: string } | undefined;
  db.close();
  expect(row?.path).toBeTruthy();
  const source = dirname(row!.path);
  const link = join(opencodeSkills, "runtime-skill");
  await symlink(source, link, "dir");

  const disabled = await call("modules", { args: ["disable", "skills"], preview: false, bbHome: userHome }) as Record<string, any>;
  expect(disabled.modules.skills.active).toBe(false);
  await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(row!.path, "utf8")).toContain("Keep the skill file");

  const enabled = await call("modules", { args: ["enable", "skills"], preview: false, bbHome: userHome }) as Record<string, any>;
  expect(enabled.modules.skills.active).toBe(true);
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(resolve(opencodeSkills, await readlink(link))).toBe(resolve(source));
  expect(await readFile(row!.path, "utf8")).toContain("Keep the skill file");
});

it("re-applies managed skill links after a failed module lifecycle step on repeated disable and enable", async () => {
  const config = await fixture();
  const userHome = await mkdtemp(join(tmpdir(), "aks-runtime-lifecycle-retry-home-"));
  dirs.push(userHome);
  const opencodeSkills = join(userHome, ".config", "opencode", "skills");
  await mkdir(opencodeSkills, { recursive: true });
  const base = { serverId: "server", externalProjectId: "lifecycle-retry", projectName: "Retry", threadId: "thr-retry" };
  const call = (operation: string, input: Record<string, unknown> = {}) => runKnowledge(config, { ...base, operation, input });
  await call("skills_draft", {
    name: "retry-skill",
    description: "Use when verifying repeated module lifecycle application after failures",
    body: "1. Keep the skill row.\n2. Retry the failed lifecycle transition.",
  });
  await call("skills_transition", { name: "retry-skill", action: "promote" });
  const db = new DatabaseSync(join(config.home, "data", "aks.db"), { readOnly: true });
  const row = db.prepare("SELECT path FROM skills WHERE name = ?").get("retry-skill") as { path: string } | undefined;
  db.close();
  expect(row?.path).toBeTruthy();
  const source = dirname(row!.path);
  const link = join(opencodeSkills, "retry-skill");
  await symlink(source, link, "dir");

  // Config is written before the lifecycle step; a filesystem failure leaves
  // the managed symlink behind while the module is already disabled.
  await chmod(opencodeSkills, 0o500);
  try {
    await expect(call("modules", {
      args: ["disable", "skills"],
      preview: false,
      bbHome: userHome,
    })).rejects.toThrow();
  } finally {
    await chmod(opencodeSkills, 0o700);
  }
  expect((await lstat(link)).isSymbolicLink()).toBe(true);

  // Repeating the same disable must still run the lifecycle and detach links.
  const disabled = await call("modules", {
    args: ["disable", "skills"],
    preview: false,
    bbHome: userHome,
  }) as Record<string, any>;
  expect(disabled.modules.skills.active).toBe(false);
  await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });

  // The same retry guarantee applies when enabling fails to create links.
  await chmod(opencodeSkills, 0o500);
  try {
    await expect(call("modules", {
      args: ["enable", "skills"],
      preview: false,
      bbHome: userHome,
    })).rejects.toThrow();
  } finally {
    await chmod(opencodeSkills, 0o700);
  }
  await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
  const enabled = await call("modules", {
    args: ["enable", "skills"],
    preview: false,
    bbHome: userHome,
  }) as Record<string, any>;
  expect(enabled.modules.skills.active).toBe(true);
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(resolve(opencodeSkills, await readlink(link))).toBe(resolve(source));
  expect(await readFile(row!.path, "utf8")).toContain("Retry the failed lifecycle transition");
});

it("checks bound project profiles on global skill reads", async () => {
  const config = await fixture();
  const context = { serverId: "bb", externalProjectId: "demo", projectName: "Demo" };
  await runKnowledge(config, { ...context, operation: "recall", input: { query: "test" } });
  const db = new DatabaseSync(join(config.home, "data", "aks.db"), { readOnly: true });
  const project = db.prepare("SELECT project_id FROM integration_projects WHERE external_project_id = 'demo'").get()?.project_id;
  db.close();
  expect(project).toBeTruthy();
  await runKnowledge(config, { operation: "modules", input: { project, args: ["profile", "Minimal"] } });
  for (const operation of ["skills_categories", "skills_list", "skills_get"]) {
    await expect(runKnowledge(config, { ...context, operation, input: { name: "test" } })).rejects.toThrow(/Module disabled: skills/);
  }
  await runKnowledge(config, { operation: "modules", input: { args: ["profile", "Minimal"] } });
  await runKnowledge(config, { operation: "modules", input: { project, args: ["profile", "Assistant"] } });
  expect(await runKnowledge(config, { ...context, operation: "skills_categories" })).toHaveProperty("categories");
});
