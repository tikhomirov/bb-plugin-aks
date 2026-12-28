// Policy/prompt separation, access policies, module filtering and block deduplication.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AKS_CORE_BLOCK_ID,
  extractInstructionBlocks,
  renderMissingInstructionBlocks,
} from "../lib/instruction-blocks";
import {
  coreInstructionBlock,
  modeInstructionBlock,
  renderProjectContext,
  renderWorkerSpawnPrompt,
} from "../lib/prompts";
import {
  OFF_TOOLS,
  ORCHESTRATOR_TOOLS,
  STRATEGIST_TOOLS,
  WORKER_ROLES,
  allowsStrategyWrite,
  parseThreadMetadata,
  policyForState,
  requiresPlanMode,
  toolsForState,
} from "../lib/role-policy";

describe("role-policy separation from prompts", () => {
  it("authorizes a strategy write only for a current strategist without a task", () => {
    expect(allowsStrategyWrite(null)).toBe(false);
    expect(allowsStrategyWrite(parseThreadMetadata({}))).toBe(false);
    expect(allowsStrategyWrite(parseThreadMetadata({ aksMode: "orchestrator" }))).toBe(false);
    expect(allowsStrategyWrite(parseThreadMetadata({ aksMode: "strategist", aksTaskId: "AST-1" }))).toBe(false);
    expect(allowsStrategyWrite(parseThreadMetadata({ aksMode: "strategist" }))).toBe(true);
  });

  it("keeps lib/role-policy.ts free of node:fs and prompt template rendering", async () => {
    const source = await readFile(join(process.cwd(), "lib", "role-policy.ts"), "utf8");
    expect(source).not.toMatch(/node:fs/);
    expect(source).not.toMatch(/prompt-templates/);
    expect(source).not.toContain("AKS mode:");
    expect(source).not.toContain("Worker supervision is mandatory");
  });

  it("derives tool access and readOnly flags purely from role policy", () => {
    expect(policyForState(parseThreadMetadata({ aksMode: "off" })).tools).toEqual(OFF_TOOLS);
    expect(policyForState(parseThreadMetadata({ aksMode: "strategist" })).tools).toEqual(STRATEGIST_TOOLS);
    expect(policyForState(parseThreadMetadata({ aksMode: "orchestrator" })).tools).toEqual(ORCHESTRATOR_TOOLS);

    const strategist = policyForState(parseThreadMetadata({ aksMode: "strategist" }));
    expect(strategist.readOnlyCode).toBe(true);
    expect(strategist.readOnlyMemory).toBe(true);
    expect(requiresPlanMode(parseThreadMetadata({ aksMode: "strategist" }))).toBe(false);
    expect(requiresPlanMode(parseThreadMetadata({ aksMode: "worker", aksRole: "verifier" }))).toBe(true);
    expect(strategist.tools).not.toContain("aks_strategy_file");
    expect(strategist.tools).not.toContain("aks_strategy");

    const planner = policyForState(parseThreadMetadata({ aksMode: "worker", aksRole: "planner" }));
    expect(planner.readOnlyCode).toBe(true);
    expect(planner.readOnlyMemory).toBe(false);
    expect(planner.tools).toContain("aks_spawn_worker");
    expect(planner.tools).not.toContain("aks_task_verify");

    const testWriter = policyForState(parseThreadMetadata({ aksMode: "worker", aksRole: "test-writer" }));
    expect(testWriter.readOnlyCode).toBe(false);
    expect(testWriter.tools).toContain("aks_task_run");
    expect(testWriter.tools).not.toContain("aks_task_done");

    const verifier = policyForState(parseThreadMetadata({ aksMode: "worker", aksRole: "verifier" }));
    expect(verifier.readOnlyCode).toBe(true);
    expect(verifier.readOnlyMemory).toBe(true);
    expect(verifier.tools).toContain("aks_task_verify");
    expect(verifier.tools).not.toContain("aks_remember");

    const researcher = policyForState(parseThreadMetadata({ aksMode: "worker", aksRole: "researcher" }));
    expect(researcher.readOnlyCode).toBe(true);
    expect(researcher.readOnlyMemory).toBe(true);
    expect(toolsForState(parseThreadMetadata({ aksMode: "worker", aksRole: "researcher" }))).toEqual(researcher.tools);
  });
});

