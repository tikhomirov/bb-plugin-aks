// Canonical, marker-delimited instruction blocks. Markers make AKS
// instructions detectable across prompt sources (BB AGENTS.md, provider rules
// and plugin instructions) so the same block is never added twice.

export const AKS_CORE_BLOCK_ID = "core:v1";

export interface InstructionBlock {
  id: string;
  body: string;
  /** Accept the legacy AKS managed block as an already-installed copy. */
  legacyCore?: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedId(id: string): string {
  return id.trim().toLowerCase();
}

export function instructionBlockStart(id: string): string {
  return `<!-- aks:block:${normalizedId(id)}:start -->`;
}

export function instructionBlockEnd(id: string): string {
  return `<!-- aks:block:${normalizedId(id)}:end -->`;
}

export function wrapInstructionBlock(id: string, body: string): string {
  const content = body.trim();
  return `${instructionBlockStart(id)}\n${content}\n${instructionBlockEnd(id)}`;
}

export function hasInstructionBlock(text: string, id: string): boolean {
  if (!text) return false;
  return text.includes(instructionBlockStart(id));
}

export function extractInstructionBlocks(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (!text) return found;
  const pattern = /<!--\s*aks:block:([a-z0-9:_-]+):start\s*-->([\s\S]*?)<!--\s*aks:block:\1:end\s*-->/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const id = normalizedId(match[1]);
    const body = match[2].trim();
    const rows = found.get(id) ?? [];
    rows.push(body);
    found.set(id, rows);
  }
  return found;
}

export function stripInstructionBlock(text: string, id: string): string {
  if (!text) return "";
  const pattern = new RegExp(
    `\\n?<!--\\s*aks:block:${escapeRegExp(normalizedId(id))}:start\\s*-->[\\s\\S]*?<!--\\s*aks:block:${escapeRegExp(normalizedId(id))}:end\\s*-->\\n?`,
    "gi",
  );
  return text.replace(pattern, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Legacy AKS CLI managed block or plain bootstrap heading. */
export function hasLegacyAksInstructions(text: string): boolean {
  if (!text) return false;
  return /<!--\s*aks:managed:start\s*-->/i.test(text)
    || /(?:^|\n)#\s*AKS:\s*memory and work\b/i.test(text);
}

export function coreInstructionsPresent(existingTexts: readonly string[]): boolean {
  return existingTexts.some((text) =>
    hasInstructionBlock(text, AKS_CORE_BLOCK_ID) || hasLegacyAksInstructions(text));
}

/**
 * Render only blocks that are not present in the already-connected instruction
 * sources. Each block id appears at most once in the output.
 */
export function renderMissingInstructionBlocks(
  existingTexts: readonly string[],
  blocks: readonly InstructionBlock[],
): string {
  const existing = existingTexts.filter((text) => typeof text === "string" && text.length > 0).join("\n\n");
  const seen = new Set<string>();
  const rendered: string[] = [];
  for (const block of blocks) {
    const id = normalizedId(block.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (hasInstructionBlock(existing, id)) continue;
    if (block.legacyCore && (hasInstructionBlock(existing, AKS_CORE_BLOCK_ID) || hasLegacyAksInstructions(existing))) {
      continue;
    }
    const body = block.body.trim();
    if (!body) continue;
    rendered.push(wrapInstructionBlock(id, body));
  }
  return rendered.join("\n\n");
}
