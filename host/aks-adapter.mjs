import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createKnowledgeStore } from './src/aks/api.mjs';
import { loadConfig, openMemory } from './src/aks/db.mjs';
import { paths } from './src/aks/paths.mjs';
import { agentDefinitions } from './src/aks/agents.mjs';
import { learnSkill, linkSkillsToAgents, moveSkill, officialSkillsSearch, parseSkillFile } from './src/aks/skills.mjs';
import { syncSkills } from './src/aks/sources.mjs';
import { slugify } from './src/aks/util.mjs';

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

function readDashboard(home) {
  const p = paths({ home });
  const config = loadConfig(p);
  const db = new DatabaseSync(p.memoryDb, { readOnly: true });
  try {
    const projectRows = db.prepare(`
      SELECT id, name, code, path, remote, domains, created_at, last_seen
      FROM projects
    `).all();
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
      SELECT id, project_id, scope, type, key, title, status, confidence, revision, source, updated_at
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

    const projectMap = new Map();
    for (const row of projectRows) {
      let domains = [];
      try {
        const parsed = JSON.parse(row.domains || '[]');
        if (Array.isArray(parsed)) domains = parsed.map(String);
      } catch { /* keep empty */ }
      const entry = {
        id: row.id,
        name: row.name,
        code: row.code ?? null,
        path: row.path ?? null,
        remote: row.remote ?? null,
        domains,
        memoryCount: 0,
        memoryActive: 0,
        memoryProposed: 0,
        taskCount: 0,
        taskByStatus: {},
        lastMemoryAt: null,
        lastTaskAt: null,
        updatedAt: null,
        bindings: [],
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
    for (const row of skillRows) skillCounts.set(row.status, (skillCounts.get(row.status) || 0) + 1);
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
        semantic: Boolean(config.semantic),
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
        skills: skillRows.length,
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
        status: row.status,
        confidence: Number(row.confidence),
        revision: Number(row.revision),
        source: row.source ?? null,
        updatedAt: timestamp(row.updated_at) ?? 0,
      })),
      skills: skillRows.map((row) => ({
        name: row.name,
        status: row.status,
        scope: row.scope,
        origin: row.origin,
        description: row.description ?? '',
        usageCount: Number(row.usage_count) || 0,
        successCount: Number(row.success_count) || 0,
        failureCount: Number(row.failure_count) || 0,
        lastUsedAt: timestamp(row.last_used),
        updatedAt: timestamp(row.updated_at) ?? 0,
      })),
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

function handleSkills(request) {
  const p = paths({ home: request.home || undefined });
  const input = request.input ?? {};
  const writable = ['skills_draft', 'skills_transition', 'skills_sync'].includes(request.operation);
  const db = openMemory({ p, readOnly: !writable });
  const linkToConfiguredAgents = () => {
    const config = loadConfig(p);
    const defs = agentDefinitions();
    const targets = (config.agents ?? [])
      .map((agent) => defs[agent])
      .filter(Boolean)
      .flatMap((agent) => agent.skills);
    if (!targets.length) return [];
    return linkSkillsToAgents(db, p, targets.map((dir) => ({ path: dir })), { dryRun: false });
  };
  try {
    switch (request.operation) {
      case 'skills_list': {
        const rows = db.prepare('SELECT * FROM skills ORDER BY status, name').all();
        const visible = input.all === true ? rows : rows.filter((row) => row.status === 'active');
        return { skills: visible.map(skillView) };
      }
      case 'skills_search': {
        const query = String(input.query ?? '').trim().toLowerCase();
        const rows = db.prepare("SELECT * FROM skills WHERE status = 'active' ORDER BY name").all();
        const local = rows
          .filter((row) => !query || `${row.name} ${row.description ?? ''}`.toLowerCase().includes(query))
          .map(skillView);
        let online = null;
        if (input.online === true) {
          online = officialSkillsSearch(String(input.query ?? ''), { offline: false });
        }
        return { query: String(input.query ?? ''), local, online };
      }
      case 'skills_get': {
        const name = slugify(input.name);
        if (!name) throw new Error('Skill name is required');
        const row = db.prepare("SELECT * FROM skills WHERE name = ? AND status = 'active'").get(name);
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
        if (!input.dryRun && !input.offline) {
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

let store;
try {
  const request = JSON.parse(await readStdin());
  store = createKnowledgeStore({ home: request.home || undefined });
  const context = {
    source: 'bb-plugin',
    sourceRef: request.threadId ? `thread:${request.threadId}` : undefined,
    taskId: request.taskId || undefined,
    agentId: request.agentId || undefined,
  };
  let result;
  if (request.operation === 'status') {
    result = { apiVersion: store.version };
  } else if (request.operation === 'dashboard') {
    result = readDashboard(request.home || undefined);
  } else if (String(request.operation).startsWith('skills_')) {
    result = handleSkills(request);
  } else {
    if (!request.serverId || !request.externalProjectId || !request.projectName) {
      throw new Error('Trusted project context is required');
    }
    const project = store.bindProject({
      serverId: request.serverId,
      externalProjectId: request.externalProjectId,
      aksProjectId: request.aksProjectId || undefined,
      name: request.projectName,
    });
    context.projectId = project.id;
    switch (request.operation) {
      case 'remember':
        result = store.remember(context, request.input ?? {});
        break;
      case 'recall':
        result = store.recall(context, request.input ?? {});
        break;
      case 'get':
        result = store.get(context, request.input?.id);
        break;
      case 'forget':
        result = store.forget(context, request.input ?? {});
        break;
      case 'history':
        result = store.history(context, request.input ?? {});
        break;
      case 'tdd_status':
        result = store.tddStatus(context, request.input ?? {});
        break;
      case 'task_done':
        result = store.taskDone(context, request.input ?? {});
        break;
      case 'task_record_test':
        result = store.taskRecordTest(context, request.input ?? {});
        break;
      case 'task_repair':
        result = store.taskRepair(context, request.input ?? {});
        break;
      case 'task_verify':
        result = store.taskVerify(context, request.input ?? {});
        break;
      case 'task_coverage':
        result = store.taskCoverage(context, request.input ?? {});
        break;
      case 'task_mutation':
        result = store.taskMutation(context, request.input ?? {});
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
}
