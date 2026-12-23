import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import coreBundle from "../vendor/aks-core.json";

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const TIMEOUT_MS = 30_000;
const prepared = new Map<string, Promise<void>>();

export interface KnowledgeRuntimeConfig {
  runtimeDir: string;
  /** Optional AKS_HOME override. Absent means the host's standard AKS storage. */
  home?: string;
  /** Node 22+ executable available on the target host. Defaults to this worker's Node. */
  node?: string;
  /** Host RPC timeout in milliseconds. Defaults to the 30-second BB RPC limit. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface KnowledgeRequest {
  operation:
    | "status"
    | "dashboard"
    | "remember"
    | "recall"
    | "get"
    | "forget"
    | "memory_update"
    | "memory_delete"
    | "history"
    | "tdd_status"
    | "task_done"
    | "task_record_test"
    | "task_run"
    | "task_repair"
    | "task_verify"
    | "task_coverage"
    | "task_mutation"
    | "task_check"
    | "task_start"
    | "task_set_dor"
    | "task_unblock"
    | "task_reopen"
    | "task_report"
    | "task_get"
    | "task_list"
    | "task_assign"
    | "retro"
    | "project_status"
    | "project_bind"
    | "project_rebind"
    | "project_resolve"
    | "skills_categories"
    | "skills_list"
    | "skills_search"
    | "skills_get"
    | "skills_draft"
    | "skills_sync"
    | "skills_transition"
    | "skills_router_status"
    | "skills_router_update"
    | "project_skills_list"
    | "project_skill_get"
    | "project_skill_draft"
    | "project_skill_transition"
    | "project_skills_sync"
    | "project_adopt"
    | "graph"
    | "semantic_status"
    | "semantic_update"
    | "semantic_reindex"
    | "strategy_create"
    | "strategy_list"
    | "strategy_get"
    | "plan_create"
    | "plan_list"
    | "plan_get"
    | "cycle_budget_set"
    | "cycle_start"
    | "cycle_close"
    | "cycle_list"
    | "cycle_get"
    | "cycle_status"
    | "decision_create"
    | "decision_list"
    | "decision_resolve"
    | "decision_reopen"
    | "tracker_status"
    | "tracker_conflicts"
    | "tracker_sync"
    | "tracker_resolve"
    | "tracker_bind"
    | "tracker_account_add"
    | "tracker_test"
    | "tracker_cloud_read"
    | "tracker_sync_worker"
    | "numbering_get"
    | "numbering_set";
  input?: Record<string, unknown>;
  serverId?: string;
  externalProjectId?: string;
  projectName?: string;
  aksProjectId?: string;
  threadId?: string;
  taskId?: string;
  agentId?: string;
  /** Host-verified worker role from BB thread metadata, never from model arguments. */
  role?: string;
  path?: string;
  /** File root of the thread environment (worktree/personal folder); identity stays with the binding. */
  workspacePath?: string;
  remote?: string;
  code?: string;
  domains?: string[];
}

function verifyBundle(): Record<string, string> {
  const files = (coreBundle as { files?: Record<string, string> }).files;
  const digest = (coreBundle as { digest?: string }).digest;
  const source = (coreBundle as { source?: { sha?: string; apiVersion?: number | null } }).source;
  if (!files || typeof digest !== "string") throw new Error("Bundled AKS runtime is invalid");
  if (!source || typeof source.sha !== "string" || !/^[0-9a-f]{40}$/i.test(source.sha)) {
    throw new Error("Bundled AKS runtime has no recorded source commit; re-vendor the core (npm run vendor:core <aks>)");
  }
  const apiMatch = String(files["src/aks/api.mjs"] ?? "").match(/API_VERSION\s*=\s*(\d+)/);
  if (source.apiVersion !== null && source.apiVersion !== undefined
    && (!apiMatch || Number(apiMatch[1]) !== source.apiVersion)) {
    throw new Error("Bundled AKS runtime API version does not match its recorded source metadata");
  }
  const actual = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  if (actual !== digest) throw new Error("Bundled AKS runtime failed its integrity check");
  return files;
}

