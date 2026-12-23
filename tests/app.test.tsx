// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { SearchableSelect } from "../components/searchable-select";
import { NativeProjectSettingsSection, parseNativeProjectSettingsRoute } from "../components/native-project-settings";
import app from "../app";

function chooseSearchable(input: HTMLElement, optionLabel: string, query?: string) {
  if (input.getAttribute("aria-expanded") !== "true") fireEvent.focus(input);
  if (query !== undefined) fireEvent.change(input, { target: { value: query } });
  const listboxId = input.getAttribute("aria-controls");
  const listbox = listboxId ? document.getElementById(listboxId) : null;
  if (!listbox) throw new Error("SearchableSelect listbox is not open");
  fireEvent.click(within(listbox).getByRole("option", { name: optionLabel }));
}

function installSubmissionDataApi() {
  const calls: unknown[] = [];
  const key = "experimental_setSubmissionData";
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, key);
  Object.defineProperty(Object.prototype, key, {
    configurable: true,
    writable: true,
    value(data: unknown) {
      calls.push(data);
    },
  });
  return {
    calls,
    restore() {
      if (previous !== undefined) {
        Object.defineProperty(Object.prototype, key, previous);
      } else {
        Reflect.deleteProperty(Object.prototype, key);
      }
    },
  };
}

function dashboard(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: new Date().toISOString(),
    activation: {
      state: "ready",
      ready: true,
      hostId: "host_test",
      coreApiVersion: 1,
      conflictsDisabled: [],
      pendingConflicts: [],
      error: null,
    },
    settings: {
      autoDisableConflicts: true,
      extraConflictingPlugins: "",
      memoryHostId: "",
      aksHome: "",
      autoHealProjects: true,
      skillsRouterEnabled: false,
    },
    modeDefaults: {},
    loadError: null,
    storage: {
      memoryDb: "/tmp/aks.db",
      historyDb: "/tmp/history.db",
      memoryDbBytes: 2048,
      historyDbBytes: 1024,
      totalBytes: 3072,
    },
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
      projects: 3,
      projectsActive: 1,
      projectsCoded: 1,
      memories: 2,
      memoriesActive: 1,
      memoriesProposed: 1,
      memoriesDisputed: 0,
      memoriesArchived: 0,
      tasks: 1,
      tasksByStatus: { done: 1 },
      skills: 0,
      skillsActive: 0,
      skillsDraft: 0,
    },
    history: { sessions: 0, turns: 0, lastTurnAt: null },
    memoryTypes: [{ type: "fact", count: 2 }],
    memoryScopes: [{ scope: "project", count: 2 }],
    projects: [
      {
        id: "p_demo",
        name: "Demo",
        code: "DEM",
        path: "/tmp/demo",
        remote: null,
        domains: [],
        memoryCount: 2,
        memoryActive: 1,
        memoryProposed: 1,
        taskCount: 1,
        taskByStatus: { done: 1 },
        lastMemoryAt: 2000,
        lastTaskAt: 2000,
        updatedAt: 2000,
        bbProjectId: "proj_demo",
        bbProjectName: "Demo BB",
        bound: true,
        gitRemoteUrl: "https://github.com/acme/demo.git",
        repoUrl: "https://github.com/acme/demo",
        repoLabel: "GitHub",
      },
    ],
    tasks: [
      {
        id: "DEM-1",
        projectId: "p_demo",
        projectName: "Demo",
        projectCode: "DEM",
        description: "Dashboard task",
        status: "done",
        score: 9,
        qualityLevel: 1,
        reportPath: null,
        createdAt: 1000,
        updatedAt: 2000,
        closedAt: 2000,
      },
    ],
    memories: [
      {
        id: 1,
        projectId: "p_demo",
        projectName: "Demo",
        scope: "project",
        type: "fact",
        key: "demo.key",
        title: "Demo memory",
        status: "active",
        confidence: 0.8,
        revision: 1,
        source: "bb-plugin",
        updatedAt: 2000,
      },
    ],
    skills: [],
    prompts: {
      available: true,
      error: null,
      total: 2,
      unique: 1,
      withAttachments: 0,
      items: [
        {
          text: "Fix the build",
          preview: "Fix the build",
          count: 2,
          chars: 13,
          approxTokens: 4,
          lastUsedAt: 2000,
          projectIds: ["proj_demo"],
          projectNames: ["Demo BB"],
        },
      ],
    },
    skillsRouterStats: {
      totalSkills: 125,
      managedSkills: 46,
      baselineTokens: 1990,
      managedTokens: 1990,
      routerOverheadTokens: 794,
      savingsTokens: 1196,
      savingsPercent: 60,
      categories: 14,
    },
    context: {
      skillName: "aks-memory",
      skillChars: 2000,
      skillTokens: 500,
      skillSummaryChars: 120,
      skillSummaryTokens: 30,
      toolCount: 5,
      toolInstructionsChars: 400,
      toolInstructionsTokens: 100,
      alwaysOnTokens: 130,
      recallMaxTokens: 600,
      historyMaxTokens: 800,
    },
    ...overrides,
  };
}

