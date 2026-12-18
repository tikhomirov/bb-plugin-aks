import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runKnowledge } from "../lib/runtime";

const dirs: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "aks-runtime-"));
  dirs.push(root);
  return { runtimeDir: join(root, "runtime"), home: join(root, "memory"), node: process.execPath };
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe("managed AKS on a clean machine", () => {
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
  it("reports missing Node instead of silently opening another storage", async () => {
    const config = await fixture();
    await expect(runKnowledge({ ...config, node: "/not-installed/node" }, {
      operation: "status", input: {}, serverId: "server", externalProjectId: "p", projectName: "p", threadId: "t",
    })).rejects.toThrow();
  });
});
