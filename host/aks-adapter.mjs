import { registry } from './src/aks/registry.mjs';
import { configureModules, moduleStatus, resolveModules } from './src/aks/modules.mjs';
import { applySkillsModuleState } from './src/aks/module-lifecycle.mjs';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createKnowledgeStore } from './src/aks/api.mjs';
import { loadConfig, openMemory, transaction, readStoredConfig } from './src/aks/db.mjs';
import { paths } from './src/aks/paths.mjs';
import { agentDefinitions } from './src/aks/agents.mjs';
import { applySkillsRouter, learnSkill, linkSkillsToAgents, moveSkill, officialSkillsSearch, parseSkillFile, renderSkill, skillCategoriesView, skillRowCategory, validateSkillContent } from './src/aks/skills.mjs';
import { syncSkills } from './src/aks/sources.mjs';
import { slugify, hashText, now, redact, sha1 } from './src/aks/util.mjs';
import { defaultCode, normalizePath, projectById, projectInit, registerProject, upgradeQualityFile } from './src/aks/project.mjs';
import {
  createReport,
  getTask,
  listTasks,
  normalizeTags,
  projectNumbering,
  qualitySettings,
  reopenTask,
  retro,
  setProjectNumbering,
  setTaskDor,
  startTask,
  syncTasksFile,
  taskDor,
  taskTags,
  tddStatus,
  unblockTask,
} from './src/aks/tasks.mjs';
import {
  addTrackerAccount,
  bindTrackerProject,
  getTrackerAccount,
  publicTrackerAccount,
  trackerStatus,
} from './src/aks/integrations/tracker.mjs';
import { listTrackerConflicts, resolveTrackerConflict } from './src/aks/integrations/conflicts.mjs';
import {
  validateAuthKind,
  validateBaseUrl,
  validateSecretRef,
  writeSecrets,
} from './src/aks/integrations/config.mjs';
import { KNOWN_PROVIDERS } from './src/aks/integrations/adapter.mjs';
import { readTrackerCloudObject, verifyTrackerAccount } from './src/aks/integrations/registry.mjs';
import { runQueuedTrackerSyncJob, runQueuedTrackerSyncJobs } from './src/aks/integrations/sync.mjs';

// Host-side worker role policy. BB thread metadata is trusted host context;
// model arguments never carry a role. Verifier/researcher are read-only for
// memory and only the separate verification call writes a verdict.
const ROLE_READ_OPERATIONS = [
  'status', 'dashboard', 'graph', 'semantic_status',
  'recall', 'get', 'history', 'project_status', 'tdd_status',
  'task_get', 'task_list', 'retro',
  'skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_router_status',
  'project_skills_list', 'project_skill_get',
  'strategy_list', 'strategy_get', 'plan_list', 'plan_get',
  'cycle_list', 'cycle_get', 'cycle_status', 'decision_list',
  'tracker_status', 'tracker_conflicts', 'numbering_get',
];
const ORCHESTRATOR_OPERATIONS = new Set([
  ...ROLE_READ_OPERATIONS,
  'remember', 'forget', 'skills_draft', 'skills_transition', 'skills_sync', 'skills_router_update',
  'project_skill_draft', 'project_skill_transition', 'project_skills_sync',
  'project_adopt', 'project_bind', 'project_rebind', 'project_reconcile', 'project_resolve',
  'task_start', 'task_set_dor', 'task_assign', 'task_report', 'task_repair',
  'task_unblock', 'task_reopen', 'task_done',
  'cycle_start', 'cycle_close',
  'decision_create', 'decision_resolve', 'decision_reopen',
  'tracker_sync', 'tracker_resolve',
]);
const ROLE_OPERATION_POLICY = {
  strategist: new Set([...ORCHESTRATOR_OPERATIONS, 'strategy_create', 'plan_create']),
  orchestrator: ORCHESTRATOR_OPERATIONS,
  planner: new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget',
    'plan_create', 'task_start', 'task_set_dor', 'task_assign',
    'cycle_start', 'cycle_close',
    'decision_create',
  ]),
  'test-writer': new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget', 'task_record_test', 'task_run', 'project_skill_draft',
  ]),
  implementer: new Set([
    ...ROLE_READ_OPERATIONS,
    'remember', 'forget', 'task_record_test', 'task_run', 'task_coverage', 'task_mutation',
    'task_check', 'task_report', 'project_skill_draft',
  ]),
  verifier: new Set([...ROLE_READ_OPERATIONS, 'task_verify']),
  researcher: new Set([...ROLE_READ_OPERATIONS]),
};

function assertRoleAllowsOperation(role, operation) {
  if (!role) return;
  const allowed = ROLE_OPERATION_POLICY[role];
  if (!allowed) return;
  if (allowed.has(operation)) return;
  const readOnly = role === 'verifier' || role === 'researcher';
  const message = readOnly
    ? `AKS role ${role} is read-only for code and memory; operation ${operation} is not allowed`
    : `AKS role ${role} is not allowed to perform operation ${operation}`;
  throw new Error(message + (role === 'verifier' ? '; use aks_task_verify for the verdict.' : '.'));
}

async function readStdin() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) throw new Error('Input is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

function databaseDiskSize(file) {
  return fileSize(file) + fileSize(`${file}-wal`) + fileSize(`${file}-shm`);
}

function timestamp(value) {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseDomains(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function projectBrief(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    code: row.code ?? null,
    path: row.path ?? null,
    remote: row.remote ?? null,
    domains: parseDomains(row.domains),
  };
}

function isWorktreeProjectPath(value) {
  const normalized = String(value ?? '').replaceAll('\\', '/');
  return /(?:^|\/)\.bb\/plugins\/[^/]*worktree[^/]*\//u.test(normalized)
    || /(?:^|\/)\.bb\/plugins\/[^/]+\/host-data\/workspaces\/thr_[^/]+(?:\/|$)/u.test(normalized)
    || /(?:^|\/)worktrees\/thr_[^/]+(?:\/|$)/u.test(normalized)
    || /(?:^|\/)workspaces\/thr_[^/]+(?:\/|$)/u.test(normalized);
}

function duplicateProjectMap(rows) {
  const active = rows.filter((row) => (
    row && !String(row.id ?? '').startsWith('legacy_') && !row.archived_at
  ));
  const samePath = (a, b) => Boolean(a.path && b.path && a.path === b.path);
  const remoteOf = (row) => String(row.remote ?? '').trim().toLowerCase().replace(/\.git$/u, '');
  const sameRemote = (a, b) => {
    const ra = remoteOf(a);
    return Boolean(ra && ra === remoteOf(b));
  };
  const sameName = (a, b) => {
    const na = String(a.name ?? '').trim().toLowerCase();
    return Boolean(na && na === String(b.name ?? '').trim().toLowerCase());
  };
  const isDuplicatePair = (a, b) => {
    if (samePath(a, b) || sameRemote(a, b)) return true;
    // A transient git-worktree copy or a record without a path is a duplicate
    // of its source project by name; two real projects with different paths
    // that merely share a name are not.
    return sameName(a, b)
      && (isWorktreeProjectPath(a.path) || isWorktreeProjectPath(b.path) || !a.path || !b.path);
  };
  const result = new Map();
  for (const row of active) {
    const duplicates = [];
    for (const other of active) {
      if (other.id === row.id || !isDuplicatePair(row, other)) continue;
      duplicates.push({
        id: other.id,
        name: other.name,
        code: other.code ?? null,
        path: other.path ?? null,
        archived_at: other.archived_at ?? null,
      });
    }
    if (duplicates.length) result.set(row.id, duplicates);
  }
  return result;
}

function projectRowsForDuplicates(db) {
  let rows = [];
  try {
    rows = db.prepare('SELECT id, name, code, path, remote, domains, archived_at FROM projects').all();
  } catch {
    rows = db.prepare('SELECT id, name, code, path, remote, domains FROM projects').all();
  }
  return rows.filter((row) => !row.archived_at);
}

function qualityGateState(quality) {
  return {
    tdd: Boolean(quality?.tdd?.configured && quality.tdd.enabled !== false && quality.tdd.required !== false),
    dor: Boolean(quality?.dor?.configured && quality.dor.enabled !== false),
    dod: Boolean(quality?.dod?.configured && quality.dod.enabled !== false),
    qualityGates: Array.isArray(quality?.quality_gates) ? quality.quality_gates : [],
  };
}

function isProjectAdopted(root, quality) {
  if (!root || !quality?.exists) return false;
  const gates = qualityGateState(quality);
  return Boolean(
    gates.tdd && gates.dor && gates.dod
      && fs.existsSync(nodePath.join(root, '.ai', 'INDEX.md'))
      && fs.existsSync(nodePath.join(root, 'AGENTS.md')),
  );
}

function projectHealth(row, duplicates = []) {
  let quality = null;
  if (row.path) {
    try { quality = qualitySettings(row.path); } catch { quality = null; }
  }
  const warnings = [];
  if (!row.path) {
    warnings.push(`AKS project ${row.id} has no path. Bind BB project source path or run aks project init --code ABC in the project directory.`);
  }
  if (!row.code) warnings.push(`AKS project ${row.id} has no code; task IDs are unavailable.`);
  if (!quality?.exists) {
    warnings.push(row.path ? 'quality.yml not found (.ai/quality.yml)' : 'quality gates unavailable: project has no path');
  }
  if (duplicates.length) {
    warnings.push(`Duplicate AKS project with ${duplicates.map((entry) => entry.id).join(', ')}`);
  }
  return {
    hasPath: Boolean(row.path),
    hasCode: Boolean(row.code),
    hasQualityFile: Boolean(quality?.exists),
    qualityFile: quality?.exists ? quality.file : null,
    adopted: isProjectAdopted(row.path, quality),
    gates: qualityGateState(quality),
    duplicate: duplicates.length > 0,
    duplicates,
    warnings,
  };
}

function pathlessError(project) {
  return new Error(
    `AKS project ${project?.id ?? 'unknown'} has no path. Bind BB project source path or run aks project init --code ABC in the project directory.`,
  );
}

function readDashboard(home) {
  const p = paths({ home });
  const config = loadConfig(p);
  const db = new DatabaseSync(p.memoryDb, { readOnly: true });
  try {
    const rawProjectRows = db.prepare(`
      SELECT id, name, code, path, remote, domains, created_at, last_seen, archived_at
      FROM projects
    `).all();
    const projectRows = rawProjectRows.filter((row) => !row.archived_at);
    const bindingRows = db.prepare(`
      SELECT server_id, external_project_id, project_id FROM integration_projects
    `).all();
    const memoryStatusRows = db.prepare(`SELECT status, COUNT(*) AS count FROM memories GROUP BY status`).all();
    const memoryTypeRows = db.prepare(`SELECT type, COUNT(*) AS count FROM memories GROUP BY type ORDER BY count DESC`).all();
    const memoryScopeRows = db.prepare(`SELECT scope, COUNT(*) AS count FROM memories GROUP BY scope ORDER BY count DESC`).all();
    const memoryAgg = db.prepare(`
      SELECT project_id, status, COUNT(*) AS count, MAX(updated_at) AS last
      FROM memories GROUP BY project_id, status
    `).all();
    const recentMemories = db.prepare(`
      SELECT id, project_id, scope, type, key, title, body, status, confidence, revision, source, updated_at
      FROM memories ORDER BY updated_at DESC LIMIT 150
    `).all();
    const taskStatusRows = db.prepare(`SELECT status, COUNT(*) AS count FROM tasks GROUP BY status`).all();
    const taskAgg = db.prepare(`
      SELECT project_id, status, COUNT(*) AS count, MAX(updated_at) AS last
      FROM tasks GROUP BY project_id, status
    `).all();
    const taskRows = db.prepare(`
      SELECT t.id, t.project_id, p.name AS project_name, p.code AS project_code,
             t.description, t.status, t.score, t.quality_level, t.report_path,
             t.created_at, t.updated_at, t.closed_at
      FROM tasks t JOIN projects p ON p.id = t.project_id
      ORDER BY t.updated_at DESC LIMIT 1000
    `).all();
    const skillRows = db.prepare(`
      SELECT name, status, scope, origin, description, usage_count, success_count,
             failure_count, last_used, updated_at
      FROM skills ORDER BY updated_at DESC LIMIT 500
    `).all();
    let projectSkillRows = [];
    try {
      const hasProjectSkills = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_skills'").get();
      if (hasProjectSkills) {
        projectSkillRows = db.prepare(`
          SELECT ps.id, ps.project_id, ps.name, ps.status, ps.origin, ps.description,
                 ps.path, ps.created_at, ps.updated_at, p.name AS project_name
          FROM project_skills ps LEFT JOIN projects p ON p.id = ps.project_id
          ORDER BY ps.updated_at DESC LIMIT 500
        `).all();
      }
    } catch { projectSkillRows = []; }

    const duplicatesById = duplicateProjectMap(projectRows);
    const projectMap = new Map();
    for (const row of projectRows) {
      const entry = {
        id: row.id,
        name: row.name,
        code: row.code ?? null,
        path: row.path ?? null,
        remote: row.remote ?? null,
        domains: parseDomains(row.domains),
        memoryCount: 0,
        memoryActive: 0,
        memoryProposed: 0,
        taskCount: 0,
        taskByStatus: {},
        lastMemoryAt: null,
        lastTaskAt: null,
        updatedAt: null,
        bindings: [],
        health: projectHealth(row, duplicatesById.get(row.id) ?? []),
      };
      projectMap.set(row.id, entry);
    }
    for (const binding of bindingRows) {
      const project = projectMap.get(binding.project_id);
      if (project) {
        project.bindings.push({
          serverId: binding.server_id,
          externalProjectId: binding.external_project_id,
        });
      }
    }
    for (const row of memoryAgg) {
      const project = projectMap.get(row.project_id);
      if (!project) continue;
      const count = Number(row.count) || 0;
      project.memoryCount += count;
      if (row.status === 'active') project.memoryActive += count;
      if (row.status === 'proposed') project.memoryProposed += count;
      const last = timestamp(row.last);
      if (last !== null) project.lastMemoryAt = Math.max(project.lastMemoryAt ?? 0, last);
    }
    for (const row of taskAgg) {
      const project = projectMap.get(row.project_id);
      if (!project) continue;
      const count = Number(row.count) || 0;
      project.taskCount += count;
      project.taskByStatus[row.status] = (project.taskByStatus[row.status] || 0) + count;
      const last = timestamp(row.last);
      if (last !== null) project.lastTaskAt = Math.max(project.lastTaskAt ?? 0, last);
    }
    const projects = [...projectMap.values()].map((project) => ({
      ...project,
      updatedAt: Math.max(project.lastMemoryAt ?? 0, project.lastTaskAt ?? 0) || null,
    }));

    const memoryCounts = new Map(memoryStatusRows.map((row) => [row.status, Number(row.count) || 0]));
    const taskCounts = new Map(taskStatusRows.map((row) => [row.status, Number(row.count) || 0]));
    const skillCounts = new Map();
    for (const row of [...skillRows, ...projectSkillRows]) {
      skillCounts.set(row.status, (skillCounts.get(row.status) || 0) + 1);
    }
    const memoryTotal = [...memoryCounts.values()].reduce((sum, value) => sum + value, 0);
    const taskTotal = [...taskCounts.values()].reduce((sum, value) => sum + value, 0);

    let history = { sessions: 0, turns: 0, lastTurnAt: null };
    try {
      if (fs.existsSync(p.historyDb)) {
        const historyDb = new DatabaseSync(p.historyDb, { readOnly: true });
        try {
          const sessions = historyDb.prepare('SELECT COUNT(*) AS c FROM sessions').get();
          const turns = historyDb.prepare('SELECT COUNT(*) AS c, MAX(ts) AS last FROM turns').get();
          history = {
            sessions: Number(sessions?.c) || 0,
            turns: Number(turns?.c) || 0,
            lastTurnAt: timestamp(turns?.last),
          };
        } finally {
          historyDb.close();
        }
      }
    } catch { /* history database is optional */ }

    const memoryDbBytes = databaseDiskSize(p.memoryDb);
    const historyDbBytes = databaseDiskSize(p.historyDb);
    const projectName = (id) => projectMap.get(id)?.name ?? null;

    return {
      storage: {
        memoryDb: p.memoryDb,
        historyDb: p.historyDb,
        memoryDbBytes,
        historyDbBytes,
        totalBytes: memoryDbBytes + historyDbBytes,
      },
      config: {
        language: String(config.language ?? 'ru'),
        semantic: Boolean(config.semantic?.enabled ?? config.semantic),
        retentionDays: Number(config.retentionDays ?? 180),
        recallLimit: Number(config.recall?.limit ?? 5),
        recallMaxTokens: Number(config.recall?.maxTokens ?? 600),
        historyLimit: Number(config.history?.limit ?? 5),
        historyMaxTokens: Number(config.history?.maxTokens ?? 800),
        projectsRoot: String(config.projectsRoot ?? '~/Projects'),
        mcp: Boolean(config.mcp),
        agents: Array.isArray(config.agents) ? config.agents.map(String) : [],
      },
      counts: {
        projects: projects.length,
        projectsActive: projects.filter((project) => Boolean(project.code) || project.memoryCount > 0 || project.taskCount > 0).length,
        projectsCoded: projects.filter((project) => Boolean(project.code)).length,
        memories: memoryTotal,
        memoriesActive: memoryCounts.get('active') || 0,
        memoriesProposed: memoryCounts.get('proposed') || 0,
        memoriesDisputed: memoryCounts.get('disputed') || 0,
        memoriesArchived: (memoryCounts.get('archived') || 0) + (memoryCounts.get('superseded') || 0),
        tasks: taskTotal,
        tasksByStatus: Object.fromEntries(taskCounts),
        skills: skillRows.length + projectSkillRows.length,
        skillsActive: skillCounts.get('active') || 0,
        skillsDraft: skillCounts.get('draft') || 0,
      },
      history,
      memoryTypes: memoryTypeRows.map((row) => ({ type: row.type, count: Number(row.count) || 0 })),
      memoryScopes: memoryScopeRows.map((row) => ({ scope: row.scope, count: Number(row.count) || 0 })),
      projects,
      tasks: taskRows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        projectCode: row.project_code ?? null,
        description: row.description,
        status: row.status,
        score: row.score ?? null,
        qualityLevel: row.quality_level ?? null,
        reportPath: row.report_path ?? null,
        createdAt: timestamp(row.created_at),
        updatedAt: timestamp(row.updated_at),
        closedAt: timestamp(row.closed_at),
      })),
      memories: recentMemories.map((row) => ({
        id: Number(row.id),
        projectId: row.project_id ?? null,
        projectName: row.project_id ? projectName(row.project_id) : null,
        scope: row.scope,
        type: row.type,
        key: row.key,
        title: row.title,
        body: row.body ?? '',
        status: row.status,
        confidence: Number(row.confidence),
        revision: Number(row.revision),
        source: row.source ?? null,
        updatedAt: timestamp(row.updated_at) ?? 0,
      })),
      skills: [
        ...skillRows.map((row) => ({
          name: row.name,
          status: row.status,
          scope: row.scope,
          origin: row.origin,
          description: row.description ?? '',
          category: skillRowCategory(row),
          usageCount: Number(row.usage_count) || 0,
          successCount: Number(row.success_count) || 0,
          failureCount: Number(row.failure_count) || 0,
          lastUsedAt: timestamp(row.last_used),
          updatedAt: timestamp(row.updated_at) ?? 0,
        })),
        ...projectSkillRows.map((row) => ({
          name: row.name,
          status: row.status,
          scope: 'project',
          origin: row.origin,
          description: row.description ?? '',
          category: skillRowCategory(row),
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: timestamp(row.updated_at) ?? 0,
          projectId: row.project_id ?? null,
          projectName: row.project_name ?? projectMap.get(row.project_id)?.name ?? null,
          path: row.path ?? null,
        })),
      ],
    };
  } finally {
    db.close();
  }
}

