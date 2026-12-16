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
});
