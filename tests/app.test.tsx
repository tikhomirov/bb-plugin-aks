// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, within } from "@testing-library/react";
import { loadPluginApp as loadPluginAppRaw, renderSlot as renderSlotRaw } from "@get-bb/plugin-sdk/testing/app";
import { setLocale } from "../lib/i18n";
import { SearchableSelect } from "../components/searchable-select";

// Most UI tests assert the Russian wording, so they pin the Russian locale.
// English is the default base locale and is covered by tests/i18n.test.ts.
const loadPluginApp: typeof loadPluginAppRaw = ((...args: Parameters<typeof loadPluginAppRaw>) => {
  setLocale("ru");
  return loadPluginAppRaw(...args);
}) as typeof loadPluginAppRaw;

const renderSlot: typeof renderSlotRaw = ((registration: Parameters<typeof renderSlotRaw>[0], props: never, options?: Parameters<typeof renderSlotRaw>[2]) => {
  setLocale("ru");
  return renderSlotRaw(registration, props, {
    ...options,
    settings: { uiLanguage: "ru", ...(options?.settings ?? {}) },
  } as Parameters<typeof renderSlotRaw>[2]);
}) as typeof renderSlotRaw;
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

async function chooseAksMode(
  slot: ReturnType<typeof renderSlot>,
  mode: "off" | "orchestrator" | "strategist" | "worker",
  role?: string,
) {
  if (mode === "off") {
    fireEvent.click(await slot.findByRole("menuitemradio", { name: /^off/ }));
    return;
  }
  const menu = await slot.findByRole("menu", { name: "Ассистент" });
  if (mode === "worker") {
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^worker/ }));
    const submenu = await slot.findByRole("menu", { name: "Роль worker" });
    fireEvent.click(within(submenu).getByRole("menuitemradio", {
      name: new RegExp(`^${role ?? "implementer"}`),
    }));
    return;
  }
  fireEvent.click(within(menu).getByRole("menuitem", { name: /^orchestrator/ }));
  const submenu = await slot.findByRole("menu", { name: "Роль оркестратора" });
  fireEvent.click(within(submenu).getByRole("menuitemradio", { name: new RegExp(`^${mode}`) }));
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
      uiLanguage: "ru",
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
  it("registers a plugin settings section linking to thread mode settings", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const section = loaded.settingsSections[0]!;
    expect(section).toMatchObject({ id: "mode-defaults", title: "Ассистенты" });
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

  it("opens the AKS mode menu from the toolbar, switches modes and chooses worker roles", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    expect(loaded.composerCustomizations).toHaveLength(1);
    const customization = loaded.composerCustomizations[0]!;
    expect(customization).toMatchObject({
      id: "aks-workflow",
      scopes: ["thread", "new-thread", "queued-message"],
    });
    expect(customization.experimental_popups ?? []).toHaveLength(0);
    const action = customization.actions![0]!;
    const banner = customization.banners![0]!;
    expect(banner).toMatchObject({ id: "aks-compact", chrome: "bare" });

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
          adopted: true,
          gates: { tdd: true, dor: true, dod: true },
          warnings: [],
        },
      },
      activeTasks: [],
      workerThreads: [],
      executionDefaults: null,
      currentExecution: null,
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

    const slot = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_ui" },
      composer,
      rpc: { aks_thread_state: threadState, aks_thread_mode: threadMode },
    });
    try {
      const button = await slot.findByRole("button", { name: /AKS: off/ });
      expect(button.textContent).toContain("AKS: off");
      expect(button.className).toContain("h-8");
      expect(button.getAttribute("data-aks-mode")).toBe("off");
      await vi.waitFor(() => expect(
        button.querySelector("[data-aks-indicator]")?.getAttribute("data-aks-indicator"),
      ).toBe("ready"));
      const indicator = button.querySelector("[data-aks-indicator]")!;
      expect(indicator.className).toContain("text-sky-500");
      expect(indicator.querySelector('[data-icon="Brain"]')).toBeTruthy();
      await vi.waitFor(() => expect(threadState).toHaveBeenCalledWith({ threadId: "thr_ui" }));

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      const menu = await slot.findByRole("menu", { name: "Ассистент" });
      expect(menu.getAttribute("data-aks-mode-menu")).toBe("");
      expect(slot.getByRole("menuitemradio", { name: /^off/ }).getAttribute("aria-checked")).toBe("true");
      expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        expect.stringMatching(/^orchestrator/),
        expect.stringMatching(/^worker/),
        expect.stringMatching(/^Открыть в AKS Memory/),
      ]);
      expect(within(menu).queryByRole("menuitemradio", { name: /strategist/ })).toBeNull();
      expect(slot.getByText("AKS внедрён в проект и готов к работе")).toBeTruthy();

      await chooseAksMode(slot, "orchestrator");
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_ui",
        mode: "orchestrator",
      }));
      await vi.waitFor(() => expect(button.textContent).toContain("AKS: orchestrator"));
      await vi.waitFor(() => expect(
        button.querySelector("[data-aks-indicator]")?.getAttribute("data-aks-indicator"),
      ).toBe("orchestrator"));
      expect(button.querySelector("[data-aks-indicator]")!.className).toContain("text-emerald-500");

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      const strategistRoot = await slot.findByRole("menu", { name: "Ассистент" });
      fireEvent.click(within(strategistRoot).getByRole("menuitem", { name: /^orchestrator/ }));
      const orchestratorMenu = await slot.findByRole("menu", { name: "Роль оркестратора" });
      expect(within(orchestratorMenu).getByRole("menuitemradio", { name: /^orchestrator/ })).toBeTruthy();
      fireEvent.click(within(orchestratorMenu).getByRole("menuitemradio", { name: /^strategist/ }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_ui",
        mode: "strategist",
      }));
      await vi.waitFor(() => expect(button.textContent).toContain("AKS: orchestrator · strategist"));
      expect(button.querySelector("[data-aks-indicator]")!.getAttribute("data-aks-indicator")).toBe("orchestrator");

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      const workerTrigger = await slot.findByRole("menuitem", { name: /^worker/ });
      fireEvent.click(workerTrigger);
      const roleMenu = await slot.findByRole("menu", { name: "Роль worker" });
      expect(roleMenu).toBeTruthy();
      expect(slot.getByRole("menuitemradio", { name: /^implementer/ })).toBeTruthy();
      expect(slot.getByRole("menuitemradio", { name: /planner/ })).toBeTruthy();
      expect(slot.getByRole("menuitemradio", { name: /test-writer/ })).toBeTruthy();
      expect(slot.getByRole("menuitemradio", { name: /researcher/ })).toBeTruthy();
      fireEvent.click(slot.getByRole("menuitemradio", { name: /verifier/ }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_ui",
        mode: "worker",
        role: "verifier",
      }));
      await vi.waitFor(() => expect(button.textContent).toContain("AKS: worker · verifier"));
      await vi.waitFor(() => expect(
        button.querySelector("[data-aks-indicator]")?.getAttribute("data-aks-indicator"),
      ).toBe("worker"));
      expect(button.querySelector("[data-aks-indicator]")!.className).toContain("text-amber-500");

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      fireEvent.click(await slot.findByRole("menuitem", { name: /^worker/ }));
      await vi.waitFor(() => expect(
        slot.getByRole("menuitemradio", { name: /verifier/ }).getAttribute("aria-checked"),
      ).toBe("true"));
      fireEvent.click(slot.getByRole("menuitemradio", { name: /^planner/ }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_ui",
        mode: "worker",
        role: "planner",
      }));
      await vi.waitFor(() => expect(button.textContent).toContain("AKS: worker · planner"));

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      fireEvent.click(await slot.findByRole("menuitemradio", { name: /^off/ }));
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_ui",
        mode: "off",
      }));
      await vi.waitFor(() => expect(button.textContent).toContain("AKS: off"));
      expect(slot.queryByRole("menu")).toBeNull();

      fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
      await slot.findByRole("menu", { name: "Ассистент" });
      fireEvent.click(slot.getByRole("menuitem", { name: /Открыть в AKS Memory/ }));
      expect(slot.navigateCalls).toContainEqual({
        method: "toPluginPanel",
        path: "status",
        options: { experimental_search: "tab=modes" },
      });
    } finally {
      slot.lifecycle.unmount();
    }
  });
  it("auto-inserts /plan for read-only roles (including strategist) and never forces it for orchestrator", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const action = loaded.composerCustomizations[0]!.actions![0]!;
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
    const slot = renderSlot(action, {}, {
      context: { projectId: "proj_demo", threadId: "thr_plan_ui" },
      composer,
      rpc: { aks_thread_state: threadState, aks_thread_mode: threadMode },
    });
    const openMenu = async () => {
      const chip = slot.getByRole("button", { name: /AKS:/ });
      fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
      return slot.findByRole("menu", { name: "Ассистент" });
    };
    try {
      await slot.findByRole("button", { name: /AKS: worker, роль planner/ });
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("/plan Привет"));

      await openMenu();
      await chooseAksMode(slot, "worker", "implementer");
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "worker",
        role: "implementer",
      }));
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("Привет"));
      expect(slot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);

      await openMenu();
      await chooseAksMode(slot, "worker", "planner");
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

      await openMenu();
      await chooseAksMode(slot, "orchestrator");
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "orchestrator",
      }));
      await vi.waitFor(() => expect(slot.composer.draft.text).toBe("Привет"));
      expect(slot.composer.draft.mentions.some((mention: any) => (
        mention.kind === "command" && mention.name === "plan"
      ))).toBe(false);

      await openMenu();
      await chooseAksMode(slot, "strategist");
      await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith({
        threadId: "thr_plan_ui",
        mode: "strategist",
      }));
      await vi.waitFor(() => expect(slot.getByRole("button", { name: /AKS: orchestrator · strategist/ })).toBeTruthy());
      // Strategist is read-only (Plan session enforced by the server), so the
      // composer must keep the /plan mention like other read-only roles.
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

  it("does not add /plan for an OpenCode pending read-only worker", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
      const loaded = await loadPluginApp(() => import("../app"));
      const action = loaded.composerCustomizations[0]!.actions![0]!;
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
      const slot = renderSlot(action, {}, {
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
        const chip = await slot.findByRole("button", { name: /AKS: off/ });
        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "worker", "implementer");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
          projectId: "proj_demo",
          mode: "worker",
          role: "implementer",
        })));
        await vi.waitFor(() => expect(slot.queryByRole("menu")).toBeNull());
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: worker · implementer"));
        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "worker", "verifier");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
          projectId: "proj_demo",
          mode: "worker",
          role: "verifier",
        })));
        await vi.waitFor(() => expect(slot.getByRole("button", { name: /AKS: worker, роль verifier/ })).toBeTruthy());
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
  it("colors the AKS composer indicator: blue when ready, green for orchestrator/strategist, yellow for worker, gray when off", async () => {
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
    const readyProject = {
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
    };
    const cases = [
      {
        mode: "off",
        project: null,
        indicator: "off",
        iconClass: "text-muted-foreground",
        label: /AKS: off/,
        visible: "AKS: off",
      },
      {
        mode: "off",
        project: readyProject,
        indicator: "ready",
        iconClass: "text-sky-500",
        label: /AKS: off/,
        visible: "AKS: off",
      },
      {
        mode: "strategist",
        project: null,
        indicator: "orchestrator",
        iconClass: "text-emerald-500",
        label: /AKS: orchestrator · strategist/,
        visible: "AKS: orchestrator · strategist",
      },
      {
        mode: "orchestrator",
        project: null,
        indicator: "orchestrator",
        iconClass: "text-emerald-500",
        label: /AKS: orchestrator/,
        visible: "AKS: orchestrator",
      },
      {
        mode: "worker",
        project: null,
        indicator: "worker",
        iconClass: "text-amber-500",
        label: /AKS: worker, роль implementer/,
        visible: "AKS: worker · implementer",
      },
    ];

    for (const item of cases) {
      const threadState = vi.fn(async () => ({
        threadId: "thr_indicator",
        mode: item.mode,
        role: item.mode === "worker" ? "implementer" : null,
        taskId: null,
        project: item.project,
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
        expect(indicator!.getAttribute("data-aks-indicator")).toBe(item.indicator);
        expect(indicator!.className).toContain(item.iconClass);
      });
      expect(indicator!.querySelector('[data-icon="Brain"]')).toBeTruthy();
      expect(button.textContent).toContain(item.visible);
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
      const action = loaded.composerCustomizations[0]!.actions![0]!;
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
          adopted: true,
          gates: { tdd: true, dor: true, dod: true },
          warnings: [],
        },
      }));

      const actionPendingState = vi.fn(async () => ({
        projectId: "proj_demo",
        mode: "orchestrator",
        role: null,
        updatedAt: 123,
      }));
      const newThreadAction = renderSlot(action, {}, {
        context: { projectId: "proj_demo" },
        composer: { scope: composer.scope, text: "" },
        rpc: { aks_thread_pending_state: actionPendingState },
      });
      try {
        const chip = await newThreadAction.findByRole("button", { name: /AKS: orchestrator/ });
        expect(chip.textContent).toContain("AKS: orchestrator");
        expect(actionPendingState).toHaveBeenCalledWith({
          projectId: "proj_demo",
          intentId: newThreadAction.composer.key,
        });
      } finally {
        newThreadAction.lifecycle.unmount();
      }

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
      const slot = renderSlot(action, {}, {
        context: { projectId: "proj_demo" },
        composer,
        rpc: {
          project_state: projectState,
          aks_thread_pending_state: pendingState,
          aks_thread_pending_mode: pendingMode,
        },
      });
      try {
        const chip = await slot.findByRole("button", { name: /AKS: off/ });
        const intentId = slot.composer.key;
        await vi.waitFor(() => expect(projectState).toHaveBeenCalledWith({ projectId: "proj_demo" }));
        await vi.waitFor(() => expect(pendingState).toHaveBeenCalledWith({
          projectId: "proj_demo",
          intentId,
        }));
        await vi.waitFor(() => expect(
          chip.querySelector("[data-aks-indicator]")?.getAttribute("data-aks-indicator"),
        ).toBe("ready"));
        expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);

        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await slot.findByRole("menu", { name: "Ассистент" });
        expect(slot.getByText("AKS внедрён в проект и готов к работе")).toBeTruthy();
        await chooseAksMode(slot, "orchestrator");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
          projectId: "proj_demo",
          mode: "orchestrator",
          intentId,
        }));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: orchestrator"));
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

        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "worker", "implementer");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
          projectId: "proj_demo",
          mode: "worker",
          role: "implementer",
          intentId,
        }));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: worker · implementer"));

        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "worker", "verifier");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
          projectId: "proj_demo",
          mode: "worker",
          role: "verifier",
          intentId,
        }));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: worker · verifier"));
        await vi.waitFor(() => expect(slot.composer.draft?.text).toBe("/plan "));
        expect(slot.composer.draft.mentions).toEqual([
          expect.objectContaining({ kind: "command", name: "plan", from: 0, to: 5 }),
        ]);

        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "off");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith({
          projectId: "proj_demo",
          mode: "off",
          intentId,
        }));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: off"));
        expect(submissionApi.calls).toContainEqual(null);
        expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
      } finally {
        slot.lifecycle.unmount();
      }
    } finally {
      submissionApi.restore();
    }
  });
  it("preserves the project/default composer model when a thread mode has no configured default", async () => {
    const submissionApi = installSubmissionDataApi();
    try {
      const loaded = await loadPluginApp(() => import("../app"));
      const action = loaded.composerCustomizations[0]!.actions![0]!;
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
      const slot = renderSlot(action, {}, {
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
        const chip = await slot.findByRole("button", { name: /AKS: off/ });
        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "orchestrator");
        await vi.waitFor(() => expect(pendingMode).toHaveBeenCalledWith(expect.objectContaining({
          projectId: "proj_demo",
          mode: "orchestrator",
        })));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: orchestrator"));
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
      const action = loaded.composerCustomizations[0]!.actions![0]!;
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
      const threadMode = vi.fn(async (input: { mode: string }) => ({
        ok: true,
        state: {
          threadId: "thr_existing",
          mode: input.mode,
          role: null,
          taskId: null,
          project: await projectState(),
          activeTasks: [],
          workerThreads: [],
          executionDefaults: null,
          currentExecution: null,
        },
      }));
      const slot = renderSlot(action, {}, {
        context: { projectId: "proj_demo", threadId: "thr_existing" },
        composer,
        rpc: {
          aks_thread_mode: threadMode,
          aks_thread_state: vi.fn(async () => ({
            threadId: "thr_existing",
            mode: "off",
            role: null,
            taskId: null,
            project: await projectState(),
            activeTasks: [],
            workerThreads: [],
            executionDefaults: null,
            currentExecution: null,
          })),
        },
      });
      try {
        const chip = await slot.findByRole("button", { name: /AKS: off/ });
        fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
        await chooseAksMode(slot, "orchestrator");
        await vi.waitFor(() => expect(threadMode).toHaveBeenCalledWith(expect.objectContaining({
          threadId: "thr_existing",
          mode: "orchestrator",
        })));
        await vi.waitFor(() => expect(chip.textContent).toContain("AKS: orchestrator"));
        expect(slot.composer.draft?.text ?? "").not.toMatch(/\/plan/);
        expect((slot.composer as unknown as { selections: unknown[] }).selections).toEqual([]);
        expect(slot.experimental_errorToasts).toEqual([]);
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
    const action = customization.actions![0]!;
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

    const slot = renderSlot(action, {}, {
      context: { projectId: "proj_demo" },
      composer,
      rpc: {
        project_state: projectState,
        aks_thread_pending_state: pendingState,
        aks_thread_pending_mode: pendingMode,
      },
    });
    try {
      const chip = await slot.findByRole("button", { name: /AKS: off/ });
      expect(chip.textContent).toContain("AKS: off");
      expect(pendingState).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(projectState).toHaveBeenCalledWith({ projectId: "proj_demo" }));

      fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
      await slot.findByRole("menu", { name: "Ассистент" });
      const warning = await slot.findByRole("status");
      expect(warning.textContent).toMatch(/Выбор ассистента AKS до создания диалога недоступен/i);
      expect(slot.getByRole("menuitem", { name: /^orchestrator/ }).hasAttribute("data-disabled")).toBe(true);
      expect(slot.getByRole("menuitemradio", { name: /^off/ }).hasAttribute("data-disabled")).toBe(true);
      expect(slot.getByRole("menuitem", { name: /^worker/ }).hasAttribute("data-disabled")).toBe(true);
      expect(pendingState).not.toHaveBeenCalled();
      expect(pendingMode).not.toHaveBeenCalled();
    } finally {
      slot.lifecycle.unmount();
    }
  });
  it("renders the simplified overview and opens memory proposals", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "" }, {
      rpc: { dashboard: () => base },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("AKS Memory");
      expect(slot.getByRole("tab", { name: /Обзор/ })).toBeTruthy();
      expect(slot.getByRole("tab", { name: /Проекты/ })).toBeTruthy();
      expect(slot.getByRole("tab", { name: /Ассистенты/ })).toBeTruthy();
      expect(slot.getByRole("tab", { name: /Модули/ })).toBeTruthy();
      expect(slot.getByRole("combobox", { name: "Раздел" })).toBeTruthy();
      expect(slot.getByText("Узел AKS")).toBeTruthy();
      expect(slot.getByText("Готов")).toBeTruthy();
      expect(slot.getByText("Внедрение")).toBeTruthy();
      fireEvent.click(slot.getByRole("button", { name: /предложений памяти/ }));
      await vi.waitFor(() => expect(
        (slot.getByRole("combobox", { name: "Фильтр" }) as HTMLSelectElement).value,
      ).toBe("proposed"));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("saves simplified settings through RPC and opens mode settings", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const settingsUpdate = vi.fn(async () => ({
      settings: { ...base.settings, autoDisableConflicts: false },
      activation: base.activation,
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=settings" }, {
      rpc: {
        dashboard: () => base,
        settings_update: settingsUpdate,
        activation_refresh: () => base.activation,
        semantic_status: vi.fn(async () => ({
          enabled: false, provider: "command", cmd: "", model: "", dimensions: 0, minScore: 0.25, embeddings: 0,
        })),
        semantic_update: vi.fn(async () => ({
          enabled: true, provider: "command", cmd: "node embed.mjs", model: "local-2d", dimensions: 2, minScore: 0.25, embeddings: 2,
        })),
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("AKS Memory");
      await slot.findByText("AKS готов");
      fireEvent.change(slot.getByLabelText("Узел памяти"), { target: { value: "host_custom" } });
      fireEvent.click(slot.getByText("Дополнительно"));
      fireEvent.click(slot.getByRole("switch", { name: "Автоматически отключать конфликтующие плагины памяти" }));
      const save = slot.getByRole("button", { name: "Сохранить и проверить" }) as HTMLButtonElement;
      await vi.waitFor(() => expect(save.disabled).toBe(false));
      fireEvent.click(save);
      await vi.waitFor(() => expect(settingsUpdate).toHaveBeenCalledTimes(1));
      expect(settingsUpdate.mock.calls[0]![0]).toMatchObject({
        autoDisableConflicts: false,
        memoryHostId: "host_custom",
      });
      fireEvent.click(slot.getByRole("button", { name: "Настроить модели по умолчанию для ассистентов" }));
      await vi.waitFor(() => expect(slot.getByRole("tab", { name: /Ассистенты/ }).getAttribute("aria-selected")).toBe("true"));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("applies interface language immediately when changed in settings without saving", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const settingsUpdate = vi.fn(async () => ({ settings: base.settings, activation: base.activation }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=settings" }, {
      rpc: {
        dashboard: () => base,
        settings_update: settingsUpdate,
        activation_refresh: () => base.activation,
        semantic_status: vi.fn(async () => ({
          enabled: false, provider: "command", cmd: "", model: "", dimensions: 0, minScore: 0.25, embeddings: 0,
        })),
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("AKS Memory");
      const language = (await slot.findByRole("combobox", { name: "Язык интерфейса" })) as HTMLSelectElement;
      expect(language.value).toBe("ru");

      fireEvent.change(language, { target: { value: "en" } });

      // Language must switch immediately, before Save and check.
      await slot.findByRole("button", { name: "Save and check" });
      expect(settingsUpdate).not.toHaveBeenCalled();

      // Reset should restore the saved language.
      fireEvent.click(slot.getByRole("button", { name: "Reset" }));
      await slot.findByRole("combobox", { name: "Язык интерфейса" });
      await slot.findByRole("button", { name: "Сохранить и проверить" });
    } finally {
      setLocale("ru");
      slot.lifecycle.unmount();
    }
  });

  it("filters projects, opens project details and fixes a duplicate", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const duplicate = {
      ...base.projects[0]!,
      id: "p_dup",
      name: "Duplicate",
      health: {
        hasPath: true,
        hasCode: true,
        hasQualityFile: true,
        gates: { tdd: true, dor: true, dod: true },
        adopted: true,
        duplicate: true,
        duplicates: [{ id: "p_demo", name: "Demo" }],
        warnings: ["Duplicate project path"],
      },
    };
    const other = {
      ...base.projects[0]!,
      id: "p_other",
      name: "Other",
      bound: false,
      bbProjectId: null,
      bbProjectName: null,
      health: null,
    };
    const binding = vi.fn(async (input: { dryRun?: boolean }) => ({
      ok: true,
      action: "dedupe",
      message: input.dryRun ? "Будет перенесено 2 записи" : "Дубль убран",
      projects: [],
      bbProjects: [],
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=projects" }, {
      rpc: {
        dashboard: () => dashboard({ projects: [duplicate, other] }),
        projects_binding: binding,
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByRole("button", { name: "Duplicate" });
      expect(slot.getByRole("button", { name: "Other" })).toBeTruthy();
      fireEvent.change(slot.getByRole("combobox", { name: "Фильтр" }), { target: { value: "not-adopted" } });
      await vi.waitFor(() => expect(slot.queryByRole("button", { name: "Duplicate" })).toBeNull());
      expect(slot.getByRole("button", { name: "Other" })).toBeTruthy();
      fireEvent.change(slot.getByRole("combobox", { name: "Фильтр" }), { target: { value: "all" } });
      fireEvent.click(slot.getByRole("button", { name: "Duplicate" }));
      const dialog = await slot.findByRole("dialog", { name: "Duplicate" });
      expect(within(dialog).getByText(/Duplicate project path/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Убрать дубль" }));
      await vi.waitFor(() => expect(binding).toHaveBeenCalledWith({
        action: "dedupe",
        projectId: "proj_demo",
        dryRun: true,
      }));
      fireEvent.click(await within(dialog).findByRole("button", { name: "Перенести и убрать дубль" }));
      await vi.waitFor(() => expect(binding).toHaveBeenCalledWith({
        action: "dedupe",
        projectId: "proj_demo",
      }));
      await within(dialog).findByText("Дубль убран");
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("opens a project details deep link and adopts AKS", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const project = {
      ...base.projects[0]!,
      health: {
        hasPath: true, hasCode: true, hasQualityFile: false, gates: { tdd: false, dor: false, dod: false },
        adopted: false, duplicate: false, duplicates: [], warnings: [],
      },
    };
    const adopt = vi.fn(async () => ({ ok: true, message: "AKS внедрён в проект" }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=projects&project=p_demo" }, {
      rpc: { dashboard: () => dashboard({ projects: [project] }), project_adopt: adopt },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      const dialog = await slot.findByRole("dialog", { name: "Demo" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Внедрить AKS в проект" }));
      await vi.waitFor(() => expect(adopt).toHaveBeenCalledWith({ projectId: "proj_demo" }));
      await within(dialog).findByText("AKS внедрён в проект");
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders tasks as a list or kanban with filters", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const first = { ...base.tasks[0]!, id: "DEM-1", description: "First task", status: "done" };
    const second = {
      ...base.tasks[0]!, id: "OTH-2", projectId: "p_other", projectName: "Other",
      description: "Second task", status: "in_progress",
    };
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=tasks" }, {
      rpc: { dashboard: () => dashboard({ tasks: [first, second] }) },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("First task");
      expect(slot.getByText("Second task")).toBeTruthy();
      fireEvent.change(slot.getByRole("combobox", { name: "Фильтр" }), { target: { value: "in_progress" } });
      await vi.waitFor(() => expect(slot.queryByText("First task")).toBeNull());
      expect(slot.getByText("Second task")).toBeTruthy();
      fireEvent.change(slot.getByRole("combobox", { name: "Фильтр" }), { target: { value: "all" } });
      fireEvent.click(slot.getByRole("button", { name: "Канбан" }));
      await slot.findByText("в работе · 1");
      fireEvent.click(slot.getByRole("button", { name: "Second task" }));
      const dialog = await slot.findByRole("dialog", { name: "OTH-2" });
      expect(within(dialog).getByText("Other")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
      fireEvent.change(slot.getByRole("searchbox", { name: "Поиск" }), { target: { value: "nothing" } });
      await slot.findByText("Нет совпадений");
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders strategy, plans, cycles and decisions and performs planning actions", async () => {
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
        task_id: "DEM-1", iteration: 1, hypothesis: "Cycle improves hypothesis",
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
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=strategy" }, {
      rpc: { dashboard: () => base, planning_state: planningState, planning_action: planningAction },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("#1 Direction");
      expect(planningState).toHaveBeenCalledWith({ projectId: "proj_demo" });
      await slot.findByText("#2 MVP plan");
      await slot.findByText("Cycle improves hypothesis");
      await slot.findByText("Choose storage");
      expect(slot.getByText(/blocking-решения/)).toBeTruthy();

      fireEvent.click(slot.getByRole("button", { name: "Новая стратегия" }));
      fireEvent.change(slot.getByLabelText("Название стратегии"), { target: { value: "New direction" } });
      fireEvent.change(slot.getByLabelText("Цели стратегии"), { target: { value: "Growth|Trust" } });
      fireEvent.click(slot.getByRole("button", { name: "Создать стратегию" }));
      await vi.waitFor(() => expect(planningAction).toHaveBeenCalledWith({
        projectId: "proj_demo",
        action: "strategy_create",
        input: expect.objectContaining({ title: "New direction", goals: ["Growth", "Trust"] }),
      }));
      await vi.waitFor(() => expect(slot.queryByLabelText("Название стратегии")).toBeNull());

      fireEvent.click(slot.getByRole("button", { name: "Лимит циклов" }));
      fireEvent.change(slot.getByLabelText("Задача для лимита циклов"), { target: { value: "DEM-1" } });
      fireEvent.change(slot.getByLabelText("Максимум циклов задачи"), { target: { value: "3" } });
      fireEvent.click(slot.getByRole("button", { name: "Сохранить лимит" }));
      await vi.waitFor(() => expect(planningAction).toHaveBeenCalledWith({
        projectId: "proj_demo", action: "cycle_budget_set", input: { taskId: "DEM-1", maxCycles: 3 },
      }));
      await vi.waitFor(() => expect(slot.queryByLabelText("Задача для лимита циклов")).toBeNull());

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

  it("saves model defaults for a project scope and resets them to inherited", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const getScope = vi.fn(async () => ({
      overrides: {},
      defaults: { orchestrator: { providerId: "codex", model: "fixture-global" } },
    }));
    const save = vi.fn(async (input: { defaults: Record<string, unknown> }) => ({
      ok: true, defaults: input.defaults,
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=modes" }, {
      rpc: { dashboard: () => base, aks_mode_defaults_project: getScope, aks_mode_defaults_update: save },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      const selector = await slot.findByRole("combobox", { name: "Область настроек моделей" });
      expect(slot.getByText("Модель по умолчанию")).toBeTruthy();
      expect(slot.container.querySelector('[data-aks-mode-default="worker"]')).toBeTruthy();
      fireEvent.change(selector, { target: { value: "proj_demo" } });
      await vi.waitFor(() => expect(getScope).toHaveBeenCalledWith({ projectId: "proj_demo" }));
      await slot.findAllByText(/Наследуется: fixture-global/);
      fireEvent.click(slot.getByText("Orchestrator"));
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
      fireEvent.click(slot.getByRole("button", { name: "Наследовать всё" }));
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith({ projectId: "proj_demo", defaults: {} }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders memory as a table with columns, filters, saved views and details", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = dashboard({
      memories: [
        { ...base.memories[0]!, id: 1, title: "Active fact", status: "active", type: "fact" },
        { ...base.memories[0]!, id: 2, title: "Proposed rule", status: "proposed", type: "rule" },
      ],
    });
    window.localStorage.clear();
    const promptSpy = vi.spyOn(window, "prompt").mockReturnValue("Мой вид");
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=memory" }, {
      rpc: { dashboard: () => data },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("m_1 · Active fact");
      expect(slot.getByRole("columnheader", { name: "Версия" })).toBeTruthy();
      fireEvent.change(slot.getByRole("combobox", { name: "Фильтр" }), { target: { value: "proposed" } });
      await vi.waitFor(() => expect(slot.queryByText("m_1 · Active fact")).toBeNull());
      expect(slot.getByText("m_2 · Proposed rule")).toBeTruthy();
      fireEvent.click(slot.getByText("Поля таблицы"));
      fireEvent.click(slot.getByRole("checkbox", { name: "Версия" }));
      expect(slot.queryByRole("columnheader", { name: "Версия" })).toBeNull();
      fireEvent.click(slot.getByRole("button", { name: "Сохранить вид" }));
      expect(promptSpy).toHaveBeenCalled();
      expect(window.localStorage.getItem("aks-memory-views-v1")).toContain("Мой вид");
      fireEvent.click(slot.getByText("m_2 · Proposed rule"));
      const dialog = await slot.findByRole("dialog", { name: "m_2" });
      expect(within(dialog).getByDisplayValue("Proposed rule")).toBeTruthy();
    } finally {
      promptSpy.mockRestore();
      slot.lifecycle.unmount();
    }
  });

  it("edits memory content from the details modal and saves a new revision", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const save = vi.fn(async () => ({
      ok: true,
      message: "Запись памяти сохранена",
      memory: {
        id: 2,
        title: "Updated rule.",
        body: "Updated rule. Full text",
        status: "active",
        revision: 2,
      },
    }));
    const data = dashboard({
      memories: [{
        ...base.memories[0]!,
        id: 2,
        title: "Proposed rule",
        body: "Proposed rule body",
        status: "proposed",
        type: "rule",
        revision: 1,
      }],
    });
    window.localStorage.clear();
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=memory" }, {
      rpc: { dashboard: () => data, memory_update: save },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("m_2 · Proposed rule");
      fireEvent.click(slot.getByText("m_2 · Proposed rule"));
      const dialog = await slot.findByRole("dialog", { name: "m_2" });
      expect(within(dialog).getByRole("button", { name: "Закрыть" }).textContent?.trim()).toBe("");
      const textarea = within(dialog).getByLabelText("Содержание записи");
      fireEvent.change(textarea, { target: { value: "Updated rule. Full text" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith({
        id: 2,
        text: "Updated rule. Full text",
        expectedRevision: 1,
        projectId: "proj_demo",
      }));
      await within(dialog).findByText("Запись памяти сохранена");
      expect(within(dialog).getByDisplayValue("Updated rule. Full text")).toBeTruthy();
      expect(within(dialog).getByText("v2")).toBeTruthy();
      expect(within(dialog).getByText("Активна")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("deletes memory from the details modal", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const remove = vi.fn(async () => ({ ok: true, message: "Запись памяти удалена" }));
    const data = dashboard({
      memories: [{
        ...base.memories[0]!,
        id: 2,
        title: "Proposed rule",
        body: "Proposed rule body",
        status: "proposed",
        type: "rule",
        revision: 1,
      }],
    });
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=memory" }, {
      rpc: { dashboard: () => data, memory_delete: remove },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("m_2 · Proposed rule");
      fireEvent.click(slot.getByText("m_2 · Proposed rule"));
      const dialog = await slot.findByRole("dialog", { name: "m_2" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));
      await vi.waitFor(() => expect(remove).toHaveBeenCalledWith({
        id: 2,
        expectedRevision: 1,
        projectId: "proj_demo",
      }));
      await vi.waitFor(() => expect(slot.queryByRole("dialog")).toBeNull());
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("opens a compose dialog with the memory tidy prompt without running it", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const data = dashboard();
    const overview = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=overview" }, {
      rpc: { dashboard: () => data },
      context: { projectId: "proj_demo", threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      fireEvent.click(await overview.findByRole("button", { name: /Навести порядок агентом/ }));
      expect(overview.navigateCalls).toContainEqual({
        method: "toCompose",
        options: expect.objectContaining({
          projectId: "proj_demo",
          initialPrompt: expect.stringContaining("ревизию памяти AKS"),
          experimental_replacePrompt: true,
          focusPrompt: true,
        }),
      });
    } finally {
      overview.lifecycle.unmount();
    }
    const memory = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=memory" }, {
      rpc: { dashboard: () => data },
      context: { projectId: "proj_demo", threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await memory.findByText("m_1 · Demo memory");
      fireEvent.click(memory.getByRole("button", { name: /Навести порядок агентом/ }));
      expect(memory.navigateCalls).toContainEqual({
        method: "toCompose",
        options: expect.objectContaining({
          projectId: "proj_demo",
          initialPrompt: expect.stringContaining("bb aks forget"),
          focusPrompt: true,
        }),
      });
    } finally {
      memory.lifecycle.unmount();
    }
  });

  it("manages skills router, project sync, publishing and editing", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 2, skillsActive: 1, skillsDraft: 1 },
      skills: [
        {
          name: "global-check", status: "active", scope: "global", origin: "agent",
          description: "Use when checking changes.", usageCount: 3, successCount: 1,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
        {
          name: "project-check", status: "draft", scope: "project", origin: "agent",
          description: "Use when checking a project skill.", usageCount: 0, successCount: 0,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
          projectId: "p_demo", projectName: "Demo", bbProjectId: "proj_demo",
        },
      ],
    };
    const transition = vi.fn(async () => ({ ok: true, message: "Проектный навык project-check активирован" }));
    const syncProject = vi.fn(async () => ({ ok: true, message: "Навыки проекта синхронизированы" }));
    const syncSkills = vi.fn(async () => ({ ok: true, message: "Синхронизация навыков: установлено 0" }));
    const routerUpdate = vi.fn(async () => ({ ok: true, enabled: true, message: "Роутер навыков включён" }));
    const getSkill = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when checking changes." },
      content: "---\nname: global-check\n---\n1. Run tests",
    }));
    const saveDraft = vi.fn(async () => ({ ok: true, message: "Черновик сохранён" }));
    const searchOnline = vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      message: "Найдено на skills.sh: 1",
      query,
      searchUrl: `https://skills.sh/?q=${encodeURIComponent(query)}`,
      items: [{
        package: "acme/skills@global-check",
        name: "global-check",
        repository: "acme/skills",
        installs: "1.2K",
        url: "https://skills.sh/acme/skills/global-check",
        installCommand: "npx skills add acme/skills@global-check",
      }],
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: {
        dashboard: () => data,
        skills_sync: syncSkills,
        skills_router_update: routerUpdate,
        project_skills_transition: transition,
        project_skills_sync: syncProject,
        skills_get: getSkill,
        skills_draft: saveDraft,
        skills_search_online: searchOnline,
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("global-check");
      expect(slot.getByText("project-check")).toBeTruthy();
      fireEvent.click(slot.getByText("Роутер и синхронизация"));
      await slot.findByText(/125 \(AKS: 46\)/);
      fireEvent.click(slot.getByRole("switch", { name: "Умный роутер навыков" }));
      await vi.waitFor(() => expect(routerUpdate).toHaveBeenCalledWith({ enabled: true }));
      const syncButton = slot.getByRole("button", { name: "Перечитать источники" }) as HTMLButtonElement;
      await vi.waitFor(() => expect(syncButton.disabled).toBe(false));
      fireEvent.click(syncButton);
      await vi.waitFor(() => expect(syncSkills).toHaveBeenCalledWith({}));
      fireEvent.change(slot.getByRole("combobox", { name: "Проект для синхронизации проектных навыков" }), {
        target: { value: "proj_demo" },
      });
      const applyButton = slot.getByRole("button", { name: "Применить к проекту" }) as HTMLButtonElement;
      await vi.waitFor(() => expect(applyButton.disabled).toBe(false));
      fireEvent.click(applyButton);
      await vi.waitFor(() => expect(syncProject).toHaveBeenCalledWith({ projectId: "proj_demo" }));
      const publishButton = slot.getAllByRole("button", { name: "Опубликовать" })[0] as HTMLButtonElement;
      await vi.waitFor(() => expect(publishButton.disabled).toBe(false));
      fireEvent.click(publishButton);
      await vi.waitFor(() => expect(transition).toHaveBeenCalledWith({
        projectId: "proj_demo", name: "project-check", action: "promote",
      }));
      await vi.waitFor(() => expect(slot.getAllByRole("button", { name: "Изменить" }).length).toBeGreaterThan(0));

      fireEvent.change(slot.getByRole("searchbox", { name: "Поиск" }), { target: { value: "global-check" } });
      fireEvent.click(slot.getByRole("button", { name: "Искать на skills.sh" }));
      await vi.waitFor(() => expect(searchOnline).toHaveBeenCalledWith({ query: "global-check" }));
      const searchDialog = await slot.findByRole("dialog", { name: "Поиск на skills.sh" });
      await within(searchDialog).findByText("acme/skills@global-check");
      expect(within(searchDialog).getByText("1.2K установок")).toBeTruthy();
      const siteLink = within(searchDialog).getByRole("link", { name: /Открыть на skills.sh/ });
      expect(siteLink.getAttribute("href")).toBe("https://skills.sh/?q=global-check");
      expect(siteLink.getAttribute("target")).toBe("_blank");
      expect(siteLink.getAttribute("rel")).toContain("noopener");
      fireEvent.click(within(searchDialog).getByRole("button", { name: "Закрыть" }));
      await vi.waitFor(() => expect(slot.queryByRole("dialog", { name: "Поиск на skills.sh" })).toBeNull());
      const editButton = slot.getAllByRole("button", { name: "Изменить" })[0] as HTMLButtonElement;
      await vi.waitFor(() => expect(editButton.disabled).toBe(false));
      fireEvent.click(editButton);
      await vi.waitFor(() => expect(getSkill).toHaveBeenCalledWith({ name: "global-check", includeDraft: true }));
      const dialog = await slot.findByRole("dialog", { name: /Редактор Skills/ });
      const body = within(dialog).getByLabelText("Процедура навыка");
      fireEvent.change(body, { target: { value: "1. Run tests\n2. Ship the release after the full test suite passes." } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
      await vi.waitFor(() => expect(saveDraft).toHaveBeenCalledWith({
        name: "global-check",
        description: "Use when checking changes.",
        body: "1. Run tests\n2. Ship the release after the full test suite passes.",
      }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders the edit button only for agent/user skills, not for system/external origins", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 3, skillsActive: 3, skillsDraft: 0 },
      skills: [
        {
          name: "agent-skill", status: "active", scope: "global", origin: "agent",
          description: "Use when checking agent skills.", usageCount: 1, successCount: 1,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
        {
          name: "system-skill", status: "active", scope: "global", origin: "system",
          description: "Use when checking system skills.", usageCount: 0, successCount: 0,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
        {
          name: "external-skill", status: "active", scope: "global", origin: "external",
          description: "Use when checking external skills.", usageCount: 0, successCount: 0,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
      ],
    };
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => data },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("system-skill");
      expect(slot.getByText("external-skill")).toBeTruthy();
      const editButtons = slot.getAllByRole("button", { name: "Изменить" });
      expect(editButtons.length).toBe(1);
      expect(slot.queryByRole("button", { name: "Изменить", description: /Управляется источником/ })).toBeNull();
      expect(slot.getAllByText("Управляется источником", { selector: "small" }).length).toBe(2);
      const statusTags = slot.getAllByText("Активен", { selector: "span" }).map((node) => node.className);
      expect(statusTags.length).toBeGreaterThanOrEqual(3);
      for (const className of statusTags) {
        expect(className).toContain("emerald");
      }
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("color-codes skill status tags: active emerald, draft amber", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      counts: { ...base.counts, skills: 2, skillsActive: 1, skillsDraft: 1 },
      skills: [
        {
          name: "agent-skill", status: "active", scope: "global", origin: "agent",
          description: "Use when checking agent skills.", usageCount: 1, successCount: 1,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
        {
          name: "agent-draft", status: "draft", scope: "global", origin: "agent",
          description: "Use when checking drafts.", usageCount: 0, successCount: 0,
          failureCount: 0, lastUsedAt: null, updatedAt: 2000,
        },
      ],
    };
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => data },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("agent-skill");
      const activeTag = slot.getByText("Активен", { selector: "span" }).className;
      const draftTag = slot.getByText("Черновик", { selector: "span" }).className;
      expect(activeTag).toContain("emerald");
      expect(draftTag).toContain("amber");
      expect(activeTag).not.toBe(draftTag);
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("opens a redesigned skill editor with templates, preview, scope and keyboard save", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const saveProject = vi.fn(async (input: { name: string }) => ({
      ok: true,
      message: `Проектный навык ${input.name} сохранён`,
    }));
    const saveGlobal = vi.fn(async () => ({ ok: true, message: "Глобальный навык сохранён" }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: {
        dashboard: () => base,
        project_skills_draft: saveProject,
        skills_draft: saveGlobal,
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      fireEvent.click(await slot.findByRole("button", { name: "+ Новый Skill" }));
      const dialog = await slot.findByRole("dialog", { name: "Новый Skill" });
      expect(within(dialog).getByRole("combobox", { name: "Область навыка" })).toBeTruthy();
      expect(within(dialog).getByRole("button", { name: "Предпросмотр" })).toBeTruthy();
      expect(within(dialog).getByText(/строк · \d+ \/ \d+ символов/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Развернуть редактор" }));
      expect(within(dialog).getByRole("button", { name: "Свернуть редактор" })).toBeTruthy();

      fireEvent.change(within(dialog).getByRole("combobox", { name: "Область навыка" }), {
        target: { value: "proj_demo" },
      });
      expect((within(dialog).getByLabelText("Когда использовать") as HTMLInputElement).maxLength).toBe(180);
      expect(within(dialog).getByText("0 / 180")).toBeTruthy();
      fireEvent.change(within(dialog).getByLabelText("Имя навыка"), {
        target: { value: "release-check" },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: /Код-ревью/ }));
      const description = within(dialog).getByLabelText("Когда использовать") as HTMLInputElement;
      const body = within(dialog).getByLabelText("Процедура навыка") as HTMLTextAreaElement;
      expect(description.value).toContain("Use when reviewing code changes");
      expect(body.value).toContain("## Порядок действий");
      expect(within(dialog).getByText("Есть несохранённые изменения")).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("button", { name: "Предпросмотр" }));
      expect(within(dialog).getByRole("heading", { name: "Порядок действий" })).toBeTruthy();
      expect(within(dialog).getByText("release-check")).toBeTruthy();

      fireEvent.keyDown(dialog, { key: "s", ctrlKey: true });
      await vi.waitFor(() => expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "proj_demo",
        name: "release-check",
        description: expect.stringContaining("Use when reviewing code changes"),
        body: expect.stringContaining("## Порядок действий"),
      })));
      expect(saveGlobal).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(slot.queryByRole("dialog")).toBeNull());
      expect(slot.getByText("Проектный навык release-check сохранён")).toBeTruthy();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("guards unsaved skill edits and shows save errors inside the editor", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const data = {
      ...base,
      skills: [{
        name: "global-check",
        status: "active",
        scope: "global",
        origin: "agent",
        description: "Use when checking changes.",
        usageCount: 7,
        successCount: 2,
        failureCount: 1,
        lastUsedAt: 2000,
        updatedAt: 2000,
      }],
    };
    const getSkill = vi.fn(async () => ({
      ok: true,
      skill: { description: "Use when checking changes." },
      content: "---\nname: global-check\n---\n1. Run tests\n2. Check the release checklist and report the result.",
    }));
    const saveDraft = vi.fn(async () => ({ ok: false, message: "Сервер отклонил сохранение" }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => data, skills_get: getSkill, skills_draft: saveDraft },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("global-check");
      fireEvent.click(slot.getByRole("button", { name: "Изменить" }));
      const dialog = await slot.findByRole("dialog", { name: /Редактор Skills/ });
      const save = within(dialog).getByRole("button", { name: "Сохранить" }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      expect(within(dialog).getByText("7 использований за 30 дней")).toBeTruthy();

      fireEvent.change(within(dialog).getByLabelText("Когда использовать"), {
        target: { value: "Use when checking urgent changes." },
      });
      expect(save.disabled).toBe(false);
      expect(within(dialog).getByText("Есть несохранённые изменения")).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("button", { name: "Добавить заголовок" }));
      const body = within(dialog).getByLabelText("Процедура навыка") as HTMLTextAreaElement;
      expect(body.value).toContain("## ");

      fireEvent.click(save);
      await vi.waitFor(() => expect(saveDraft).toHaveBeenCalledWith(expect.objectContaining({
        name: "global-check",
        description: "Use when checking urgent changes.",
      })));
      expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "Сервер отклонил сохранение");

      fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
      expect(within(dialog).getByText("Закрыть без сохранения?")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Остаться" }));
      expect(slot.queryByRole("dialog")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть без сохранения" }));
      await vi.waitFor(() => expect(slot.queryByRole("dialog")).toBeNull());
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("searches skills.sh with validation, error recovery, results and command copy", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    let resolveSearch: ((value: unknown) => void) | null = null;
    const searchOnline = vi.fn(() => new Promise<unknown>((resolve) => {
      resolveSearch = resolve;
    }));
    const writeText = vi.fn(async () => {});
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => base, skills_search_online: searchOnline },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      fireEvent.click(await slot.findByRole("button", { name: "Искать на skills.sh" }));
      const dialog = await slot.findByRole("dialog", { name: "Поиск на skills.sh" });
      const input = within(dialog).getByLabelText("Запрос для поиска на skills.sh") as HTMLInputElement;
      expect(searchOnline).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Найти" }));
      expect(within(dialog).getByRole("alert").textContent).toContain("Введите запрос");
      expect(document.activeElement).toBe(input);

      fireEvent.change(input, { target: { value: "react" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Найти" }));
      await vi.waitFor(() => expect(searchOnline).toHaveBeenCalledWith({ query: "react" }));
      expect(within(dialog).getByText("Ищу на skills.sh…")).toBeTruthy();
      resolveSearch?.({ ok: false, message: "Сеть недоступна" });
      expect((await within(dialog).findByRole("alert")).textContent).toContain("Сеть недоступна");

      fireEvent.click(within(dialog).getByRole("button", { name: "Повторить" }));
      await vi.waitFor(() => expect(searchOnline).toHaveBeenCalledTimes(2));
      resolveSearch?.({
        ok: true,
        message: "Найдено на skills.sh: 1",
        searchUrl: "https://skills.sh/?q=react",
        items: [{
          package: "acme/react@hooks",
          name: "hooks",
          repository: "acme/react",
          installs: "2.4K",
          url: "https://skills.sh/acme/react/hooks",
          installCommand: "npx skills add acme/react@hooks",
        }],
      });
      const itemLink = await within(dialog).findByRole("link", { name: "acme/react@hooks" });
      expect(itemLink.getAttribute("href")).toBe("https://skills.sh/acme/react/hooks");
      expect(itemLink.getAttribute("target")).toBe("_blank");
      expect(itemLink.getAttribute("rel")).toContain("noopener");
      expect(within(dialog).getByText("2.4K установок")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Копировать команду установки acme/react@hooks" }));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("npx skills add acme/react@hooks"));
      expect(await within(dialog).findByText("Скопировано")).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      await vi.waitFor(() => expect(slot.queryByRole("dialog", { name: "Поиск на skills.sh" })).toBeNull());
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
      slot.lifecycle.unmount();
    }
  });

  it("validates skill name, description trigger, 180-char description and body limits before saving", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const saveGlobal = vi.fn(async () => ({ ok: true, message: "Черновик сохранён" }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => base, skills_draft: saveGlobal },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      fireEvent.click(await slot.findByRole("button", { name: "+ Новый Skill" }));
      const dialog = await slot.findByRole("dialog", { name: "Новый Skill" });
      const name = within(dialog).getByLabelText("Имя навыка") as HTMLInputElement;
      const description = within(dialog).getByLabelText("Когда использовать") as HTMLInputElement;
      const body = within(dialog).getByLabelText("Процедура навыка") as HTMLTextAreaElement;
      const save = within(dialog).getByRole("button", { name: "Сохранить" }) as HTMLButtonElement;
      expect(name.maxLength).toBe(60);
      expect(description.maxLength).toBe(180);
      expect(body.maxLength).toBe(8000);
      expect(save.disabled).toBe(true);

      fireEvent.change(name, { target: { value: "Bad Name" } });
      fireEvent.change(description, { target: { value: "Описание без триггера" } });
      fireEvent.change(body, { target: { value: "Слишком коротко" } });
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
      expect(saveGlobal).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(name);
      expect(within(dialog).getByText(/Имя: 2–60 символов/)).toBeTruthy();
      expect(within(dialog).getByText(/Начните описание с триггера/)).toBeTruthy();
      expect(within(dialog).getByText(/не короче 40 символов/)).toBeTruthy();

      fireEvent.change(name, { target: { value: "release-check" } });
      fireEvent.change(description, { target: { value: "a".repeat(181) } });
      fireEvent.click(save);
      expect(saveGlobal).not.toHaveBeenCalled();
      expect(within(dialog).getByText("Описание не должно быть длиннее 180 символов.")).toBeTruthy();

      fireEvent.change(description, { target: { value: "Use when preparing a release." } });
      fireEvent.change(body, { target: { value: "a".repeat(7990) } });
      fireEvent.click(save);
      expect(saveGlobal).not.toHaveBeenCalled();
      expect(within(dialog).getByText("Описание и процедура вместе не должны превышать 8000 символов.")).toBeTruthy();

      fireEvent.change(body, { target: { value: "1. Run tests.\n2. Check the changelog.\n3. Tag the release." } });
      fireEvent.click(save);
      await vi.waitFor(() => expect(saveGlobal).toHaveBeenCalledWith({
        name: "release-check",
        description: "Use when preparing a release.",
        body: "1. Run tests.\n2. Check the changelog.\n3. Tag the release.",
      }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("updates skill parts with the AI agent without autosave and rolls back body content", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const originalDescription = "Use when checking changes.";
    const originalBody = "## Старая процедура\n1. Проверьте сборку.\n2. Запустите тесты и запишите результат.";
    const data = {
      ...base,
      skills: [{
        name: "global-check",
        status: "active",
        scope: "global",
        origin: "agent",
        description: originalDescription,
        usageCount: 2,
        successCount: 1,
        failureCount: 0,
        lastUsedAt: 2000,
        updatedAt: 2000,
      }],
    };
    const getSkill = vi.fn(async () => ({
      ok: true,
      skill: { description: originalDescription },
      content: `---\nname: global-check\n---\n${originalBody}`,
    }));
    const saveDraft = vi.fn(async () => ({ ok: true, message: "Черновик сохранён" }));
    const aiUpdate = vi.fn(async ({ target }: { target: "skill" | "description" | "body" }) => {
      if (target === "body") {
        return {
          ok: true,
          target: "body",
          message: "Содержимое обновлено агентом",
          body: "## Новая процедура\n1. Сделайте новое.\n2. Проверьте результат.",
          providerId: "claude",
          model: "sonnet-ai",
        };
      }
      if (target === "description") {
        return {
          ok: true,
          target: "description",
          message: "Описание обновлено агентом",
          description: "Use when updating a skill with an agent.",
          providerId: "claude",
          model: "sonnet-ai",
        };
      }
      return {
        ok: true,
        target: "skill",
        message: "Навык обновлён агентом",
        description: "Use when updating the whole skill with an agent.",
        body: "## Обновлённый навык\n1. Проверьте все шаги.\n2. Зафиксируйте результат.",
        providerId: "claude",
        model: "sonnet-ai",
      };
    });
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: {
        dashboard: () => data,
        skills_get: getSkill,
        skills_draft: saveDraft,
        skills_ai_update: aiUpdate,
      },
      context: { projectId: "proj_demo", threadId: "thr_ui" },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("global-check");
      fireEvent.click(slot.getByRole("button", { name: "Изменить" }));
      const dialog = await slot.findByRole("dialog", { name: /Редактор Skills/ });
      const body = within(dialog).getByLabelText("Процедура навыка") as HTMLTextAreaElement;
      const description = within(dialog).getByLabelText("Когда использовать") as HTMLInputElement;

      fireEvent.click(within(dialog).getByRole("button", { name: "Улучшить содержимое с агентом" }));
      await vi.waitFor(() => expect(aiUpdate).toHaveBeenCalledWith(expect.objectContaining({
        target: "body",
        name: "global-check",
        body: originalBody,
        projectId: "proj_demo",
        threadId: "thr_ui",
      })));
      await vi.waitFor(() => expect(body.value).toContain("## Новая процедура"));
      expect(saveDraft).not.toHaveBeenCalled();
      expect(within(dialog).getByRole("status").textContent).toContain("Содержимое обновлено агентом");

      fireEvent.click(within(dialog).getByRole("button", { name: "Откатить содержимое к версии до ИИ" }));
      expect(body.value).toBe(originalBody);
      expect(saveDraft).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Улучшить описание с агентом" }));
      await vi.waitFor(() => expect(description.value).toBe("Use when updating a skill with an agent."));
      expect(saveDraft).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Улучшить весь навык с агентом" }));
      await vi.waitFor(() => expect(body.value).toContain("## Обновлённый навык"));
      expect(description.value).toBe("Use when updating the whole skill with an agent.");
      expect(saveDraft).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
      await vi.waitFor(() => expect(saveDraft).toHaveBeenCalledWith({
        name: "global-check",
        description: "Use when updating the whole skill with an agent.",
        body: "## Обновлённый навык\n1. Проверьте все шаги.\n2. Зафиксируйте результат.",
      }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("renders the simplified graph canvas with project filtering", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const graph = {
      nodes: [
        { id: "project:p_demo", kind: "project", label: "Demo", project_id: "p_demo" },
        { id: "m_1", kind: "memory", label: "Demo memory", project_id: "p_demo" },
        { id: "task:DEM-1", kind: "task", label: "DEM-1 Task", project_id: "p_demo" },
      ],
      edges: [
        { id: "e1", source: "project:p_demo", target: "m_1", relation: "contains" },
        { id: "e2", source: "project:p_demo", target: "task:DEM-1", relation: "contains" },
      ],
      stats: {},
      meta: {},
    };
    const graphCall = vi.fn(async () => graph);
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=cloud" }, {
      rpc: { dashboard: () => base, graph: graphCall },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByLabelText("Граф связей");
      expect(graphCall).toHaveBeenCalledWith({ limit: 600, statuses: "active" });
      expect(slot.getAllByText(/Проекты/).length).toBeGreaterThan(0);
      fireEvent.change(slot.getByRole("combobox", { name: "Проект" }), { target: { value: "p_demo" } });
      await vi.waitFor(() => expect(graphCall).toHaveBeenCalledWith({
        limit: 600, statuses: "active", projectIds: ["p_demo"],
      }));
      expect(slot.getByText(/Выберите узел/)).toBeTruthy();
      fireEvent.change(slot.getByRole("slider", { name: "Масштаб" }), { target: { value: "1.5" } });
    } finally {
      getContext.mockRestore();
      slot.lifecycle.unmount();
    }
  });

  it("groups prompts and copies the original prompt", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=prompts" }, {
      rpc: { dashboard: () => base },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("Fix the build");
      expect(slot.getByText(/2 повторов · 13 символов/)).toBeTruthy();
      fireEvent.click(slot.getByRole("button", { name: "По длине" }));
      fireEvent.click(slot.getByRole("button", { name: "Копировать" }));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("Fix the build"));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("shows context estimate and provider absence", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const threadContext = vi.fn(async () => ({
      available: true,
      systemInstructionsTokens: 5527,
      threadId: "thr_demo",
    }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=context" }, {
      rpc: { dashboard: () => base, thread_system_context: threadContext },
      context: { projectId: "proj_demo", threadId: "thr_demo" },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("Состав контекста · оценка на один запрос");
      await vi.waitFor(() => expect(threadContext).toHaveBeenCalledWith({
        threadId: "thr_demo",
        projectId: "proj_demo",
      }));
      await slot.findByText(/5\s*527 токенов/);
      expect(slot.getByText(/BB добавляет в начале диалога/)).toBeTruthy();
      expect(slot.getByText("AKS добавляет в контекст BB")).toBeTruthy();
      expect(slot.getByText(/730 токенов/)).toBeTruthy();
      expect(slot.getByText("Инструкции инструментов")).toBeTruthy();
      expect(slot.getByText("Память (лимит выдачи)")).toBeTruthy();
      expect(slot.queryByText("Фактические данные провайдера")).toBeNull();
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("saves integrations and tests an existing connection", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const trackerStatus = vi.fn(async () => ({
      scope: "all",
      accounts: [{
        id: "jira-demo", provider: "jira", name: "Demo Jira", base_url: "https://team.atlassian.net",
        auth_kind: "pat", secret_ref: "jira_secret", email: "dev@example.com", status: "active",
      }],
      bindings: [{
        id: 1, tracker_id: "jira-demo", provider: "jira", external_project_id: "100",
        external_project_key: "DEM", project_id: "p_demo", project: "DEM", aks_code: "DEM",
        direction: "push", import: "off", counts: { pending: 0, running: 0, done: 0, failed: 0, dead: 0, conflicts: 0, links: 0 },
      }],
      counts: { links: 0, outbox: { pending: 0, running: 0, done: 0, failed: 0, dead: 0 } },
      links: [],
    }));
    const trackerTest = vi.fn(async () => ({ ok: true, message: "Соединение установлено: Dev" }));
    const accountAdd = vi.fn(async () => ({ ok: true, message: "Аккаунт jira-demo добавлен" }));
    const bind = vi.fn(async () => ({ ok: true, message: "Проект DEM привязан к DEM" }));
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=integrations" }, {
      rpc: {
        dashboard: () => base,
        tracker_status: trackerStatus,
        tracker_test: trackerTest,
        tracker_account_add: accountAdd,
        tracker_bind: bind,
      },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText(/подключение active/);
      fireEvent.click(slot.getByRole("button", { name: "Проверить соединение" }));
      await vi.waitFor(() => expect(trackerTest).toHaveBeenCalledWith({ accountId: "jira-demo" }));
      await slot.findByText("Соединение установлено: Dev");
      fireEvent.change(slot.getByPlaceholderText("https://team.atlassian.net"), {
        target: { value: "https://team.atlassian.net" },
      });
      const passwordInput = slot.container.querySelector('input[type="password"]') as HTMLInputElement;
      fireEvent.change(passwordInput, { target: { value: "test-token" } });
      fireEvent.click(slot.getByRole("button", { name: "Сохранить" }));
      await vi.waitFor(() => expect(accountAdd).toHaveBeenCalledWith(expect.objectContaining({
        id: "jira-demo", provider: "jira", baseUrl: "https://team.atlassian.net", token: "test-token", confirm: true,
      })));
      await vi.waitFor(() => expect(bind).toHaveBeenCalledWith({
        trackerId: "jira-demo", project: "DEM", externalProjectKey: "DEM",
        direction: "push", importPolicy: "off", confirm: true,
      }));
      fireEvent.click(slot.getByRole("button", { name: "Confluence" }));
      await vi.waitFor(() => expect(trackerStatus).toHaveBeenCalledTimes(2));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("toggles modules for the selected scope and resets overrides", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const status = {
      profile: "Legacy",
      tools: ["aks_recall"],
      modules: {
        memory: { name: "Память", description: "", dependencies: [], active: true, enabled: true, source: "global", blockedBy: [] },
        contexts: { name: "Лишний", description: "", dependencies: [], active: false, enabled: false, source: "legacy", blockedBy: [] },
        skills: {
          name: "Skills", description: "", dependencies: ["memory"], active: true, enabled: true,
          source: "global", blockedBy: [],
        },
      },
    };
    const modulesCall = vi.fn(async (input: { args: string[] }) => {
      if (input.args[0] === "disable") return status;
      if (input.args[0] === "reset") return status;
      return status;
    });
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=modules" }, {
      rpc: { dashboard: () => base, modules: modulesCall },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByRole("switch", { name: "Память" });
      expect(slot.getByRole("switch", { name: "Лишний" })).toBeTruthy();
      const scope = slot.getByRole("combobox", { name: "Область настроек" });
      fireEvent.change(scope, { target: { value: "p_demo" } });
      await vi.waitFor(() => expect(modulesCall).toHaveBeenCalledWith({
        project: "p_demo", args: [], preview: false,
      }));
      await vi.waitFor(() => expect(
        (slot.getByRole("switch", { name: "Память" }) as HTMLButtonElement).disabled,
      ).toBe(false));
      fireEvent.click(slot.getByRole("switch", { name: "Память" }));
      await vi.waitFor(() => expect(modulesCall).toHaveBeenCalledWith({
        project: "p_demo", args: ["disable", "memory"], preview: false,
      }));
      const resetButton = slot.getAllByRole("button", { name: "Сбросить настройку" })[0] as HTMLButtonElement;
      await vi.waitFor(() => expect(resetButton.disabled).toBe(false));
      fireEvent.click(resetButton);
      await vi.waitFor(() => expect(modulesCall).toHaveBeenCalledWith({
        project: "p_demo", args: ["reset", "memory"], preview: false,
      }));
    } finally {
      slot.lifecycle.unmount();
    }
  });

  it("hides tabs of disabled modules and returns to overview", async () => {
    const loaded = await loadPluginApp(() => import("../app"));
    const base = dashboard();
    const status = {
      profile: "Legacy",
      tools: [],
      modules: {
        skills: { name: "Skills", description: "", dependencies: [], active: false, enabled: false, source: "legacy", blockedBy: [] },
      },
    };
    const slot = renderSlot(loaded.navPanels[0]!, { subPath: "", experimental_search: "?tab=skills" }, {
      rpc: { dashboard: () => base, modules: () => status },
      context: { projectId: null, threadId: null },
      realtimeConnectionState: "connected",
    });
    try {
      await slot.findByText("AKS Memory");
      await vi.waitFor(() => expect(slot.queryByRole("tab", { name: /Skills/ })).toBeNull());
      expect(slot.getByRole("tab", { name: /Обзор/ }).getAttribute("aria-selected")).toBe("true");
    } finally {
      slot.lifecycle.unmount();
    }
  });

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
    expect(view.getByText("AKS adopted")).toBeTruthy();
    expect(view.getByText("quality.yml")).toBeTruthy();
    expect(view.getByText(/Check quality.yml gates/)).toBeTruthy();
    const projectLink = view.getByRole("link", { name: "Open project settings" });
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