function skillView(row) {
  return {
    name: row.name,
    status: row.status,
    scope: row.scope,
    origin: row.origin,
    description: row.description ?? '',
    category: skillRowCategory(row),
    version: row.version ?? null,
    sourceUrl: row.source_url ?? null,
    usageCount: Number(row.usage_count) || 0,
    successCount: Number(row.success_count) || 0,
    failureCount: Number(row.failure_count) || 0,
    lastUsedAt: timestamp(row.last_used),
    updatedAt: timestamp(row.updated_at) ?? 0,
    locked: Boolean(row.locked),
    path: row.path ?? null,
  };
}

function userHomeFor(request) {
  const input = request.input ?? {};
  const explicit = typeof input.bbHome === 'string' && input.bbHome.trim() ? input.bbHome.trim() : null;
  return explicit || process.env.AKS_BB_HOME || process.env.AKS_USER_HOME || os.homedir();
}

function handleSkills(request) {
  const p = paths({ home: request.home || undefined });
  const input = request.input ?? {};
  const writable = ['skills_draft', 'skills_transition', 'skills_sync', 'skills_router_update'].includes(request.operation);
  const db = openMemory({ p, readOnly: !writable });
  const configuredTargets = () => {
    const config = loadConfig(p);
    const userHome = userHomeFor(request);
    const defs = agentDefinitions(userHome);
    const targetDirs = [];
    for (const agent of config.agents ?? []) {
      const def = defs[agent];
      if (def?.skills) for (const dir of def.skills) targetDirs.push(dir);
    }
    // BB reads global skills from its own catalog; keep it in sync even when
    // config.agents is empty.
    for (const dir of defs.bb?.skills ?? []) targetDirs.push(dir);
    return [...new Set(targetDirs)];
  };
  const linkToConfiguredAgents = () => {
    const unique = configuredTargets();
    if (!unique.length) return [];
    return linkSkillsToAgents(db, p, unique.map((dir) => ({ path: dir })), { dryRun: false });
  };
  try {
    switch (request.operation) {
      case 'skills_categories':
      case 'skills_router_status':
        return skillCategoriesView(db, { p });
      case 'skills_router_update': {
        const enabled = input.enabled === true;
        const targets = configuredTargets().map((dir) => ({ path: dir }));
        const report = applySkillsRouter(db, p, targets, { enabled, dryRun: Boolean(input.dryRun) });
        return report;
      }
      case 'skills_list': {
        const rows = db.prepare('SELECT * FROM skills ORDER BY status, name').all();
        const wanted = input.category ? String(input.category) : null;
        const visible = (input.all === true ? rows : rows.filter((row) => row.status === 'active'))
          .map(skillView)
          .filter((row) => !wanted || row.category === wanted);
        return { skills: visible };
      }
      case 'skills_search': {
        const query = String(input.query ?? '').trim().toLowerCase();
        const wanted = input.category ? String(input.category) : null;
        const rows = db.prepare("SELECT * FROM skills WHERE status = 'active' ORDER BY name").all();
        const local = rows
          .map(skillView)
          .filter((row) => !wanted || row.category === wanted)
          .filter((row) => !query || `${row.name} ${row.description ?? ''} ${row.category}`.toLowerCase().includes(query));
        let online = null;
        if (input.online === true) {
          online = officialSkillsSearch(String(input.query ?? ''), { offline: false });
        }
        return { query: String(input.query ?? ''), local, online };
      }
      case 'skills_get': {
        const name = slugify(input.name);
        if (!name) throw new Error('Skill name is required');
        let row = db.prepare("SELECT * FROM skills WHERE name = ? AND status = 'active'").get(name);
        if (!row && input.includeDraft === true) {
          row = db.prepare("SELECT * FROM skills WHERE name = ? AND status = 'draft'").get(name);
        }
        if (!row) return null;
        const content = fs.readFileSync(row.path, 'utf8');
        const parsed = parseSkillFile(row.path);
        return { skill: skillView(row), content: parsed?.raw ?? content };
      }
      case 'skills_draft': {
        const result = learnSkill(db, p, {
          name: input.name,
          description: input.description,
          body: input.body,
          draft: true,
          source: input.source ?? 'bb',
        });
        return result;
      }
      case 'skills_sync': {
        const report = syncSkills(db, p, {
          dryRun: Boolean(input.dryRun),
          offline: Boolean(input.offline),
          update: Boolean(input.update),
        });
        if (!input.dryRun) {
          report.linked = linkToConfiguredAgents();
        }
        return report;
      }
      case 'skills_transition': {
        const name = slugify(input.name);
        if (!name) throw new Error('Skill name is required');
        const action = input.action;
        const target = action === 'promote' ? 'active' : action === 'archive' ? 'archived' : null;
        if (!target) throw new Error('action must be promote or archive');
        const moved = moveSkill(db, p, name, target, { dryRun: Boolean(input.dryRun) });
        if (moved.error) throw new Error(`${name}: ${moved.error}`);
        if (target === 'active' && !input.dryRun) moved.linked = linkToConfiguredAgents();
        return moved;
      }
      default:
        throw new Error(`Unsupported skills operation: ${request.operation}`);
    }
  } finally {
    db.close();
  }
}


function tableExists(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch {
    return false;
  }
}

