// Baseline snapshots of every system prompt. These snapshots are captured
// before prompts move into Markdown templates and must stay byte-identical
// after the refactor: a changed snapshot means changed model instructions.
import { describe, expect, it } from "vitest";
import { coreInstructionBlock, instructionsForState, modeInstructionBlock } from "../lib/thread-context";
import { WORKER_ROLES, type ThreadModeState } from "../lib/role-policy";

function state(mode: ThreadModeState["mode"], role: string | null = null, taskId: string | null = null): ThreadModeState {
  return { mode, role, taskId, meta: {} };
}

describe("system prompt snapshots (before refactor)", () => {
  it("keeps the core instruction block byte-identical", () => {
    expect(coreInstructionBlock()).toMatchSnapshot("core:v1");
  });

  it("keeps the off mode instructions byte-identical", () => {
    expect(instructionsForState(state("off"))).toMatchSnapshot("mode:off");
  });

  it("keeps the strategist mode instructions byte-identical", () => {
    expect(instructionsForState(state("strategist"))).toMatchSnapshot("mode:strategist");
  });

  it("keeps the orchestrator mode instructions byte-identical", () => {
    expect(instructionsForState(state("orchestrator"))).toMatchSnapshot("mode:orchestrator");
  });

  it("keeps every worker role's instructions byte-identical", () => {
    for (const role of WORKER_ROLES) {
      expect(instructionsForState(state("worker", role))).toMatchSnapshot(`mode:worker:${role}`);
      expect(instructionsForState(state("worker", role, "T-1"))).toMatchSnapshot(`mode:worker:${role}:task`);
    }
  });

  it("keeps instruction block ids stable for every state", () => {
    const ids = [
      modeInstructionBlock(state("off")).id,
      modeInstructionBlock(state("strategist")).id,
      modeInstructionBlock(state("orchestrator")).id,
      ...WORKER_ROLES.map((role) => modeInstructionBlock(state("worker", role)).id),
    ];
    expect(ids).toMatchSnapshot("block-ids");
  });
});