export function vendoredCoreSource(): { sha: string; apiVersion: number | null } {
  const source = (coreBundle as { source?: { sha?: string; apiVersion?: number | null } }).source;
  return {
    sha: typeof source?.sha === "string" ? source.sha : "",
    apiVersion: typeof source?.apiVersion === "number" ? source.apiVersion : null,
  };
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, content, { mode: 0o600 });
    try {
      await rename(temp, path);
    } catch (error) {
      // Windows cannot atomically replace an open existing target.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST"
        && (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      await unlink(path).catch(() => {});
      await rename(temp, path);
    }
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function materialize(runtimeDir: string): Promise<void> {
  const files = verifyBundle();
  const marker: { digest: string } = coreBundle as { digest: string };
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  let upToDate = false;
  try {
    const installed = JSON.parse(await readFile(join(runtimeDir, ".vendor.json"), "utf8"));
    if (installed.digest === marker.digest) {
      upToDate = true;
      for (const [relativePath, content] of Object.entries(files)) {
        const current = await readFile(join(runtimeDir, relativePath), "utf8").catch(() => null);
        if (current !== content) {
          upToDate = false;
          break;
        }
      }
    }
  } catch {
    upToDate = false;
  }
  if (upToDate) return;

  // Materialize additively, then commit the marker only after every file is in place.
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(runtimeDir, relativePath);
    const existing = await readFile(target, "utf8").catch(() => null);
    if (existing === content) continue;
    await mkdir(join(target, ".."), { recursive: true, mode: 0o700 });
    await writeAtomic(target, content);
  }
  await writeAtomic(join(runtimeDir, ".vendor.json"), JSON.stringify({ digest: marker.digest }));
}

/** Install the vendored core on the target host without network, sudo, or global npm. */
export function prepareKnowledgeRuntime(runtimeDir: string): Promise<void> {
  let pending = prepared.get(runtimeDir);
  if (!pending) {
    pending = materialize(runtimeDir).catch((error) => {
      prepared.delete(runtimeDir);
      throw error;
    });
    prepared.set(runtimeDir, pending);
  }
  return pending;
}

export async function runKnowledge(
  config: KnowledgeRuntimeConfig,
  request: KnowledgeRequest,
): Promise<unknown> {
  await prepareKnowledgeRuntime(config.runtimeDir);
  if (config.signal?.aborted) throw new Error("AKS request was aborted");

  const node = config.node ?? process.execPath;
  const adapter = join(config.runtimeDir, "aks-adapter.mjs");
  const timeoutMs = config.timeoutMs && config.timeoutMs > 0 ? config.timeoutMs : TIMEOUT_MS;
  const timeoutLabel = timeoutMs === TIMEOUT_MS
    ? "30 seconds"
    : (timeoutMs >= 1000 ? `${timeoutMs / 1000} seconds` : `${timeoutMs}ms`);
  const payload = JSON.stringify({
    ...request,
    home: config.home,
  });

  return new Promise((resolve, reject) => {
    const child = spawn(node, [adapter], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: process.env,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let errorBytes = 0;
    let settled = false;
    let killReason: Error | null = null;

    const finish = (error: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      config.signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(value);
    };
    const stop = (error: Error) => {
      killReason ??= error;
      child.kill();
      finish(killReason);
    };
    const onAbort = () => stop(new Error("AKS request was aborted"));
    const timer = setTimeout(
      () => stop(new Error(`AKS operation timed out after ${timeoutLabel}`)),
      timeoutMs,
    );
    timer.unref?.();
    config.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (error: NodeJS.ErrnoException) => {
      finish(new Error(
        error.code === "ENOENT"
          ? `AKS runtime needs Node.js 22 or newer; executable not found: ${node}`
          : `Could not start the AKS runtime: ${error.message}`,
      ));
    });
    child.stdout.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        stop(new Error("AKS runtime produced too much output"));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errorBytes >= MAX_ERROR_BYTES) return;
      const limited = chunk.subarray(0, MAX_ERROR_BYTES - errorBytes);
      errorBytes += limited.length;
      stderr.push(limited);
    });
    child.on("close", (code) => {
      if (settled) return;
      const text = Buffer.concat(stdout).toString("utf8").trim();
      let parsed: { ok?: boolean; result?: unknown; error?: string } | null = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (parsed?.ok === true) {
        finish(null, parsed.result);
      } else if (parsed?.ok === false) {
        finish(new Error(parsed.error || "AKS runtime refused the operation"));
      } else {
        const detail = Buffer.concat(stderr).toString("utf8").trim().slice(-2000);
        finish(new Error(
          `AKS runtime failed${code === null ? "" : ` (exit ${code})`}${detail ? `: ${detail}` : ""}`,
        ));
      }
    });
    child.stdin.on("error", () => { /* process may exit before consuming input */ });
    child.stdin.end(payload);
  });
}