function ensureProjectSkillsTable(db) {
  if (tableExists(db, 'project_skills')) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
      origin TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('agent', 'user')),
      path TEXT NOT NULL,
      hash TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (project_id, name)
    );
    CREATE INDEX IF NOT EXISTS project_skills_project_idx ON project_skills(project_id, status);
    CREATE INDEX IF NOT EXISTS project_skills_name_idx ON project_skills(name);
  `);
}

function projectSkillRow(db, project, name) {
  if (!tableExists(db, 'project_skills')) return null;
  return db.prepare('SELECT * FROM project_skills WHERE project_id = ? AND name = ?').get(project.id, name) ?? null;
}

function scopeSkillRow(row, scope) {
  return row ? { ...row, scope } : null;
}

function projectSkillsDir(project) {
  if (!project?.path) {
    throw new Error(`AKS project ${project?.id ?? '—'} has no path. Bind the project source path or run aks project init --code ${project?.code ?? 'ABC'} in the project directory.`);
  }
  return nodePath.join(project.path, '.agents', 'skills');
}

function findGlobalSkillConflict(db, name, p = null) {
  const row = db.prepare("SELECT * FROM skills WHERE name = ? AND status IN ('draft', 'active')").get(name);
  if (row) return row;
  if (p) {
    for (const dir of [p.activeSkillsDir, p.draftSkillsDir]) {
      if (dir && fs.existsSync(nodePath.join(dir, name))) {
        return { name, path: nodePath.join(dir, name, 'SKILL.md'), status: 'active', origin: 'file' };
      }
    }
  }
  return null;
}

function assertNoGlobalSkillConflict(db, name, p = null) {
  if (findGlobalSkillConflict(db, name, p)) throw new Error('Skill name conflicts with global skill');
}

function fallbackProjectSkillsList(db, project, input, p) {
  const all = input?.all === true;
  const globalRows = all
    ? db.prepare('SELECT * FROM skills ORDER BY status, name').all()
    : db.prepare("SELECT * FROM skills WHERE status IN ('draft', 'active') ORDER BY status, name").all();
  const projectRows = tableExists(db, 'project_skills')
    ? (all
      ? db.prepare('SELECT * FROM project_skills WHERE project_id = ? ORDER BY status, name').all(project.id)
      : db.prepare("SELECT * FROM project_skills WHERE project_id = ? AND status IN ('draft', 'active') ORDER BY status, name").all(project.id))
    : [];
  const global = globalRows.map((row) => scopeSkillRow(row, 'global'));
  const scopedProject = projectRows.map((row) => scopeSkillRow(row, 'project'));
  const globalByName = new Map(global.filter((row) => ['draft', 'active'].includes(row.status)).map((row) => [row.name, row]));
  const conflicts = [];
  for (const row of scopedProject) {
    if (!['draft', 'active'].includes(row.status)) continue;
    const fallback = p ? findGlobalSkillConflict(db, row.name, p) : null;
    const match = globalByName.get(row.name) ?? (fallback ? scopeSkillRow({ ...fallback, id: null, description: null, updated_at: null, created_at: null }, 'global') : null);
    if (match) {
      conflicts.push({
        name: row.name,
        global: { id: match.id ?? null, status: match.status, path: match.path ?? null },
        project: { id: row.id, status: row.status, path: row.path },
      });
    }
  }
  const effective = [
    ...global.filter((row) => row.status === 'active'),
    ...scopedProject.filter((row) => row.status === 'active'),
  ].sort((a, b) => String(a.scope).localeCompare(String(b.scope)) || String(a.name).localeCompare(String(b.name)));
  return { global, project: scopedProject, effective, conflicts };
}

function fallbackProjectSkillGet(db, project, input, p) {
  const slug = slugify(String(input?.name ?? '').trim());
  if (!slug) throw new Error('Skill name is required');
  const own = projectSkillRow(db, project, slug);
  const global = db.prepare('SELECT * FROM skills WHERE name = ?').get(slug) ?? null;
  const activeGlobal = global && ['draft', 'active'].includes(global.status) ? global : null;
  if (own && own.status !== 'archived' && activeGlobal) throw new Error('Skill name conflicts with global skill');
  if (own && (own.status !== 'archived' || !global)) {
    let content = null;
    try { content = fs.readFileSync(own.path, 'utf8'); } catch { content = null; }
    if (content === null) throw new Error(`Skill file not found: ${own.path}`);
    return { scope: 'project', skill: scopeSkillRow(own, 'project'), content };
  }
  if (global) {
    let content = '';
    try { content = fs.readFileSync(global.path, 'utf8'); } catch { content = ''; }
    return { scope: 'global', skill: scopeSkillRow(global, 'global'), content };
  }
  const unresolved = p ? findGlobalSkillConflict(db, slug, p) : null;
  if (unresolved) {
    let content = '';
    try { content = fs.readFileSync(unresolved.path, 'utf8'); } catch { content = ''; }
    return { scope: 'global', skill: scopeSkillRow(unresolved, 'global'), content };
  }
  throw new Error(`Skill not found: ${slug}`);
}

function fallbackProjectSkillDraft(db, project, input, p) {
  const rawName = String(input?.name ?? '').trim();
  if (!rawName) throw new Error('name: required');
  const slug = slugify(rawName);
  const description = String(input?.description ?? '').trim();
  const body = String(input?.body ?? '').trim();
  const errors = validateSkillContent({ name: slug, description, body });
  if (errors.length) throw new Error(errors.join('; '));
  assertNoGlobalSkillConflict(db, slug, p);
  ensureProjectSkillsTable(db);
  const dir = projectSkillsDir(project);
  const file = nodePath.join(dir, slug, 'SKILL.md');
  const content = renderSkill({ name: slug, description, body });
  const existed = Boolean(projectSkillRow(db, project, slug));
  fs.mkdirSync(nodePath.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
  const timestamp = now();
  const hash = sha1(content);
  const existing = projectSkillRow(db, project, slug);
  if (existing) {
    db.prepare(`UPDATE project_skills SET description = ?, status = 'draft', origin = 'agent', path = ?, hash = ?, updated_at = ?
      WHERE id = ?`).run(description, file, hash, timestamp, existing.id);
  } else {
    db.prepare(`INSERT INTO project_skills(project_id, name, description, status, origin, path, hash, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(project.id, slug, description, 'draft', 'agent', file, hash, timestamp, timestamp);
  }
  return { skill: scopeSkillRow(projectSkillRow(db, project, slug), 'project'), existed, source: input?.source ?? 'agent' };
}

function fallbackProjectSkillTransition(db, project, input, p) {
  const slug = slugify(String(input?.name ?? '').trim());
  if (!slug) throw new Error('Skill name is required');
  const action = String(input?.action ?? '').trim().toLowerCase();
  if (!['promote', 'archive'].includes(action)) throw new Error("Action must be 'promote' or 'archive'");
  ensureProjectSkillsTable(db);
  const row = projectSkillRow(db, project, slug);
  if (!row) throw new Error(`Project skill not found: ${slug}`);
  if (action === 'promote') {
    assertNoGlobalSkillConflict(db, slug, p);
    if (row.status === 'archived') throw new Error(`Archived project skill must be drafted again before promote: ${slug}`);
    if (!fs.existsSync(row.path)) throw new Error(`Skill file not found: ${row.path}`);
    db.prepare("UPDATE project_skills SET status = 'active', updated_at = ? WHERE id = ?").run(now(), row.id);
  } else {
    db.prepare("UPDATE project_skills SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), row.id);
  }
  return scopeSkillRow(projectSkillRow(db, project, slug), 'project');
}

function fallbackProjectSkillsSync(db, project, input, p) {
  ensureProjectSkillsTable(db);
  const dir = projectSkillsDir(project);
  const dryRun = Boolean(input?.dryRun);
  const report = { dir, removedSymlinks: [], registered: [], updated: [], removed: [], dryRun };
  if (!fs.existsSync(dir)) {
    const rows = db.prepare('SELECT * FROM project_skills WHERE project_id = ?').all(project.id);
    if (!dryRun && rows.length) db.prepare('DELETE FROM project_skills WHERE project_id = ?').run(project.id);
    report.removed = rows.map((row) => row.name);
    return report;
  }
  const activeRoot = p?.activeSkillsDir ? nodePath.resolve(p.activeSkillsDir) : null;
  const seen = new Set();
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = nodePath.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(full); } catch { /* ignore */ }
      const resolved = target ? nodePath.resolve(nodePath.dirname(full), target) : null;
      if (resolved && activeRoot && (resolved === activeRoot || resolved.startsWith(`${activeRoot}${nodePath.sep}`))) {
        if (!dryRun) fs.unlinkSync(full);
        report.removedSymlinks.push(entry.name);
      }
      continue;
    }
    if (!entry.isDirectory()) continue;
    const file = nodePath.join(full, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const parsed = parseSkillFile(file);
    if (!parsed) continue;
    const rawName = String(parsed.meta?.name ?? entry.name).trim();
    const name = slugify(rawName);
    if (!name) continue;
    seen.add(name);
    const description = String(parsed.meta?.description ?? '').trim();
    const hash = sha1(parsed.raw);
    const existing = projectSkillRow(db, project, name);
    if (existing) {
      if (existing.path !== file || existing.description !== description || existing.hash !== hash) {
        if (!dryRun) {
          db.prepare('UPDATE project_skills SET path = ?, description = ?, hash = ?, updated_at = ? WHERE id = ?')
            .run(file, description, hash, now(), existing.id);
        }
        report.updated.push(name);
      }
    } else {
      if (!dryRun) {
        const timestamp = now();
        db.prepare(`INSERT INTO project_skills(project_id, name, description, status, origin, path, hash, created_at, updated_at)
          VALUES(?,?,?,?,?,?,?,?,?)`).run(project.id, name, description, 'active', 'user', file, hash, timestamp, timestamp);
      }
      report.registered.push(name);
    }
  }
  const rows = db.prepare('SELECT * FROM project_skills WHERE project_id = ?').all(project.id);
  for (const row of rows) {
    if (!fs.existsSync(row.path) || (String(row.path).startsWith(dir) && !seen.has(row.name))) {
      if (!dryRun) db.prepare('DELETE FROM project_skills WHERE id = ?').run(row.id);
      report.removed.push(row.name);
    }
  }
  return report;
}

const PROJECT_SKILL_TOPICS = [
  {
    id: 'deploy',
    name: 'project-deploy',
    title: 'деплой и релиз',
    description: 'Use when deploying or releasing the project safely',
    pattern: /(депло|deploy|релиз|release|выкат|production)/iu,
    steps: [
      'Проверь ветку, изменения и результаты обязательных тестов.',
      'Собери проект и выполни проверки из package.json или composer.json.',
      'Проверь миграции, резервные копии и конфигурацию окружения.',
      'Выполни деплой и проверь ключевые сценарии после выката.',
    ],
  },
  {
    id: 'tdd',
    name: 'project-tdd',
    title: 'TDD-цикл задач',
    description: 'Use when implementing code tasks with AKS TDD quality gates',
    pattern: /(tdd|red[- ]green|failing test|падающ\w* тест|quality\.yml)/iu,
    steps: [
      'Зафиксируй падающий тест до изменения production-кода.',
      'Сделай минимальное изменение, чтобы тест стал проходить.',
      'Проверь покрытие и мутационную устойчивость, если это требуется.',
      'Заполни отчёт и передай задачу независимому верификатору.',
    ],
  },
  {
    id: 'bug',
    name: 'project-bug-diagnostics',
    title: 'диагностика ошибок',
    description: 'Use when diagnosing bugs, failures or unexpected behavior',
    pattern: /(баг|ошибк|не работает|падает|краш|debug|диагност|trace|stack trace)/iu,
    steps: [
      'Воспроизведи проблему и зафиксируй точный сценарий и логи.',
      'Локализуй причину до минимального участка кода или конфигурации.',
      'Добавь регрессионный тест и исправь причину, а не симптом.',
      'Проверь исправление и запиши выводы в AKS.',
    ],
  },
  {
    id: 'review',
    name: 'project-code-review',
    title: 'ревью кода',
    description: 'Use when reviewing code changes before merge or release',
    pattern: /(ревью|review|код-ревью|проверь код|code review)/iu,
    steps: [
      'Сверь изменения с требованиями задачи и правилами проекта.',
      'Проверь граничные случаи, безопасность и обратную совместимость.',
      'Запусти тесты и обязательные проверки проекта.',
      'Зафиксируй замечания по важности и решение о готовности.',
    ],
  },
  {
    id: 'migration',
    name: 'project-database-migration',
    title: 'миграции и база данных',
    description: 'Use when changing database schema, queries or migrations',
    pattern: /(миграц|migrat|схем\w* бд|базы данных|sql|индекс)/iu,
    steps: [
      'Опиши изменение схемы и оцени влияние на существующие данные.',
      'Подготовь обратимую миграцию и проверь её на тестовой базе.',
      'Запусти тесты запросов и проверь план выполнения тяжёлых запросов.',
      'Проверь резервное копирование и порядок отката.',
    ],
  },
  {
    id: 'frontend',
    name: 'project-frontend-ui',
    title: 'интерфейс и вёрстка',
    description: 'Use when changing frontend UI, components or styles',
    pattern: /(интерфейс|верстк|frontend|фронтенд|\bui\b|\bux\b|css|tailwind|react|компонент|кнопк|попап)/iu,
    steps: [
      'Проверь текущую структуру компонентов и дизайн-правила проекта.',
      'Учти состояния загрузки, ошибки, пустые данные и адаптивность.',
      'Проверь доступность: подписи, фокус и клавиатурную навигацию.',
      'Запусти проверки и визуально проверь ключевые сценарии.',
    ],
  },
  {
    id: 'docs',
    name: 'project-docs-update',
    title: 'документация',
    description: 'Use when updating project documentation or README',
    pattern: /(документац|readme|docs|agents\.md|mkdocs|docusaurus)/iu,
    steps: [
      'Сверь документацию с фактическим поведением кода и командами.',
      'Обнови примеры, ограничения и ссылки на связанные разделы.',
      'Проверь орфографию и единообразие терминов проекта.',
      'Убедись, что правила для агентов соответствуют изменениям.',
    ],
  },
  {
    id: 'seo',
    name: 'project-seo-audit',
    title: 'SEO и поиск',
    description: 'Use when auditing or improving search visibility',
    pattern: /(seo|яндекс|yandex|google|метрик|поисков\w* выдачи|sitemap|robots\.txt)/iu,
    steps: [
      'Собери факты из индексации, метрики и текущих страниц.',
      'Проверь robots.txt, sitemap, canonical и метаданные.',
      'Найди страницы с просевшим трафиком и причины изменений.',
      'Зафиксируй гипотезы и проверь результат после изменений.',
    ],
  },
  {
    id: 'security',
    name: 'project-security-check',
    title: 'безопасность',
    description: 'Use when reviewing security, secrets or access control',
    pattern: /(безопасн|security|секрет|токен|парол|уязвим|auth|авторизац)/iu,
    steps: [
      'Проверь границы доступа, валидацию входных данных и права.',
      'Убедись, что секреты и персональные данные не попадают в логи.',
      'Проверь зависимости и известные уязвимости.',
      'Для чувствительных изменений запроси проверку человеком.',
    ],
  },
  {
    id: 'performance',
    name: 'project-performance-audit',
    title: 'производительность',
    description: 'Use when diagnosing or improving application performance',
    pattern: /(производительн|оптимизац|медлен|скорост|performance|latency|n\+1|кэш)/iu,
    steps: [
      'Измерь проблемный сценарий до изменений и сохрани метрики.',
      'Найди узкое место по профилю, логам или плану запросов.',
      'Внеси минимальное изменение и сравни метрики до и после.',
      'Проверь отсутствие регрессий и зафиксируй результат.',
    ],
  },
  {
    id: 'git',
    name: 'project-git-workflow',
    title: 'работа с Git',
    description: 'Use when committing, pushing or resolving Git branches',
    pattern: /(коммит|commit|push|пуш|ветк|merge|rebase|git)/iu,
    steps: [
      'Проверь статус, ветку и состав изменений перед коммитом.',
      'Запусти тесты и проверки проекта до фиксации изменений.',
      'Сделай атомарные коммиты с понятными сообщениями.',
      'Проверь синхронизацию с удалённой веткой перед пушем.',
    ],
  },
];

function topicDraftBody(project, topic, hits) {
  return [
    `Процедура для проекта ${project.name}${project.code ? ` (${project.code})` : ''}; тема найдена по истории чатов (${hits} упоминаний).`,
    '',
    '## Когда использовать',
    `Перед задачами по теме «${topic.title}» в этом проекте.`,
    '',
    '## Шаги',
    ...topic.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## Проверка',
    '- Сверь изменения с AGENTS.md и .ai/quality.yml проекта.',
    '- Запусти проверки проекта и зафиксируй результат в AKS.',
  ].join('\n');
}

// Reads the per-project/section rules managed by the bb-project-folders
// plugin (its managed block inside AGENTS.md). Returns the rule text or null
// when the block is absent.
function readProjectFoldersRules(root) {
  try {
    const agentsFile = nodePath.join(root, 'AGENTS.md');
    if (!fs.existsSync(agentsFile)) return null;
    const text = fs.readFileSync(agentsFile, 'utf8');
    const start = text.indexOf('<!-- bb-project-folders:agents:start -->');
    if (start < 0) return null;
    const end = text.indexOf('<!-- bb-project-folders:agents:end -->', start);
    const body = (end >= 0 ? text.slice(start, end) : text.slice(start))
      .replace('<!-- bb-project-folders:agents:start -->', '')
      .trim();
    return body || null;
  } catch { return null; }
}