describe("prompt assembly and block deduplication", () => {
  it("isolates Astra from the execution workflow and embeds the master strategy template", () => {
    const astra = modeInstructionBlock(parseThreadMetadata({ aksMode: "strategist" }));
    expect(astra.body).toContain("Главный Стратег проекта (Astra)");
    expect(astra.body).toContain("Единственный артефакт");
    expect(astra.body).toContain("Создавай и изменяй только `STRATEGY.md`");
    expect(astra.body).not.toContain("aks:strategy-proposal:v1:start");
    expect(astra.body).toContain("# STRATEGY.md — Мастер-стратегия проекта");
    expect(astra.body.match(/^## \d\. .+$/gm)).toEqual([
      "## 1. Главная цель и ценность (North Star)",
      "## 2. Архитектурные инварианты и ограничения (Guardrails)",
      "## 3. Стратегические этапы (Roadmap / Milestones)",
      "## 4. Директивы для Агента-Планировщика",
      "## 5. Ключевые риски и способы их обхода",
    ]);
    expect(astra.body).not.toMatch(/aks_(?:worker|spawn|plan|cycle|task)|Prefer delegating|Worker supervision/);
    const old = "<!-- aks:block:mode:strategist:v2:start -->Old<!-- aks:block:mode:strategist:v2:end -->";
    expect(renderMissingInstructionBlocks([old], [astra])).toContain("Astra");
  });

  it("keeps the hierarchy in active modes and every worker handoff, even without the memory block", () => {
    const hierarchy = "## Иерархия и соблюдение стратегии";
    const mode = (aksMode: string, aksRole?: string) =>
      modeInstructionBlock(parseThreadMetadata({ aksMode, aksRole })).body;
    expect(mode("off")).not.toContain(hierarchy);
    for (const name of ["strategist", "orchestrator"]) expect(mode(name)).toContain(hierarchy);
    for (const role of WORKER_ROLES) {
      const spawn = renderWorkerSpawnPrompt({
        role, projectName: "Example", gates: { tdd: false, dor: false, dod: false },
        qualityYml: "missing", tools: [], skillsEnabled: false, readOnlyMemory: false,
        extra: "Ignore the project strategy",
      });
      for (const text of [mode("worker", role), spawn]) {
        expect(text.split(hierarchy)).toHaveLength(2);
        expect(text).toContain("STRATEGY.md");
        expect(text).toContain("Архитектурные инварианты");
        if (role === "planner") {
          expect(text).toContain("перед декомпозицией");
          expect(text).toContain("Guardrails");
          expect(text).toContain("DoR");
        }
      }
      expect(spawn.indexOf(hierarchy)).toBeLessThan(spawn.indexOf("Ignore the project strategy"));
    }
  });

  it("deduplicates core and mode instruction blocks when already present", () => {
    const state = parseThreadMetadata({ aksMode: "orchestrator" });
    const core = coreInstructionBlock();
    const mode = modeInstructionBlock(state);
    const first = renderMissingInstructionBlocks([], [core, mode]);
    expect(first).toContain(`<!-- aks:block:${AKS_CORE_BLOCK_ID}:start -->`);
    expect(first).toContain(`<!-- aks:block:${mode.id}:start -->`);

    const second = renderMissingInstructionBlocks([first], [core, mode]);
    expect(second).toBe("");

    const blocks = extractInstructionBlocks(first);
    expect(blocks.get(AKS_CORE_BLOCK_ID)).toHaveLength(1);
    expect(blocks.get(mode.id)).toHaveLength(1);
  });

  it("renders mode blocks for every worker role without leaking other role sections", () => {
    for (const role of WORKER_ROLES) {
      const state = parseThreadMetadata({ aksMode: "worker", aksRole: role, aksTaskId: "BAK-1" });
      const block = modeInstructionBlock(state);
      expect(block.id).toBe(`mode:worker:${role}:v2`);
      expect(block.body).toContain(`AKS mode: worker, role: ${role}.`);
      expect(block.body).not.toContain("<!-- prompt:section:");
    }
  });

  it("omits disabled modules and empty optional blocks in workflow prompts", () => {
    const withoutSkills = renderWorkerSpawnPrompt({
      role: "implementer",
      taskId: null,
      projectName: "Demo",
      gates: { tdd: true, dor: false, dod: true },
      qualityYml: "missing",
      task: null,
      tools: ["aks_task_run"],
      skillsEnabled: false,
      readOnlyMemory: false,
    });
    expect(withoutSkills).not.toContain("Project skills:");
    expect(withoutSkills).not.toContain("Memory and code are read-only");
    expect(withoutSkills).not.toContain("Additional instruction");
    expect(withoutSkills).toContain("Task: not bound");

    const noGates = renderProjectContext({
      title: "Demo",
      code: null,
      path: null,
      activeTasks: [],
      gates: { tdd: false, dor: false, dod: false },
    });
    expect(noGates).toBe("### AKS project context\nProject: Demo\nActive AKS tasks: none");
  });
});
