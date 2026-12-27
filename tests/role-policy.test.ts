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
  parseThreadMetadata,
  policyForState,
  toolsForState,
} from "../lib/role-policy";

describe("role-policy separation from prompts", () => {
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

    const planner = policyForState(parseThreadMetadata({ aksMode: "worker", aksRole: "planner" }));
    expect(planner.readOnlyCode).toBe(true);
    expect(planner.readOnlyMemory).toBe(false);
    expect(planner.tools).not.toContain("aks_spawn_worker");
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
      expect(block.id).toBe(`mode:worker:${role}:v1`);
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