function collectProjectHistoryTexts(store, context, prompts) {
  const texts = [];
  for (const item of Array.isArray(prompts) ? prompts.slice(0, 400) : []) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text) texts.push(text);
  }
  try {
    const history = store.history(context, { brief: true, limit: 50, maxTokens: 12000 });
    for (const item of Array.isArray(history?.items) ? history.items : []) {
      if (item?.role && item.role !== 'user') continue;
      const text = String(item?.text ?? '').trim();
      if (text) texts.push(text);
    }
  } catch { /* dialog history is supplementary */ }
  return texts;
}

function analyzeProjectSkillNeeds(store, context, project, prompts) {
  let listed = { global: [], project: [] };
  try {
    listed = store.projectSkillsList(context, {}) ?? listed;
  } catch { /* empty skill registry */ }
  const existing = [...(listed.global ?? []), ...(listed.project ?? [])]
    .filter((row) => row && row.status !== 'archived');
  const texts = collectProjectHistoryTexts(store, context, prompts);
  // Per-project/section rules from the project-folders plugin are part of the
  // project's working knowledge: let them inform the skill needs analysis.
  let projectRules = null;
  if (project.path) {
    try {
      projectRules = readProjectFoldersRules(normalizePath(project.path));
    } catch { /* rules are supplementary */ }
  }
  const analysisTexts = projectRules ? texts.concat([projectRules]) : texts;
  const needs = [];
  const draftsCreated = [];
  const draftsSkipped = [];
  for (const topic of PROJECT_SKILL_TOPICS) {
    const hits = analysisTexts.filter((text) => topic.pattern.test(text)).length;
    if (hits < 2) continue;
    // Coverage is a skill identity match (topic name/id in the skill name),
    // not a keyword scan over arbitrary descriptions: global design/style
    // skills such as design-direction mention "UI" but do not replace a
    // project-specific frontend implementation procedure.
    const coveredBy = [...new Set(existing
      .filter((row) => row.name === topic.name
        || String(row.name).includes(topic.id)
        || topic.pattern.test(String(row.name)))
      .map((row) => row.name))];
    const need = { id: topic.id, title: topic.title, hits, coveredBy, draft: null };
    if (!coveredBy.length) {
      try {
        const draft = store.projectSkillDraft(context, {
          name: topic.name,
          description: topic.description,
          body: topicDraftBody(project, topic, hits),
          source: 'project-adopt',
        });
        need.draft = draft?.skill?.name ?? topic.name;
        draftsCreated.push(need.draft);
      } catch (error) {
        draftsSkipped.push({ name: topic.name, reason: String(error?.message ?? error) });
      }
    }
    needs.push(need);
  }
  return {
    promptsScanned: texts.length,
    projectRulesChars: projectRules ? projectRules.length : 0,
    existingSkills: existing.length,
    needs,
    draftsCreated,
    draftsSkipped,
  };
}

function callProjectAdopt(store, db, context, input, home) {
  const project = projectById(db, context.projectId);
  if (!project) throw new Error('A registered project context is required');
  if (!project.path) {
    throw new Error(`AKS project ${project.name} has no path. Bind BB project source path first.`);
  }
  const root = normalizePath(project.path);
  if (!fs.existsSync(root)) throw new Error(`Project path does not exist: ${root}`);
  const code = project.code || defaultCode(project.name) || defaultCode(nodePath.basename(root));
  if (!code) throw new Error('Project code is required: use a project name with Latin letters or set code ABC.');
  const p = paths({ home: home || undefined });
  const previousHome = process.env.AKS_HOME;
  if (p.override) process.env.AKS_HOME = p.override;
  try {
    const qualityFileExisted = fs.existsSync(nodePath.join(root, '.ai', 'quality.yml'));
    const skillsSync = store.projectSkillsSync(context, {});
    const init = projectInit(db, {
      cwd: root,
      name: project.name,
      code: project.code || code,
      upgrade: true,
      skills: 'detected',
      migrateDocs: 'none',
    });
    const qualityUpgrade = upgradeQualityFile(root);
    const updated = projectById(db, context.projectId) ?? project;
    const tasksSync = syncTasksFile(db, updated);
    const skillAnalysis = analyzeProjectSkillNeeds(store, context, updated, input.prompts);
    const quality = qualitySettings(root);
    const gates = qualityGateState(quality);
    const qualityAction = !qualityFileExisted
      ? 'created'
      : qualityUpgrade.action === 'updated'
        ? 'updated'
        : 'kept';
    return {
      ok: true,
      project: projectBrief(updated),
      docs: Array.isArray(init.report) ? init.report : [],
      quality: {
        file: quality?.exists ? quality.file : null,
        exists: Boolean(quality?.exists),
        adopted: isProjectAdopted(root, quality),
        action: qualityAction,
        added: qualityFileExisted ? qualityUpgrade.added : ['quality.yml'],
        kept: qualityUpgrade.kept,
        gates,
      },
      tasksSync,
      skillsSync,
      skillAnalysis,
    };
  } finally {
    if (previousHome === undefined) delete process.env.AKS_HOME;
    else process.env.AKS_HOME = previousHome;
  }
}

function callProjectSkillsOperation(store, db, context, operation, input, home) {
  const project = projectById(db, context.projectId);
  if (!project) throw new Error('A registered project context is required');
  const p = paths({ home: home || undefined });
  switch (operation) {
    case 'project_skills_list':
      return typeof store.projectSkillsList === 'function'
        ? store.projectSkillsList(context, input)
        : fallbackProjectSkillsList(db, project, input, p);
    case 'project_skill_get':
      return typeof store.projectSkillGet === 'function'
        ? store.projectSkillGet(context, input)
        : fallbackProjectSkillGet(db, project, input, p);
    case 'project_skill_draft':
      return typeof store.projectSkillDraft === 'function'
        ? store.projectSkillDraft(context, input)
        : fallbackProjectSkillDraft(db, project, input, p);
    case 'project_skill_transition':
      return typeof store.projectSkillTransition === 'function'
        ? store.projectSkillTransition(context, input)
        : fallbackProjectSkillTransition(db, project, input, p);
    case 'project_skills_sync':
      return typeof store.projectSkillsSync === 'function'
        ? store.projectSkillsSync(context, input)
        : fallbackProjectSkillsSync(db, project, input, p);
    default:
      throw new Error(`Unsupported project skills operation: ${operation}`);
  }
}

const roleColumnsReady = new WeakSet();

function ensureTaskRoleColumns(db) {
  if (roleColumnsReady.has(db)) return;
  const info = db.prepare('PRAGMA table_info(tasks)').all();
  for (const [column, definition] of [['role', 'TEXT'], ['assignee', 'TEXT'], ['kind', 'TEXT']]) {
    if (!info.some((row) => row.name === column)) {
      try { db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`); } catch { /* old schema or readonly */ }
    }
  }
  roleColumnsReady.add(db);
}

function applyTaskAssignmentFallback(db, project, taskId, fields) {
  if (!project) throw new Error('A registered project context is required');
  ensureTaskRoleColumns(db);
  const updates = [];
  const values = [];
  for (const key of ['role', 'assignee', 'kind']) {
    if (fields[key] === undefined) continue;
    updates.push(`${key} = ?`);
    values.push(fields[key] === null ? null : String(fields[key]));
  }
  if (updates.length) {
    db.prepare(`UPDATE tasks SET ${updates.join(', ')}, updated_at = ? WHERE id = ? AND project_id = ?`)
      .run(...values, now(), taskId, project.id);
  }
  return getTask(db, project, taskId);
}

function fallbackTaskAssign(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const taskId = String(input.taskId ?? '').trim().toUpperCase();
  const role = input.role === undefined ? undefined : String(input.role).trim();
  const assignee = input.assignee === undefined ? undefined : String(input.assignee).trim();
  if (!role && !assignee) throw new Error('role or assignee is required');
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_assign',
    request: { taskId, role: role ?? null, assignee: assignee ?? null },
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => applyTaskAssignmentFallback(db, own, taskId, { role, assignee }));
}

let store;
let fallbackDb = null;
let fallbackPaths = null;

function dbFor(home) {
  if (!fallbackDb) {
    fallbackPaths = paths({ home: home || undefined });
    fallbackDb = openMemory({ p: fallbackPaths });
  }
  return fallbackDb;
}

function findCanonicalProject(db, request, { strict = true } = {}) {
  const normalizedPath = request.path ? normalizePath(request.path) : null;
  if (normalizedPath) {
    const rows = db.prepare('SELECT * FROM projects WHERE path = ?').all(normalizedPath);
    if (rows.length === 1) return { project: rows[0], source: 'path', candidates: rows };
    if (rows.length > 1) {
      if (strict) {
        throw new Error(`Multiple AKS projects share path ${normalizedPath}: ${rows.map((row) => row.id).join(', ')}. Rebind explicitly.`);
      }
      return { project: null, source: null, candidates: rows, ambiguous: true };
    }
  }
  if (request.remote) {
    const rows = db.prepare('SELECT * FROM projects WHERE remote = ?').all(request.remote);
    if (rows.length === 1) return { project: rows[0], source: 'remote', candidates: rows };
    if (rows.length > 1) return { project: null, source: null, candidates: rows, ambiguous: true };
  }
  return { project: null, source: null, candidates: [] };
}

function fillProjectMetadata(db, project, request, { strict = false } = {}) {
  if (!project) return project;
  const normalizedPath = request.path ? normalizePath(request.path) : null;
  const updates = [];
  const values = [];
  if (!project.path && normalizedPath) {
    const owner = db.prepare('SELECT id FROM projects WHERE path = ? AND id <> ?').get(normalizedPath, project.id);
    if (owner && strict) throw new Error(`Path ${normalizedPath} is already used by AKS project ${owner.id}`);
    if (!owner) {
      updates.push('path = ?');
      values.push(normalizedPath);
    }
  }
  if (!project.code && request.code) {
    const code = String(request.code).trim().toUpperCase();
    if (code) {
      const owner = db.prepare('SELECT id FROM projects WHERE code = ? AND id <> ?').get(code, project.id);
      if (owner && strict) throw new Error(`Project code ${code} is already used by AKS project ${owner.id}`);
      if (!owner) {
        updates.push('code = ?');
        values.push(code);
      }
    }
  }
  if (!project.remote && request.remote) {
    updates.push('remote = ?');
    values.push(String(request.remote));
  }
  if (Array.isArray(request.domains) && request.domains.length) {
    const merged = [...new Set([...parseDomains(project.domains), ...request.domains.map(String)])];
    const current = parseDomains(project.domains);
    if (merged.length !== current.length) {
      updates.push('domains = ?');
      values.push(JSON.stringify(merged));
    }
  }
  if (!updates.length) return project;
  values.push(project.id);
  db.prepare(`UPDATE projects SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  return projectById(db, project.id);
}

function bindProjectCanonical(store, db, request) {
  const binding = db.prepare('SELECT project_id FROM integration_projects WHERE server_id = ? AND external_project_id = ?')
    .get(request.serverId, request.externalProjectId);
  const bound = binding ? projectById(db, binding.project_id) : null;
  const explicitId = request.aksProjectId || undefined;
  let targetProject = null;
  if (explicitId) {
    targetProject = projectById(db, explicitId);
    if (!targetProject) throw new Error(`Unknown AKS project: ${explicitId}`);
  } else if (bound) {
    // The binding is the identity; a path from BB may only repair missing metadata,
    // never move the project to another AKS record.
    targetProject = bound;
  } else if (request.path || request.remote) {
    targetProject = findCanonicalProject(db, request, { strict: true }).project;
  }
  if (!targetProject && request.path) {
    const normalizedPath = normalizePath(request.path);
    if (isWorktreeProjectPath(normalizedPath)) {
      throw new Error(
        `Refusing to register a transient BB thread workspace as an AKS project: ${normalizedPath}. Bind the BB project source path instead.`,
      );
    }
    const code = request.code ? String(request.code).trim().toUpperCase() : null;
    if (code) {
      const owner = db.prepare('SELECT id FROM projects WHERE code = ?').get(code);
      if (owner) throw new Error(`Project code ${code} is already used by AKS project ${owner.id}`);
    }
    targetProject = registerProject(db, {
      name: request.projectName || nodePath.basename(normalizedPath),
      path: normalizedPath,
      remote: request.remote ?? null,
      code,
      domains: request.domains ?? [],
    });
  }
  if (targetProject) {
    targetProject = fillProjectMetadata(db, targetProject, request, { strict: Boolean(explicitId) });
  }
  // Never ask the core to claim a path/code that another project owns: the
  // existing binding stays valid and the conflict is repaired by an explicit rebind.
  let bindPath = request.path;
  let bindCode = request.code;
  if (targetProject) {
    if (targetProject.path) bindPath = undefined;
    else if (bindPath) {
      const owner = db.prepare('SELECT id FROM projects WHERE path = ? AND id <> ?').get(normalizePath(bindPath), targetProject.id);
      if (owner) bindPath = undefined;
    }
    if (targetProject.code) bindCode = undefined;
    else if (bindCode) {
      const code = String(bindCode).trim().toUpperCase();
      const owner = db.prepare('SELECT id FROM projects WHERE code = ? AND id <> ?').get(code, targetProject.id);
      if (owner) bindCode = undefined;
    }
  }
  return store.bindProject({
    serverId: request.serverId,
    externalProjectId: request.externalProjectId,
    aksProjectId: targetProject?.id,
    name: request.projectName,
    path: bindPath,
    remote: request.remote,
    code: bindCode,
    domains: request.domains,
  });
}

function taskOperationKey(context, operationId) {
  if (operationId === undefined || operationId === null || operationId === '') return null;
  return hashText(JSON.stringify([context.source ?? 'api', context.projectId ?? null, operationId]));
}

function runFallbackTaskOp(db, context, { operationId, action, request, taskId = null, expectedRevision }, fn) {
  const key = taskOperationKey(context, operationId);
  const requestHash = hashText(JSON.stringify({ action, request, expectedRevision: expectedRevision ?? null }));
  if (key) {
    const previous = db.prepare('SELECT * FROM task_operations WHERE id = ?').get(key);
    if (previous) {
      if (previous.request_hash !== requestHash) throw new Error('Operation ID already used with a different request');
      return JSON.parse(previous.result);
    }
  }
  if (expectedRevision !== undefined && expectedRevision !== null && taskId) {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw new Error('expectedRevision must be a positive integer');
    }
    const current = db.prepare('SELECT revision FROM tasks WHERE id = ?').get(taskId);
    if (!current) throw new Error(`Task not found: ${taskId}`);
    if (Number(current.revision) !== expectedRevision) {
      throw new Error(`Revision conflict: task ${taskId} is at revision ${current.revision} (expected ${expectedRevision})`);
    }
  }
  const result = fn();
  if (key) {
    db.prepare('INSERT INTO task_operations(id, request_hash, result, created_at) VALUES(?,?,?,?)')
      .run(key, requestHash, JSON.stringify(result), now());
  }
  return result;
}

function fallbackTaskStart(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  if (!own.code) throw new Error(`Project ${own.name} has no code. Run: aks project init --code ABC`);
  const quality = qualitySettings(own.path ?? null);
  let tags = normalizeTags(input.tags ?? []);
  if (input.kind) tags = normalizeTags([...tags, input.kind]);
  const kind = String(input.kind ?? '').trim().toLowerCase();
  const nonCode = ['docs', 'doc', 'non-code', 'noncode'].some((tag) => kind === tag || tags.includes(tag));
  if (!nonCode && !tags.includes('code') && quality.exists && (quality.tdd?.configured || quality.dor?.configured)) {
    tags = [...tags, 'code'];
  }
  const taskId = input.taskId ? String(input.taskId).trim().toUpperCase() : null;
  const requestPayload = {
    description: input.description ?? null,
    tags,
    taskId,
    kind: input.kind ?? null,
    role: input.role ?? null,
    assignee: input.assignee ?? null,
    requireFailingTest: input.requireFailingTest ?? null,
    requireDor: input.requireDor ?? null,
  };
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_start',
    request: requestPayload,
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => {
    let started;
    try {
      started = startTask(db, {
        project: own,
        description: input.description,
        tags,
        taskId,
        requireFailingTest: input.requireFailingTest,
        requireDor: input.requireDor,
      });
    } catch (error) {
      const match = String(error?.message ?? error).match(/\b[A-Z]{3}-\d+\b/);
      if (match && (input.role !== undefined || input.assignee !== undefined || input.kind !== undefined)) {
        try {
          applyTaskAssignmentFallback(db, own, match[0], {
            role: input.role,
            assignee: input.assignee,
            kind: input.kind,
          });
        } catch { /* blocked task may not exist yet or column update failed */ }
      }
      throw error;
    }
    if (input.role !== undefined || input.assignee !== undefined || input.kind !== undefined) {
      return applyTaskAssignmentFallback(db, own, started.id, {
        role: input.role,
        assignee: input.assignee,
        kind: input.kind,
      });
    }
    return getTask(db, own, started.id);
  });
}

function fallbackTaskSetDor(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const taskId = String(input.taskId ?? '').trim().toUpperCase();
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_set_dor',
    request: { taskId, field: input.field ?? null, value: input.value ?? null },
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => {
    setTaskDor(db, { project: own, taskId, field: input.field, value: input.value });
    return getTask(db, own, taskId);
  });
}

