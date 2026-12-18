// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import app from "../app";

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
    },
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
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: dashboardCall,
          settings_update: settingsUpdate,
          activation_refresh: () => dashboard().activation,
          skills_sync: skillsSync,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    await slot.findByText("Состояние подключения");
    expect(dashboardCall).toHaveBeenCalledTimes(1);

    fireEvent.click(slot.getByRole("tab", { name: /Проекты/ }));
    await slot.findByText("Demo");
    const link = slot.getByRole("link", { name: /GitHub/ });
    expect(link.getAttribute("href")).toBe("https://github.com/acme/demo");

    fireEvent.click(slot.getByRole("tab", { name: /Промпты/ }));
    await slot.findByText("Fix the build");
    expect(slot.getByText("×2")).toBeTruthy();

    fireEvent.click(slot.getByRole("tab", { name: /Навыки/ }));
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

    fireEvent.change(slot.getByLabelText("Фильтр по статусу"), { target: { value: "in_progress" } });
    await vi.waitFor(() => expect(slot.queryByText("First task")).toBeNull());
    expect(slot.getByText("Second task")).toBeTruthy();

    fireEvent.change(slot.getByLabelText("Фильтр по проекту"), { target: { value: "p_other" } });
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
    const slot = renderSlot(
      loaded.navPanels[0]!,
      { subPath: "" },
      {
        rpc: {
          dashboard: () => data,
          settings_update: vi.fn(),
          activation_refresh: () => base.activation,
          skills_sync: vi.fn(),
          project_skills_transition: transition,
          project_skills_sync: syncProject,
        },
        context: { projectId: null, threadId: null },
        realtimeConnectionState: "connected",
      },
    );
    await slot.findByText("AKS Memory");
    fireEvent.click(slot.getByRole("tab", { name: /Навыки/ }));
    await slot.findByText("project-check");
    expect(slot.getByText("project")).toBeTruthy();
    expect(slot.getAllByText("Demo").length).toBeGreaterThan(0);
    fireEvent.click(slot.getByRole("button", { name: "Активировать" }));
    await vi.waitFor(() => expect(transition).toHaveBeenCalledWith({
      projectId: "proj_demo",
      name: "project-check",
      action: "promote",
    }));
    fireEvent.change(slot.getByLabelText("Проект для синхронизации проектных навыков"), {
      target: { value: "proj_demo" },
    });
    const projectSyncButton = slot.getByRole("button", { name: "Синхронизировать проектные" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(projectSyncButton.disabled).toBe(false));
    fireEvent.click(projectSyncButton);
    await vi.waitFor(() => expect(syncProject).toHaveBeenCalledWith({ projectId: "proj_demo" }));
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
    const threadMode = vi.fn(async (input: { threadId: string; mode: string }) => ({
      ok: true,
      state: { ...baseState, mode: input.mode },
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
    const button = await actionSlot.findByRole("button", { name: /AKS/ });
    expect(button.textContent).toContain("AKS");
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
    expect(popupSlot.getByText(/TDD — сначала падающий тест/)).toBeTruthy();
    expect(popupSlot.getByText(/DoR — до старта есть цель/)).toBeTruthy();
    expect(popupSlot.getByText(/DoD — перед закрытием пройдены тесты нужных типов/)).toBeTruthy();
    expect(popupSlot.queryByText("Активные задачи")).toBeNull();
    expect(popupSlot.queryByText("Дочерние worker-треды")).toBeNull();
    expect(popupSlot.queryByText("Исполнитель worker")).toBeNull();
    expect(popupSlot.queryByText("Операции")).toBeNull();
    expect(popupSlot.queryByTestId("bb-provider-model-picker")).toBeNull();

    fireEvent.click(popupSlot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(projectAdopt).toHaveBeenCalledWith({
      projectId: "proj_demo",
      threadId: "thr_ui",
    }));
    await popupSlot.findByText(/AKS внедрён в проект/);

    fireEvent.click(popupSlot.getByRole("button", { name: "Включить AKS" }));
    await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
      threadId: "thr_ui",
      mode: "orchestrator",
    }));
    await popupSlot.findByText(/AKS включён: режим оркестратора/);
    expect(popupSlot.getByRole("button", { name: "Выключить AKS" })).toBeTruthy();
    popupSlot.lifecycle.unmount();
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
      { mode: "off", expected: "bg-muted-foreground/50", label: "AKS: выключен" },
      { mode: "orchestrator", expected: "bg-emerald-500", label: /AKS включён \(orchestrator\)/ },
      { mode: "worker", expected: "bg-amber-400", label: /AKS включён \(worker/ },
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
    expect(await expanded.findByRole("button", { name: "AKS: выключен" })).toBeTruthy();
    expanded.lifecycle.unmount();

    const compact = renderSlot({ component: banner.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_empty" },
      composer: { scope, text: "", layout: "compact" },
      rpc: { aks_thread_state: threadState },
    });
    expect(await compact.findByRole("button", { name: "AKS: выключен" })).toBeTruthy();
    compact.lifecycle.unmount();

    const compactWithText = renderSlot({ component: banner.component }, {}, {
      context: { projectId: "proj_demo", threadId: "thr_empty" },
      composer: { scope, text: "Привет", layout: "expanded" },
      rpc: { aks_thread_state: threadState },
    });
    expect(compactWithText.queryByRole("button")).toBeNull();
    compactWithText.lifecycle.unmount();
  });

  it("shows project gates and adopts AKS from the new-thread panel", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const popup = loaded.composerCustomizations[0]!.experimental_popups![0]!;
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
    const slot = renderSlot({ component: popup.component }, {}, {
      context: { projectId: "proj_demo" },
      composer,
      rpc: { project_state: projectState, project_adopt: projectAdopt },
    });
    await slot.findByText("Demo BB");
    expect(projectState).toHaveBeenCalledWith({ projectId: "proj_demo" });
    expect(slot.queryByRole("button", { name: "Включить AKS" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Внедрить AKS в проект" }));
    await vi.waitFor(() => expect(projectAdopt).toHaveBeenCalledWith({ projectId: "proj_demo" }));
    slot.lifecycle.unmount();
  });
});
