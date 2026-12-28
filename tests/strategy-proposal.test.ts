import { describe, expect, it } from "vitest";
import {
  STRATEGY_PROPOSAL_SCHEMA,
  parseStrategyProposal,
} from "../lib/strategy-proposal";

const wrap = (content: string) => [
  "Стратегия готова.",
  "<!-- aks:strategy-proposal:v1:start -->",
  content,
  "<!-- aks:strategy-proposal:v1:end -->",
].join("\n");

describe("AKS strategist structured proposal", () => {
  it("extracts exactly one versioned block and hashes its content", () => {
    const content = "# STRATEGY.md — Мастер-стратегия проекта\n\n**Текущий этап — 7 (UNIQUE 9f3a).**\n";
    const parsed = parseStrategyProposal(wrap(content));
    expect(parsed).toMatchObject({ kind: "valid", content });
    expect(STRATEGY_PROPOSAL_SCHEMA).toBe("aks.strategy-proposal.v1");
    if (parsed.kind === "valid") expect(parsed.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps markdown code fences inside the proposed document intact", () => {
    const content = "# STRATEGY.md\n\n```js\nconsole.log('ok');\n```\n";
    const parsed = parseStrategyProposal(wrap(content));
    expect(parsed).toMatchObject({ kind: "valid", content });
  });

  it("ignores assistant text without a proposal marker", () => {
    expect(parseStrategyProposal("Обычный ответ без предложения.")).toEqual({ kind: "none" });
    expect(parseStrategyProposal(null)).toEqual({ kind: "none" });
    expect(parseStrategyProposal("")).toEqual({ kind: "none" });
  });

  it.each([
    ["missing end", "<!-- aks:strategy-proposal:v1:start -->\n# STRATEGY.md\n"],
    ["missing start", "# STRATEGY.md\n<!-- aks:strategy-proposal:v1:end -->"],
    ["reversed markers", "<!-- aks:strategy-proposal:v1:end -->\n# STRATEGY.md\n<!-- aks:strategy-proposal:v1:start -->"],
    ["duplicate start", `${wrap("# one")}\n<!-- aks:strategy-proposal:v1:start -->\n# two`],
    ["duplicate block", `${wrap("# one")}\n${wrap("# two")}`],
    ["empty block", "<!-- aks:strategy-proposal:v1:start -->\n   \n<!-- aks:strategy-proposal:v1:end -->"],
    ["oversized block", wrap("x".repeat(200001))],
  ])("rejects malformed proposal: %s", (_name, text) => {
    const parsed = parseStrategyProposal(text);
    expect(parsed.kind).toBe("invalid");
    if (parsed.kind === "invalid") expect(parsed.reason.length).toBeGreaterThan(0);
  });
});