function fallbackTaskUnblock(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const taskId = String(input.taskId ?? '').trim().toUpperCase();
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_unblock',
    request: { taskId, note: input.note ?? null },
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => {
    unblockTask(db, { project: own, taskId, note: input.note ?? null });
    return getTask(db, own, taskId);
  });
}

function fallbackTaskReopen(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const taskId = String(input.taskId ?? '').trim().toUpperCase();
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_reopen',
    request: { taskId, note: input.note ?? null },
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => {
    reopenTask(db, { project: own, taskId, note: input.note ?? null });
    return getTask(db, own, taskId);
  });
}

function fallbackTaskReport(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  if (!own.path) throw pathlessError(own);
  const taskId = String(input.taskId ?? '').trim().toUpperCase();
  return runFallbackTaskOp(db, context, {
    operationId: input.operationId,
    action: 'task_report',
    request: { taskId, force: Boolean(input.force), dryRun: Boolean(input.dryRun) },
    taskId,
    expectedRevision: input.expectedRevision,
  }, () => createReport(db, {
    project: own,
    taskId,
    force: Boolean(input.force),
    dryRun: Boolean(input.dryRun),
  }));
}

function fallbackTaskGet(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  return getTask(db, own, input.taskId);
}

function fallbackTaskList(db, context, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const status = typeof input.status === 'string' && input.status.trim()
    ? input.status.trim().toLowerCase().replace(/\s+/g, '_')
    : null;
  return listTasks(db, own, { status }).map((row) => ({
    ...row,
    tags: taskTags(row),
    dor: taskDor(row),
  }));
}

function fallbackRetro(db, context) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const result = retro(db, own);
  if (result?.tdd?.required === 0) {
    result.warning = 'TDD gates were not applied to any task';
    result.gatedTasks = 0;
    result.ungatedTasks = result.tasks ?? 0;
  }
  return result;
}

function fallbackProjectResolve(db, request) {
  const input = request.input ?? {};
  const serverId = request.serverId;
  const externalProjectId = request.externalProjectId;
  let binding = null;
  let project = null;
  let source = null;
  let candidates = [];
  if (serverId && externalProjectId) {
    const row = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
      .get(serverId, externalProjectId);
    if (row) {
      binding = { serverId, externalProjectId, projectId: row.project_id };
      project = projectById(db, row.project_id);
      if (project) source = 'binding';
    }
  }
  const explicitId = input.aksProjectId ?? request.aksProjectId;
  if (!project && explicitId) {
    project = projectById(db, explicitId);
    if (project) source = 'aksProjectId';
  }
  if (!project) {
    const found = findCanonicalProject(db, {
      path: input.path ?? request.path,
      remote: input.remote ?? request.remote,
    }, { strict: false });
    candidates = found.candidates ?? [];
    if (found.project) {
      project = found.project;
      source = found.source;
    }
  }
  const name = input.name ?? request.projectName;
  if (name) {
    const needle = String(name).trim().toLowerCase();
    const nameRows = db.prepare('SELECT * FROM projects').all()
      .filter((row) => String(row.name ?? '').trim().toLowerCase() === needle);
    for (const row of nameRows) {
      if (!candidates.some((entry) => entry.id === row.id)) candidates.push(row);
    }
  }
  return {
    ok: true,
    resolved: project ? projectBrief(project) : null,
    project: project ? projectBrief(project) : null,
    source,
    binding,
    candidates: candidates.map(projectBrief),
  };
}

