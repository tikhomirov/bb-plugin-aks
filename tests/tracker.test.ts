import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import coreBundle from "../vendor/aks-core.json";
import {
  bundleEntryBytes,
  prepareKnowledgeRuntime,
  runKnowledge,
  verifyCoreBundle,
  type CoreBundleShape,
} from "../lib/runtime";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "aks-tracker-"));
  dirs.push(root);
  return {
    runtimeDir: join(root, "runtime"),
    home: join(root, "memory"),
    node: process.execPath,
  };
}

type Config = Awaited<ReturnType<typeof fixture>>;

function openDb(config: Config) {
  return new DatabaseSync(join(config.home, "data", "aks.db"));
}

async function seedProject(config: Config, code = "BAK") {
  await runKnowledge(config, {
    operation: "remember",
    input: { text: "Tracker seed", key: "tracker.seed" },
    serverId: "server",
    externalProjectId: `proj-${code.toLowerCase()}`,
    projectName: code,
    code,
    threadId: "thread-tracker",
  });
  return code;
}

async function addAccount(config: Config, {
  id = "jira-main",
  token = "pat-tracker-secret-token-123456",
  baseUrl = "https://jira.example.test",
  authKind = "pat",
  secretRef = undefined as string | undefined,
  confirm = true,
} = {}) {
  return runKnowledge(config, {
    operation: "tracker_account_add",
    input: {
      id,
      name: "Jira Main",
      provider: "jira",
      baseUrl,
      authKind,
      token,
      ...(secretRef ? { secretRef } : {}),
      confirm,
    },
  }) as Promise<Record<string, any>>;
}

async function bindProject(config: Config, {
  trackerId = "jira-main",
  project = "BAK",
  externalProjectKey = "PROJ",
  direction = "both",
  importPolicy = "backlog",
  confirm = true,
} = {}) {
  return runKnowledge(config, {
    operation: "tracker_bind",
    input: {
      trackerId,
      project,
      externalProjectKey,
      direction,
      importPolicy,
      confirm,
    },
  }) as Promise<Record<string, any>>;
}

