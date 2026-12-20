import { describe, expect, it } from "vitest";
import {
  AKS_CORE_BLOCK_ID,
  coreInstructionsPresent,
  extractInstructionBlocks,
  hasInstructionBlock,
  hasLegacyAksInstructions,
  renderMissingInstructionBlocks,
  stripInstructionBlock,
  wrapInstructionBlock,
} from "../lib/instruction-blocks";

const core = { id: AKS_CORE_BLOCK_ID, body: "Core AKS rules", legacyCore: true };
const mode = { id: "mode:orchestrator:v1", body: "Orchestrator rules" };

describe("AKS instruction blocks", () => {
  it("wraps blocks in stable markers and detects them", () => {
    const text = wrapInstructionBlock("mode:orchestrator:v1", "Orchestrator rules");
    expect(text).toContain("<!-- aks:block:mode:orchestrator:v1:start -->");
    expect(text).toContain("<!-- aks:block:mode:orchestrator:v1:end -->");
    expect(hasInstructionBlock(text, "mode:orchestrator:v1")).toBe(true);
    expect(hasInstructionBlock(text, "mode:worker:verifier:v1")).toBe(false);
  });

  it("recognizes the legacy AKS managed block as installed core instructions", () => {
    const legacy = "<!-- aks:managed:start -->\n# AKS: memory and work\n- rule\n<!-- aks:managed:end -->";
    expect(hasLegacyAksInstructions(legacy)).toBe(true);
    expect(hasLegacyAksInstructions("# AKS: memory and work\n- rule")).toBe(true);
    expect(hasLegacyAksInstructions("ordinary project instructions")).toBe(false);
  });

  it("adds core and mode blocks when no AKS instructions exist", () => {
    const rendered = renderMissingInstructionBlocks([], [core, mode]);
    expect(rendered).toContain("<!-- aks:block:core:v1:start -->");
    expect(rendered).toContain("<!-- aks:block:mode:orchestrator:v1:start -->");
    expect(rendered.match(/<!-- aks:block:core:v1:start -->/g)).toHaveLength(1);
    expect(rendered.match(/<!-- aks:block:mode:orchestrator:v1:start -->/g)).toHaveLength(1);
  });

  it("skips core when the agent already has legacy or marked AKS instructions", () => {
    const legacy = "<!-- aks:managed:start -->\n# AKS: memory and work\n<!-- aks:managed:end -->";
    const rendered = renderMissingInstructionBlocks([legacy], [core, mode]);
    expect(rendered).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(rendered).toContain("<!-- aks:block:mode:orchestrator:v1:start -->");

    const marked = wrapInstructionBlock(AKS_CORE_BLOCK_ID, "Core AKS rules");
    const fromMarker = renderMissingInstructionBlocks([marked], [core, mode]);
    expect(fromMarker).not.toContain("<!-- aks:block:core:v1:start -->");
    expect(fromMarker).toContain("<!-- aks:block:mode:orchestrator:v1:start -->");
  });

  it("does not duplicate a mode block already present and deduplicates desired blocks", () => {
    const existing = wrapInstructionBlock(mode.id, mode.body);
    expect(renderMissingInstructionBlocks([existing], [core, mode]))
      .not.toContain("<!-- aks:block:mode:orchestrator:v1:start -->");

    const rendered = renderMissingInstructionBlocks([], [mode, mode]);
    expect(rendered.match(/<!-- aks:block:mode:orchestrator:v1:start -->/g)).toHaveLength(1);
  });

  it("extracts, strips and checks blocks including empty and mixed input", () => {
    const first = wrapInstructionBlock("Core:V1", "Core body");
    const second = wrapInstructionBlock("mode:off:v1", "Off body");
    const text = `intro\n\n${first}\n\nmiddle\n\n${second}\n\noutro`;
    const extracted = extractInstructionBlocks(text);
    expect(extracted.get("core:v1")).toEqual(["Core body"]);
    expect(extracted.get("mode:off:v1")).toEqual(["Off body"]);
    expect(extracted.size).toBe(2);

    const stripped = stripInstructionBlock(text, "CORE:V1");
    expect(stripped).toContain("intro");
    expect(stripped).toContain("mode:off:v1");
    expect(stripped).not.toContain("Core body");
    expect(stripInstructionBlock("", "missing")).toBe("");
    expect(stripInstructionBlock("plain", "missing")).toBe("plain");

    expect(coreInstructionsPresent([first])).toBe(true);
    expect(coreInstructionsPresent(["<!-- aks:managed:start -->"])).toBe(true);
    expect(coreInstructionsPresent(["unrelated"])).toBe(false);
    expect(hasInstructionBlock("", "core:v1")).toBe(false);
    expect(hasLegacyAksInstructions("")).toBe(false);

    const ignored = renderMissingInstructionBlocks([null as unknown as string, "", "   "], [
      { id: "empty:v1", body: "   " },
      mode,
    ]);
    expect(ignored).toContain("mode:orchestrator:v1");
    expect(ignored).not.toContain("empty:v1");
    expect(renderMissingInstructionBlocks([], [])).toBe("");
  });
});