function canonicalDuplicateScore(db, row, preferredPath) {
  let score = 0;
  const path = typeof row.path === 'string' ? row.path : '';
  if (path && preferredPath) {
    try {
      if (normalizePath(path) === normalizePath(preferredPath)) score += 1000;
    } catch { /* invalid path loses the preference */ }
  }
  if (row.code) score += 200;
  if (path && !isWorktreeProjectPath(path)) score += 100;
  if (path && fs.existsSync(path)) score += 40;
  try {
    const data = Number(db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_id=?').get(row.id)?.count ?? 0)
      + Number(db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id=?').get(row.id)?.count ?? 0);
    score += Math.min(80, data / 10);
  } catch { /* data weight is best effort */ }
  return score;
}

function projectDataCounts(db, id) {
  const count = (table) => {
    try { return Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE project_id=?`).get(id)?.count ?? 0); }
    catch { return 0; }
  };
  return {
    memories: count('memories'),
    tasks: count('tasks'),
    skills: count('project_skills'),
    bindings: count('integration_projects'),
  };
}

function projectTaskConflicts(db, sourceId, targetId) {
  const conflicts = [];
  try {
    const source = db.prepare('SELECT id, number FROM tasks WHERE project_id=?').all(sourceId);
    const target = db.prepare('SELECT id, number FROM tasks WHERE project_id=?').all(targetId);
    const ids = new Set(target.map((row) => row.id));
    const numbers = new Set(target.map((row) => Number(row.number)));
    for (const row of source) {
      if (ids.has(row.id)) conflicts.push({ type: 'task_id', taskId: row.id });
      if (numbers.has(Number(row.number))) conflicts.push({ type: 'task_number', taskId: row.id, number: Number(row.number) });
    }
  } catch { /* no tasks table */ }
  return conflicts;
}

function moveProjectSkills(db, sourceId, targetId) {
  let moved = 0;
  const skipped = [];
  try {
    const targetNames = new Set(db.prepare('SELECT name FROM project_skills WHERE project_id=?').all(targetId).map((row) => row.name));
    const update = db.prepare('UPDATE project_skills SET project_id=? WHERE id=?');
    for (const row of db.prepare('SELECT id, name FROM project_skills WHERE project_id=?').all(sourceId)) {
      if (targetNames.has(row.name)) {
        skipped.push(row.name);
        continue;
      }
      update.run(targetId, row.id);
      targetNames.add(row.name);
      moved += 1;
    }
  } catch { /* older database without project_skills */ }
  return { moved, skipped };
}

function mergeDuplicateProject(db, sourceId, targetId, dryRun) {
  const conflicts = projectTaskConflicts(db, sourceId, targetId);
  if (conflicts.length) return { ok: false, conflicts, counts: { memories: 0, tasks: 0, skills: 0 }, skippedSkills: [] };
  const counts = projectDataCounts(db, sourceId);
  let skippedSkills = [];
  if (!dryRun) {
    transaction(db, () => {
      db.prepare('UPDATE memories SET project_id=? WHERE project_id=?').run(targetId, sourceId);
      db.prepare('UPDATE tasks SET project_id=? WHERE project_id=?').run(targetId, sourceId);
      skippedSkills = moveProjectSkills(db, sourceId, targetId).skipped;
    });
  }
  return {
    ok: true,
    conflicts: [],
    counts: { memories: counts.memories, tasks: counts.tasks, skills: counts.skills },
    skippedSkills,
  };
}

function archiveProjectRow(db, id, stamp) {
  try { db.prepare('UPDATE projects SET archived_at = ? WHERE id = ?').run(stamp, id); }
  catch { /* archived column absent in very old databases */ }
}

function reconcileOneProject(db, store, options) {
  const {
    serverId,
    externalProjectId,
    preferredPath = '',
    explicitId = '',
    dryRun = false,
  } = options;
  const bindingRow = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
    .get(serverId, externalProjectId);
  const own = bindingRow ? projectById(db, bindingRow.project_id) : null;
  if (!own) throw new Error(`Project binding not found for ${serverId}/${externalProjectId}`);
  const rows = projectRowsForDuplicates(db);
  const duplicates = duplicateProjectMap(rows).get(own.id) ?? [];
  const groupIds = new Set([own.id, ...duplicates.map((entry) => entry.id)]);
  const group = rows.filter((row) => groupIds.has(row.id));
  let target = explicitId
    ? group.find((row) => row.id === explicitId) ?? projectById(db, explicitId)
    : null;
  if (!target) {
    target = [...group].sort((a, b) => (
      canonicalDuplicateScore(db, b, preferredPath) - canonicalDuplicateScore(db, a, preferredPath)
      || String(a.id).localeCompare(String(b.id))
    ))[0] ?? own;
  }
  const actions = [];
  const conflicts = [];
  const archived = [];
  let movedMemories = 0;
  let movedTasks = 0;
  const stamp = now();

  const moveOwnToTarget = () => {
    if (target.id === own.id) return;
    const ownConflicts = projectTaskConflicts(db, own.id, target.id);
    if (ownConflicts.length) {
      conflicts.push({ projectId: own.id, targetId: target.id, conflicts: ownConflicts });
      actions.push({ type: 'skip', reason: 'task-conflict', from: own.id, to: target.id, conflicts: ownConflicts });
      return;
    }
    const ownCounts = projectDataCounts(db, own.id);
    let rebind = null;
    if (!dryRun) {
      try {
        if (typeof store.rebindProject === 'function') {
          rebind = store.rebindProject({ serverId, externalProjectId, aksProjectId: target.id, dryRun: false });
        } else {
          rebind = fallbackProjectRebind(db, {
            serverId,
            externalProjectId,
            path: preferredPath,
            input: { aksProjectId: target.id, dryRun: false },
          });
        }
        transaction(db, () => {
          moveProjectSkills(db, own.id, target.id);
          archiveProjectRow(db, own.id, stamp);
        });
      } catch (error) {
        conflicts.push({ projectId: own.id, targetId: target.id, reason: String(error?.message ?? error) });
        actions.push({ type: 'skip', reason: 'rebind-failed', from: own.id, to: target.id, error: String(error?.message ?? error) });
        return;
      }
    }
    archived.push({ id: own.id, name: own.name, path: own.path ?? null, reason: 'rebound-source' });
    const counts = rebind?.counts ?? rebind?.moved ?? { memories: ownCounts.memories, tasks: ownCounts.tasks };
    movedMemories += Number(counts.memories ?? ownCounts.memories) || 0;
    movedTasks += Number(counts.tasks ?? ownCounts.tasks) || 0;
    actions.push({
      type: 'rebind',
      from: own.id,
      to: target.id,
      counts: { memories: counts.memories ?? ownCounts.memories, tasks: counts.tasks ?? ownCounts.tasks },
      dryRun,
    });
  };
  moveOwnToTarget();

  for (const row of group) {
    if (row.id === target.id || row.id === own.id) continue;
    const counts = projectDataCounts(db, row.id);
    if (counts.bindings > 0) {
      conflicts.push({ projectId: row.id, targetId: target.id, reason: 'bound-to-another-bb-project' });
      actions.push({ type: 'skip', reason: 'bound-to-another-bb-project', projectId: row.id });
      continue;
    }
    if (counts.memories === 0 && counts.tasks === 0 && counts.skills === 0) {
      if (!dryRun) archiveProjectRow(db, row.id, stamp);
      archived.push({ id: row.id, name: row.name, path: row.path ?? null, reason: 'empty-duplicate' });
      actions.push({ type: 'archive', projectId: row.id, reason: 'empty-duplicate', dryRun });
      continue;
    }
    const merged = mergeDuplicateProject(db, row.id, target.id, dryRun);
    if (!merged.ok) {
      conflicts.push({ projectId: row.id, targetId: target.id, conflicts: merged.conflicts });
      actions.push({ type: 'skip', reason: 'task-conflict', projectId: row.id, conflicts: merged.conflicts });
      continue;
    }
    if (!dryRun) archiveProjectRow(db, row.id, stamp);
    archived.push({ id: row.id, name: row.name, path: row.path ?? null, reason: 'merged-duplicate' });
    movedMemories += merged.counts.memories;
    movedTasks += merged.counts.tasks;
    actions.push({
      type: 'merge',
      projectId: row.id,
      to: target.id,
      counts: merged.counts,
      skippedSkills: merged.skippedSkills,
      dryRun,
    });
  }
  if (!dryRun && target.id !== own.id) {
    // Metadata like code/path may have been missing on the canonical record.
    try {
      const refreshed = projectById(db, target.id) ?? target;
      fillProjectMetadata(db, refreshed, {
        path: preferredPath || own.path || undefined,
        remote: own.remote || undefined,
        code: own.code || undefined,
      }, { strict: false });
    } catch { /* metadata fill is best effort */ }
  }
  return {
    ok: true,
    projectId: externalProjectId,
    from: own.id,
    to: target.id,
    target: projectBrief(projectById(db, target.id) ?? target),
    dryRun,
    applied: !dryRun,
    alreadyTarget: target.id === own.id,
    actions,
    archived,
    conflicts,
    counts: {
      memories: movedMemories,
      tasks: movedTasks,
      archived: archived.length,
      actions: actions.length,
    },
  };
}

function reconcileProjects(db, store, request) {
  const input = request.input ?? {};
  const dryRun = Boolean(input.dryRun);
  const projects = [];
  if (input.all) {
    const bindings = db.prepare('SELECT server_id AS serverId, external_project_id AS externalProjectId FROM integration_projects ORDER BY server_id, external_project_id').all();
    const preferred = input.preferredPaths && typeof input.preferredPaths === 'object' ? input.preferredPaths : {};
    for (const binding of bindings) {
      try {
        projects.push(reconcileOneProject(db, store, {
          serverId: binding.serverId,
          externalProjectId: binding.externalProjectId,
          preferredPath: typeof preferred[binding.externalProjectId] === 'string' ? preferred[binding.externalProjectId] : '',
          dryRun,
        }));
      } catch (error) {
        projects.push({
          ok: false,
          projectId: binding.externalProjectId,
          error: String(error?.message ?? error),
        });
      }
    }
  } else {
    if (!request.serverId || !request.externalProjectId) throw new Error('Trusted project context is required');
    projects.push(reconcileOneProject(db, store, {
      serverId: request.serverId,
      externalProjectId: request.externalProjectId,
      preferredPath: input.preferredPath ?? request.path ?? '',
      explicitId: input.aksProjectId ?? '',
      dryRun,
    }));
  }
  const totals = projects.reduce((sum, entry) => {
    sum.projects += 1;
    sum.memories += Number(entry.counts?.memories ?? 0) || 0;
    sum.tasks += Number(entry.counts?.tasks ?? 0) || 0;
    sum.archived += Number(entry.counts?.archived ?? 0) || 0;
    sum.conflicts += Array.isArray(entry.conflicts) ? entry.conflicts.length : 0;
    return sum;
  }, { projects: 0, memories: 0, tasks: 0, archived: 0, conflicts: 0 });
  const first = projects[0] ?? {};
  return {
    ok: true,
    dryRun,
    applied: !dryRun,
    projects,
    totals,
    ...(projects.length === 1 ? {
      from: first.from,
      to: first.to,
      target: first.target,
      actions: first.actions ?? [],
      archived: first.archived ?? [],
      conflicts: first.conflicts ?? [],
      counts: first.counts ?? { memories: 0, tasks: 0, archived: 0, actions: 0 },
    } : {}),
  };
}

function fallbackProjectRebind(db, request) {
  const input = request.input ?? {};
  const serverId = request.serverId;
  const externalProjectId = request.externalProjectId;
  if (!serverId || !externalProjectId) throw new Error('Trusted project context is required');
  const dryRun = Boolean(input.dryRun);
  const bindingRow = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
    .get(serverId, externalProjectId);
  let current = bindingRow ? projectById(db, bindingRow.project_id) : null;
  let target = null;
  let targetCreated = false;
  const explicitId = input.aksProjectId ?? request.aksProjectId;
  if (explicitId) {
    target = projectById(db, explicitId);
    if (!target) throw new Error(`Unknown AKS project: ${explicitId}`);
  } else {
    const found = findCanonicalProject(db, request, { strict: true });
    target = found.project;
  }
  if (!target && request.path) {
    const normalizedPath = normalizePath(request.path);
    const code = request.code ? String(request.code).trim().toUpperCase() : null;
    if (code) {
      const owner = db.prepare('SELECT id FROM projects WHERE code = ?').get(code);
      if (owner) throw new Error(`Project code ${code} is already used by AKS project ${owner.id}`);
    }
    if (!dryRun) {
      target = registerProject(db, {
        name: request.projectName || nodePath.basename(normalizedPath),
        path: normalizedPath,
        remote: request.remote ?? null,
        code,
        domains: request.domains ?? [],
      });
      targetCreated = true;
    } else {
      target = {
        id: `new:${hashText(JSON.stringify([serverId, externalProjectId, normalizedPath])).slice(0, 12)}`,
        name: request.projectName || nodePath.basename(normalizedPath),
        code,
        path: normalizedPath,
        remote: request.remote ?? null,
        domains: JSON.stringify(request.domains ?? []),
      };
      targetCreated = true;
    }
  } else if (target) {
    target = fillProjectMetadata(db, target, request);
  }
  if (!target) target = current;
  if (!target) throw new Error('AKS target project is required: pass aksProjectId or a project path');
  const moving = current && current.id !== target.id;
  const memories = moving
    ? Number(db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_id=?').get(current.id)?.count ?? 0)
    : 0;
  const taskRows = moving
    ? db.prepare('SELECT id FROM tasks WHERE project_id=?').all(current.id)
    : [];
  const conflicts = moving
    ? taskRows.filter((row) => db.prepare('SELECT 1 FROM tasks WHERE id=? AND project_id<>?').get(row.id, current.id))
    : [];
  if (conflicts.length) {
    throw new Error(`Cannot rebind: task IDs already exist in target project: ${conflicts.map((row) => row.id).join(', ')}`);
  }
  const moved = { memories, tasks: taskRows.length };
  const already = Boolean(bindingRow) && current?.id === target.id;
  if (already) {
    return {
      ok: true,
      dryRun,
      from: current?.id ?? null,
      to: target.id,
      moved: { memories: 0, tasks: 0 },
      counts: { memories: 0, tasks: 0 },
      already: true,
    };
  }
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      from: current?.id ?? null,
      to: target.id,
      target: projectBrief(target),
      plan: { from: current?.id ?? null, to: target.id, memories, tasks: taskRows.length, createTarget: targetCreated },
      counts: moved,
      already: false,
      created: targetCreated,
    };
  }
  transaction(db, () => {
    if (moving) {
      db.prepare('UPDATE memories SET project_id=? WHERE project_id=?').run(target.id, current.id);
      db.prepare('UPDATE tasks SET project_id=? WHERE project_id=?').run(target.id, current.id);
    }
    if (bindingRow) {
      db.prepare('UPDATE integration_projects SET project_id=? WHERE server_id=? AND external_project_id=?')
        .run(target.id, serverId, externalProjectId);
    } else {
      db.prepare('INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES(?,?,?)')
        .run(serverId, externalProjectId, target.id);
    }
  });
  return {
    ok: true,
    dryRun: false,
    from: current?.id ?? null,
    to: target.id,
    target: projectBrief(projectById(db, target.id) ?? target),
    moved,
    counts: moved,
    already: false,
    created: targetCreated,
  };
}

function fallbackProjectStatus(db, context) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const projectRows = db.prepare('SELECT id, name, code, path, remote, domains FROM projects').all();
  const duplicatesById = duplicateProjectMap(projectRows);
  const duplicates = duplicatesById.get(own.id) ?? [];
  const health = projectHealth(own, duplicates);
  const bindings = db.prepare('SELECT server_id, external_project_id FROM integration_projects WHERE project_id=?')
    .all(own.id)
    .map((row) => ({ serverId: row.server_id, externalProjectId: row.external_project_id }));
  const memoryRows = db.prepare('SELECT status, COUNT(*) AS count FROM memories WHERE project_id=? GROUP BY status').all(own.id);
  const taskRows = db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE project_id=? GROUP BY status').all(own.id);
  const memoryByStatus = Object.fromEntries(memoryRows.map((row) => [row.status, Number(row.count) || 0]));
  const taskByStatus = Object.fromEntries(taskRows.map((row) => [row.status, Number(row.count) || 0]));
  return {
    project: projectBrief(own),
    health,
    bindings,
    duplicates,
    counts: {
      memories: Object.values(memoryByStatus).reduce((sum, value) => sum + value, 0),
      memoryByStatus,
      tasks: Object.values(taskByStatus).reduce((sum, value) => sum + value, 0),
      taskByStatus,
    },
  };
}

function normalizeProjectStatus(db, context, raw) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  // Duplicates are a property of the AKS project record identity (its own
  // path/name/remote in the AKS database), not of the BB thread workspace:
  // recompute them from the canonical row, so a thread opened in another
  // repository or a git worktree cannot report false duplicates, bad paths
  // or missing quality.yml through the workspace path override.
  const duplicates = duplicateProjectMap(projectRowsForDuplicates(db)).get(own.id) ?? [];
  const health = projectHealth(own, duplicates);
  let quality = null;
  try {
    quality = own.path ? qualitySettings(own.path) : null;
  } catch { quality = null; }
  const rawCounts = raw?.counts ?? {};
  const memoryRaw = rawCounts.memories;
  const taskRaw = rawCounts.tasks;
  let memoryByStatus = {};
  let memoryTotal = 0;
  if (typeof memoryRaw === 'number') memoryTotal = memoryRaw;
  else if (memoryRaw && typeof memoryRaw === 'object') {
    memoryByStatus = memoryRaw;
    memoryTotal = Object.values(memoryRaw).reduce((sum, value) => sum + (Number(value) || 0), 0);
  }
  let taskByStatus = {};
  let taskTotal = 0;
  if (typeof taskRaw === 'number') taskTotal = taskRaw;
  else if (taskRaw && typeof taskRaw === 'object') {
    if (taskRaw.total !== undefined) {
      taskTotal = Number(taskRaw.total) || 0;
      taskByStatus = taskRaw.byStatus ?? taskRaw.taskByStatus ?? {};
    } else {
      taskByStatus = taskRaw;
      taskTotal = Object.values(taskRaw).reduce((sum, value) => sum + (Number(value) || 0), 0);
    }
  }
  if (memoryTotal === 0) {
    const memoryRows = db.prepare('SELECT status, COUNT(*) AS count FROM memories WHERE project_id=? GROUP BY status').all(own.id);
    memoryByStatus = Object.fromEntries(memoryRows.map((row) => [row.status, Number(row.count) || 0]));
    memoryTotal = Object.values(memoryByStatus).reduce((sum, value) => sum + value, 0);
  }
  if (taskTotal === 0) {
    const taskRows = db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE project_id=? GROUP BY status').all(own.id);
    taskByStatus = Object.fromEntries(taskRows.map((row) => [row.status, Number(row.count) || 0]));
    taskTotal = Object.values(taskByStatus).reduce((sum, value) => sum + value, 0);
  }
  const bindings = db.prepare('SELECT server_id, external_project_id FROM integration_projects WHERE project_id=?')
    .all(own.id).map((row) => ({ serverId: row.server_id, externalProjectId: row.external_project_id }));
  return {
    project: projectBrief(own),
    health,
    quality,
    bindings,
    duplicates,
    counts: { memories: memoryTotal, memoryByStatus, tasks: taskTotal, taskByStatus },
  };
}

function callTaskOperation(store, db, context, operation, input) {
  const own = projectById(db, context.projectId);
  if (!own) throw new Error('A registered project context is required');
  const pathRequired = new Set([
    'task_start', 'task_set_dor', 'task_record_test', 'task_repair', 'task_verify',
    'task_coverage', 'task_mutation', 'task_check', 'task_unblock', 'task_reopen', 'task_report',
  ]);
  if (pathRequired.has(operation) && !own.path) throw pathlessError(own);
  if (operation === 'task_done' && !own.path && (input.score !== undefined || input.report !== undefined)) {
    throw pathlessError(own);
  }
  switch (operation) {
    case 'task_start':
      if (typeof store.taskStart === 'function') {
        try {
          return store.taskStart(context, input);
        } catch (error) {
          const message = String(error?.message ?? error);
          if (/Unsupported parameter: (role|assignee)/.test(message) && (input.role !== undefined || input.assignee !== undefined)) {
            const { role, assignee, ...base } = input;
            const result = store.taskStart(context, base);
            const taskId = result?.id ?? result?.task?.id;
            if (!taskId) return result;
            return applyTaskAssignmentFallback(db, own, taskId, { role, assignee });
          }
          throw error;
        }
      }
      return fallbackTaskStart(db, context, input);
    case 'task_assign':
      return typeof store.taskAssign === 'function'
        ? store.taskAssign(context, input)
        : fallbackTaskAssign(db, context, input);
    case 'task_set_dor':
      return typeof store.taskSetDor === 'function'
        ? store.taskSetDor(context, input)
        : fallbackTaskSetDor(db, context, input);
    case 'task_record_test':
      return store.taskRecordTest(context, input);
    case 'task_run':
      return typeof store.taskRun === 'function'
        ? store.taskRun(context, input)
        : (() => { throw new Error('AKS core does not support task_run; update the vendored core'); })();
    case 'task_repair':
      return store.taskRepair(context, input);
    case 'task_verify': {
      const role = input.role === undefined ? 'verifier' : String(input.role).trim().toLowerCase();
      if (role !== 'verifier') {
        throw new Error('Verification role must be verifier; human approval is not available from the agent API');
      }
      if (!context.agentId) {
        throw new Error('agentId is required for verifier approval: the verifier must be a known thread different from the assignee');
      }
      const payload = { ...input, role: 'verifier' };
      return store.taskVerify(context, payload);
    }
    case 'task_coverage':
      return store.taskCoverage(context, input);
    case 'task_mutation':
      return store.taskMutation(context, input);
    case 'task_check':
      return typeof store.taskCheck === 'function'
        ? store.taskCheck(context, input)
        : (() => { throw new Error('AKS core does not support task_check; update the vendored core'); })();
    case 'task_done':
      return store.taskDone(context, input);
    case 'task_unblock':
      return typeof store.taskUnblock === 'function'
        ? store.taskUnblock(context, input)
        : fallbackTaskUnblock(db, context, input);
    case 'task_reopen':
      return typeof store.taskReopen === 'function'
        ? store.taskReopen(context, input)
        : fallbackTaskReopen(db, context, input);
    case 'task_report':
      return typeof store.taskReport === 'function'
        ? store.taskReport(context, input)
        : fallbackTaskReport(db, context, input);
    case 'task_get':
      return typeof store.taskGet === 'function'
        ? store.taskGet(context, input)
        : fallbackTaskGet(db, context, input);
    case 'task_list':
      return typeof store.taskList === 'function'
        ? store.taskList(context, input)
        : fallbackTaskList(db, context, input);
    case 'retro':
      return typeof store.retro === 'function'
        ? store.retro(context, input)
        : fallbackRetro(db, context);
    case 'project_status': {
      const raw = typeof store.projectStatus === 'function'
        ? store.projectStatus(context, input)
        : fallbackProjectStatus(db, context);
      return normalizeProjectStatus(db, context, raw);
    }
    default:
      throw new Error(`Unsupported operation: ${operation}`);
  }
}

function trackerScrubError(error, secrets = []) {
  let text = String(error?.message ?? error);
  for (const secret of secrets) {
    const token = String(secret ?? '');
    if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  }
  return redact(text);
}

function resolveTrackerProject(db, input, request, { required = false } = {}) {
  const explicit = input.project ?? input.projectCode ?? input.projectId ?? request.aksProjectId;
  if (explicit !== undefined && explicit !== null && String(explicit).trim()) {
    const value = String(explicit).trim();
    const project = projectById(db, value);
    if (!project) throw new Error(`Project not found: ${value}`);
    return project;
  }
  if (request.serverId && request.externalProjectId) {
    const row = db.prepare('SELECT project_id FROM integration_projects WHERE server_id = ? AND external_project_id = ?')
      .get(request.serverId, request.externalProjectId);
    if (row) {
      const project = projectById(db, row.project_id);
      if (project) return project;
    }
  }
  if (request.code) {
    const project = projectById(db, String(request.code));
    if (project) return project;
  }
  if (request.path) {
    const found = findCanonicalProject(db, { path: request.path, remote: request.remote }, { strict: false });
    if (found.project) return found.project;
  }
  if (required) throw new Error('AKS project is required for tracker operation');
  return null;
}

function emptyTrackerCounts() {
  return { pending: 0, running: 0, done: 0, failed: 0, dead: 0, conflicts: 0, links: 0 };
}

function handleTrackerStatus(db, input, request, p) {
  const project = resolveTrackerProject(db, input, request);
  const task = input.task ?? input.taskId ?? null;
  const raw = trackerStatus(db, { project, task });
  const conflictRows = listTrackerConflicts(db, { project, all: true, p });
  const openConflicts = conflictRows.filter((row) => row.status === 'open');
  const countsByBinding = new Map();
  const ensureCounts = (id) => {
    const key = Number(id);
    if (!countsByBinding.has(key)) countsByBinding.set(key, emptyTrackerCounts());
    return countsByBinding.get(key);
  };
  for (const row of raw.outbox) {
    const counts = ensureCounts(row.tracker_project_id);
    if (Object.hasOwn(counts, row.status)) counts[row.status] += 1;
  }
  for (const link of raw.links) {
    const counts = ensureCounts(link.tracker_project_id);
    counts.links += 1;
  }
  for (const conflict of openConflicts) {
    const counts = ensureCounts(conflict.tracker_project_id);
    counts.conflicts += 1;
  }
  const bindings = raw.bindings.map((binding) => {
    const counts = ensureCounts(binding.id);
    const outbox = {
      pending: counts.pending,
      running: counts.running,
      done: counts.done,
      failed: counts.failed,
      dead: counts.dead,
    };
    let numbering = null;
    try {
      const projectRow = projectById(db, binding.project_id);
      if (projectRow) numbering = projectNumbering(db, projectRow);
    } catch { numbering = null; }
    return {
      ...binding,
      aks_code: binding.project ?? null,
      outbox,
      counts: { ...outbox, conflicts: counts.conflicts, links: counts.links },
      conflicts: counts.conflicts,
      numbering,
    };
  });
  const links = raw.links.map((link) => {
    const taskRow = db.prepare('SELECT id, description, status FROM tasks WHERE id = ?').get(link.task_id);
    return {
      ...link,
      task_description: taskRow?.description ?? null,
      task_status: taskRow?.status ?? null,
    };
  });
  const taskMap = new Map();
  for (const link of links) {
    if (!taskMap.has(link.task_id)) {
      taskMap.set(link.task_id, {
        id: link.task_id,
        description: link.task_description,
        status: link.task_status,
        links: [],
      });
    }
    taskMap.get(link.task_id).links.push(link);
  }
  let jobs = [];
  try {
    if (tableExists(db, 'jobs')) {
      const rows = db.prepare(
        "SELECT id, status, error, started_at, finished_at, stats FROM jobs WHERE kind = 'aks-tracker-sync' ORDER BY id DESC LIMIT 10",
      ).all();
      jobs = rows.map((row) => {
        let stats = null;
        try { stats = row.stats ? JSON.parse(row.stats) : null; } catch { stats = null; }
        return {
          id: Number(row.id),
          status: row.status,
          error: row.error ?? null,
          started_at: row.started_at ?? null,
          finished_at: row.finished_at ?? null,
          stats,
        };
      });
    }
  } catch { jobs = []; }
  return {
    ...raw,
    bindings,
    links,
    tasks: [...taskMap.values()],
    jobs,
    counts: {
      ...raw.counts,
      conflicts: openConflicts.length,
    },
  };
}

function handleTrackerConflicts(db, input, request, p) {
  const project = resolveTrackerProject(db, input, request);
  const all = input.all === true;
  const conflicts = listTrackerConflicts(db, { project, all, p });
  const open = conflicts.filter((entry) => entry.status === 'open').length;
  return {
    scope: project ? 'project' : 'all',
    project: project ? { id: project.id, code: project.code ?? null, name: project.name ?? null } : null,
    all,
    counts: { total: conflicts.length, open, resolved: conflicts.length - open },
    conflicts,
  };
}

function handleTrackerSync(db, input, request) {
  const project = resolveTrackerProject(db, input, request);
  const direction = String(input.direction ?? 'push').trim().toLowerCase();
  if (!['push', 'pull', 'both'].includes(direction)) {
    throw new Error('direction must be one of push|pull|both');
  }
  const rawLimit = input.limit === undefined || input.limit === null ? 20 : Number(input.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 500) {
    throw new Error('limit must be an integer between 1 and 500');
  }
  const status = trackerStatus(db, { project });
  const pending = Number(status.counts?.outbox?.pending ?? 0);
  const timestamp = now();
  const stats = {
    queued: true,
    project: project?.code ?? null,
    projectId: project?.id ?? null,
    direction,
    limit: rawLimit,
    jql: input.jql ?? null,
    dryRun: input.dryRun === true,
    pending,
    bindings: status.bindings.length,
    requestedAt: timestamp,
    ...(input.budgetMs !== undefined && input.budgetMs !== null ? { budgetMs: Number(input.budgetMs) } : {}),
    ...(input.offline !== undefined && input.offline !== null ? { offline: Boolean(input.offline) } : {}),
  };
  const info = db.prepare(`INSERT INTO jobs(kind, status, started_at, finished_at, stats, error)
    VALUES('aks-tracker-sync', 'queued', ?, NULL, ?, NULL)`).run(timestamp, JSON.stringify(stats));
  return {
    ok: true,
    queued: true,
    status: 'queued',
    jobId: Number(info.lastInsertRowid),
    project: project?.code ?? null,
    direction,
    limit: rawLimit,
    pending,
    bindings: status.bindings.length,
    dryRun: input.dryRun === true,
    mechanism: 'background-worker',
    message: 'queued != выполнено: синхронизация выполнится фоновым обработчиком (tracker_sync_worker), результат появится в этом job после обработки',
    queuedAt: timestamp,
  };
}

function handleTrackerResolve(db, input, request, p) {
  if (input.confirm !== true) {
    throw new Error('Confirmation required: pass confirm=true to resolve a tracker conflict');
  }
  const conflictId = input.conflictId ?? input.id;
  const choice = input.choice ?? input.resolution;
  const note = input.note ?? null;
  return resolveTrackerConflict(db, {
    conflictId,
    choice,
    note,
    actor: request.agentId ?? request.role ?? 'bb-ui',
    p,
    env: process.env,
  });
}

function handleTrackerBind(db, input, request) {
  if (input.confirm !== true) {
    throw new Error('Confirmation required: pass confirm=true to bind a tracker project');
  }
  const trackerId = input.trackerId ?? input.tracker ?? input.accountId;
  if (!trackerId) throw new Error('trackerId is required');
  const project = resolveTrackerProject(db, input, request, { required: true });
  const externalProjectKey = input.externalProjectKey ?? input.externalKey ?? input.external;
  const externalProjectId = input.externalProjectId ?? input.externalId ?? externalProjectKey;
  return bindTrackerProject(db, {
    trackerId,
    project,
    externalProjectId,
    externalProjectKey,
    direction: input.direction ?? 'push',
    importPolicy: input.importPolicy ?? input.import,
  });
}

function handleTrackerAccountAdd(db, input, request, p) {
  const token = typeof input.token === 'string' && input.token.length > 0 ? input.token : null;
  try {
    if (input.confirm !== true) {
      throw new Error('Confirmation required: pass confirm=true to add a tracker account');
    }
    const id = String(input.id ?? input.name ?? '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(id)) {
      throw new Error('Tracker id must be 2-64 characters: letters, digits, dot, dash or underscore');
    }
    if (getTrackerAccount(db, id)) throw new Error(`Tracker account already exists: ${id}`);
    const provider = String(input.provider ?? 'jira').trim().toLowerCase();
    if (!KNOWN_PROVIDERS.includes(provider)) {
      throw new Error(`Unknown tracker provider: ${provider}. Known: ${KNOWN_PROVIDERS.join(', ')}`);
    }
    const baseUrl = validateBaseUrl(input.baseUrl ?? input.url);
    const authKind = validateAuthKind(input.authKind ?? input.auth ?? 'pat');
    const email = input.email ? String(input.email).trim() : null;
    if (authKind === 'basic' && !email) throw new Error('email is required for basic auth');
    let secretRef = input.secretRef ?? input.secretEnv;
    if (secretRef !== undefined && secretRef !== null && String(secretRef).trim()) {
      secretRef = validateSecretRef(secretRef);
    } else if (token) {
      const suffix = id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'ACCOUNT';
      secretRef = validateSecretRef(`AKS_TRACKER_${suffix}`);
    } else {
      throw new Error('Either token or secretRef is required');
    }
    if (token) writeSecrets({ [secretRef]: token }, { p });
    const account = addTrackerAccount(db, {
      id,
      name: input.name ?? id,
      provider,
      baseUrl,
      authKind,
      secretRef,
      email,
      deployment: input.deployment ?? 'server',
    });
    return {
      ok: true,
      account: publicTrackerAccount(account),
      secret_ref: secretRef,
      token_saved: Boolean(token),
    };
  } catch (error) {
    throw new Error(trackerScrubError(error, [token]));
  }
}

async function handleTrackerSyncWorker(db, input, p) {
  const deps = { p, env: process.env };
  if (input.jobId !== undefined && input.jobId !== null && input.jobId !== '') {
    const jobId = Number(input.jobId);
    if (!Number.isInteger(jobId) || jobId < 1) throw new Error('jobId must be a positive integer');
    return runQueuedTrackerSyncJob(db, jobId, deps);
  }
  return runQueuedTrackerSyncJobs(db, deps);
}

async function handleTrackerTest(db, input, request, p) {
  const id = String(input.accountId ?? input.id ?? input.account ?? '').trim();
  if (!id) throw new Error('Tracker account id is required');
  const account = getTrackerAccount(db, id);
  if (!account) throw new Error(`Tracker account not found: ${id}`);
  return verifyTrackerAccount(account, { p });
}

function handleNumberingGet(db, input, request) {
  const project = resolveTrackerProject(db, input, request, { required: true });
  return projectNumbering(db, project);
}

function handleNumberingSet(db, input, request) {
  if (input.confirm !== true) {
    throw new Error('Confirmation required: pass confirm=true to change project numbering');
  }
  const project = resolveTrackerProject(db, input, request, { required: true });
  return setProjectNumbering(db, project, input.start);
}

async function handleTrackerOperation(request) {
  const db = dbFor(request.home);
  const p = paths({ home: request.home || undefined });
  const input = request.input ?? {};
  switch (request.operation) {
    case 'tracker_status':
      return handleTrackerStatus(db, input, request, p);
    case 'tracker_conflicts':
      return handleTrackerConflicts(db, input, request, p);
    case 'tracker_sync':
      return handleTrackerSync(db, input, request);
    case 'tracker_sync_worker':
      return await handleTrackerSyncWorker(db, input, p);
    case 'tracker_resolve':
      return handleTrackerResolve(db, input, request, p);
    case 'tracker_bind':
      return handleTrackerBind(db, input, request);
    case 'tracker_account_add':
      return handleTrackerAccountAdd(db, input, request, p);
    case 'tracker_test':
      return await handleTrackerTest(db, input, request, p);
    case 'tracker_cloud_read': {
      if (request.role && request.role !== 'human') throw new Error('Role is not allowed to read Cloud records directly');
      const id = String(input.accountId ?? '').trim();
      const account = getTrackerAccount(db, id);
      if (!account) throw new Error(`Tracker account not found: ${id}`);
      return await readTrackerCloudObject(account, input.reference, { p });
    }
    case 'numbering_get':
      return handleNumberingGet(db, input, request);
    case 'numbering_set':
      return handleNumberingSet(db, input, request);
    default:
      throw new Error(`Unsupported tracker operation: ${request.operation}`);
  }
}

function moduleCatalog(request) {
  const config = readStoredConfig(paths({ home: request.home || undefined })).modules;
  const disabled = project => Object.entries(resolveModules(config, project).modules)
    .filter(([, state]) => !state.active).map(([id]) => id);
  const projects = [];
  if (request.serverId && Object.keys(config?.projects ?? {}).length) {
    const rows = dbFor(request.home).prepare(
      'SELECT external_project_id, project_id FROM integration_projects WHERE server_id = ? AND project_id IN (SELECT value FROM json_each(?))'
    ).all(request.serverId, JSON.stringify(Object.keys(config.projects)));
    for (const row of rows) projects.push({ id: row.external_project_id, disabled: disabled(row.project_id) });
  }
  const owners = Object.fromEntries(registry.order.flatMap(id =>
    registry.get(id).operations.map(op => ['aks_' + op, id])));
  return { disabled: disabled(), projects, owners };
}

function requireModule(request, project) {
  const owner = registry.owner('operations', request.operation);
  if (owner && !moduleStatus(paths({ home: request.home || undefined }), project).modules[owner].active) {
    throw new Error('Module disabled: ' + owner);
  }
}

function memoryEditContext(db, context, current) {
  const editContext = {
    ...context,
    source: 'bb-ui',
    role: 'human',
    agentId: undefined,
    taskId: undefined,
  };
  if (current.project_id) editContext.projectId = current.project_id;
  if (current.scope === 'domain' && current.domain) {
    const owner = db.prepare('SELECT id, domains FROM projects WHERE archived_at IS NULL').all()
      .find((row) => {
        try {
          return JSON.parse(row.domains || '[]').includes(current.domain);
        } catch {
          return false;
        }
      });
    if (!owner) throw new Error(`No project with domain ${current.domain}`);
    editContext.projectId = owner.id;
  }
  if (current.scope === 'task' && current.task_id) editContext.taskId = current.task_id;
  if ((current.scope === 'agent' || current.channel === 'private') && current.agent_id) {
    editContext.agentId = current.agent_id;
  }
  return editContext;
}

try {
  const request = JSON.parse(await readStdin());
  assertRoleAllowsOperation(request.role, request.operation);
  store = createKnowledgeStore({ home: request.home || undefined });
  const context = {
    source: 'bb-plugin',
    sourceRef: request.threadId ? `thread:${request.threadId}` : undefined,
    taskId: request.taskId || undefined,
    role: request.role || undefined,
    agentId: request.agentId || request.threadId || undefined,
    workspacePath: typeof request.workspacePath === 'string' && request.workspacePath.trim()
      ? request.workspacePath.trim()
      : undefined,
  };
  let result;
  if (request.operation === 'module_catalog') {
    result = moduleCatalog(request);
  } else if (request.operation === 'modules') {
    const { args, project, preview } = request.input ?? {};
    if (request.role || !Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error('Invalid module request');
    const p = paths({ home: request.home || undefined });
    result = configureModules(p, args, {
      ...(project === undefined ? { global: true } : { project }), 'dry-run': preview === true,
    });
    // Config is persisted before lifecycle application. Always reconcile
    // managed skill links after a global change: an earlier attempt may have
    // saved the config and then failed, leaving equal before/after states.
    if (args.length > 0 && preview !== true && project === undefined) {
      applySkillsModuleState(p, { home: userHomeFor(request) });
    }
  } else if (request.operation === 'status') {
    result = { apiVersion: store.version };
  } else if (request.operation === 'dashboard') {
    result = readDashboard(request.home || undefined);
  } else if (String(request.operation).startsWith('skills_')) {
    const projectId = request.aksProjectId || (request.serverId && request.externalProjectId
      ? dbFor(request.home).prepare('SELECT project_id FROM integration_projects WHERE server_id = ? AND external_project_id = ?')
        .get(request.serverId, request.externalProjectId)?.project_id
      : undefined);
    requireModule(request, projectId);
    result = handleSkills(request);
  } else if (String(request.operation).startsWith('tracker_')
    || request.operation === 'numbering_get'
    || request.operation === 'numbering_set') {
    requireModule(request, request.aksProjectId);
    result = await handleTrackerOperation(request);
  } else if (request.operation === 'project_reconcile') {
    const db = dbFor(request.home);
    result = reconcileProjects(db, store, request);
  } else if (request.operation === 'graph') {
    requireModule(request, request.aksProjectId);
    const input = request.input ?? {};
    result = typeof store.graph === 'function'
      ? store.graph(input)
      : { nodes: [], edges: [], stats: {}, meta: { generated_at: Date.now(), truncated: false } };
  } else if (request.operation === 'semantic_status') {
    requireModule(request, request.aksProjectId);
    result = typeof store.semanticStatus === 'function'
      ? store.semanticStatus()
      : { enabled: false, provider: 'command', cmd: '', model: '', dimensions: 0, minScore: 0.25, embeddings: 0 };
  } else if (request.operation === 'semantic_update') {
    requireModule(request, request.aksProjectId);
    result = typeof store.semanticUpdate === 'function'
      ? store.semanticUpdate(request.input ?? {})
      : (() => { throw new Error('AKS core does not support semantic settings; update the vendored core'); })();
  } else if (request.operation === 'semantic_reindex') {
    requireModule(request, request.aksProjectId);
    result = typeof store.semanticReindex === 'function'
      ? store.semanticReindex(request.input ?? {})
      : (() => { throw new Error('AKS core does not support semantic reindex; update the vendored core'); })();
  } else if (request.operation === 'project_bind' || request.operation === 'project_rebind' || request.operation === 'project_resolve') {
    if (!request.serverId || !request.externalProjectId) {
      throw new Error('Trusted project context is required');
    }
    const db = dbFor(request.home);
    const input = request.input ?? {};
    if (request.operation === 'project_resolve') {
      if (typeof store.resolveProjectContext === 'function') {
        result = store.resolveProjectContext({
          serverId: request.serverId,
          externalProjectId: request.externalProjectId,
          aksProjectId: input.aksProjectId ?? request.aksProjectId,
          path: input.path ?? request.path,
          remote: input.remote ?? request.remote,
          name: input.name ?? request.projectName,
        });
      } else {
        result = fallbackProjectResolve(db, request);
      }
    } else if (request.operation === 'project_bind') {
      const aksProjectId = input.aksProjectId ?? request.aksProjectId;
      if (input.dryRun) {
        let project = typeof store.resolveProjectContext === 'function'
          ? store.resolveProjectContext({
              serverId: request.serverId,
              externalProjectId: request.externalProjectId,
              aksProjectId,
              path: input.path ?? request.path,
              remote: input.remote ?? request.remote,
            })
          : null;
        let wouldCreate = false;
        if (!project && !aksProjectId) {
          const pathValue = input.path ?? request.path;
          const remoteValue = input.remote ?? request.remote;
          if (pathValue) {
            wouldCreate = true;
            project = { id: `p_${sha1(normalizePath(pathValue)).slice(0, 10)}` };
          } else if (remoteValue) {
            const found = findCanonicalProject(db, { path: pathValue, remote: remoteValue }, { strict: false });
            project = found.project ?? null;
            wouldCreate = !project;
          }
        }
        if (!project && (input.path ?? request.path)) {
          const pathValue = input.path ?? request.path;
          project = { id: `p_${sha1(normalizePath(pathValue)).slice(0, 10)}` };
          wouldCreate = true;
        }
        result = {
          ok: true,
          dryRun: true,
          to: project?.id ?? null,
          resolved: project?.id ? projectBrief(projectById(db, project.id) ?? project) : null,
          wouldCreate,
        };
      } else {
        const payload = {
          serverId: request.serverId,
          externalProjectId: request.externalProjectId,
          aksProjectId,
          name: request.projectName,
          path: input.path ?? request.path,
          remote: input.remote ?? request.remote,
          code: input.code ?? request.code,
          domains: input.domains ?? request.domains,
        };
        const project = store.bindProject(payload);
        result = {
          ok: true,
          dryRun: false,
          to: project.id,
          project: projectBrief(project),
        };
      }
    } else if (typeof store.rebindProject === 'function') {
      const raw = store.rebindProject({
        serverId: request.serverId,
        externalProjectId: request.externalProjectId,
        aksProjectId: input.aksProjectId ?? request.aksProjectId,
        dryRun: Boolean(input.dryRun),
        mergeFrom: input.mergeFrom,
      });
      result = { ...raw, ok: raw?.ok ?? true, moved: raw?.moved ?? raw?.counts ?? { memories: 0, tasks: 0 }, counts: raw?.counts ?? { memories: 0, tasks: 0 } };
    } else {
      result = fallbackProjectRebind(db, request);
    }
  } else {
    if (!request.serverId || !request.externalProjectId || !request.projectName) {
      throw new Error('Trusted project context is required');
    }
    const db = dbFor(request.home);
    const project = bindProjectCanonical(store, db, request);
    context.projectId = project.id;
    requireModule(request, project.id);
    const input = request.input ?? {};
    switch (request.operation) {
      case 'remember':
        result = store.remember(context, input);
        break;
      case 'recall':
        result = store.recall(context, input);
        break;
      case 'get':
        result = store.get(context, input.id);
        break;
      case 'forget':
        result = store.forget(context, input);
        break;
      case 'memory_update': {
        const id = Number(input.id);
        if (!Number.isInteger(id) || id < 1) throw new Error('Memory ID is required');
        const current = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
        if (!current) throw new Error(`Memory m_${id} not found`);
        if (Number(current.revision) !== Number(input.expectedRevision)) {
          throw new Error(`Revision conflict: memory m_${id} is at revision ${current.revision} (expected ${input.expectedRevision})`);
        }
        const text = String(input.text ?? '').trim();
        if (!text) throw new Error('Memory text is empty');
        result = store.remember(memoryEditContext(db, context, current), {
          text,
          key: current.key,
          scope: current.scope,
          type: current.type,
          ...(current.domain ? { domain: current.domain } : {}),
          replace: true,
          expectedRevision: input.expectedRevision,
          confidence: Number(current.confidence),
          channel: current.channel || 'shared',
          pinned: Number(current.pinned) === 1,
        });
        break;
      }
      case 'memory_delete': {
        const id = Number(input.id);
        if (!Number.isInteger(id) || id < 1) throw new Error('Memory ID is required');
        const current = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
        if (!current) throw new Error(`Memory m_${id} not found`);
        if (Number(current.revision) !== Number(input.expectedRevision)) {
          throw new Error(`Revision conflict: memory m_${id} is at revision ${current.revision} (expected ${input.expectedRevision})`);
        }
        result = store.forget(memoryEditContext(db, context, current), {
          id: `m_${id}`,
          expectedRevision: input.expectedRevision,
        });
        break;
      }
      case 'history':
        result = store.history(context, input);
        break;
      case 'tdd_status':
        result = store.tddStatus(context, input);
        break;
      case 'task_start':
      case 'task_set_dor':
      case 'task_record_test':
      case 'task_run':
      case 'task_repair':
      case 'task_verify':
      case 'task_coverage':
      case 'task_mutation':
      case 'task_check':
      case 'task_done':
      case 'task_unblock':
      case 'task_reopen':
      case 'task_report':
      case 'task_get':
      case 'task_list':
      case 'task_assign':
      case 'retro':
      case 'project_status':
        result = callTaskOperation(store, db, context, request.operation, input);
        break;
      case 'project_skills_list':
      case 'project_skill_get':
      case 'project_skill_draft':
      case 'project_skill_transition':
      case 'project_skills_sync':
        result = callProjectSkillsOperation(store, db, context, request.operation, input, request.home);
        break;
      case 'project_adopt':
        result = callProjectAdopt(store, db, context, input, request.home);
        break;
      case 'strategy_create':
        result = store.strategyCreate(context, input);
        break;
      case 'strategy_list':
        result = store.strategyList(context, input);
        break;
      case 'strategy_get':
        result = store.strategyGet(context, input);
        break;
      case 'plan_create':
        result = store.planCreate(context, input);
        break;
      case 'plan_list':
        result = store.planList(context, input);
        break;
      case 'plan_get':
        result = store.planGet(context, input);
        break;
      case 'cycle_budget_set':
        if ((request.role && request.role !== 'human') || request.agentId || request.threadId) {
          throw new Error('Only a human can change the cycle budget');
        }
        result = store.cycleBudgetSet({ ...context, role: 'human' }, input);
        break;
      case 'cycle_start':
        result = store.cycleStart(context, input);
        break;
      case 'cycle_close':
        result = store.cycleClose(context, input);
        break;
      case 'cycle_list':
        result = store.cycleList(context, input);
        break;
      case 'cycle_get':
        result = store.cycleGet(context, input);
        break;
      case 'cycle_status':
        result = store.cycleStatus(context, input);
        break;
      case 'decision_create':
        result = store.decisionCreate(context, input);
        break;
      case 'decision_list':
        result = store.decisionList(context, input);
        break;
      case 'decision_resolve':
        result = store.decisionResolve(context, input);
        break;
      case 'decision_reopen':
        result = store.decisionReopen(context, input);
        break;
      default:
        throw new Error(`Unsupported operation: ${request.operation}`);
    }
  }
  process.stdout.write(JSON.stringify({ ok: true, result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
  process.exitCode = 1;
} finally {
  try { store?.close(); } catch { /* worker is exiting */ }
  try { fallbackDb?.close(); } catch { /* worker is exiting */ }
}