function seedTrackerState(config: Config, {
  taskId = "BAK-1",
  externalKey = "PROJ-123",
  externalUrl = "https://jira.example.test/browse/PROJ-123",
  tddRequired = 0,
  tags: taskTags = [],
  status: taskStatus = "in_progress",
} = {}) {
  const db = openDb(config);
  try {
    const project = db.prepare("SELECT id FROM projects WHERE code = 'BAK'").get() as { id: string };
    const binding = db.prepare("SELECT id FROM tracker_projects WHERE tracker_id = 'jira-main'").get() as { id: number };
    const timestamp = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES(?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, 1)`)
      .run(taskId, project.id, Number(taskId.split("-")[1] ?? 1), "Tracked task", taskStatus, JSON.stringify(taskTags), tddRequired, timestamp, timestamp);
    const snapshot = JSON.stringify({
      version: 2,
      remote_version: "v1",
      base: {
        local: { description: "Base text", status: taskStatus },
        remote: { description: "Base text", status: "In Progress" },
      },
    });
    const link = db.prepare(`INSERT INTO task_tracker_links(
        task_id, tracker_project_id, external_id, external_key, external_url, remote_version,
        sync_snapshot, sync_state, last_synced_at, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, 'v1', ?, 'linked', ?, ?, ?)`)
      .run(taskId, binding.id, "10001", externalKey, externalUrl, snapshot, timestamp, timestamp, timestamp);
    const linkId = Number(link.lastInsertRowid);
    db.prepare(`INSERT INTO tracker_outbox(
        tracker_project_id, task_id, link_id, operation, dedupe_key, payload, status, attempts,
        available_at, created_at, updated_at
      ) VALUES(?, ?, ?, 'update_fields', ?, ?, 'pending', 0, ?, ?, ?)`)
      .run(binding.id, taskId, linkId, `pending:${taskId}`, JSON.stringify({ summary: "Tracked task" }), timestamp, timestamp, timestamp);
    db.prepare(`INSERT INTO tracker_outbox(
        tracker_project_id, task_id, link_id, operation, dedupe_key, payload, status, attempts,
        available_at, last_error, created_at, updated_at
      ) VALUES(?, ?, ?, 'comment', ?, ?, 'failed', 1, ?, 'HTTP 401 from Jira', ?, ?)`)
      .run(binding.id, taskId, linkId, `failed:${taskId}`, JSON.stringify({ body: "note" }), timestamp, timestamp, timestamp);
    db.prepare(`INSERT INTO tracker_conflicts(
        link_id, field, type, base_value, local_value, remote_value, status, created_at
      ) VALUES(?, 'description', 'diverged', 'Base text', 'Local edit', 'Remote edit', 'open', ?)`)
      .run(linkId, timestamp);
    return { projectId: project.id, bindingId: binding.id, linkId };
  } finally {
    db.close();
  }
}

async function startJiraMock(options: {
  putStatus?: number;
  searchIssues?: unknown[];
  token?: string;
} = {}) {
  const calls: Array<{ method: string; url: string }> = [];
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    calls.push({ method: request.method ?? "", url });
    request.resume();
    if (request.method === "PUT" && url.startsWith("/rest/api/2/issue/")) {
      if (options.putStatus && options.putStatus >= 400) {
        response.writeHead(options.putStatus, { "content-type": "application/json" });
        response.end(JSON.stringify({ errorMessages: [`denied ${options.token ?? ""}`] }));
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && url.startsWith("/rest/api/2/search")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ issues: options.searchIssues ?? [], total: (options.searchIssues ?? []).length, startAt: 0, maxResults: 50 }));
      return;
    }
    if (request.method === "GET" && url.startsWith("/rest/api/2/myself")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ name: "bot", displayName: "Tracker Bot" }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    calls,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function cleanSeedState(config: Config) {
  const db = openDb(config);
  try {
    db.prepare("DELETE FROM tracker_conflicts").run();
    db.prepare("DELETE FROM tracker_outbox WHERE operation != 'update_fields'").run();
  } finally {
    db.close();
  }
}

function jobRow(config: Config, jobId: number) {
  const db = openDb(config);
  try {
    const row = db.prepare("SELECT id, kind, status, error, stats, started_at, finished_at FROM jobs WHERE id = ?").get(jobId) as Record<string, any>;
    return { ...row, statsParsed: row?.stats ? JSON.parse(row.stats) : null };
  } finally {
    db.close();
  }
}

describe("vendored AKS tracker runtime", () => {
  it("reads only a selected Atlassian Cloud issue or published page from the host runtime", async () => {
    const config = await fixture();
    const cloud = "12345678-1234-1234-1234-123456789012";
    const fakeToken = "fixture-cloud-token-only";
    const preload = join(config.runtimeDir, "..", "cloud-fetch.mjs");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(preload, `
      import assert from "node:assert/strict";
      globalThis.fetch = async (url, opts) => {
        assert.equal(opts.method, "GET");
        assert.equal(opts.redirect, "error");
        assert.equal(opts.headers.authorization, "Basic " + Buffer.from("qa@example.invalid:${fakeToken}").toString("base64"));
        const root = "https://api.atlassian.com/ex/";
        if (url === root + "jira/${cloud}/rest/api/3/issue/QA-12?fields=summary,status,description") {
          return Response.json({ id:"12",key:"QA-12",fields:{summary:"Synthetic Jira item",status:{name:"To Do"}} });
        }
        assert.equal(url, root + "confluence/${cloud}/wiki/api/v2/pages/425987?body-format=storage");
        return Response.json({ id:"425987",title:"Synthetic Confluence page",status:"current",spaceId:"13",version:{number:4} });
      };
    `);
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = "--import=" + pathToFileURL(preload).href;
    try {
      for (const [provider, reference, expected] of [
        ["jira", "QA-12", { key: "QA-12", summary: "Synthetic Jira item" }],
        ["confluence", "425987", { id: "425987", title: "Synthetic Confluence page" }],
      ] as const) {
        const accountId = "qa-" + provider;
        const setup = await runKnowledge(config, { operation: "tracker_account_add", input: {
          id: accountId, name: accountId, provider,
          baseUrl: `https://api.atlassian.com/ex/${provider}/${cloud}`,
          authKind: "basic", email: "qa@example.invalid", token: fakeToken, confirm: true,
        } });
        expect(setup).toMatchObject({ ok: true });
        const read = await runKnowledge(config, { operation: "tracker_cloud_read", input: { accountId, reference } });
        expect(read).toMatchObject({ ok: true, provider, item: expected });
        expect(JSON.stringify(read)).not.toContain(fakeToken);
        await expect(runKnowledge(config, {
          operation: "tracker_cloud_read", input: { accountId, reference }, role: "verifier",
        })).rejects.toThrow(/not allowed/);
      }
    } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = previous;
    }
  });

  it("ships a digest-valid core bundle with tracker modules and materializes it", async () => {
    const bundle = coreBundle as CoreBundleShape;
    const files = verifyCoreBundle(bundle);
    // Canonical digest: every entry collapses to the base64 of its exact bytes
    // (utf8 bytes for text, decoded bytes for binary entries).
    const canonical = Object.fromEntries(Object.entries(files).map(([file, entry]) => [
      file,
      typeof entry === "string"
        ? Buffer.from(entry, "utf8").toString("base64")
        : Buffer.from(entry.data, "base64").toString("base64"),
    ]));
    const actual = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    expect(actual).toBe(bundle.digest);
    for (const file of [
      "src/aks/integrations/tracker.mjs",
      "src/aks/integrations/conflicts.mjs",
      "src/aks/integrations/pull.mjs",
      "src/aks/integrations/config.mjs",
      "src/aks/integrations/providers/jira.mjs",
      "aks-adapter.mjs",
    ]) {
      expect(files[file], file).toBeTruthy();
    }
    const config = await fixture();
    expect(await runKnowledge(config, { operation: "status" })).toMatchObject({ apiVersion: 1 });
    const marker = JSON.parse(await readFile(join(config.runtimeDir, ".vendor.json"), "utf8"));
    expect(marker.digest).toBe(bundle.digest);
    for (const file of [
      "src/aks/integrations/tracker.mjs",
      "src/aks/integrations/conflicts.mjs",
      "aks-adapter.mjs",
    ]) {
      expect(await readFile(join(config.runtimeDir, file))).toEqual(bundleEntryBytes(files[file]!));
    }
  });

  it("stores tracker tokens write-only through secrets.env and never returns them", async () => {
    const config = await fixture();
    const token = "pat-write-only-SECRET-123456";
    const added = await addAccount(config, { token });
    expect(added.ok).toBe(true);
    expect(added.account).toMatchObject({
      id: "jira-main",
      provider: "jira",
      auth_kind: "pat",
      secret_ref: "AKS_TRACKER_JIRA_MAIN",
    });
    expect(JSON.stringify(added)).not.toContain(token);

    const secretFile = join(config.home, "config", "secrets.env");
    const secretText = await readFile(secretFile, "utf8");
    expect(secretText).toContain(token);
    expect((await stat(secretFile)).mode & 0o777).toBe(0o600);

    const db = openDb(config);
    const rows = db.prepare("SELECT * FROM tracker_accounts").all();
    db.close();
    expect(rows[0]).toMatchObject({ id: "jira-main", secret_ref: "AKS_TRACKER_JIRA_MAIN" });
    expect(JSON.stringify(rows)).not.toContain(token);

    const status = await runKnowledge(config, { operation: "tracker_status", input: {} }) as Record<string, any>;
    expect(status.accounts[0]).toMatchObject({ id: "jira-main", secret_ref: "AKS_TRACKER_JIRA_MAIN" });
    expect(JSON.stringify(status)).not.toContain(token);

    await expect(addAccount(config, { id: "no-confirm", token, confirm: false })).rejects.toThrow(/confirm/i);
    let invalidError: Error | null = null;
    try {
      await addAccount(config, { id: "bad-url", token, baseUrl: "http://jira.example.test" });
    } catch (error) {
      invalidError = error as Error;
    }
    expect(invalidError?.message).toMatch(/https/i);
    expect(invalidError?.message).not.toContain(token);
  });

  it("reports tracker status with binding counters, links, tasks and conflicts", async () => {
    const config = await fixture();
    await seedProject(config);
    await addAccount(config);
    const bound = await bindProject(config);
    expect(bound.binding).toMatchObject({
      tracker_id: "jira-main",
      project: "BAK",
      external_project_key: "PROJ",
      direction: "both",
      import: "backlog",
    });
    await bindProject(config, { confirm: false }).then(
      () => { throw new Error("bind without confirm must fail"); },
      (error) => expect(String(error?.message ?? error)).toMatch(/confirm/i),
    );
    seedTrackerState(config);

    const status = await runKnowledge(config, { operation: "tracker_status", input: { project: "BAK" } }) as Record<string, any>;
    expect(status.accounts).toHaveLength(1);
    expect(status.bindings).toHaveLength(1);
    const binding = status.bindings[0];
    expect(binding).toMatchObject({
      project: "BAK",
      external_project_key: "PROJ",
      direction: "both",
      import: "backlog",
    });
    expect(binding.counts).toMatchObject({ pending: 1, failed: 1, conflicts: 1 });
    expect(binding.outbox).toMatchObject({ pending: 1, failed: 1 });
    expect(binding.conflicts).toBe(1);
    const link = status.links.find((entry: Record<string, any>) => entry.task_id === "BAK-1");
    expect(link).toMatchObject({
      task_id: "BAK-1",
      external_key: "PROJ-123",
      external_url: "https://jira.example.test/browse/PROJ-123",
      sync_state: "linked",
    });
    const task = status.tasks.find((entry: Record<string, any>) => entry.id === "BAK-1");
    expect(task).toMatchObject({ id: "BAK-1", status: "in_progress" });
    expect(JSON.stringify(status)).not.toContain("pat-tracker-secret-token");

    const conflicts = await runKnowledge(config, { operation: "tracker_conflicts", input: { project: "BAK" } }) as Record<string, any>;
    expect(conflicts.conflicts).toHaveLength(1);
    expect(conflicts.conflicts[0]).toMatchObject({
      task_id: "BAK-1",
      field: "description",
      status: "open",
      local_value: "Local edit",
      remote_value: "Remote edit",
    });
  });

  it("requires confirm for resolve and protects gated tasks from remote close", async () => {
    const config = await fixture();
    await seedProject(config);
    await addAccount(config);
    await bindProject(config);
    seedTrackerState(config);

    const conflicts = await runKnowledge(config, { operation: "tracker_conflicts", input: { project: "BAK" } }) as Record<string, any>;
    const conflictId = conflicts.conflicts[0].id;
    await expect(runKnowledge(config, {
      operation: "tracker_resolve",
      input: { conflictId, choice: "local", confirm: false },
    })).rejects.toThrow(/confirm/i);

    const resolved = await runKnowledge(config, {
      operation: "tracker_resolve",
      input: { conflictId, choice: "local", note: "keep local", confirm: true },
    }) as Record<string, any>;
    expect(resolved.conflict).toMatchObject({ status: "resolved", resolution: "local", note: "keep local" });
    expect(resolved.link).toMatchObject({ sync_state: "linked" });
    expect(resolved.pushed ?? resolved.push ?? null).toBeTruthy();
    expect(JSON.stringify(resolved)).not.toContain("pat-tracker-secret-token");

    const gated = await fixture();
    await seedProject(gated);
    await addAccount(gated);
    await bindProject(gated, { direction: "pull", importPolicy: "off" });
    const state = seedTrackerState(gated, {
      taskId: "BAK-2",
      externalKey: "PROJ-124",
      externalUrl: "https://jira.example.test/browse/PROJ-124",
      tddRequired: 1,
      tags: ["code"],
      status: "in_progress",
    });
    const db = openDb(gated);
    try {
      db.prepare("DELETE FROM tracker_conflicts WHERE link_id = ?").run(state.linkId);
      db.prepare(`INSERT INTO tracker_conflicts(
          link_id, field, type, base_value, local_value, remote_value, status, created_at
        ) VALUES(?, 'status', 'remote_closed', 'in_progress', 'in_progress', 'Done', 'open', ?)`)
        .run(state.linkId, Date.now());
    } finally {
      db.close();
    }
    const gatedConflicts = await runKnowledge(gated, { operation: "tracker_conflicts", input: { project: "BAK" } }) as Record<string, any>;
    const gatedConflict = gatedConflicts.conflicts.find((entry: Record<string, any>) => entry.type === "remote_closed");
    expect(gatedConflict).toBeTruthy();
    await expect(runKnowledge(gated, {
      operation: "tracker_resolve",
      input: { conflictId: gatedConflict.id, choice: "remote", confirm: true },
    })).rejects.toThrow(/gated|aks task done|remote_closed/i);
    const check = openDb(gated);
    try {
      const task = check.prepare("SELECT status FROM tasks WHERE id = 'BAK-2'").get() as { status: string };
      const conflict = check.prepare("SELECT status FROM tracker_conflicts WHERE id = ?").get(gatedConflict.id) as { status: string };
      expect(task.status).toBe("in_progress");
      expect(conflict.status).toBe("open");
    } finally {
      check.close();
    }
  });

  it("queues tracker sync without any HTTP and returns quickly", async () => {
    const config = await fixture();
    await seedProject(config);
    await addAccount(config);
    await bindProject(config);
    await prepareKnowledgeRuntime(config.runtimeDir);
    seedTrackerState(config);

    const started = Date.now();
    const result = await runKnowledge(config, {
      operation: "tracker_sync",
      input: { project: "BAK", direction: "push" },
    }) as Record<string, any>;
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result).toMatchObject({ ok: true, queued: true, status: "queued" });
    expect(result.pending).toBeGreaterThanOrEqual(1);
    expect(typeof result.jobId).toBe("number");

    const db = openDb(config);
    try {
      const job = db.prepare("SELECT kind, status, stats FROM jobs WHERE id = ?").get(result.jobId) as { kind: string; status: string; stats: string };
      expect(job.kind).toBe("aks-tracker-sync");
      expect(job.status).toBe("queued");
      expect(JSON.parse(job.stats)).toMatchObject({ queued: true, project: "BAK", direction: "push" });
    } finally {
      db.close();
    }

    // Run the adapter with global fetch poisoned: tracker_sync must not call it.
    const script = [
      'globalThis.fetch = () => { throw new Error("HTTP_FORBIDDEN_IN_TRACKER_SYNC_RPC"); };',
      `await import(${JSON.stringify(pathToFileURL(join(config.runtimeDir, "aks-adapter.mjs")).href)});`,
    ].join("\n");
    const directStart = Date.now();
    const direct = spawnSync(config.node, ["--input-type=module", "-e", script], {
      input: JSON.stringify({ operation: "tracker_sync", input: { project: "BAK", direction: "push" }, home: config.home }),
      encoding: "utf8",
      timeout: 5000,
    });
    expect(Date.now() - directStart).toBeLessThan(5000);
    expect(direct.status).toBe(0);
    expect(direct.stderr).not.toContain("HTTP_FORBIDDEN_IN_TRACKER_SYNC_RPC");
    const parsed = JSON.parse(direct.stdout.trim());
    expect(parsed).toMatchObject({ ok: true, result: { queued: true, status: "queued" } });
  });

  it("tests tracker connections against a loopback server without leaking the token", async () => {
    const config = await fixture();
    const token = "pat-loopback-secret-token-987654";
    let fail = false;
    const server = createServer((request, response) => {
      if (request.url === "/rest/api/2/myself") {
        if (fail) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ errorMessages: [`bad token ${token}`] }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ name: "bot", displayName: "Tracker Bot" }));
        return;
      }
      response.writeHead(404);
      response.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      await addAccount(config, { id: "local-jira", token, baseUrl: `http://127.0.0.1:${port}` });
      const tested = await runKnowledge(config, {
        operation: "tracker_test",
        input: { accountId: "local-jira" },
      }) as Record<string, any>;
      expect(tested).toMatchObject({
        ok: true,
        account: "local-jira",
        provider: "jira",
        user: { name: "bot", displayName: "Tracker Bot" },
      });
      expect(JSON.stringify(tested)).not.toContain(token);

      fail = true;
      let failure: Error | null = null;
      try {
        await runKnowledge(config, { operation: "tracker_test", input: { accountId: "local-jira" } });
      } catch (error) {
        failure = error as Error;
      }
      expect(failure?.message).toMatch(/401/);
      expect(failure?.message).not.toContain(token);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces role policy for read, sync and admin tracker operations", async () => {
    const config = await fixture();
    await seedProject(config);
    await addAccount(config);
    await bindProject(config);
    seedTrackerState(config);

    const verifierRead = await runKnowledge(config, {
      operation: "tracker_status",
      role: "verifier",
      input: { project: "BAK" },
    }) as Record<string, any>;
    expect(verifierRead.bindings).toHaveLength(1);
    const researcherConflicts = await runKnowledge(config, {
      operation: "tracker_conflicts",
      role: "researcher",
      input: { project: "BAK" },
    }) as Record<string, any>;
    expect(researcherConflicts.conflicts).toHaveLength(1);

    await expect(runKnowledge(config, {
      operation: "tracker_sync",
      role: "verifier",
      input: { project: "BAK" },
    })).rejects.toThrow(/read-only|not allowed/i);
    await expect(runKnowledge(config, {
      operation: "tracker_sync",
      role: "implementer",
      input: { project: "BAK" },
    })).rejects.toThrow(/not allowed/i);
    await expect(runKnowledge(config, {
      operation: "tracker_resolve",
      role: "implementer",
      input: { conflictId: 1, choice: "local", confirm: true },
    })).rejects.toThrow(/not allowed/i);
    await expect(runKnowledge(config, {
      operation: "tracker_account_add",
      role: "orchestrator",
      input: { id: "forbidden", provider: "jira", baseUrl: "https://jira.example.test", token: "x", confirm: true },
    })).rejects.toThrow(/not allowed/i);
    await expect(runKnowledge(config, {
      operation: "tracker_bind",
      role: "orchestrator",
      input: { trackerId: "jira-main", project: "BAK", externalProjectKey: "X", confirm: true },
    })).rejects.toThrow(/not allowed/i);

    const orchestratorSync = await runKnowledge(config, {
      operation: "tracker_sync",
      role: "orchestrator",
      input: { project: "BAK" },
    }) as Record<string, any>;
    expect(orchestratorSync.queued).toBe(true);
  });

  it("supports project numbering get/set with confirmation", async () => {
    const config = await fixture();
    await seedProject(config);
    await addAccount(config);
    await bindProject(config);
    seedTrackerState(config);

    const initial = await runKnowledge(config, { operation: "numbering_get", input: { project: "BAK" } }) as Record<string, any>;
    expect(initial).toMatchObject({ project: "BAK", next_number: 2, max_task_number: 1 });
    await expect(runKnowledge(config, {
      operation: "numbering_set",
      input: { project: "BAK", start: 5001, confirm: false },
    })).rejects.toThrow(/confirm/i);
    await expect(runKnowledge(config, {
      operation: "numbering_set",
      input: { project: "BAK", start: 1, confirm: true },
    })).rejects.toThrow(/highest existing task number/i);
    const changed = await runKnowledge(config, {
      operation: "numbering_set",
      input: { project: "BAK", start: 5001, confirm: true },
    }) as Record<string, any>;
    expect(changed).toMatchObject({ project: "BAK", next_number: 5001, max_task_number: 1 });
    const verifierRead = await runKnowledge(config, {
      operation: "numbering_get",
      role: "verifier",
      input: { project: "BAK" },
    }) as Record<string, any>;
    expect(verifierRead.next_number).toBe(5001);
    await expect(runKnowledge(config, {
      operation: "numbering_set",
      role: "orchestrator",
      input: { project: "BAK", start: 6000, confirm: true },
    })).rejects.toThrow(/not allowed/i);
  });

  it("e2e: queued push job is executed by tracker_sync_worker to ok and outbox done", async () => {
    const mock = await startJiraMock();
    try {
      const config = await fixture();
      await seedProject(config);
      await addAccount(config, { baseUrl: mock.baseUrl, token: "pat-e2e-secret-111" });
      await bindProject(config);
      seedTrackerState(config);
      cleanSeedState(config);

      const queued = await runKnowledge(config, {
        operation: "tracker_sync",
        input: { project: "BAK", direction: "push" },
      }) as Record<string, any>;
      expect(queued).toMatchObject({ ok: true, queued: true, status: "queued", mechanism: "background-worker" });
      expect(jobRow(config, queued.jobId).status).toBe("queued");

      const worked = await runKnowledge(config, {
        operation: "tracker_sync_worker" as never,
        input: { jobId: queued.jobId },
      }, ) as Record<string, any>;
      expect(JSON.stringify(worked)).not.toContain("pat-e2e-secret");
      const job = jobRow(config, queued.jobId);
      expect(job.status).toBe("ok");
      expect(job.statsParsed.result.done).toBeGreaterThanOrEqual(1);
      expect(mock.calls.some((c) => c.method === "PUT" && c.url.includes("/rest/api/2/issue/PROJ-123"))).toBe(true);

      const db = openDb(config);
      try {
        const rows = db.prepare("SELECT status FROM tracker_outbox WHERE operation = 'update_fields'").all() as Array<{ status: string }>;
        expect(rows[0].status).toBe("done");
      } finally { db.close(); }

      const status = await runKnowledge(config, { operation: "tracker_status", input: { project: "BAK" } }) as Record<string, any>;
      expect(Array.isArray(status.jobs)).toBe(true);
      expect(status.jobs[0]).toMatchObject({ id: queued.jobId, status: "ok" });
      expect(status.jobs[0].stats.result.done).toBeGreaterThanOrEqual(1);
    } finally {
      await mock.close();
    }
  });

  it("e2e: pull job imports a searched issue", async () => {
    const mock = await startJiraMock({
      searchIssues: [{
        id: "10099",
        key: "PROJ-999",
        fields: {
          summary: "Imported from Jira",
          description: "Remote description",
          status: { id: "1", name: "Open", statusCategory: { name: "To Do", key: "new" } },
          labels: [],
          updated: "2026-01-01T00:00:00.000+0000",
          issuetype: { name: "Task" },
        },
      }],
    });
    try {
      const config = await fixture();
      await seedProject(config);
      await addAccount(config, { baseUrl: mock.baseUrl, token: "pat-pull-secret-222" });
      await bindProject(config, { direction: "pull", importPolicy: "backlog" });

      const queued = await runKnowledge(config, {
        operation: "tracker_sync",
        input: { project: "BAK", direction: "pull" },
      }) as Record<string, any>;
      const worked = await runKnowledge(config, {
        operation: "tracker_sync_worker" as never,
        input: { jobId: queued.jobId },
      }) as Record<string, any>;
      const job = jobRow(config, queued.jobId);
      expect(job.status).toBe("ok");
      expect(job.statsParsed.result.imported).toBeGreaterThanOrEqual(1);
      expect(mock.calls.some((c) => c.url.startsWith("/rest/api/2/search"))).toBe(true);
      const db = openDb(config);
      try {
        const link = db.prepare("SELECT external_key FROM task_tracker_links WHERE external_key = 'PROJ-999'").get() as { external_key: string } | undefined;
        expect(link?.external_key).toBe("PROJ-999");
      } finally { db.close(); }
      expect(JSON.stringify(worked)).not.toContain("pat-pull-secret");
    } finally {
      await mock.close();
    }
  });

  it("e2e: dry-run job completes without HTTP and leaves outbox pending", async () => {
    const mock = await startJiraMock();
    try {
      const config = await fixture();
      await seedProject(config);
      await addAccount(config, { baseUrl: mock.baseUrl, token: "pat-dry-secret-333" });
      await bindProject(config);
      seedTrackerState(config);
      cleanSeedState(config);

      const queued = await runKnowledge(config, {
        operation: "tracker_sync",
        input: { project: "BAK", direction: "push", dryRun: true },
      }) as Record<string, any>;
      await runKnowledge(config, { operation: "tracker_sync_worker" as never, input: { jobId: queued.jobId } });
      const job = jobRow(config, queued.jobId);
      expect(job.status).toBe("ok");
      expect(mock.calls).toHaveLength(0);
      const db = openDb(config);
      try {
        const rows = db.prepare("SELECT status FROM tracker_outbox WHERE operation = 'update_fields'").all() as Array<{ status: string }>;
        expect(rows[0].status).toBe("pending");
      } finally { db.close(); }
    } finally {
      await mock.close();
    }
  });

  it("e2e: failing push records job error without token in tracker_status", async () => {
    const token = "pat-fail-secret-444";
    const mock = await startJiraMock({ putStatus: 401, token });
    try {
      const config = await fixture();
      await seedProject(config);
      await addAccount(config, { baseUrl: mock.baseUrl, token });
      await bindProject(config);
      seedTrackerState(config);
      cleanSeedState(config);

      const queued = await runKnowledge(config, {
        operation: "tracker_sync",
        input: { project: "BAK", direction: "push" },
      }) as Record<string, any>;
      await runKnowledge(config, { operation: "tracker_sync_worker" as never, input: { jobId: queued.jobId } });
      const job = jobRow(config, queued.jobId);
      // A 401 push may surface as job ok with failed counters or job error;
      // either way it must not claim clean success and must not leak token.
      expect(job.status === "error" || (job.statsParsed?.result?.failed ?? 0) >= 1 || (job.statsParsed?.result?.done ?? 0) === 0).toBe(true);
      expect(String(job.error ?? "")).not.toContain(token);
      expect(JSON.stringify(job.statsParsed)).not.toContain(token);
      const status = await runKnowledge(config, { operation: "tracker_status", input: { project: "BAK" } }) as Record<string, any>;
      expect(JSON.stringify(status)).not.toContain(token);
      expect(status.jobs[0].id).toBe(queued.jobId);
    } finally {
      await mock.close();
    }
  });

  it("e2e: queued job survives restart and drains on next worker call without jobId", async () => {
    const mock = await startJiraMock();
    try {
      const config = await fixture();
      await seedProject(config);
      await addAccount(config, { baseUrl: mock.baseUrl, token: "pat-restart-secret-555" });
      await bindProject(config);
      seedTrackerState(config);
      cleanSeedState(config);

      const queued = await runKnowledge(config, {
        operation: "tracker_sync",
        input: { project: "BAK", direction: "push" },
      }) as Record<string, any>;
      expect(jobRow(config, queued.jobId).status).toBe("queued");
      // "Restart" = a brand-new adapter invocation (runKnowledge spawns a new process).
      await runKnowledge(config, { operation: "tracker_sync_worker" as never, input: {} });
      expect(jobRow(config, queued.jobId).status).toBe("ok");
    } finally {
      await mock.close();
    }
  });

  it("keeps app.tsx free of direct network calls", async () => {
    const source = (await Promise.all(["../app.tsx", "../components/navigation.tsx", "../components/panel.tsx", "../components/modules.tsx"].map(
      path => readFile(new URL(path, import.meta.url), "utf8"),
    ))).join("\n");
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bXMLHttpRequest\b/);
    expect(source).not.toMatch(/\bWebSocket\b/);
    expect(source).not.toMatch(/\baxios\b/);
    expect(source).not.toMatch(/\bEventSource\b/);
    expect(source).not.toMatch(/\bsendBeacon\b/);
    expect(source).not.toMatch(/https?:\/\//);
    expect(source).toContain("nav.integrations");
    expect(source).toContain("tracker_status");
  });
});
