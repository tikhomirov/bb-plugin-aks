import { createHash } from "node:crypto";

/**
 * Explicit, provider-neutral handoff for the strategist role.
 *
 * In a read-only Plan session the model must not write files through tools.
 * It returns the full STRATEGY.md content in one versioned block; the trusted
 * AKS runtime validates the thread role/project and performs the narrow root
 * STRATEGY.md write. The block is plain content, so Markdown code fences and
 * quotes inside the strategy need no JSON escaping.
 */
export const STRATEGY_PROPOSAL_SCHEMA = "aks.strategy-proposal.v1";
export const STRATEGY_PROPOSAL_START = "<!-- aks:strategy-proposal:v1:start -->";
export const STRATEGY_PROPOSAL_END = "<!-- aks:strategy-proposal:v1:end -->";
export const STRATEGY_PROPOSAL_MAX_CHARS = 200_000;

const START_PATTERN = /<!--\s*aks:strategy-proposal:v1:start\s*-->/gi;
const END_PATTERN = /<!--\s*aks:strategy-proposal:v1:end\s*-->/gi;

export type StrategyProposalParse =
  | { kind: "none" }
  | { kind: "invalid"; reason: string }
  | { kind: "valid"; content: string; digest: string };

export function parseStrategyProposal(text: string | null | undefined): StrategyProposalParse {
  if (typeof text !== "string" || text.trim() === "") return { kind: "none" };
  const starts = [...text.matchAll(START_PATTERN)];
  const ends = [...text.matchAll(END_PATTERN)];
  if (starts.length === 0 && ends.length === 0) return { kind: "none" };
  if (starts.length !== 1 || ends.length !== 1) {
    return { kind: "invalid", reason: "Expected exactly one aks:strategy-proposal:v1 block" };
  }
  const start = starts[0]!;
  const end = ends[0]!;
  if (start.index === undefined || end.index === undefined || start.index >= end.index) {
    return { kind: "invalid", reason: "Invalid aks:strategy-proposal:v1 marker order" };
  }
  let content = text.slice(start.index + start[0].length, end.index);
  // Markers live on their own lines. Strip the single line break after the
  // start marker and before the end marker, leaving the document itself exact.
  content = content.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  if (content.trim() === "") return { kind: "invalid", reason: "Empty strategy proposal" };
  if (content.length > STRATEGY_PROPOSAL_MAX_CHARS) {
    return { kind: "invalid", reason: `Strategy proposal exceeds ${STRATEGY_PROPOSAL_MAX_CHARS} characters` };
  }
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  return { kind: "valid", content, digest };
}