describe("AKS Memory page", () => {
  it("renders tabs without looping and saves settings through RPC", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const dashboardCall = vi.fn(() => dashboard());
    const settingsUpdate = vi.fn(() => ({
      settings: { ...dashboard().settings, autoDisableConflicts: false },
      activation: dashboard().activation,
    }));
    const skillsSync = vi.fn(() => ({ ok: true, message: "Синхронизация навыков: установлено 0, обновлено 0, актуально 0" }));
    const semanticStatus = vi.fn(async () => ({
      enabled: false, provider: "command", cmd: "", model: "", dimensions: 0, minScore: 0.25, embeddings: 0,
    }));
    const semanticUpdate = vi.fn(async () => ({
      enabled: true, provider: "command", cmd: "node embed.mjs", model: "m", dimensions: 2, minScore: 0.25, embeddings: 2,
    }));
    const semanticReindex = vi.fn(async () => ({ model: "m", indexed: 2, skipped: 0, errors: [], total: 2 }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: dashboardCall,
          settings_update: settingsUpdate,
          activation_refresh: () => dashboard().activation,
          skills_sync: skillsSync,
          semantic_status: semanticStatus,
          semantic_update: semanticUpdate,
          semantic_reindex: semanticReindex,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    await slot.findByText("Состояние подключения");
    expect(dashboardCall).toHaveBeenCalledTimes(1);
    for (const name of ["Обзор", "Разработка", "Знания", "Статистика", "Настройки"]) {
      expect(slot.getByRole("tablist", { name })).toBeTruthy();
    }

    chooseSearchable(slot.getByRole("combobox", { name: "Перейти в раздел" }), "Проекты", "проек");
    await slot.findByText("Demo");
    const link = slot.getByRole("link", { name: /GitHub/ });
    expect(link.getAttribute("href")).toBe("https://github.com/acme/demo");

    fireEvent.click(slot.getByRole("tab", { name: /Промпты/ }));
    await slot.findByText("Fix the build");
    expect(slot.getByText("×2")).toBeTruthy();

    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    const syncButton = await slot.findByRole("button", { name: "Синхронизировать источники" });
    fireEvent.click(syncButton);
    await vi.waitFor(() => expect(skillsSync).toHaveBeenCalledTimes(1));
    await slot.findByText(/Синхронизация навыков/);

    fireEvent.click(slot.getByRole("tab", { name: /Настройки/ }));
    await slot.findByText("Параметры AKS Memory");
    fireEvent.click(slot.getByRole("switch", { name: /Автоматически отключать/ }));
    const save = await slot.findByRole("button", { name: "Сохранить и проверить" });
    await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await vi.waitFor(() => expect(settingsUpdate).toHaveBeenCalledTimes(1));
    expect(settingsUpdate.mock.calls[0]![0]).toMatchObject({ autoDisableConflicts: false });
    slot.lifecycle.unmount();
  });

  it("opens thread mode settings from the settings tab", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: { dashboard: () => base },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    try {
      await slot.findByText("AKS Memory");
      fireEvent.click(slot.getByRole("tab", { name: /Настройки/ }));
      fireEvent.click(await slot.findByRole("button", { name: "Настроить модели по умолчанию для режимов диалога" }));
      expect(slot.getByRole("tab", { name: "Режимы диалога" }).getAttribute("aria-selected")).toBe("true");
      expect(slot.getByText("Режимы, права и модели по умолчанию")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("registers a plugin settings section linking to thread mode settings", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const section = loaded.settingsSections[0]!;
    expect(section).toMatchObject({ id: "mode-defaults", title: "Режимы диалога" });
    const slot = renderSlot(section, {}, {});
    try {
      fireEvent.click(slot.getByRole("button", { name: "Открыть в AKS Memory" }));
      expect(slot.navigateCalls).toContainEqual({
        method: "toPluginPanel",
        path: "status",
        options: { experimental_search: "tab=modes" },
      });
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("loads and saves model overrides in only the selected project's scope", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const getScope = vi.fn(async () => ({ overrides: {}, defaults: {
      orchestrator: { providerId: "codex", model: "fixture-global" },
    } }));
    const save = vi.fn(async (input: { defaults: Record<string, unknown> }) => ({
      ok: true, defaults: input.defaults,
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=modes" }, {
      rpc: { dashboard: () => base, aks_mode_defaults_project: getScope, aks_mode_defaults_update: save },
      context: { projectId: null, threadId: null }, realtimeConnectionState: "connected",
    });
    try {
      const selector = await slot.findByRole("combobox", { name: "Область настроек моделей" });
      chooseSearchable(selector, "Demo", "dem");
      await vi.waitFor(() => expect(getScope).toHaveBeenCalledWith({ projectId: "proj_demo" }));
      await slot.findByText(/Наследуется: fixture-global/);
      fireEvent.click(slot.getByRole("button", { name: "Выбрать модель для режима orchestrator" }));
      const row = slot.container.querySelector('[data-aks-mode-default="orchestrator"]') as HTMLElement;
      fireEvent.change(within(row).getByLabelText("Provider ID"), { target: { value: "claude" } });
      fireEvent.change(within(row).getByLabelText("Model"), { target: { value: "fixture-project" } });
      fireEvent.click(within(row).getByRole("button", { name: "Apply execution selection" }));
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith({
        projectId: "proj_demo",
        defaults: { orchestrator: expect.objectContaining({ providerId: "claude", model: "fixture-project" }) },
      }));
      await slot.findByText("Модели по умолчанию сохранены для проекта");
    } finally { slot.lifecycle.unmount(); }
  });

  it("saves a dedicated verifier model without replacing the worker default", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    base.modeDefaults = { worker: { providerId: "claude", model: "fixture-worker", reasoningLevel: "medium" } };
    const update = vi.fn(async (input: { defaults: Record<string, unknown> }) => ({
      ok: true, defaults: input.defaults,
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=modes" }, {
      rpc: { dashboard: () => base, aks_mode_defaults_update: update },
      context: { projectId: null, threadId: null }, realtimeConnectionState: "connected",
    });
    try {
      fireEvent.click(await slot.findByRole("button", { name: "Подробнее о режиме worker" }));
      fireEvent.click(slot.getByRole("button", { name: "Выбрать модель для роли verifier" }));
      const row = slot.container.querySelector('[data-aks-role-default="verifier"]') as HTMLElement;
      fireEvent.change(within(row).getByLabelText("Provider ID"), { target: { value: "codex" } });
      fireEvent.change(within(row).getByLabelText("Model"), { target: { value: "fixture-review" } });
      fireEvent.click(within(row).getByRole("button", { name: "Apply execution selection" }));
      await vi.waitFor(() => expect(update).toHaveBeenCalledWith({
        defaults: {
          worker: expect.objectContaining({ providerId: "claude", model: "fixture-worker" }),
          "worker:verifier": expect.objectContaining({ providerId: "codex", model: "fixture-review" }),
        },
      }));
      await slot.findByText("Модели по умолчанию сохранены");
    } finally { slot.lifecycle.unmount(); }
  });

  it("renders collapsed thread modes with optional Plan mode and saves a default model from the row", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const modeDefaultsUpdate = vi.fn(async (input: { defaults: Record<string, unknown> }) => ({
      ok: true,
      defaults: input.defaults,
    }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "", experimental_search: "?tab=modes" },
      {
        rpc: { dashboard: () => base, aks_mode_defaults_update: modeDefaultsUpdate },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    try {
      await slot.findByText("AKS Memory");
      expect(slot.getByRole("tab", { name: "Режимы диалога" }).getAttribute("aria-selected")).toBe("true");
      expect(slot.getByText("Режимы, права и модели по умолчанию")).toBeTruthy();
      expect(slot.getByText(/Режимы задают роль агента и доступные инструменты/)).toBeTruthy();
      for (const mode of ["off", "strategist", "orchestrator", "worker"]) {
        expect(slot.getByRole("button", { name: `Подробнее о режиме ${mode}` })).toBeTruthy();
        expect(slot.getByRole("button", { name: `Выбрать модель для режима ${mode}` })).toBeTruthy();
      }
      expect(slot.queryAllByText("read-only")).toHaveLength(0);
      expect(slot.queryByText(/Отличие от orchestrator:/)).toBeNull();
      expect(slot.queryByText(/Отличие от strategist:/)).toBeNull();

      fireEvent.click(slot.getByRole("button", { name: "Подробнее о режиме strategist" }));
      expect(slot.getByText(/Отличие от orchestrator:/)).toBeTruthy();
      expect(slot.getByRole("button", { name: "Свернуть о режиме strategist" }).getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(slot.getByRole("button", { name: "Подробнее о режиме worker" }));
      expect(slot.getAllByText("read-only")).toHaveLength(3);
      expect(slot.queryByText(/Отличие от orchestrator:/)).toBeNull();
      for (const role of ["planner", "test-writer", "implementer", "verifier", "researcher"]) {
        expect(slot.getByText(role, { selector: "span" })).toBeTruthy();
      }
      expect(slot.queryByText(/ворот/)).toBeNull();

      fireEvent.click(slot.getByRole("button", { name: "Выбрать модель для режима orchestrator" }));
      const row = slot.container.querySelector('[data-aks-mode-default="orchestrator"]') as HTMLElement;
      fireEvent.change(within(row).getByLabelText("Provider ID"), { target: { value: "claude" } });
      fireEvent.change(within(row).getByLabelText("Model"), { target: { value: "sonnet" } });
      fireEvent.change(within(row).getByLabelText("Reasoning level"), { target: { value: "high" } });
      fireEvent.click(within(row).getByRole("button", { name: "Apply execution selection" }));
      await vi.waitFor(() => expect(modeDefaultsUpdate).toHaveBeenCalledTimes(1));
      expect(modeDefaultsUpdate).toHaveBeenCalledWith({
        defaults: {
          orchestrator: {
            providerId: "claude",
            model: "sonnet",
            reasoningLevel: "high",
          },
        },
      });
      await slot.findByText("Модели по умолчанию сохранены");
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders strategy, plans, cycles and decisions and creates a strategy", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const state = {
      projectId: "proj_demo",
      strategies: [{
        id: 1, project_id: "p_demo", title: "Direction", vision: "Shared memory",
        value_proposition: "Local-first", differentiation: "BB integration",
        goals: ["Adoption"], metrics: ["quality=8"], guardrails: ["coverage>=80"],
        horizon: "quarter", status: "active", owner: "thr_strategist",
        created_at: 1000, updated_at: 2000,
      }],
      plans: [{
        id: 2, strategy_id: 1, project_id: "p_demo", title: "MVP plan", goal: "Ship cycles",
        scope: "core", assumptions: "", risks: "migration", rollback_plan: "revert",
        status: "ready", created_at: 1000, updated_at: 2000,
      }],
      cycles: [{
        id: 3, kind: "implementation", project_id: "p_demo", plan_id: 2, strategy_id: 1,
        task_id: "DEM-1", iteration: 1, hypothesis: "Cycle improves quality",
        baseline: { score: 7 }, evaluation: { score: 8 }, metrics_delta: { score: 1 },
        guardrails: [], improvement: 1, guardrail_violation: 0, verdict: "keep",
        stop_reason: null, note: "improved", status: "closed", created_at: 1000, closed_at: 2000,
      }],
      cycleStatus: {
        cycles: [], recommended: "iterate", reason: "improvement available",
        no_improvement_streak: 0, patience: 2, min_delta: 0.01, last_cycle_id: 3,
      },
      decisions: [{
        memory_id: 5, project_id: "p_demo", status: "open", blocking: 1,
        context: "Before storage", chosen_option: null, rationale: null,
        created_at: 1000, updated_at: 2000, revision: 1, key: "decision.storage",
        title: "Choose storage", body: "Choose storage", memory_status: "active", memory_revision: 1,
        options: [
          { idx: 1, label: "SQLite", description: null, tradeoffs: null, chosen: 0 },
          { idx: 2, label: "Postgres", description: null, tradeoffs: null, chosen: 0 },
        ],
      }],
    };
    const planningState = vi.fn(async () => state);
    const planningAction = vi.fn(async () => ({ ok: true, message: "Сохранено" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => base,
          activation_refresh: () => base.activation,
          planning_state: planningState,
          planning_action: planningAction,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    try {
      await slot.findByText("AKS Memory");
      fireEvent.click(slot.getByRole("tab", { name: /Стратегия/ }));
      await slot.findByText("#1 Direction");
      expect(planningState).toHaveBeenCalledWith({ projectId: "proj_demo" });
      await slot.findByText("#2 MVP plan");
      await slot.findByText("Cycle improves quality");
      await slot.findByText("Choose storage");
      expect(slot.getByText(/blocking-решения/)).toBeTruthy();

      fireEvent.click(slot.getByRole("button", { name: "Лимит циклов" }));
      fireEvent.change(slot.getByLabelText("Задача для лимита циклов"), { target: { value: "DEM-1" } });
      fireEvent.change(slot.getByLabelText("Максимум циклов задачи"), { target: { value: "3" } });
      fireEvent.click(slot.getByRole("button", { name: "Сохранить лимит" }));
      await vi.waitFor(() => expect(planningAction).toHaveBeenCalledWith({
        projectId: "proj_demo", action: "cycle_budget_set", input: { taskId: "DEM-1", maxCycles: 3 },
      }));
      await slot.findByText("Сохранено");


      fireEvent.click(slot.getByRole("button", { name: "Новая стратегия" }));
      fireEvent.change(slot.getByLabelText("Название стратегии"), { target: { value: "New direction" } });
      fireEvent.change(slot.getByLabelText("Цели стратегии"), { target: { value: "Growth|Trust" } });
      fireEvent.click(slot.getByRole("button", { name: "Создать стратегию" }));
      await vi.waitFor(() => expect(planningAction).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "proj_demo",
        action: "strategy_create",
        input: expect.objectContaining({ title: "New direction", goals: ["Growth", "Trust"] }),
      })));
      await slot.findByText("Сохранено");

      fireEvent.click(slot.getByRole("button", { name: "Принять решение" }));
      fireEvent.change(slot.getByLabelText("Обоснование решения m_5"), { target: { value: "Local-first" } });
      fireEvent.click(slot.getByRole("button", { name: "Принять" }));
      await vi.waitFor(() => expect(planningAction).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "proj_demo",
        action: "decision_resolve",
        input: expect.objectContaining({ id: "m_5", choice: 1, rationale: "Local-first" }),
      })));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders memory graph, filters by project and saves optional semantic settings", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const graph = {
      nodes: [
        {
          id: "m_1", kind: "memory", label: "Demo memory", subtitle: "project/fact · demo.key",
          project_id: "p_demo", scope: "project", channel: "shared", type: "fact", status: "active",
          confidence: 0.8, evidence_count: 2, pinned: true, size: 2, flags: ["pinned"], metadata: {},
        },
        {
          id: "task:DEM-1", kind: "task", label: "DEM-1 Dashboard task", subtitle: "done",
          project_id: "p_demo", status: "done", size: 1.4, flags: [], metadata: {},
        },
        {
          id: "project:p_demo", kind: "project", label: "Demo", subtitle: "DEM",
          project_id: "p_demo", status: "active", size: 1, flags: [], metadata: {},
        },
      ],
      edges: [
        { id: "project:p_demo->m_1:contains", source: "project:p_demo", target: "m_1", relation: "contains", weight: 1 },
        { id: "project:p_demo->task:DEM-1:contains", source: "project:p_demo", target: "task:DEM-1", relation: "contains", weight: 1 },
      ],
      stats: {
        memory: {
          total: 2, active: 1, proposed: 1, disputed: 0, stale: 0, pinned: 1,
          conflictsOpen: 0, claimsActive: 0, embeddings: 0, byType: { fact: 2 }, byScope: { project: 2 },
        },
        tasks: { total: 1, byStatus: { done: 1 } },
        cycles: { total: 0, open: 0 },
        skills: { total: 0 },
        projects: 1,
        byProject: [{ id: "p_demo", name: "Demo", code: "DEM", memories: 2, active: 1, tasks: 1, done: 1, conflicts: 0, cycles: 0 }],
      },
      meta: { generated_at: 1, nodes: 3, edges: 2, truncated: false, limit: 300 },
    };
    const graphCall = vi.fn(async () => graph);
    const semanticStatus = vi.fn(async () => ({
      enabled: false, provider: "command", cmd: "", model: "", dimensions: 0, minScore: 0.25, embeddings: 0,
    }));
    const semanticUpdate = vi.fn(async () => ({
      enabled: true, provider: "command", cmd: "node embed.mjs", model: "local-2d", dimensions: 2, minScore: 0.25, embeddings: 2,
    }));
    const semanticReindex = vi.fn(async () => ({ model: "local-2d", indexed: 2, skipped: 0, errors: [], total: 2 }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => base,
          activation_refresh: () => base.activation,
          graph: graphCall,
          semantic_status: semanticStatus,
          semantic_update: semanticUpdate,
          semantic_reindex: semanticReindex,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Граф/ }));
    await slot.findByText("Граф знаний");
    expect(slot.getByRole("combobox", { name: "Фокус графа" })).toBeTruthy();
    expect((slot.getByRole("checkbox", { name: "Память" }) as HTMLInputElement).checked).toBe(true);
    expect((slot.getByRole("checkbox", { name: "Задачи" }) as HTMLInputElement).checked).toBe(false);
    expect(slot.container.querySelector("svg text")?.textContent).toBe("Demo memory");
    const node = await slot.findByRole("button", { name: /память: Demo memory/ });
    expect(graphCall).toHaveBeenCalledWith(expect.objectContaining({ limit: 600, statuses: "active" }));
    fireEvent.click(node);
    await slot.findByText("Связи");
    fireEvent.click(slot.getByRole("button", { name: "Фильтр по проектам" }));
    fireEvent.click(slot.getByRole("checkbox", { name: /Demo/ }));
    await vi.waitFor(() => expect(graphCall).toHaveBeenCalledWith(expect.objectContaining({
      projectIds: ["p_demo"],
    })));

    fireEvent.click(slot.getByRole("tab", { name: /Настройки/ }));
    await slot.findByText("Семантический поиск (опционально)");
    fireEvent.change(slot.getByPlaceholderText("node /path/to/embed.mjs"), { target: { value: "node embed.mjs" } });
    fireEvent.change(slot.getByPlaceholderText("local-embed-768"), { target: { value: "local-2d" } });
    fireEvent.click(slot.getByRole("button", { name: "Сохранить семантику" }));
    await vi.waitFor(() => expect(semanticUpdate).toHaveBeenCalledWith(expect.objectContaining({
      cmd: "node embed.mjs", model: "local-2d", provider: "command",
    })));
    slot.lifecycle.unmount();
  });

  it("shows project health warnings and rebinds a duplicate to the canonical AKS project", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const legacy = {
      ...base.projects[0]!,
      id: "p_legacy",
      name: "Legacy",
      code: null,
      path: null,
      bound: true,
      bbProjectId: "proj_legacy",
      bbProjectName: "Legacy BB",
      health: {
        hasPath: false,
        hasCode: false,
        hasQualityFile: false,
        qualityFile: null,
        gates: { tdd: false, dor: false, dod: false },
        duplicate: true,
        duplicates: [{ id: "p_target", name: "Target", path: "/tmp/target" }],
        warnings: ["AKS project p_legacy has no path. Bind BB project source path or run aks project init --code ABC in the project directory."],
      },
    };
    const target = {
      ...base.projects[0]!,
      id: "p_target",
      name: "Target",
      code: "TGT",
      path: "/tmp/target",
      bound: false,
      bbProjectId: null,
      bbProjectName: null,
      health: {
        hasPath: true,
        hasCode: true,
        hasQualityFile: true,
        qualityFile: "/tmp/target/.ai/quality.yml",
        gates: { tdd: true, dor: true, dod: true },
        duplicate: true,
        duplicates: [{ id: "p_legacy", name: "Legacy", path: null }],
        warnings: ["Duplicate AKS project with p_legacy"],
      },
    };
    const rebind = vi.fn(async () => ({
      ok: true,
      action: "rebind",
      message: "Привязка обновлена: p_legacy → p_target",
      projects: [],
      bbProjects: [],
      duplicates: [],
    }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => dashboard({ projects: [legacy, target] }),
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          projects_binding: rebind,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Проекты/ }));
    await slot.findByText(/has no path/);
    expect(slot.getByText("нет quality.yml")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Привязать к AKS" }));
    await vi.waitFor(() => expect(rebind).toHaveBeenCalledWith({
      action: "rebind",
      projectId: "proj_legacy",
      aksProjectId: "p_target",
    }));
    await slot.findByText(/Привязка обновлена/);
    slot.lifecycle.unmount();
  });

  it("fixes a duplicate through a dry-run preview and an explicit confirmation", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const duplicate = {
      ...base.projects[0]!,
      id: "p_dup",
      name: "Dup",
      code: "DUP",
      path: "/tmp/dup",
      bound: true,
      bbProjectId: "proj_dup",
      bbProjectName: "Dup BB",
      health: {
        hasPath: true,
        hasCode: true,
        hasQualityFile: true,
        qualityFile: "/tmp/dup/.ai/quality.yml",
        gates: { tdd: true, dor: true, dod: true },
        duplicate: true,
        duplicates: [{ id: "p_canon", name: "Canon", code: "CAN", path: "/tmp/canon" }],
        warnings: ["Duplicate AKS project with p_canon"],
      },
    };
    const calls: Array<Record<string, unknown>> = [];
    const rebind = vi.fn(async (input: Record<string, unknown>) => {
      calls.push(input);
      if (input.dryRun) {
        return {
          ok: true,
          action: "dedupe",
          message: "Проверка: перенести память 3, задачи 2 → CAN Canon (p_canon); архивировать дублей: 1",
          projects: [],
          bbProjects: [],
          duplicates: [],
        };
      }
      return {
        ok: true,
        action: "dedupe",
        message: "Дубль убран: перенесено память 3, задачи 2 → CAN Canon (p_canon); архивировано дублей: 1",
        projects: [],
        bbProjects: [],
        duplicates: [],
      };
    });
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => dashboard({ projects: [duplicate] }),
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          projects_binding: rebind,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Проекты/ }));
    await slot.findByText(/Duplicate AKS project with p_canon/);

    // Step 1: the button previews the move without touching data.
    fireEvent.click(slot.getByRole("button", { name: "Убрать дубль" }));
    await vi.waitFor(() => expect(rebind).toHaveBeenCalledWith({
      action: "dedupe",
      projectId: "proj_dup",
      dryRun: true,
    }));
    await slot.findByText(/перенести память 3, задачи 2/);

    // Step 2: confirmation performs the dedupe.
    fireEvent.click(slot.getByRole("button", { name: "Перенести и убрать дубль" }));
    await vi.waitFor(() => expect(rebind).toHaveBeenCalledWith({
      action: "dedupe",
      projectId: "proj_dup",
    }));
    await slot.findByText(/Дубль убран/);
    slot.lifecycle.unmount();
  });

  it("shows a project skeleton while the composer project state is loading", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    let resolveState: (value: Record<string, unknown>) => void = () => {};
    const pendingState = new Promise<Record<string, unknown>>((resolve) => {
      resolveState = resolve;
    });
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_skeleton",
        projectId: "proj_demo",
        environmentId: null,
      },
      text: "",
    };
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_skeleton" },
      composer,
      rpc: { aks_thread_state: vi.fn(() => pendingState) },
    });
    await slot.findByTestId("aks-project-skeleton");
    const projectSection = slot.getByRole("region", { name: "Проект" });
    expect(projectSection.getAttribute("aria-busy")).toBe("true");
    expect(within(projectSection).getByText("Загрузка проекта…")).toBeTruthy();

    resolveState({
      threadId: "thr_skeleton",
      mode: "off",
      role: null,
      taskId: null,
      project: {
        id: "proj_demo",
        name: "Demo BB",
        aksProjectId: "p_demo",
        code: "DEM",
        path: "/tmp/demo",
        hostId: "host_primary",
        quality: {
          hasQualityFile: true,
          qualityFile: "/tmp/demo/.ai/quality.yml",
          adopted: true,
          gates: { tdd: true, dor: true, dod: true },
          warnings: [],
        },
      },
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
    });
    await slot.findByText("Demo BB");
    expect(slot.queryByTestId("aks-project-skeleton")).toBeNull();
    expect(projectSection.getAttribute("aria-busy")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("offers the duplicate fix from the composer project card", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    const composer = {
      scope: {
        kind: "new-thread" as const,
        projectId: "proj_dup",
      },
    };
    const projectState = vi.fn(async () => ({
      id: "proj_dup",
      name: "Dup BB",
      aksProjectId: "p_dup",
      code: "DUP",
      path: "/tmp/dup",
      bbProjectId: "proj_dup",
      duplicates: [{ id: "p_canon", name: "Canon", code: "CAN" }],
      quality: {
        hasQualityFile: true,
        qualityFile: "/tmp/dup/.ai/quality.yml",
        adopted: true,
        gates: { tdd: true, dor: true, dod: true },
        warnings: ["Duplicate AKS project with p_canon"],
      },
    }));
    const rebind = vi.fn(async (input: Record<string, unknown>) => {
      if (input.dryRun) {
        return {
          ok: true,
          action: "dedupe",
          message: "Проверка: перенести память 1, задачи 0 → CAN Canon (p_canon); архивировать дублей: 1",
          projects: [],
          bbProjects: [],
          duplicates: [],
        };
      }
      return {
        ok: true,
        action: "dedupe",
        message: "Дубль убран: перенесено память 1, задачи 0 → CAN Canon (p_canon); архивировано дублей: 1",
        projects: [],
        bbProjects: [],
        duplicates: [],
      };
    });
    const pendingState = vi.fn(async () => ({
      projectId: "proj_dup",
      mode: "off",
      role: null,
      updatedAt: null,
    }));
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_dup" },
      composer,
      rpc: {
        project_state: projectState,
        projects_binding: rebind,
        aks_thread_pending_state: pendingState,
      },
    });
    await slot.findByText("Dup BB");
    await slot.findByText(/Duplicate AKS project with p_canon/);

    fireEvent.click(slot.getByRole("button", { name: "Убрать дубль" }));
    await vi.waitFor(() => expect(rebind).toHaveBeenCalledWith({
      action: "dedupe",
      projectId: "proj_dup",
      dryRun: true,
    }));
    await slot.findByText(/перенести память 1, задачи 0/);
    fireEvent.click(slot.getByRole("button", { name: "Перенести и убрать дубль" }));
    await vi.waitFor(() => expect(rebind).toHaveBeenCalledWith({
      action: "dedupe",
      projectId: "proj_dup",
    }));
    await slot.findByText(/Дубль убран/);
    slot.lifecycle.unmount();
  });

  it("keeps a project adoption error visible after the failed attempt", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    const projectState = vi.fn(async () => ({
      id: "proj_dead",
      name: "Dead path",
      aksProjectId: "p_dead",
      code: null,
      path: "/home/alex/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_x-1/dead",
      bbProjectId: "proj_dead",
      duplicates: [],
      quality: {
        hasQualityFile: false,
        qualityFile: null,
        adopted: false,
        gates: { tdd: false, dor: false, dod: false },
        warnings: ["quality.yml not found (.ai/quality.yml)"],
      },
    }));
    const adopt = vi.fn(async () => ({
      ok: false,
      message: "Project path does not exist: /home/alex/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_x-1/dead",
    }));
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_dead" },
      composer: { scope: { kind: "new-thread" as const, projectId: "proj_dead" } },
      rpc: {
        project_state: projectState,
        project_adopt: adopt,
        aks_thread_pending_state: vi.fn(async () => ({
          projectId: "proj_dead",
          mode: "off",
          role: null,
          updatedAt: null,
        })),
      },
    });
    await slot.findByText("Dead path");
    fireEvent.click(slot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(adopt).toHaveBeenCalledWith({ projectId: "proj_dead" }));
    const alert = await slot.findByRole("alert");
    expect(alert.textContent).toContain("Project path does not exist");
    slot.lifecycle.unmount();
  });

  it("binds an unbound BB project instead of calling rebind", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const unbound = {
      ...base.projects[0]!,
      id: "p_new",
      name: "New",
      code: null,
      path: null,
      bound: false,
      bbProjectId: "proj_new",
      bbProjectName: "New BB",
      health: {
        hasPath: false,
        hasCode: false,
        hasQualityFile: false,
        qualityFile: null,
        gates: { tdd: false, dor: false, dod: false },
        duplicate: false,
        duplicates: [],
        warnings: ["AKS project p_new has no path."],
      },
    };
    const target = {
      ...base.projects[0]!,
      id: "p_target",
      name: "Target",
      code: "TGT",
      path: "/tmp/target",
      bound: false,
      bbProjectId: null,
      bbProjectName: null,
    };
    const bind = vi.fn(async () => ({
      ok: true,
      action: "bind",
      message: "Привязка создана: p_new",
      projects: [],
      bbProjects: [],
      duplicates: [],
    }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => dashboard({ projects: [unbound, target] }),
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          projects_binding: bind,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Проекты/ }));
    await slot.findByText(/has no path/);
    fireEvent.click(slot.getByRole("button", { name: "Привязать к AKS" }));
    await vi.waitFor(() => expect(bind).toHaveBeenCalledWith({
      action: "bind",
      projectId: "proj_new",
      aksProjectId: "p_target",
    }));
    slot.lifecycle.unmount();
  });

  it("renders and filters the tasks tab", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const first = { ...base.tasks[0]!, id: "DEM-1", description: "First task", status: "done", score: 9 };
    const second = {
      ...base.tasks[0]!,
      id: "OTH-2",
      projectId: "p_other",
      projectName: "Other",
      description: "Second task",
      status: "in_progress",
      score: null,
    };
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => dashboard({ tasks: [first, second] }),
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          projects_binding: vi.fn(),
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Задачи/ }));
    await slot.findByText("First task");
    expect(slot.getByText("Second task")).toBeTruthy();

    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр по статусу" }), "в работе", "раб");
    await vi.waitFor(() => expect(slot.queryByText("First task")).toBeNull());
    expect(slot.getByText("Second task")).toBeTruthy();

    const taskProjectFilter = slot.getByRole("combobox", { name: "Фильтр по проекту" });
    fireEvent.focus(taskProjectFilter);
    fireEvent.change(taskProjectFilter, { target: { value: "oth" } });
    const taskProjectList = document.getElementById(taskProjectFilter.getAttribute("aria-controls")!)!;
    expect(within(taskProjectList).getAllByRole("option").map((option) => option.textContent)).toEqual(["Other"]);
    fireEvent.click(within(taskProjectList).getByRole("option", { name: "Other" }));
    expect(slot.getByText("Second task")).toBeTruthy();

    fireEvent.change(slot.getByPlaceholderText("Поиск по задачам"), { target: { value: "nothing" } });
    await slot.findByText("Задачи не найдены.");
    slot.lifecycle.unmount();
  });

  it("shows project skill scope/projectName and syncs/transitions project skills through RPC", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsDraft: 1, skillsActive: 0 },
      skills: [
        {
          name: "project-check",
          status: "draft",
          scope: "project",
          origin: "agent",
          description: "Use when checking a project skill.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
          projectId: "p_demo",
          projectName: "Demo",
          bbProjectId: "proj_demo",
        },
      ],
    };
    const transition = vi.fn(async () => ({ ok: true, message: "Проектный навык project-check активирован" }));
    const syncProject = vi.fn(async () => ({ ok: true, message: "Навыки проекта синхронизированы" }));
    const routerUpdate = vi.fn(async () => ({ ok: true, enabled: true, message: "Роутер навыков включён" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          skills_router_update: routerUpdate,
          project_skills_transition: transition,
          project_skills_sync: syncProject,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("project-check");
    expect(slot.getByText("Умный роутер навыков")).toBeTruthy();
    expect(slot.getByText(/125 \(AKS: 46\)/)).toBeTruthy();
    expect(slot.getByText(/оценка экономии в каталоге AKS ≈60%/)).toBeTruthy();
    expect(slot.getByText("project")).toBeTruthy();
    expect(slot.getAllByText("Demo").length).toBeGreaterThan(0);
    fireEvent.click(slot.getByRole("button", { name: "Активировать" }));
    await vi.waitFor(() => expect(transition).toHaveBeenCalledWith({
      projectId: "proj_demo",
      name: "project-check",
      action: "promote",
    }));
    chooseSearchable(
      slot.getByRole("combobox", { name: "Проект для синхронизации проектных навыков" }),
      "Demo",
      "dem",
    );
    const projectSyncButton = slot.getByRole("button", { name: "Синхронизировать проектные" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(projectSyncButton.disabled).toBe(false));
    fireEvent.click(projectSyncButton);
    await vi.waitFor(() => expect(syncProject).toHaveBeenCalledWith({ projectId: "proj_demo" }));
    fireEvent.click(slot.getByRole("switch", { name: "Умный роутер навыков" }));
    await vi.waitFor(() => expect(routerUpdate).toHaveBeenCalledWith({ enabled: true }));
    slot.lifecycle.unmount();
  });

  it("searches skills.sh online through RPC, shows suggestions/errors and a safe external link", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsActive: 1, skillsDraft: 0 },
      skills: [
        {
          name: "local-check",
          status: "active",
          scope: "global",
          origin: "user",
          description: "Use when checking local skills.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
        },
      ],
    };
    const searchOnline = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        message: "Предложения skills.sh (установка не выполняется автоматически)",
        result: {
          local: [{ name: "local-check", description: "Use when checking local skills." }],
          online: { output: "online-hit — Use when testing skills.sh output" },
        },
      })
      .mockResolvedValueOnce({ ok: false, message: "skills.sh недоступен" });
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          skills_search_online: searchOnline,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("local-check");
    fireEvent.change(slot.getByPlaceholderText("Поиск по навыкам"), { target: { value: "release check" } });

    const externalLink = slot.getByRole("link", { name: /Открыть на skills.sh/ });
    expect(externalLink.getAttribute("href")).toBe("https://skills.sh/?q=release%20check");
    expect(externalLink.getAttribute("target")).toBe("_blank");
    expect(externalLink.getAttribute("rel")).toBe("noopener noreferrer");

    const searchButton = slot.getByRole("button", { name: "Искать на skills.sh" });
    fireEvent.click(searchButton);
    await vi.waitFor(() => expect(searchOnline).toHaveBeenCalledWith({ query: "release check" }));
    await slot.findByText(/online-hit/);
    expect(slot.getByRole("region", { name: "Результаты поиска на skills.sh" })).toBeTruthy();
    expect(slot.getByText(/установка не выполняется автоматически/)).toBeTruthy();

    await vi.waitFor(() => expect((slot.getByRole("button", { name: "Искать на skills.sh" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(slot.getByRole("button", { name: "Искать на skills.sh" }));
    await vi.waitFor(() => expect(searchOnline).toHaveBeenCalledTimes(2));
    const alert = await slot.findByRole("alert");
    expect(alert.textContent).toContain("skills.sh недоступен");
    slot.lifecycle.unmount();
  });

  it("loads an editable global skill, prefills the form, saves changes and refreshes", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 3, skillsActive: 3, skillsDraft: 0 },
      skills: [
        {
          name: "release-check",
          status: "active",
          scope: "global",
          origin: "user",
          description: "Use when preparing a release.",
          usageCount: 1,
          successCount: 1,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
        },
        {
          name: "managed-check",
          status: "active",
          scope: "global",
          origin: "external",
          description: "Use when checking managed skills.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
        },
        {
          name: "project-check",
          status: "active",
          scope: "project",
          origin: "agent",
          description: "Use when checking project skills.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
          projectId: "p_demo",
          projectName: "Demo",
          bbProjectId: "proj_demo",
        },
      ],
    };
    const dashboardCall = vi.fn(() => data);
    const skillsGet = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when preparing a release." },
      content: "---\nname: release-check\ndescription: \"Use when preparing a release.\"\n---\n\nOld procedure body that is long enough.",
    }));
    const skillsDraft = vi.fn(async () => ({ ok: true, message: "Черновик навыка release-check обновлён" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: dashboardCall,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          skills_get: skillsGet,
          skills_draft: skillsDraft,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("release-check");

    const managedCard = slot.getByText("managed-check").closest("li")!;
    const managedEdit = within(managedCard).getByRole("button", { name: "Редактировать" }) as HTMLButtonElement;
    expect(managedEdit.disabled).toBe(true);
    expect(within(managedCard).getByText("Управляется источником")).toBeTruthy();
    const projectCard = slot.getByText("project-check").closest("li")!;
    const projectEdit = within(projectCard).getByRole("button", { name: "Редактировать" }) as HTMLButtonElement;
    expect(projectEdit.disabled).toBe(false);

    const editableCard = slot.getByText("release-check").closest("li")!;
    fireEvent.click(within(editableCard).getByRole("button", { name: "Редактировать" }));
    await vi.waitFor(() => expect(skillsGet).toHaveBeenCalledWith({ name: "release-check", includeDraft: true }));
    await slot.findByText("Редактирование навыка release-check");
    const nameInput = slot.getByLabelText("Имя (slug)") as HTMLInputElement;
    expect(nameInput.value).toBe("release-check");
    expect(nameInput.readOnly).toBe(true);
    expect((slot.getByLabelText("Когда использовать") as HTMLInputElement).value).toBe("Use when preparing a release.");
    expect((slot.getByLabelText("Процедура") as HTMLTextAreaElement).value)
      .toBe("Old procedure body that is long enough.");

    fireEvent.change(slot.getByLabelText("Когда использовать"), {
      target: { value: "Use when preparing a verified release." },
    });
    fireEvent.change(slot.getByLabelText("Процедура"), {
      target: { value: "1. Run the full test suite.\n2. Tag the release and verify the artifacts." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Сохранить изменения" }));
    await vi.waitFor(() => expect(skillsDraft).toHaveBeenCalledWith({
      name: "release-check",
      description: "Use when preparing a verified release.",
      body: "1. Run the full test suite.\n2. Tag the release and verify the artifacts.",
    }));
    await slot.findByText("Черновик навыка release-check обновлён");
    expect(slot.queryByText("Редактирование навыка release-check")).toBeNull();
    expect(dashboardCall.mock.calls.length).toBeGreaterThanOrEqual(2);
    slot.lifecycle.unmount();
  });

  it("closes skill editing on cancel without saving", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsActive: 1, skillsDraft: 0 },
      skills: [
        {
          name: "cancel-check",
          status: "active",
          scope: "global",
          origin: "agent",
          description: "Use when checking cancel behaviour.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
        },
      ],
    };
    const skillsGet = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when checking cancel behaviour." },
      content: "---\nname: cancel-check\n---\n\nOriginal body that should stay unchanged after cancel.",
    }));
    const skillsDraft = vi.fn(async () => ({ ok: true, message: "не должно вызываться" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          skills_get: skillsGet,
          skills_draft: skillsDraft,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("cancel-check");
    fireEvent.click(slot.getByRole("button", { name: "Редактировать" }));
    await slot.findByText("Редактирование навыка cancel-check");
    fireEvent.change(slot.getByLabelText("Процедура"), { target: { value: "Changed body that must not be saved at all." } });
    fireEvent.click(slot.getByRole("button", { name: "Отмена" }));
    expect(slot.queryByText("Редактирование навыка cancel-check")).toBeNull();
    expect(skillsDraft).not.toHaveBeenCalled();

    fireEvent.click(slot.getByRole("button", { name: "Новый глобальный черновик" }));
    expect(slot.getByLabelText("Имя (slug)")).toBeTruthy();
    expect((slot.getByLabelText("Имя (slug)") as HTMLInputElement).value).toBe("");
    slot.lifecycle.unmount();
  });

  it("edits a global draft skill by requesting includeDraft and saving through skills_draft", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsActive: 0, skillsDraft: 1 },
      skills: [
        {
          name: "draft-check",
          status: "draft",
          scope: "global",
          origin: "agent",
          description: "Use when checking a global draft.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
        },
      ],
    };
    const skillsGet = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when checking a global draft." },
      content: "---\nname: draft-check\n---\n\nOld draft body that is long enough for validation.",
    }));
    const skillsDraft = vi.fn(async () => ({ ok: true, message: "Черновик навыка draft-check обновлён" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          skills_get: skillsGet,
          skills_draft: skillsDraft,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("draft-check");
    fireEvent.click(slot.getByRole("button", { name: "Редактировать" }));
    await vi.waitFor(() => expect(skillsGet).toHaveBeenCalledWith({
      name: "draft-check",
      includeDraft: true,
    }));
    await slot.findByText("Редактирование навыка draft-check");
    expect((slot.getByLabelText("Процедура") as HTMLTextAreaElement).value)
      .toBe("Old draft body that is long enough for validation.");
    fireEvent.change(slot.getByLabelText("Процедура"), {
      target: { value: "Updated draft body that is still long enough for validation." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Сохранить изменения" }));
    await vi.waitFor(() => expect(skillsDraft).toHaveBeenCalledWith({
      name: "draft-check",
      description: "Use when checking a global draft.",
      body: "Updated draft body that is still long enough for validation.",
    }));
    await slot.findByText("Черновик навыка draft-check обновлён");
    slot.lifecycle.unmount();
  });

  it("edits a project skill through project RPC, refreshes and cancels without saving", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsActive: 1, skillsDraft: 0 },
      skills: [
        {
          name: "project-edit",
          status: "active",
          scope: "project",
          origin: "agent",
          description: "Use when editing a project skill.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
          projectId: "p_demo",
          projectName: "Demo",
        },
      ],
    };
    const dashboardCall = vi.fn(() => data);
    const projectGet = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when editing a project skill." },
      content: "---\nname: project-edit\n---\n\nOriginal project procedure body.",
    }));
    const projectDraft = vi.fn(async () => ({
      ok: true,
      message: "Проектный навык project-edit обновлён",
    }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: dashboardCall,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          project_skills_get: projectGet,
          project_skills_draft: projectDraft,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("project-edit");
    fireEvent.click(slot.getByRole("button", { name: "Редактировать" }));
    await vi.waitFor(() => expect(projectGet).toHaveBeenCalledWith({
      projectId: "proj_demo",
      name: "project-edit",
    }));
    await slot.findByText("Редактирование навыка project-edit");
    expect((slot.getByLabelText("Имя (slug)") as HTMLInputElement).readOnly).toBe(true);
    expect((slot.getByLabelText("Когда использовать") as HTMLInputElement).value)
      .toBe("Use when editing a project skill.");
    expect((slot.getByLabelText("Процедура") as HTMLTextAreaElement).value)
      .toBe("Original project procedure body.");

    fireEvent.change(slot.getByLabelText("Когда использовать"), {
      target: { value: "Use when updating a project skill safely." },
    });
    fireEvent.change(slot.getByLabelText("Процедура"), {
      target: { value: "Updated project procedure body with enough details for validation." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Сохранить изменения" }));
    await vi.waitFor(() => expect(projectDraft).toHaveBeenCalledWith({
      projectId: "proj_demo",
      name: "project-edit",
      description: "Use when updating a project skill safely.",
      body: "Updated project procedure body with enough details for validation.",
    }));
    await slot.findByText("Проектный навык project-edit обновлён");
    expect(slot.queryByText("Редактирование навыка project-edit")).toBeNull();
    expect(dashboardCall.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(projectDraft).toHaveBeenCalledTimes(1);

    fireEvent.click(slot.getByRole("button", { name: "Редактировать" }));
    await slot.findByText("Редактирование навыка project-edit");
    fireEvent.change(slot.getByLabelText("Процедура"), {
      target: { value: "Cancelled project procedure body that must not be saved." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Отмена" }));
    expect(slot.queryByText("Редактирование навыка project-edit")).toBeNull();
    expect(projectDraft).toHaveBeenCalledTimes(1);
    slot.lifecycle.unmount();
  });

  it("reports a clear error when a project skill has no BB project binding", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 1, skillsActive: 1, skillsDraft: 0 },
      skills: [
        {
          name: "orphan-project-skill",
          status: "active",
          scope: "project",
          origin: "agent",
          description: "Use when testing an unbound project skill.",
          usageCount: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: null,
          updatedAt: 2000,
          projectId: "p_missing",
          projectName: "Missing",
          bbProjectId: null,
        },
      ],
    };
    const projectGet = vi.fn(async () => ({ ok: true, content: "unused" }));
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          project_skills_get: projectGet,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByText("orphan-project-skill");
    fireEvent.click(slot.getByRole("button", { name: "Редактировать" }));
    const alert = await slot.findByRole("alert");
    expect(alert.textContent).toContain("Проектный навык не привязан к проекту BB");
    expect(projectGet).not.toHaveBeenCalled();
    expect(slot.queryByText("Редактирование навыка orphan-project-skill")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("renders the compact AKS composer action and panel and toggles mode", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    expect(loaded.composerCustomizations).toHaveLength(1);
    const customization = loaded.composerCustomizations[0]!;
    expect(customization).toMatchObject({
      id: "aks-workflow",
      scopes: ["thread", "new-thread", "queued-message"],
    });
    const action = customization.actions![0]!;
    const banner = customization.banners![0]!;
    expect(banner).toMatchObject({ id: "aks-compact", chrome: "bare" });
    const popup = customization.experimental_popups![0]!;
    expect(popup).toMatchObject({ id: "aks-panel", label: "AKS" });

    const baseState = {
      threadId: "thr_ui",
      mode: "off",
      role: null,
      taskId: null,
      project: {
        id: "proj_demo",
        name: "Demo BB",
        aksProjectId: "p_demo",
        code: "DEM",
        path: "/tmp/demo",
        hostId: "host_primary",
        quality: {
          hasQualityFile: true,
          qualityFile: "/tmp/demo/.ai/quality.yml",
          adopted: false,
          gates: { tdd: true, dor: true, dod: true },
          warnings: [],
        },
      },
      activeTasks: [
        {
          id: "DEM-1",
          description: "Dashboard task",
          status: "in_progress",
          role: "implementer",
          assignee: "thr_worker_1",
        },
      ],
      workerThreads: [
        {
          threadId: "thr_worker_1",
          title: "Implement task",
          status: "idle",
          role: "implementer",
          taskId: "DEM-1",
          mode: "worker",
        },
      ],
      executionDefaults: null,
      currentExecution: {
        providerId: "claude",
        model: "sonnet",
        reasoningLevel: "high",
        serviceTier: "default",
      },
    };
    const threadState = vi.fn(async () => baseState);
    const threadMode = vi.fn(async (input: { threadId: string; mode: string; role?: string }) => ({
      ok: true,
      state: {
        ...baseState,
        mode: input.mode,
        role: input.mode === "worker" ? (input.role ?? "implementer") : null,
      },
    }));
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_ui",
        projectId: "proj_demo",
        environmentId: null,
      },
      text: "Привет",
    };

    const actionSlot = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_ui" },
      composer,
      rpc: { aks_thread_state: threadState },
    });
    const button = await actionSlot.findByRole("button", { name: /AKS: off/ });
    expect(button.textContent).toContain("AKS: off");
    fireEvent.click(button);
    await vi.waitFor(() => expect(threadState).toHaveBeenCalledWith({ threadId: "thr_ui" }));
    actionSlot.lifecycle.unmount();

    const projectAdopt = vi.fn(async () => ({
      ok: true,
      message: "AKS внедрён в проект: quality.yml создан",
    }));
    const popupSlot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_ui" },
      composer,
      rpc: {
        aks_thread_state: threadState,
        aks_thread_mode: threadMode,
        project_adopt: projectAdopt,
      },
    });
    await popupSlot.findByText("Demo BB");
    expect(popupSlot.getByRole("button", { name: "Внедрить AKS в проект" })).toBeTruthy();
    expect(popupSlot.getByText("Режим диалога")).toBeTruthy();
    const modeSection = popupSlot.getByRole("region", { name: "Режим AKS" });
    expect(within(modeSection).getAllByText("off")).toHaveLength(1);
    expect(popupSlot.getAllByText("Обычный BB-агент: доступна только память AKS, задачи и гейты не создаются")).toHaveLength(1);
    fireEvent.click(popupSlot.getByRole("button", { name: "Справка по режимам в настройках" }));
    expect(popupSlot.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "status",
      options: { experimental_search: "tab=modes" },
    });
    expect(popupSlot.queryByText(/TDD — сначала падающий тест/)).toBeNull();
    expect(popupSlot.queryByText(/DoR — до старта есть цель/)).toBeNull();
    expect(popupSlot.queryByText(/DoD — перед закрытием пройдены тесты нужных типов/)).toBeNull();

    for (const [label, tooltip] of [
      ["TDD вкл", "TDD — сначала падающий тест, потом код"],
      ["DoR вкл", "DoR — до старта есть цель, критерии приёмки и план тестов"],
      ["DoD вкл", "DoD — перед закрытием пройдены тесты нужных типов, mutation и статанализ, готов отчёт и есть независимая проверка"],
    ] as const) {
      const trigger = popupSlot.getByText(label).parentElement!;
      expect(trigger.className).toContain("cursor-default");
      fireEvent.mouseEnter(trigger);
      const tooltipNode = popupSlot.getByRole("tooltip");
      expect(tooltipNode.textContent).toBe(tooltip);
      // Portaled to the document so popup/panel overflow cannot clip it.
      expect(trigger.contains(tooltipNode)).toBe(false);
      expect(tooltipNode.parentElement).toBe(document.body);
      fireEvent.mouseLeave(trigger);
      expect(popupSlot.queryByRole("tooltip")).toBeNull();
    }

    const qualityLink = popupSlot.getByRole("link", { name: "quality.yml" });
    fireEvent.mouseEnter(qualityLink.parentElement!);
    expect(popupSlot.getByRole("tooltip").textContent).toBe("Открыть .ai/quality.yml");
    fireEvent.mouseLeave(qualityLink.parentElement!);
    fireEvent.click(qualityLink);
    expect(popupSlot.navigateCalls).toContainEqual({
      method: "experimental_openFilePreview",
      options: {
        target: { kind: "host", hostId: "host_primary", path: "/tmp/demo/.ai/quality.yml" },
        location: null,
      },
    });

    const pathLink = popupSlot.getByRole("link", { name: "/tmp/demo" });
    fireEvent.mouseEnter(pathLink.parentElement!);
    expect(popupSlot.getByRole("tooltip").textContent).toBe("Открыть папку проекта");
    fireEvent.mouseLeave(pathLink.parentElement!);
    fireEvent.click(pathLink);
    expect(popupSlot.navigateCalls).toContainEqual({
      method: "experimental_openFilePreview",
      options: {
        target: { kind: "host", hostId: "host_primary", path: "/tmp/demo" },
        location: null,
      },
    });

    expect(popupSlot.queryByText("Активные задачи")).toBeNull();
    expect(popupSlot.queryByText("Дочерние worker-диалоги")).toBeNull();
    expect(popupSlot.queryByText("Исполнитель worker")).toBeNull();
    expect(popupSlot.queryByText("Операции")).toBeNull();
    expect(popupSlot.queryByTestId("bb-provider-model-picker")).toBeNull();

    fireEvent.click(popupSlot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(projectAdopt).toHaveBeenCalledWith({
      projectId: "proj_demo",
      threadId: "thr_ui",
    }));
    await popupSlot.findByText(/AKS внедрён в проект/);

    const modeGroup = popupSlot.getByRole("group", { name: "Выбор режима AKS" });
    expect(modeGroup.className).toContain("grid-cols-2");
    expect(modeGroup.className).not.toContain("grid-cols-4");
    expect(modeSection.parentElement?.className).toContain("@md/composer:grid-cols-");
    expect(modeSection.parentElement?.parentElement?.className).toContain("w-full");
    expect(modeSection.parentElement?.parentElement?.className).not.toContain("460px");

    fireEvent.click(popupSlot.getByRole("button", { name: "strategist" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "strategist",
    }));
    await popupSlot.findByText(/Режим диалога: strategist/);
    expect(popupSlot.getByRole("button", { name: "strategist" }).getAttribute("aria-pressed")).toBe("true");
    expect(popupSlot.getByRole("button", { name: "orchestrator" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(popupSlot.getByRole("button", { name: "orchestrator" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "orchestrator",
    }));
    await popupSlot.findByText(/Режим диалога: orchestrator/);
    expect(popupSlot.getByRole("button", { name: "orchestrator" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(popupSlot.getByRole("button", { name: "strategist" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenLastCalledWith({ threadId: "thr_ui", mode: "strategist" }));
    await popupSlot.findByText(/Режим диалога: strategist/);

    fireEvent.click(popupSlot.getByRole("button", { name: "worker" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "worker",
      role: "implementer",
    }));
    const roleTrigger = await popupSlot.findByRole("button", { name: /^Роль worker/ });
    expect(roleTrigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(roleTrigger);
    const roleMenu = popupSlot.getByRole("menu", { name: "Роль worker" });
    expect(roleMenu.parentElement).toBe(document.body);
    expect(roleMenu.style.position).toBe("fixed");
    expect(roleMenu.getAttribute("data-aks-role-menu")).toBe("worker");
    expect(
      popupSlot.getByRole("menuitemradio", { name: "implementer" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(popupSlot.queryByRole("menuitemradio", { name: "strategist" })).toBeNull();
    fireEvent.click(popupSlot.getByRole("menuitemradio", { name: "verifier" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "worker",
      role: "verifier",
    }));
    await popupSlot.findByText(/Режим диалога: worker: verifier/);
    expect(popupSlot.queryByRole("menu")).toBeNull();

    const roleTriggerAgain = await popupSlot.findByRole("button", { name: /^Роль worker/ });
    fireEvent.click(roleTriggerAgain);
    expect(popupSlot.getByRole("menuitemradio", { name: "planner" })).toBeTruthy();
    fireEvent.click(popupSlot.getByRole("menuitemradio", { name: "planner" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "worker",
      role: "planner",
    }));
    await popupSlot.findByText(/Режим диалога: worker: planner/);

    fireEvent.click(popupSlot.getByRole("button", { name: "off" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "off",
    }));
    await popupSlot.findByText(/Режим диалога: off/);
    expect(popupSlot.queryByRole("menu")).toBeNull();
    popupSlot.lifecycle.unmount();
  });

  it("auto-inserts /plan only for read-only worker roles and never forces it for orchestrator or strategist", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const popup = loaded.composerCustomizations[0]!.experimental_popups![0]!;
    const baseState = {
      threadId: "thr_plan_ui",
      mode: "worker",
      role: "planner",
      taskId: null,
      readOnlyMode: "plan-command",
      project: null,
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
    };
    const threadState = vi.fn(async () => baseState);
    const threadMode = vi.fn(async (input: { threadId: string; mode: string; role?: string }) => {
      const role = input.mode === "worker" ? (input.role ?? "planner") : null;
      return {
        ok: true,
        state: {
          ...baseState,
          mode: input.mode,
          role,
          readOnlyMode: role === "planner" ? "plan-command" : null,
        },
      };
    });
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_plan_ui",
        projectId: "proj_demo",
        environmentId: null,
      },
      text: "/plan Привет",
      mentions: [{
        from: 0,
        to: 5,
        kind: "command" as const,
        trigger: "/" as const,
        name: "plan",
        source: "command" as const,
        origin: "builtin" as const,
        argumentHint: null,
      }],
    };
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_plan_ui" },
      composer,
      rpc: { aks_thread_state: threadState, aks_thread_mode: threadMode },
    });
    try {
      await slot.findByRole("button", { name: "orchestrator" });
      expect(slot.composer.draft.text).toBe("/plan Привет");

      fireEvent.click(slot.getByRole("button", { name: /^Роль worker/ }));
      fireEvent.click(slot.getByRole("menuitemradio", { name: "implementer" }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "worker",
        role: "implementer",
      }));
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("Привет"));
      expect(slot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);

      fireEvent.click(slot.getByRole("button", { name: /^Роль worker/ }));
      fireEvent.click(slot.getByRole("menuitemradio", { name: "planner" }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "worker",
        role: "planner",
      }));
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("/plan Привет"));
      expect(slot.composer.draft.mentions).toEqual([
        expect.objectContaining({
          from: 0,
          to: 5,
          kind: "command",
          trigger: "/",
          name: "plan",
          label: "plan",
        }),
      ]);
      await slot.findByText(/Режим read-only: \/plan добавляется автоматически/);

      fireEvent.click(slot.getByRole("button", { name: "orchestrator" }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "orchestrator",
      }));
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("Привет"));
      expect(slot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);

      fireEvent.click(slot.getByRole("button", { name: "strategist" }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "strategist",
      }));
      await slot.findByText(/Режим диалога: strategist/);
      expect(slot.composer.draft.text).toBe("Привет");
      expect(slot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("uses /plan for plan-command worker follow-ups but not for OpenCode session Plan", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const action = loaded.composerCustomizations[0]!.actions![0]!;
    const threadState = vi.fn(async () => ({
      threadId: "thr_plan_followup",
      mode: "worker",
      role: "planner",
      taskId: null,
      readOnlyMode: "plan-command",
      project: null,
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
    }));
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_plan_followup",
        projectId: "proj_demo",
        environmentId: null,
      },
      text: "Привет",
    };
    const slot = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_plan_followup" },
      composer,
      rpc: { aks_thread_state: threadState },
    });
    try {
      await slot.findByRole("button", { name: /AKS: worker, роль planner/ });
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("/plan Привет"));
      expect(slot.composer.draft.mentions).toEqual([
        expect.objectContaining({ kind: "command", name: "plan", from: 0, to: 5 }),
      ]);
      await slot.setComposerText("");
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("/plan "));
      await slot.setComposerText("Следующее сообщение");
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("/plan Следующее сообщение"));
      expect(slot.composer.draft.mentions).toEqual([
        expect.objectContaining({ kind: "command", name: "plan", from: 0, to: 5 }),
      ]);
    } finally {
      slot.lifecycle.unmount();
    }

    const openCodeSlot = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_plan_followup" },
      composer: {
        ...composer,
        selection: {
          providerId: "acp-opencode",
          model: "project-default-model",
          reasoningLevel: "medium",
        },
      },
      rpc: {
        aks_thread_state: vi.fn(async () => ({
          ...(await threadState()),
          readOnlyMode: "opencode-session",
        })),
      },
    });
    try {
      await openCodeSlot.findByRole("button", { name: /AKS: worker, роль planner/ });
      await vi.waitFor(() => expect(openCodeSlot.composer.draft.text).toBe("Привет"));
      expect(openCodeSlot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);
    } finally {
      openCodeSlot.lifecycle.unmount();
    }
  });

  it("does not add /plan for an OpenCode pending read-only worker and explains session Plan", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    const composer = {
      scope: {
        kind: "new-thread" as const,
        projectId: "proj_demo",
      },
      selection: {
        providerId: "acp-opencode",
        model: "project-default-model",
        reasoningLevel: "medium",
      },
    };
    const pendingState = vi.fn(async (input: { projectId: string }) => ({
      projectId: input.projectId,
      mode: "off",
      role: null,
      updatedAt: null,
    }));
    const pendingMode = vi.fn(async (input: {
      projectId: string;
      mode: string;
      role?: string;
      intentId?: string;
    }) => ({
      ok: true,
      state: {
        projectId: input.projectId,
        mode: input.mode,
        role: input.mode === "worker" ? (input.role ?? "implementer") : null,
        updatedAt: 123,
      },
    }));
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo" },
      composer,
      rpc: {
        project_state: vi.fn(async () => ({
          id: "proj_demo",
          name: "Demo BB",
          aksProjectId: "p_demo",
          code: "DEM",
          path: "/tmp/demo",
          modeDefaults: {},
        })),
        aks_thread_pending_state: pendingState,
        aks_thread_pending_mode: pendingMode,
      },
    });
    try {
      await slot.findByText("Demo BB");
      fireEvent.click(await slot.findByRole("button", { name: "worker" }));
      await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "proj_demo",
        mode: "worker",
        role: "implementer",
      })));
      fireEvent.click(await slot.findByRole("button", { name: /^Роль worker/ }));
      await vi.waitFor(() => expect(slot.getByRole("menuitemradio", { name: "verifier" })).toBeTruthy());
      fireEvent.click(slot.getByRole("menuitemradio", { name: "verifier" }));
      await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "proj_demo",
        mode: "worker",
        role: "verifier",
      })));
      await slot.findByText(/Plan mode сессии OpenCode/);
      expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
      expect((slot.composer.draft?.mentions ?? []).some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);
    } finally {
      slot.lifecycle.unmount();
    }
    } finally {
      submissionApi.restore();
    }
  });

  it("shows an adopted status instead of the adopt button when AKS is already set up in the project", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const popup = loaded.composerCustomizations[0]!.experimental_popups![0]!;
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_adopted",
        projectId: "proj_demo",
        environmentId: null,
      },
    };
    const threadState = vi.fn(async () => ({
      threadId: "thr_adopted",
      mode: "off",
      role: null,
      taskId: null,
      project: {
        id: "proj_demo",
        name: "Demo BB",
        aksProjectId: "p_demo",
        code: "DEM",
        path: "/tmp/demo",
        quality: {
          hasQualityFile: true,
          qualityFile: "/tmp/demo/.ai/quality.yml",
          adopted: true,
          gates: { tdd: true, dor: true, dod: true },
          warnings: [],
        },
      },
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
    }));
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_adopted" },
      composer,
      rpc: { aks_thread_state: threadState },
    });
    await slot.findByText("Demo BB");
    expect(slot.getByText("AKS внедрён в проект")).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Внедрить AKS в проект" })).toBeNull();
    slot.lifecycle.unmount();
  });

  it("colors the AKS composer indicator: green for orchestrator, yellow for worker, gray when off", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const action = loaded.composerCustomizations[0]!.actions![0]!;
    const composer = {
      scope: {
        kind: "thread" as const,
        threadId: "thr_indicator",
        projectId: "proj_demo",
        environmentId: null,
      },
      text: "Привет",
    };

    const cases = [
      { mode: "off", expected: "bg-muted-foreground/50", label: /AKS: off/ },
      { mode: "strategist", expected: "bg-violet-400", label: /AKS: strategist/ },
      { mode: "orchestrator", expected: "bg-emerald-500", label: /AKS: orchestrator/ },
      { mode: "worker", expected: "bg-amber-400", label: /AKS: worker, роль implementer/ },
    ];

    for (const item of cases) {
      const threadState = vi.fn(async () => ({
        threadId: "thr_indicator",
        mode: item.mode,
        role: item.mode === "worker" ? "implementer" : null,
        taskId: null,
        project: null,
        activeTasks: [],
        workerThreads: [],
        executionDefaults: null,
        currentExecution: null,
      }));
      const slot = renderSlot(action, {}, {
        context: { projectId: "proj_demo", threadId: "thr_indicator" },
        composer,
        realtimeConnectionState: "connected",
        rpc: { aks_thread_state: threadState },
      });
      const button = await slot.findByRole("button", { name: item.label });
      const indicator = button.querySelector("[data-aks-indicator]");
      expect(indicator).toBeTruthy();
      await vi.waitFor(() => {
        expect(indicator!.getAttribute("data-aks-indicator")).toBe(item.mode);
        expect(indicator!.className).toContain(item.expected);
      });
      const visible = item.mode === "off"
        ? "AKS: off"
        : item.mode === "strategist"
          ? "AKS: strategist"
          : item.mode === "orchestrator"
            ? "AKS: orchestrator"
            : "AKS: worker · implementer";
      expect(button.textContent).toContain(visible);
      slot.lifecycle.unmount();
    }
  });

  it("keeps the AKS action in place when the composer is empty and uses the banner only when compact", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const action = customization.actions![0]!;
    const banner = customization.banners![0]!;
    const scope = { kind: "thread" as const, threadId: "thr_empty", projectId: "proj_demo", environmentId: null };
    const threadState = vi.fn(async () => ({
      threadId: "thr_empty",
      mode: "off",
      role: null,
      taskId: null,
      project: null,
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
    }));

    const expanded = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_empty" },
      composer: { scope, text: "", layout: "expanded" },
      rpc: { aks_thread_state: threadState },
    });
    expect(await expanded.findByRole("button", { name: /AKS: off/ })).toBeTruthy();
    expanded.lifecycle.unmount();

    const compact = renderSlot({ component: banner.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_empty" },
      composer: { scope, text: "", layout: "compact" },
      rpc: { aks_thread_state: threadState },
    });
    expect(await compact.findByRole("button", { name: /AKS: off/ })).toBeTruthy();
    compact.lifecycle.unmount();

    const compactWithText = renderSlot({ component: banner.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_empty" },
      composer: { scope, text: "Привет", layout: "expanded" },
      rpc: { aks_thread_state: threadState },
    });
    expect(compactWithText.queryByRole("button")).toBeNull();
    compactWithText.lifecycle.unmount();
  });

  it("chooses a pending AKS mode in a new thread and attaches it to the composer submission", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    const composer = {
      scope: {
        kind: "new-thread" as const,
        projectId: "proj_demo",
      },
      selection: {
        projectId: "proj_demo",
        providerId: "acp-opencode",
        model: "project-default-model",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
    };
    const projectState = vi.fn(async () => ({
      id: "proj_demo",
      name: "Demo BB",
      aksProjectId: "p_demo",
      code: "DEM",
      path: "/tmp/demo",
      modeDefaults: {
        orchestrator: {
          providerId: "claude",
          model: "sonnet",
          reasoningLevel: "high",
          serviceTier: "fast",
        },
        worker: {
          providerId: "codex",
          model: "gpt-5",
          reasoningLevel: "medium",
        },
      },
      quality: {
        hasQualityFile: true,
        qualityFile: "/tmp/demo/.ai/quality.yml",
        adopted: false,
        gates: { tdd: true, dor: true, dod: true },
        warnings: [],
      },
    }));
    const projectAdopt = vi.fn(async () => ({
      ok: true,
      message: "AKS внедрён в проект",
    }));

    const actionPendingState = vi.fn(async () => ({
      projectId: "proj_demo",
      mode: "orchestrator",
      role: null,
      updatedAt: 123,
    }));
    const newThreadAction = renderSlot(customization.actions![0]!, {}, {
      context: { projectId: "proj_demo" },
      composer: { scope: composer.scope, text: "" },
      rpc: { aks_thread_pending_state: actionPendingState },
    });
    const chip = await newThreadAction.findByRole("button", { name: /AKS: orchestrator/ });
    expect(chip.textContent).toContain("AKS: orchestrator");
    expect(actionPendingState).toHaveBeenCalledWith({
      projectId: "proj_demo",
      intentId: newThreadAction.composer.key,
    });
    newThreadAction.lifecycle.unmount();

    const pendingState = vi.fn(async (input: { projectId: string }) => ({
      projectId: input.projectId,
      mode: "off",
      role: null,
      updatedAt: null,
    }));
    const pendingMode = vi.fn(async (input: {
      projectId: string;
      mode: string;
      role?: string;
      intentId?: string;
    }) => ({
      ok: true,
      state: {
        projectId: input.projectId,
        mode: input.mode,
        role: input.mode === "worker" ? (input.role ?? "implementer") : null,
        updatedAt: 123,
      },
    }));
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo" },
      composer,
      rpc: {
        project_state: projectState,
        project_adopt: projectAdopt,
        aks_thread_pending_state: pendingState,
        aks_thread_pending_mode: pendingMode,
      },
    });
    await slot.findByText("Demo BB");
    const intentId = slot.composer.key;
    expect(projectState).toHaveBeenCalledWith({ projectId: "proj_demo" });
    await vi.waitFor(() => expect(pendingState).toHaveBeenCalledWith({
      projectId: "proj_demo",
      intentId,
    }));
    expect(slot.getByRole("group", { name: "Выбор режима AKS" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "orchestrator" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "worker" })).toBeTruthy();
    expect(slot.queryByText(/Режим AKS выбирается после создания диалога/i)).toBeNull();
    expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);

    fireEvent.click(slot.getByRole("button", { name: "orchestrator" }));
    await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
      projectId: "proj_demo",
      mode: "orchestrator",
      intentId,
    }));
    await slot.findByText(/Режим нового диалога: orchestrator/);
    expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
    expect((slot.composer.draft?.mentions ?? []).some((mention: any) => (
      mention.kind === "command" && mention.name === "plan"
    ))).toBe(false);
    expect(submissionApi.calls).toContainEqual({ intentId });
    expect((slot.composer as unknown as { selections: unknown[] }).selections).toContainEqual({
      providerId: "claude",
      model: "sonnet",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
    expect(slot.getByRole("button", { name: "orchestrator" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(slot.getByRole("button", { name: "worker" }));
    await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
      projectId: "proj_demo",
      mode: "worker",
      role: "implementer",
      intentId,
    }));
    await slot.findByText(/Режим нового диалога: worker: implementer/);
    fireEvent.click(slot.getByRole("button", { name: /^Роль worker/ }));
    fireEvent.click(slot.getByRole("menuitemradio", { name: "verifier" }));
    await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
      projectId: "proj_demo",
      mode: "worker",
      role: "verifier",
      intentId,
    }));
    await slot.findByText(/Режим нового диалога: worker: verifier/);
    await vi.waitFor(() => expect(slot.composer.draft?.text).toBe("/plan "));
    expect(slot.composer.draft.mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "plan", from: 0, to: 5 }),
    ]);

    fireEvent.click(slot.getByRole("button", { name: "off" }));
    await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
      projectId: "proj_demo",
      mode: "off",
      intentId,
    }));
    await slot.findByText(/Режим нового диалога: off/);
    expect(submissionApi.calls).toContainEqual(null);
    expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);

    fireEvent.click(slot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(projectAdopt).toHaveBeenCalledWith({ projectId: "proj_demo" }));
    slot.lifecycle.unmount();
    } finally {
      submissionApi.restore();
    }
  });

  it("preserves the project/default composer model when a thread mode has no configured default", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
      const loaded = await loadPluginApp(() => import("../app"));
      const popup = loaded.composerCustomizations[0]!.experimental_popups![0]!;
      const composer = {
        scope: {
          kind: "new-thread" as const,
          projectId: "proj_demo",
        },
        selection: {
          projectId: "proj_demo",
          providerId: "acp-opencode",
          model: "project-default-model",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
      };
      const projectState = vi.fn(async () => ({
        id: "proj_demo",
        name: "Demo BB",
        aksProjectId: "p_demo",
        code: "DEM",
        path: "/tmp/demo",
        modeDefaults: {},
      }));
      const pendingMode = vi.fn(async (input: { projectId: string; mode: string }) => ({
        ok: true,
        state: { projectId: input.projectId, mode: input.mode, role: null, updatedAt: 123 },
      }));
      const slot = renderSlot({ component: popup.component }, {}, {
        context: { projectId: "proj_demo" },
        composer,
        rpc: {
          project_state: projectState,
          aks_thread_pending_state: vi.fn(async () => ({
            projectId: "proj_demo", mode: "off", role: null, updatedAt: null,
          })),
          aks_thread_pending_mode: pendingMode,
        },
      });
      try {
        await slot.findByText("Demo BB");
        fireEvent.click(slot.getByRole("button", { name: "orchestrator" }));
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
          projectId: "proj_demo",
          mode: "orchestrator",
        })));
        await slot.findByText(/Режим нового диалога: orchestrator/);
        expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
        expect((slot.composer as unknown as { selections: unknown[] }).selections).toEqual([]);
        expect((slot.composer as unknown as { selection: Record<string, unknown> }).selection).toMatchObject({
          providerId: "acp-opencode",
          model: "project-default-model",
        });
      } finally {
        slot.lifecycle.unmount();
      }
    } finally {
      submissionApi.restore();
    }
  });

  it("keeps the existing thread model when the role default uses another provider", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
      const loaded = await loadPluginApp(() => import("../app"));
      const popup = loaded.composerCustomizations[0]!.experimental_popups![0]!;
      const composer = {
        scope: {
          kind: "thread" as const,
          threadId: "thr_existing",
          projectId: "proj_demo",
        },
        selection: {
          projectId: "proj_demo",
          providerId: "acp-opencode",
          model: "project-default-model",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
      };
      const projectState = vi.fn(async () => ({
        id: "proj_demo",
        name: "Demo BB",
        aksProjectId: "p_demo",
        code: "DEM",
        path: "/tmp/demo",
        modeDefaults: { orchestrator: { providerId: "codex", model: "other-model", reasoningLevel: "high" } },
      }));
      const pendingMode = vi.fn(async (input: { projectId: string; mode: string }) => ({
        ok: true,
        state: { threadId: "thr_existing", mode: input.mode, role: null, updatedAt: 123 },
      }));
      const slot = renderSlot({ component: popup.component }, {}, {
        context: { projectId: "proj_demo", threadId: "thr_existing" },
        composer,
        rpc: {
          project_state: projectState,
          aks_thread_pending_state: vi.fn(async () => ({
            projectId: "proj_demo", mode: "off", role: null, updatedAt: null,
          })),
          aks_thread_mode: pendingMode,
          aks_thread_state: vi.fn(async () => ({ threadId: "thr_existing", mode: "off", role: null, project: await projectState() })),
        },
      });
      try {
        await slot.findByText("Demo BB");
        fireEvent.click(slot.getByRole("button", { name: "orchestrator" }));
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
          threadId: "thr_existing",
          mode: "orchestrator",
        })));
        await slot.findByText(/Режим диалога: orchestrator/);
        expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
        expect((slot.composer as unknown as { selections: unknown[] }).selections).toEqual([]);
        expect(slot.queryByText(/модель по умолчанию не применена/)).toBeNull();
        expect((slot.composer as unknown as { selection: Record<string, unknown> }).selection).toMatchObject({
          providerId: "acp-opencode",
          model: "project-default-model",
        });
      } finally {
        slot.lifecycle.unmount();
      }
    } finally {
      submissionApi.restore();
    }
  });

  it("disables new-thread mode choices when the host lacks submission data support", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const customization = loaded.composerCustomizations[0]!;
    const popup = customization.experimental_popups![0]!;
    const composer = {
      scope: {
        kind: "new-thread" as const,
        projectId: "proj_demo",
      },
    };
    const projectState = vi.fn(async () => ({
      id: "proj_demo",
      name: "Demo BB",
      aksProjectId: "p_demo",
      code: "DEM",
      path: "/tmp/demo",
      quality: {
        hasQualityFile: true,
        qualityFile: "/tmp/demo/.ai/quality.yml",
        adopted: false,
        gates: { tdd: true, dor: true, dod: true },
        warnings: [],
      },
    }));
    const projectAdopt = vi.fn(async () => ({
      ok: true,
      message: "AKS внедрён в проект",
    }));
    const pendingState = vi.fn(async () => ({
      projectId: "proj_demo",
      mode: "orchestrator",
      role: null,
      updatedAt: 123,
    }));
    const pendingMode = vi.fn(async () => ({
      ok: true,
      state: { projectId: "proj_demo", mode: "orchestrator", role: null, updatedAt: 123 },
    }));

    const actionSlot = renderSlot(customization.actions![0]!, {}, {
      context: { projectId: "proj_demo" },
      composer: { scope: composer.scope, text: "" },
      rpc: { aks_thread_pending_state: pendingState, aks_thread_pending_mode: pendingMode },
    });
    const chip = await actionSlot.findByRole("button", { name: /AKS: off/ });
    expect(chip.textContent).toContain("AKS: off");
    expect(pendingState).not.toHaveBeenCalled();
    actionSlot.lifecycle.unmount();

    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo" },
      composer,
      rpc: {
        project_state: projectState,
        project_adopt: projectAdopt,
        aks_thread_pending_state: pendingState,
        aks_thread_pending_mode: pendingMode,
      },
    });
    await slot.findByText("Demo BB");
    const warning = await slot.findByRole("status");
    expect(warning.textContent).toMatch(/Выбор режима AKS до создания диалога недоступен/i);
    expect(slot.queryByRole("group", { name: "Выбор режима AKS" })).toBeNull();
    expect(slot.queryByRole("button", { name: "orchestrator" })).toBeNull();
    expect(slot.queryByRole("button", { name: "worker" })).toBeNull();
    expect(pendingState).not.toHaveBeenCalled();
    expect(pendingMode).not.toHaveBeenCalled();

    fireEvent.click(slot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(projectAdopt).toHaveBeenCalledWith({ projectId: "proj_demo" }));
    slot.lifecycle.unmount();
  });

  it("renders the integrations tab with accounts, bindings, links, conflicts, write-only token and numbering", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const token = "super-secret-write-only-token";
    let conflicts = [
      {
        id: 7,
        task_id: "BAK-1",
        link_id: 10,
        tracker_project_id: 1,
        field: "description",
        type: "diverged",
        base_value: "Base text",
        local_value: "Local edit",
        remote_value: "Remote edit",
        status: "open",
        resolution: null,
        resolved_by: null,
        resolved_at: null,
        note: null,
        external_key: "PROJ-123",
        external_url: "https://jira.example.test/browse/PROJ-123",
        created_at: 1700000000000,
      },
    ];
    const statusResult = () => ({
      scope: "project",
      project: { id: "p_bak", code: "BAK", name: "Bak" },
      task: null,
      accounts: [
        {
          id: "jira-main",
          provider: "jira",
          name: "Jira Main",
          base_url: "https://jira.example.test",
          auth_kind: "pat",
          secret_ref: "JIRA_PAT",
          status: "active",
        },
      ],
      bindings: [
        {
          id: 1,
          tracker_id: "jira-main",
          account: "jira-main",
          provider: "jira",
          project_id: "p_bak",
          project: "BAK",
          external_project_id: "PROJ",
          external_project_key: "PROJ",
          external_key: "PROJ",
          direction: "both",
          import: "backlog",
          last_sync_at: 1700000000000,
          last_error: "Timeout while pushing",
          counts: { pending: 2, failed: 1, conflicts: conflicts.length, running: 0, done: 3, dead: 0, links: 1 },
          outbox: { pending: 2, running: 0, done: 3, failed: 1, dead: 0 },
          conflicts: conflicts.length,
        },
      ],
      counts: { links: 1, outbox: { pending: 2, running: 0, done: 3, failed: 1, dead: 0 }, conflicts: conflicts.length },
      links: [
        {
          id: 10,
          task_id: "BAK-1",
          tracker_project_id: 1,
          tracker_id: "jira-main",
          provider: "jira",
          external_id: "10001",
          external_key: "PROJ-123",
          external_url: "https://jira.example.test/browse/PROJ-123",
          url: "https://jira.example.test/browse/PROJ-123",
          sync_state: "linked",
        },
      ],
      tasks: [
        {
          id: "BAK-1",
          description: "Tracked task",
          status: "in_progress",
          links: [
            {
              task_id: "BAK-1",
              tracker_project_id: 1,
              external_key: "PROJ-123",
              external_url: "https://jira.example.test/browse/PROJ-123",
              sync_state: "linked",
            },
          ],
        },
      ],
      outbox: [],
      jobs: [{
        id: 42,
        status: "ok",
        error: null,
        started_at: 1700000001000,
        finished_at: 1700000002000,
        stats: {
          project: "BAK",
          direction: "both",
          result: { done: 2, failed: 0, dead: 0, imported: 1, human: "Pushed 2, imported 1" },
        },
      }],
    });
    let numbering = { project: "BAK", next_number: 5001, last_issued: 5000, max_task_number: 5000 };
    const trackerStatus = vi.fn(async () => statusResult());
    const trackerConflicts = vi.fn(async () => ({ conflicts }));
    const trackerTest = vi.fn(async () => ({
      ok: true,
      message: "Соединение установлено: Tracker Bot",
      result: { ok: true, account: "jira-main", user: { displayName: "Tracker Bot" } },
    }));
    const trackerSync = vi.fn(async () => ({
      ok: true,
      message: "Синхронизация поставлена в очередь",
      result: { ok: true, queued: true, status: "queued", jobId: 42, pending: 2 },
    }));
    const trackerResolve = vi.fn(async (input: { conflictId: number; choice: string }) => {
      conflicts = [];
      return { ok: true, message: `Конфликт #${input.conflictId} разрешён (${input.choice})`, result: {} };
    });
    const trackerAccountAdd = vi.fn(async () => ({
      ok: true,
      message: "Аккаунт добавлен",
      result: { ok: true, account: { id: "new-jira", secret_ref: "AKS_TRACKER_NEW_JIRA" } },
    }));
    const trackerBind = vi.fn(async () => ({
      ok: true,
      message: "Проект привязан",
      result: { binding: { id: 2, project: "BAK", external_project_key: "PROJ" }, warning: null },
    }));
    const numberingGet = vi.fn(async () => numbering);
    const numberingSet = vi.fn(async (input: { start: number }) => {
      numbering = { ...numbering, next_number: input.start };
      return { ok: true, message: "Номер обновлён", result: numbering };
    });

    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => base,
          activation_refresh: () => base.activation,
          tracker_status: trackerStatus,
          tracker_conflicts: trackerConflicts,
          tracker_test: trackerTest,
          tracker_sync: trackerSync,
          tracker_resolve: trackerResolve,
          tracker_account_add: trackerAccountAdd,
          tracker_bind: trackerBind,
          numbering_get: numberingGet,
          numbering_set: numberingSet,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    try {
      await slot.findByText("AKS Memory");
      fireEvent.click(slot.getByRole("tab", { name: /Интеграции/ }));
      await slot.findByText("Jira Main");
      expect(await slot.findByText(/BAK.*PROJ/)).toBeTruthy();
      expect(slot.getByText("pending 2")).toBeTruthy();
      expect(slot.getByText("failed 1")).toBeTruthy();
      expect(slot.getByText("conflicts 1")).toBeTruthy();
      expect(slot.getByText(/Timeout while pushing/)).toBeTruthy();
      const activationHeader = slot.getByRole("heading", { name: "AKS Memory" }).closest("header");
      expect(activationHeader).toBeTruthy();
      expect(within(activationHeader!).getByText("готово")).toBeTruthy();
      const jobRow = (await slot.findByText(/Job #42/)).closest("div");
      expect(jobRow).toBeTruthy();
      const jobCard = jobRow!.parentElement;
      expect(jobCard).toBeTruthy();
      expect(within(jobCard!).getByText("готово")).toBeTruthy();
      expect(within(jobCard!).getByText(/Pushed 2, imported 1/)).toBeTruthy();
      expect(within(jobCard!).getByText(/done 2/)).toBeTruthy();
      expect(slot.getByText(/done 2/)).toBeTruthy();
      const external = slot.getByRole("link", { name: /PROJ-123/ });
      expect(external.getAttribute("href")).toBe("https://jira.example.test/browse/PROJ-123");
      await slot.findByText(/5001/);
      expect(numberingGet).toHaveBeenCalledWith({ project: "BAK" });

      fireEvent.click(slot.getByRole("button", { name: /Test connection/ }));
      await vi.waitFor(() => expect(trackerTest).toHaveBeenCalledWith({ accountId: "jira-main" }));
      await slot.findByText(/Соединение установлено/);

      fireEvent.click(slot.getByRole("button", { name: /Sync now/ }));
      await vi.waitFor(() => expect(trackerSync).toHaveBeenCalledWith({ project: "BAK", direction: "both" }));
      await slot.findByText(/Синхронизация поставлена в очередь/);

      chooseSearchable(slot.getByRole("combobox", { name: "Решение конфликта #7" }), "remote — принять Jira", "rem");
      fireEvent.change(slot.getByLabelText("Комментарий к конфликту #7"), { target: { value: "Беру Jira" } });
      fireEvent.click(slot.getByRole("button", { name: /Resolve conflict #7/ }));
      fireEvent.click(await slot.findByRole("button", { name: "Подтвердить" }));
      await vi.waitFor(() => expect(trackerResolve).toHaveBeenCalledWith({
        conflictId: 7,
        choice: "remote",
        note: "Беру Jira",
        confirm: true,
      }));

      const tokenInput = slot.getByLabelText("Токен") as HTMLInputElement;
      expect(tokenInput.type).toBe("password");
      fireEvent.change(slot.getByLabelText("ID аккаунта"), { target: { value: "new-jira" } });
      fireEvent.change(slot.getByLabelText("Название аккаунта"), { target: { value: "New Jira" } });
      fireEvent.change(slot.getByLabelText("URL Jira"), { target: { value: "https://new.example.test" } });
      fireEvent.change(tokenInput, { target: { value: token } });
      await vi.waitFor(() => expect((slot.getByRole("button", { name: "Добавить аккаунт" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(slot.getByRole("button", { name: "Добавить аккаунт" }));
      await vi.waitFor(() => expect(trackerAccountAdd).toHaveBeenCalledWith(expect.objectContaining({
        id: "new-jira",
        name: "New Jira",
        provider: "jira",
        baseUrl: "https://new.example.test",
        authKind: "pat",
        token,
        confirm: true,
      })));
      await vi.waitFor(() => expect((slot.getByLabelText("Токен") as HTMLInputElement).value).toBe(""));
      expect(document.body.textContent ?? "").not.toContain(token);

      const bindAccount = slot.getByRole("combobox", { name: "Аккаунт для привязки" });
      fireEvent.focus(bindAccount);
      fireEvent.change(bindAccount, { target: { value: "missing" } });
      const bindAccountList = document.getElementById(bindAccount.getAttribute("aria-controls")!)!;
      expect(within(bindAccountList).getByText("Ничего не найдено")).toBeTruthy();
      fireEvent.change(bindAccount, { target: { value: "jira" } });
      expect(within(bindAccountList).getAllByRole("option").map((option) => option.textContent)).toEqual(["jira-main"]);
      fireEvent.click(within(bindAccountList).getByRole("option", { name: "jira-main" }));
      fireEvent.change(slot.getByLabelText("AKS проект для привязки"), { target: { value: "BAK" } });
      fireEvent.change(slot.getByLabelText("Внешний ключ для привязки"), { target: { value: "PROJ" } });
      chooseSearchable(slot.getByRole("combobox", { name: "Направление привязки" }), "both", "bo");
      chooseSearchable(slot.getByRole("combobox", { name: "Политика импорта" }), "backlog", "back");
      await vi.waitFor(() => expect((slot.getByRole("button", { name: "Привязать проект" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(slot.getByRole("button", { name: "Привязать проект" }));
      await vi.waitFor(() => expect(trackerBind).toHaveBeenCalledWith({
        trackerId: "jira-main",
        project: "BAK",
        externalProjectKey: "PROJ",
        direction: "both",
        importPolicy: "backlog",
        confirm: true,
      }));

      fireEvent.change(slot.getByLabelText("Новый следующий номер"), { target: { value: "6000" } });
      await vi.waitFor(() => expect((slot.getByRole("button", { name: "Сохранить номер" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(slot.getByRole("button", { name: "Сохранить номер" }));
      fireEvent.click(await slot.findByRole("button", { name: "Подтвердить номер" }));
      await vi.waitFor(() => expect(numberingSet).toHaveBeenCalledWith({
        project: "BAK",
        start: 6000,
        confirm: true,
      }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("shows RPC timeout and abort errors on the integrations tab without freezing", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const statusPayload = {
      scope: "all",
      project: null,
      task: null,
      accounts: [],
      bindings: [{
        id: 1,
        tracker_id: "jira-main",
        provider: "jira",
        project_id: "p_bak",
        project: "BAK",
        external_project_id: "PROJ",
        external_project_key: "PROJ",
        external_key: "PROJ",
        direction: "push",
        import: "off",
        last_sync_at: null,
        last_error: null,
        counts: { pending: 1, failed: 0, conflicts: 0, running: 0, done: 0, dead: 0, links: 0 },
        outbox: { pending: 1, running: 0, done: 0, failed: 0, dead: 0 },
        conflicts: 0,
      }],
      counts: { links: 0, outbox: { pending: 1, running: 0, done: 0, failed: 0, dead: 0 }, conflicts: 0 },
      links: [],
      tasks: [],
      outbox: [],
    };
    const trackerStatus = vi.fn()
      .mockRejectedValueOnce(new Error("AKS operation timed out after 30 seconds"))
      .mockResolvedValue(statusPayload);
    const trackerConflicts = vi.fn(async () => ({ conflicts: [] }));
    const trackerSync = vi.fn(async () => { throw new Error("AKS request was aborted"); });
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => base,
          activation_refresh: () => base.activation,
          tracker_status: trackerStatus,
          tracker_conflicts: trackerConflicts,
          tracker_test: vi.fn(),
          tracker_sync: trackerSync,
          tracker_resolve: vi.fn(),
          tracker_account_add: vi.fn(),
          tracker_bind: vi.fn(),
          numbering_get: vi.fn(async () => ({ project: "BAK", next_number: 1, last_issued: null, max_task_number: 0 })),
          numbering_set: vi.fn(),
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    try {
      await slot.findByText("AKS Memory");
      fireEvent.click(slot.getByRole("tab", { name: /Интеграции/ }));
      const alert = await slot.findByRole("alert");
      expect(alert.textContent).toMatch(/timed out/);
      const retry = slot.getByRole("button", { name: "Повторить" }) as HTMLButtonElement;
      expect(retry.disabled).toBe(false);
      fireEvent.click(retry);
      await slot.findByText(/BAK.*PROJ/);
      expect(trackerStatus).toHaveBeenCalledTimes(2);

      const syncButton = slot.getByRole("button", { name: /Sync now/ }) as HTMLButtonElement;
      fireEvent.click(syncButton);
      await vi.waitFor(() => expect(trackerSync).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(slot.getByRole("alert").textContent).toMatch(/aborted/));
      await vi.waitFor(() => expect((slot.getByRole("button", { name: /Sync now/ }) as HTMLButtonElement).disabled).toBe(false));
    } finally {
      slot.lifecycle.unmount();
    }
  });
});

it("previews module changes without profiles, shows dependency badges and supports cancel and reset", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const modules = vi.fn(({ args }: { args: string[]; preview?: boolean }) => {
    const disabled = args[0] === "disable" && args[1] === "memory";
    return {
      profile: "Legacy", tools: ["memory_get"],
      modules: {
        memory: {
          name: "Память", description: "Тест", dependencies: [], active: !disabled, enabled: !disabled,
          source: "global", blockedBy: [],
        },
        skills: {
          name: "Skills", description: "Навыки", dependencies: ["memory"], active: !disabled, enabled: true,
          source: "global", blockedBy: disabled ? ["memory"] : [],
        },
      },
    };
  });
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => dashboard(), modules },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    fireEvent.click(await slot.findByRole("tab", { name: "Модули" }));
    await slot.findByText("2 из 2 включено · MCP 1");
    expect(slot.getByRole("heading", { name: "Знания" })).toBeTruthy();
    const scopeSelect = slot.getByRole("combobox", { name: "Область настроек" }) as HTMLInputElement;
    expect(scopeSelect.value).toBe("Глобальные настройки");
    fireEvent.focus(scopeSelect);
    fireEvent.change(scopeSelect, { target: { value: "other" } });
    const scopeListbox = document.getElementById(scopeSelect.getAttribute("aria-controls")!)!;
    expect(within(scopeListbox).getByText("Ничего не найдено")).toBeTruthy();
    fireEvent.keyDown(scopeSelect, { key: "Escape" });
    expect(scopeSelect.getAttribute("aria-expanded")).toBe("false");
    expect(scopeSelect.value).toBe("Глобальные настройки");
    expect(slot.queryByRole("button", { name: "Minimal" })).toBeNull();
    expect(slot.queryByText(/Профиль ·/)).toBeNull();
    expect(slot.queryByRole("button", { name: "Сбросить всё" })).toBeNull();
    expect(slot.queryByText("Сбросить всё")).toBeNull();
    const dependencyBadges = slot.container.querySelectorAll("[data-aks-module-dependency]");
    expect(dependencyBadges).toHaveLength(1);
    expect(dependencyBadges[0]!.textContent).toBe("Память");
    expect(dependencyBadges[0]!.getAttribute("data-aks-module-dependency")).toBe("memory");

    fireEvent.click(slot.getByRole("switch", { name: "Память" }));
    await slot.findByText("Остановятся · Память, Skills");
    expect(modules).toHaveBeenCalledWith({ args: ["disable", "memory"], preview: true });
    fireEvent.click(slot.getByRole("button", { name: "Отмена" }));
    expect(slot.queryByRole("button", { name: "Применить" })).toBeNull();
    expect(modules.mock.calls.filter(([input]) => input.preview === false && input.args[0] === "disable")).toHaveLength(0);

    fireEvent.click(slot.getByRole("switch", { name: "Память" }));
    fireEvent.click(await slot.findByRole("button", { name: "Применить" }));
    await slot.findByText("0 из 2 включено · MCP 1");
    expect(modules).toHaveBeenCalledWith({ args: ["disable", "memory"], preview: false });
    expect(slot.getByRole("switch", { name: "Память" }).getAttribute("aria-checked")).toBe("false");
    expect(slot.getByText(/требуется Память/)).toBeTruthy();

    fireEvent.click(slot.getAllByRole("button", { name: "Сбросить настройку" })[0]!);
    expect(modules).toHaveBeenCalledWith({ args: ["reset", "memory"], preview: true });
    fireEvent.click(await slot.findByRole("button", { name: "Применить" }));
    await vi.waitFor(() => expect(modules).toHaveBeenCalledWith({ args: ["reset", "memory"], preview: false }));
    await slot.findByText("2 из 2 включено · MCP 1");

    const search = slot.getByRole("searchbox", { name: "Поиск модулей" });
    fireEvent.change(search, { target: { value: "unknown-module" } });
    expect(slot.queryByRole("switch", { name: "Память" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Очистить поиск" }));
    expect(slot.getByRole("switch", { name: "Память" })).toBeTruthy();
    fireEvent.keyDown(slot.getByRole("tab", { name: "Модули" }), { key: "Home" });
    expect(slot.getByRole("tab", { name: "Обзор" }).getAttribute("aria-selected")).toBe("true");
  } finally {
    slot.lifecycle.unmount();
  }
});

it("uses the Skills label, settings group order and keeps tabs visible when modules RPC is unavailable", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
    rpc: { dashboard: () => dashboard() },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    const skillsTab = await slot.findByRole("tab", { name: /Skills/ });
    expect(skillsTab.getAttribute("aria-selected")).toBe("true");
    expect(slot.queryByRole("tab", { name: "Навыки" })).toBeNull();
    const settingsGroup = slot.getByRole("tablist", { name: "Настройки" });
    expect(within(settingsGroup).getAllByRole("tab").map((item) => item.textContent)).toEqual([
      "Настройки",
      "Интеграции",
      "Модули",
    ]);
    await slot.findByRole("button", { name: "Синхронизировать источники" });
    expect(slot.queryByRole("alert")).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("hides the Skills tab and content when the skills module is inactive and restores it after dashboard-changed", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  let skillsActive = false;
  const modules = vi.fn(() => ({
    profile: "Legacy",
    tools: ["memory_get"],
    modules: {
      skills: {
        name: "Skills",
        description: "Навыки",
        dependencies: [],
        active: skillsActive,
        enabled: skillsActive,
        source: "global",
        blockedBy: [],
      },
    },
  }));
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
    rpc: { dashboard: () => dashboard(), modules },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    await vi.waitFor(() => {
      expect(slot.queryByRole("tab", { name: /Skills/ })).toBeNull();
      expect(slot.getByRole("tab", { name: "Обзор" }).getAttribute("aria-selected")).toBe("true");
    });
    expect(slot.queryByRole("button", { name: "Синхронизировать источники" })).toBeNull();
    expect(slot.getByText("Состояние подключения")).toBeTruthy();
    const select = slot.getByRole("combobox", { name: "Перейти в раздел" });
    fireEvent.focus(select);
    const mobileList = document.getElementById(select.getAttribute("aria-controls")!)!;
    expect(within(mobileList).queryByRole("option", { name: "Skills" })).toBeNull();
    fireEvent.keyDown(select, { key: "Escape" });

    skillsActive = true;
    await slot.emitRealtime("dashboard-changed", null);
    await vi.waitFor(() => expect(slot.getByRole("tab", { name: /Skills/ })).toBeTruthy());
    const mobileSelect = slot.getByRole("combobox", { name: "Перейти в раздел" });
    fireEvent.focus(mobileSelect);
    const mobileListAfter = document.getElementById(mobileSelect.getAttribute("aria-controls")!)!;
    expect(within(mobileListAfter).getByRole("option", { name: "Skills" })).toBeTruthy();
    fireEvent.keyDown(mobileSelect, { key: "Escape" });

    fireEvent.click(slot.getByRole("tab", { name: /Skills/ }));
    await slot.findByRole("button", { name: "Синхронизировать источники" });
    skillsActive = false;
    await slot.emitRealtime("dashboard-changed", null);
    await vi.waitFor(() => {
      expect(slot.queryByRole("tab", { name: /Skills/ })).toBeNull();
      expect(slot.getByRole("tab", { name: "Обзор" }).getAttribute("aria-selected")).toBe("true");
    });
    expect(slot.queryByRole("button", { name: "Синхронизировать источники" })).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("switches tasks between list and kanban while keeping filters and empty states", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const first = { ...base.tasks[0]!, id: "DEM-1", description: "First task", status: "done", score: 9 };
  const second = {
    ...base.tasks[0]!,
    id: "OTH-2",
    projectId: "p_other",
    projectName: "Other",
    description: "Second task",
    status: "in_progress",
    score: null,
  };
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => dashboard({ tasks: [first, second] }) },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    fireEvent.click(await slot.findByRole("tab", { name: /Задачи/ }));
    await slot.findByText("First task");
    const listButton = slot.getByRole("button", { name: "Список" });
    const kanbanButton = slot.getByRole("button", { name: "Канбан" });
    expect(listButton.getAttribute("aria-pressed")).toBe("true");
    expect(kanbanButton.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(kanbanButton);
    expect(kanbanButton.getAttribute("aria-pressed")).toBe("true");
    expect(listButton.getAttribute("aria-pressed")).toBe("false");
    for (const label of ["в работе", "заблокирована", "готово", "не выполнено", "отменена"]) {
      expect(slot.getByRole("heading", { name: label })).toBeTruthy();
    }
    expect(slot.getByText("First task")).toBeTruthy();
    expect(slot.getByText("Second task")).toBeTruthy();
    expect(slot.getByText("Оценка: 9/10")).toBeTruthy();
    expect(slot.getAllByText("Other").length).toBeGreaterThan(0);
    expect(slot.getAllByText("Нет задач в этом статусе")).toHaveLength(3);

    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр по статусу" }), "в работе", "раб");
    await vi.waitFor(() => expect(slot.queryByText("First task")).toBeNull());
    expect(slot.getByText("Second task")).toBeTruthy();
    expect(slot.getAllByText("Нет задач в этом статусе")).toHaveLength(4);

    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр по проекту" }), "Other", "oth");
    expect(slot.getByText("Second task")).toBeTruthy();

    fireEvent.change(slot.getByPlaceholderText("Поиск по задачам"), { target: { value: "nothing" } });
    await slot.findByText("Задачи не найдены.");
    fireEvent.change(slot.getByPlaceholderText("Поиск по задачам"), { target: { value: "" } });
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр по статусу" }), "Все статусы");
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр по проекту" }), "Все проекты");
    fireEvent.click(slot.getByRole("button", { name: "Список" }));
    expect(listButton.getAttribute("aria-pressed")).toBe("true");
    expect(slot.queryByRole("heading", { name: "в работе" })).toBeNull();
    expect(slot.getByText("First task")).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("shows memory as a table with columns, filters, sorting and saved views", async () => {
  window.localStorage.clear();
  const promptSpy = vi.spyOn(window, "prompt").mockReturnValue(null);
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const memoryBase = base.memories[0]!;
  const memories = [
    {
      ...memoryBase,
      id: 1,
      projectId: "p_demo",
      projectName: "Demo",
      scope: "project",
      type: "fact",
      key: "demo.key",
      title: "Demo memory",
      status: "active",
      updatedAt: 2000,
    },
    {
      ...memoryBase,
      id: 2,
      projectId: "p_other",
      projectName: "Other",
      scope: "global",
      type: "decision",
      key: "rules.key",
      title: "Second memory",
      status: "proposed",
      updatedAt: 3000,
    },
    {
      ...memoryBase,
      id: 3,
      projectId: null,
      projectName: null,
      scope: "task",
      type: "fact",
      key: "orphan.key",
      title: "Orphan memory",
      status: "archived",
      updatedAt: 1000,
    },
  ];
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => dashboard({ memories }) },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  const headers = () => within(slot.getByRole("table")).getAllByRole("columnheader").map((item) => item.textContent);
  const rowIds = () => Array.from(slot.getByRole("table").querySelectorAll("tbody tr[data-aks-memory-id]"))
    .map((row) => row.getAttribute("data-aks-memory-id"));
  try {
    fireEvent.click(await slot.findByRole("tab", { name: /Память/ }));
    await slot.findByRole("table");
    expect(headers()).toEqual(["ID", "Запись", "Проект", "Тип", "Статус", "Область", "Обновлено"]);
    expect(rowIds()).toEqual(["2", "1", "3"]);
    expect(slot.getByText("demo.key")).toBeTruthy();
    expect(within(slot.getByRole("table")).getByText("Other")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Сначала новые" }));
    expect(rowIds()).toEqual(["3", "1", "2"]);
    fireEvent.click(slot.getByRole("button", { name: "Сначала старые" }));
    expect(rowIds()).toEqual(["2", "1", "3"]);

    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по статусу" }), "предложена", "предл");
    expect(rowIds()).toEqual(["2"]);
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по статусу" }), "Все статусы");

    const memoryProjectFilter = slot.getByRole("combobox", { name: "Фильтр памяти по проекту" });
    fireEvent.focus(memoryProjectFilter);
    fireEvent.change(memoryProjectFilter, { target: { value: "oth" } });
    const memoryProjectList = document.getElementById(memoryProjectFilter.getAttribute("aria-controls")!)!;
    expect(within(memoryProjectList).getAllByRole("option").map((option) => option.textContent)).toEqual(["Other"]);
    fireEvent.click(within(memoryProjectList).getByRole("option", { name: "Other" }));
    expect(rowIds()).toEqual(["2"]);
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по проекту" }), "Все проекты");

    const memoryTypeFilter = slot.getByRole("combobox", { name: "Фильтр памяти по типу" });
    fireEvent.focus(memoryTypeFilter);
    fireEvent.change(memoryTypeFilter, { target: { value: "fa" } });
    const memoryTypeList = document.getElementById(memoryTypeFilter.getAttribute("aria-controls")!)!;
    expect(within(memoryTypeList).getAllByRole("option").map((option) => option.textContent)).toEqual(["fact"]);
    fireEvent.click(within(memoryTypeList).getByRole("option", { name: "fact" }));
    expect(rowIds()).toEqual(["1", "3"]);
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по типу" }), "Все типы");

    fireEvent.change(slot.getByPlaceholderText("Поиск по памяти"), { target: { value: "orphan" } });
    expect(rowIds()).toEqual(["3"]);
    fireEvent.change(slot.getByPlaceholderText("Поиск по памяти"), { target: { value: "nothing" } });
    await slot.findByText("Записи памяти не найдены.");
    fireEvent.change(slot.getByPlaceholderText("Поиск по памяти"), { target: { value: "" } });

    fireEvent.click(slot.getByLabelText("Проект"));
    expect(headers()).toEqual(["ID", "Запись", "Тип", "Статус", "Область", "Обновлено"]);
    fireEvent.click(slot.getByLabelText("Проект"));
    expect(headers()).toContain("Проект");

    promptSpy.mockReturnValueOnce("Активные Demo");
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по статусу" }), "активна", "актив");
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по проекту" }), "Demo", "dem");
    fireEvent.click(slot.getByLabelText("Проект"));
    fireEvent.click(slot.getByLabelText("Тип"));
    fireEvent.click(slot.getByRole("button", { name: "Сначала новые" }));
    fireEvent.click(slot.getByRole("button", { name: "Сохранить вид" }));
    expect(slot.getByRole("button", { name: "Активные Demo" })).toBeTruthy();
    const stored = JSON.parse(window.localStorage.getItem("aks-memory-views-v1") ?? "[]") as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      name: "Активные Demo",
      status: "active",
      project: "p_demo",
      type: "all",
      sortDesc: false,
      hiddenColumns: expect.arrayContaining(["project", "type"]),
    });

    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по статусу" }), "Все статусы");
    chooseSearchable(slot.getByRole("combobox", { name: "Фильтр памяти по проекту" }), "Все проекты");
    fireEvent.click(slot.getByLabelText("Проект"));
    fireEvent.click(slot.getByLabelText("Тип"));
    fireEvent.click(slot.getByRole("button", { name: "Сначала старые" }));
    expect(headers()).toEqual(["ID", "Запись", "Проект", "Тип", "Статус", "Область", "Обновлено"]);

    fireEvent.click(slot.getByRole("button", { name: "Активные Demo" }));
    expect((slot.getByRole("combobox", { name: "Фильтр памяти по статусу" }) as HTMLInputElement).value).toBe("активна");
    expect((slot.getByRole("combobox", { name: "Фильтр памяти по проекту" }) as HTMLInputElement).value).toBe("Demo");
    expect((slot.getByRole("combobox", { name: "Фильтр памяти по типу" }) as HTMLInputElement).value).toBe("Все типы");
    expect(slot.getByRole("button", { name: "Сначала старые" })).toBeTruthy();
    expect(headers()).toEqual(["ID", "Запись", "Статус", "Область", "Обновлено"]);
    expect(rowIds()).toEqual(["1"]);

    promptSpy.mockReturnValueOnce(null);
    fireEvent.click(slot.getByRole("button", { name: "Сохранить вид" }));
    expect(slot.getAllByRole("button", { name: "Активные Demo" })).toHaveLength(1);

    fireEvent.click(slot.getByRole("button", { name: "Удалить вид Активные Demo" }));
    expect(slot.queryByRole("button", { name: "Активные Demo" })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("aks-memory-views-v1") ?? "[]")).toEqual([]);
  } finally {
    promptSpy.mockRestore();
    window.localStorage.clear();
    slot.lifecycle.unmount();
  }
});

it("renders approved v2 proposal blocks, task sorting, memory tabs and grouping and prompts sorting", async () => {
  window.localStorage.clear();
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const memories = [
    { ...base.memories[0]!, id: 1, title: "Active memory", status: "active", type: "fact", projectId: "p_demo", projectName: "Demo" },
    { ...base.memories[0]!, id: 2, title: "Proposed memory", status: "proposed", type: "decision", projectId: "p_demo", projectName: "Demo" },
    { ...base.memories[0]!, id: 3, title: "Disputed memory", status: "disputed", type: "rule", projectId: "p_other", projectName: "Other" },
  ];
  const tasks = [
    { ...base.tasks[0]!, id: "DEM-1", description: "Older task", status: "done", score: 9, createdAt: 1000, updatedAt: 2000 },
    { ...base.tasks[0]!, id: "DEM-2", description: "Newer task", status: "in_progress", score: null, createdAt: 3000, updatedAt: 4000 },
  ];
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => dashboard({ memories, tasks }) },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    await slot.findByText("AKS Memory");
    expect(slot.getByText("Требует решения")).toBeTruthy();
    expect(slot.queryByText("Польза от памяти")).toBeNull();
    expect(slot.queryByText("предложение")).toBeNull();

    fireEvent.click(slot.getByRole("tab", { name: /Задачи/ }));
    await slot.findByText("Older task");
    expect(slot.getByText("Возраст")).toBeTruthy();
    chooseSearchable(slot.getByRole("combobox", { name: "Сортировка задач" }), "Сначала старые", "стар");
    const rows = Array.from(slot.container.querySelectorAll("li")).map((item) => item.textContent ?? "");
    expect(rows.findIndex((text) => text.includes("Older task"))).toBeLessThan(rows.findIndex((text) => text.includes("Newer task")));

    fireEvent.click(slot.getByRole("tab", { name: /Память/ }));
    await slot.findByText("Active memory");
    expect(slot.getByRole("tab", { name: "Все записи" })).toBeTruthy();
    fireEvent.click(slot.getByRole("tab", { name: "Предложения" }));
    expect(slot.getByText("Proposed memory")).toBeTruthy();
    expect(slot.queryByText("Active memory")).toBeNull();
    fireEvent.click(slot.getByRole("tab", { name: "Все записи" }));
    const idCell = slot.getByText("m_1");
    expect(idCell.className).toContain("whitespace-nowrap");
    expect(slot.queryByText("предложение")).toBeNull();

    fireEvent.click(slot.getByRole("tab", { name: /Промпты/ }));
    await slot.findByText("Fix the build");
    expect(slot.getByRole("combobox", { name: "Сортировка промптов" })).toBeTruthy();
    expect(slot.queryByText("предложение")).toBeNull();

    fireEvent.click(slot.getByRole("tab", { name: /Стратегия/ }));
    await slot.findByText("Страница и функционал в разработке");
    expect(slot.queryByText("предложение")).toBeNull();

    fireEvent.click(slot.getByRole("tab", { name: /Контекст/ }));
    expect(slot.queryByText("Динамика и стоимость")).toBeNull();
    fireEvent.click(slot.getByRole("tab", { name: /Настройки/ }));
    await slot.findByText("Параметры AKS Memory");
    expect(slot.queryByText("Что ещё можно вынести в настройки")).toBeNull();
    expect(slot.queryByText("Профили модулей")).toBeNull();
    expect(slot.queryByText("предложение")).toBeNull();
  } finally {
    window.localStorage.clear();
    slot.lifecycle.unmount();
  }
});

it("opens project settings from a clickable project card and returns back", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const modules = vi.fn(async () => ({
    profile: "Legacy",
    tools: ["memory_get"],
    modules: {
      memory: { name: "Память", description: "Память", dependencies: [], active: true, enabled: true, source: "legacy", blockedBy: [] },
    },
  }));
  const scope = vi.fn(async () => ({ overrides: {}, defaults: {} }));
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => base, modules, aks_mode_defaults_project: scope },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    fireEvent.click(await slot.findByRole("tab", { name: /Проекты/ }));
    const card = await slot.findByRole("button", { name: "Открыть настройки проекта Demo" });
    fireEvent.click(card);
    await slot.findByText("Основное");
    expect(slot.getByText("Проверки и здоровье")).toBeTruthy();
    expect(slot.getByText("Модули проекта")).toBeTruthy();
    expect(slot.getByText("Модели по умолчанию")).toBeTruthy();
    expect(slot.queryByRole("combobox", { name: "Область настроек моделей" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "← Все проекты" }));
    await slot.findByRole("button", { name: "Открыть настройки проекта Demo" });
  } finally {
    slot.lifecycle.unmount();
  }
});

it("truncates the initial task list and kanban columns with show-more controls", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const tasks = Array.from({ length: 40 }, (_, index) => ({
    ...base.tasks[0]!,
    id: `DEM-${String(index + 1).padStart(2, "0")}`,
    description: `Task ${index + 1}`,
    status: "done",
    createdAt: 1000 + index,
    updatedAt: 1000 + index,
  }));
  const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
    rpc: { dashboard: () => dashboard({ tasks }) },
    context: { projectId: null, threadId: null },
    realtimeConnectionState: "connected",
  });
  try {
    fireEvent.click(await slot.findByRole("tab", { name: /Задачи/ }));
    await slot.findByText("Task 40");
    expect(slot.getByText("Показано 25 из 40")).toBeTruthy();
    expect(slot.queryByText("Task 1")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Показать ещё 15" }));
    await slot.findByText("Task 1");

    fireEvent.click(slot.getByRole("button", { name: "Канбан" }));
    const more = await slot.findByRole("button", { name: "Показать ещё в колонке готово" });
    expect(more.textContent).toContain("Показать ещё 8 из 32");
    expect(slot.queryByText("Task 1")).toBeNull();
    fireEvent.click(more);
    await vi.waitFor(() => expect(
      slot.getByRole("button", { name: "Показать ещё в колонке готово" }).textContent,
    ).toContain("Показать ещё 8 из 24"));
    expect(slot.queryByText("Task 1")).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("opens a project settings deep link from the experimental search", async () => {
  const loaded = await loadPluginApp(() => import("../app"));
  const base = dashboard();
  const slot = renderSlot(
    loaded.navPanels[0]!,
    { subPath: "", experimental_search: "tab=projects&project=p_demo" },
    {
      rpc: {
        dashboard: () => base,
        modules: () => ({ profile: "Legacy", tools: [], modules: {} }),
        aks_mode_defaults_project: () => ({ overrides: {}, defaults: {} }),
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    },
  );
  try {
    await slot.findByText("Основное");
    expect(slot.getByRole("heading", { name: "Demo" })).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("parses native project settings routes", () => {
  expect(parseNativeProjectSettingsRoute("/projects/proj_123/settings")).toBe("proj_123");
  expect(parseNativeProjectSettingsRoute("/settings/projects/proj_123")).toBe("proj_123");
  expect(parseNativeProjectSettingsRoute("/projects/proj_123")).toBeNull();
  expect(parseNativeProjectSettingsRoute("/plugins/aks/status")).toBeNull();
});

it("renders AKS project settings inside native project settings", async () => {
  const base = dashboard();
  const project = {
    ...base.projects[0]!,
    bbProjectId: "proj_native",
    bbProjectName: "Native project",
    bound: true,
    health: {
      adopted: true,
      duplicate: false,
      hasQualityFile: true,
      qualityFile: "/repo/.ai/quality.yml",
      gates: { tdd: true, dor: true, dod: false },
      warnings: ["Check quality.yml gates"],
    },
  };
  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, result: dashboard({ projects: [project] }) }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<NativeProjectSettingsSection bbProjectId="proj_native" />);
  try {
    await view.findByText("AKS Memory");
    await view.findByText("Demo");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/plugins/aks/rpc/dashboard",
      expect.objectContaining({ method: "POST" }),
    );
    expect(view.getByText("AKS внедрён")).toBeTruthy();
    expect(view.getByText("quality.yml")).toBeTruthy();
    expect(view.getByText(/Check quality.yml gates/)).toBeTruthy();
    const projectLink = view.getByRole("link", { name: "Открыть настройки проекта" });
    expect(projectLink.getAttribute("href")).toBe("/plugins/aks/status?tab=projects&project=p_demo");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

function SearchableSelectHarness() {
  const [value, setValue] = useState("alpha");
  return (
    <SearchableSelect
      ariaLabel="Проект"
      value={value}
      onChange={setValue}
      placeholder="Поиск проекта"
      options={[
        { value: "alpha", label: "Alpha Project" },
        { value: "beta", label: "Beta Project" },
        { value: "gamma", label: "Gamma" },
      ]}
    />
  );
}

describe("SearchableSelect", () => {
  it("filters case-insensitively, shows empty text and selects with mouse", () => {
    const view = render(<SearchableSelectHarness />);
    try {
      const input = view.getByRole("combobox", { name: "Проект" }) as HTMLInputElement;
      expect(input.value).toBe("Alpha Project");
      expect(input.getAttribute("aria-expanded")).toBe("false");

      fireEvent.focus(input);
      expect(input.getAttribute("aria-expanded")).toBe("true");
      const listbox = document.getElementById(input.getAttribute("aria-controls")!)!;
      expect(within(listbox).getAllByRole("option")).toHaveLength(3);
      expect(within(listbox).getByRole("option", { name: "Alpha Project" }).getAttribute("aria-selected")).toBe("true");

      fireEvent.change(input, { target: { value: "BETA" } });
      expect(within(listbox).getAllByRole("option").map((option) => option.textContent)).toEqual(["Beta Project"]);

      fireEvent.change(input, { target: { value: "missing" } });
      expect(within(listbox).queryByRole("option")).toBeNull();
      expect(within(listbox).getByText("Ничего не найдено")).toBeTruthy();

      fireEvent.change(input, { target: { value: "gam" } });
      fireEvent.click(within(listbox).getByRole("option", { name: "Gamma" }));
      expect(input.value).toBe("Gamma");
      expect(input.getAttribute("aria-expanded")).toBe("false");
      expect(view.queryByRole("listbox")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it("supports keyboard navigation, Enter, Escape, blur and outside click without changing value", () => {
    const view = render(<SearchableSelectHarness />);
    try {
      const input = view.getByRole("combobox", { name: "Проект" }) as HTMLInputElement;

      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      let activeId = input.getAttribute("aria-activedescendant")!;
      expect(document.getElementById(activeId)?.textContent).toBe("Beta Project");
      fireEvent.keyDown(input, { key: "ArrowUp" });
      activeId = input.getAttribute("aria-activedescendant")!;
      expect(document.getElementById(activeId)?.textContent).toBe("Alpha Project");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input.value).toBe("Beta Project");
      expect(input.getAttribute("aria-expanded")).toBe("false");

      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "gam" } });
      expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input.value).toBe("Gamma");
      expect(input.getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(input);
      expect(input.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(input, { key: "Escape" });
      expect(input.getAttribute("aria-expanded")).toBe("false");
      expect(input.value).toBe("Gamma");

      fireEvent.focus(input);
      fireEvent.mouseDown(document.body);
      expect(input.getAttribute("aria-expanded")).toBe("false");
      expect(input.value).toBe("Gamma");

      fireEvent.focus(input);
      fireEvent.blur(input);
      expect(input.getAttribute("aria-expanded")).toBe("false");
      expect(input.value).toBe("Gamma");
    } finally {
      view.unmount();
    }
  });
});
describe("AKS thread role in chat", () => {
  const stateFor = (overrides: Record<string, unknown> = {}) => ({
    threadId: "thr_worker",
    mode: "worker",
    role: "implementer",
    taskId: "BAK-19",
    readOnlyCode: false,
    readOnlyMemory: false,
    readOnlyMode: null,
    project: null,
    activeTasks: [],
    workerThreads: [],
    ...overrides,
  });
  const threadsFor = (id: string, title: string) => ({
    [id]: {
      status: "ready" as const,
      thread: { id, title, titleFallback: null } as never,
    },
  });

  it("shows the current worker role next to the thread title", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const registration = loaded.threadHeaderTitles.find((entry) => entry.id === "aks-thread-title");
    expect(registration).toBeTruthy();
    const threadState = vi.fn(async () => stateFor());
    const slot = renderSlot(registration!, { threadId: "thr_worker", projectId: "proj_demo", environment: null }, {
      rpc: { aks_thread_state: threadState },
      threads: threadsFor("thr_worker", "Release worker"),
    });
    await slot.findByText("Release worker");
    expect(slot.getByText("implementer")).toBeTruthy();
    expect(slot.queryByText(/AKS:/)).toBeNull();
    expect(slot.container.querySelector('[data-aks-thread-role="worker"]')?.getAttribute("data-aks-thread-role-value")).toBe("implementer");
    expect(threadState).toHaveBeenCalledWith({ threadId: "thr_worker" });
    slot.lifecycle.unmount();
  });

  it("shows orchestrator and strategist roles without the AKS prefix", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const registration = loaded.threadHeaderTitles.find((entry) => entry.id === "aks-thread-title")!;
    for (const mode of ["orchestrator", "strategist"] as const) {
      const slot = renderSlot(registration, { threadId: `thr_${mode}`, projectId: "proj_demo", environment: null }, {
        rpc: { aks_thread_state: vi.fn(async () => stateFor({ threadId: `thr_${mode}`, mode, role: null, taskId: null })) },
        threads: threadsFor(`thr_${mode}`, `Title ${mode}`),
      });
      await slot.findByText(mode);
      expect(slot.queryByText(`AKS: ${mode}`)).toBeNull();
      expect(slot.container.querySelector(`[data-aks-thread-role="${mode}"]`)).toBeTruthy();
      slot.lifecycle.unmount();
    }
  });

  it("keeps the plain title without a role badge for a thread without an AKS mode", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const registration = loaded.threadHeaderTitles.find((entry) => entry.id === "aks-thread-title")!;
    const threadState = vi.fn(async () => stateFor({ mode: "off", role: null, taskId: null }));
    const slot = renderSlot(registration, { threadId: "thr_off", projectId: "proj_demo", environment: null }, {
      rpc: { aks_thread_state: threadState },
      threads: threadsFor("thr_off", "Plain thread"),
    });
    await slot.findByText("Plain thread");
    await vi.waitFor(() => expect(threadState).toHaveBeenCalledWith({ threadId: "thr_off" }));
    expect(slot.queryByText(/AKS:/)).toBeNull();
    expect(slot.container.querySelector("[data-aks-thread-role]")).toBeNull();
    slot.lifecycle.unmount();
  });
});
