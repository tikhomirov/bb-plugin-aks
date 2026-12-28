// Markdown prompt templates behind one explicit registry.
//
// Contract:
// - every template id and its file are fixed in PROMPT_TEMPLATES below —
//   ids never carry paths and files never leave the prompts/ root;
// - parameters are plain strings substituted into {{name}} placeholders;
//   the registry declares exactly the placeholders each file contains;
// - optional sections and blocks are declared per template, so a missing
//   or misspelled marker fails loudly instead of shipping half a prompt;
// - no eval, no code execution, no user-controlled paths.
import core from "../vendor/aks-core.json";
import { readFileSync } from "node:fs";

interface PromptTemplateEntry {
  /** Path under prompts/, relative and literal. */
  readonly file: string;
  /** Exact set of {{placeholders}} the file contains. */
  readonly params: readonly string[];
  /** Named sections; when declared, every render must pick one. */
  readonly sections?: readonly string[];
  /** Blocks stripped from the render unless named in `include`. */
  readonly blocks?: readonly string[];
}

export const PROMPT_TEMPLATES = {
  // Shared fragments (owned by role-policy instructions).
  "core/memory": { file: "common/memory.md", params: [] },
  "common/strategy": { file: "common/strategy.md", params: [] },
  "common/delegation": { file: "common/delegation.md", params: [] },
  "common/supervision": { file: "common/supervision.md", params: [] },
  "common/worker": { file: "common/worker.md", params: ["role", "taskLine", "hierarchy", "duties"] },

  // Mode and role instructions.
  "mode/off": { file: "roles/off.md", params: [] },
  "mode/strategist": { file: "roles/strategist.md", params: ["hierarchy"] },
  "mode/orchestrator": { file: "roles/orchestrator.md", params: ["hierarchy", "delegation", "supervision"] },
  "role/planner": { file: "roles/planner.md", params: [], sections: ["mode", "spawn"] },
  "role/test-writer": { file: "roles/test-writer.md", params: [], sections: ["mode", "spawn"] },
  "role/implementer": { file: "roles/implementer.md", params: [], sections: ["mode", "spawn"] },
  "role/verifier": { file: "roles/verifier.md", params: [], sections: ["mode", "spawn"] },
  "role/researcher": { file: "roles/researcher.md", params: [], sections: ["mode", "spawn"] },

  // AI helper for skill updates.
  "helper/skill-ai": {
    file: "helpers/skill-ai.md",
    params: [
      "task", "format", "descriptionMax", "bodyMax",
      "skillName", "skillScope", "skillDescription", "skillBody",
    ],
  },
  "helper/skill-description": {
    file: "helpers/skill-description.md", params: [], sections: ["task", "format"],
  },
  "helper/skill-body": { file: "helpers/skill-body.md", params: [], sections: ["task", "format"] },
  "helper/skill-full": { file: "helpers/skill-full.md", params: [], sections: ["task", "format"] },

  // Worker spawn prompt and dynamic project context.
  "workflow/worker-start": {
    file: "workflows/worker-start.md",
    params: [
      "role", "taskSuffix",
      "projectName", "projectCode", "projectPath",
      "gateTdd", "gateDor", "gateDod", "qualityYml",
      "taskId", "taskStatus", "taskDescription",
      "dor",
      "tddFailing", "tddPass", "tddArtifact", "tddVerifier",
      "hierarchy", "duties", "tools", "extra",
      "finishReport", "finishTask",
    ],
    blocks: ["task-bound", "task-unbound", "dor", "tdd", "skills", "read-only", "extra"],
  },
  "workflow/project-context": {
    file: "workflows/project-context.md",
    params: ["projectTitle", "projectCode", "projectPath", "activeTasks", "gates"],
    blocks: ["gates"],
  },

  // Per-tool instructions.
  "tool/recall": { file: "tools/recall.md", params: [] },
  "tool/remember": { file: "tools/remember.md", params: [] },
  "tool/history": { file: "tools/history.md", params: [] },
  "tool/skills": { file: "tools/skills.md", params: [] },
  "tool/tdd": { file: "tools/tdd.md", params: [] },
  "tool/verify": { file: "tools/verify.md", params: [] },
  "tool/project": { file: "tools/project.md", params: [] },
  "tool/strategy": { file: "tools/strategy.md", params: [] },
  "tool/tracker": { file: "tools/tracker.md", params: [] },
} as const satisfies Record<string, PromptTemplateEntry>;

export type PromptTemplateId = keyof typeof PROMPT_TEMPLATES;
export type PromptParams<K extends PromptTemplateId> = Record<
  (typeof PROMPT_TEMPLATES)[K]["params"][number],
  string
>;

export class PromptTemplateError extends Error {
  override readonly name = "PromptTemplateError";
}

export interface RenderOptions {
  /** Section to extract; required when the entry declares sections. */
  readonly section?: string;
  /** Declared blocks to keep; every other block is stripped. */
  readonly include?: readonly string[];
  /** Override the prompts/ root — tests only, never used in production. */
  readonly root?: string;
}

const PLACEHOLDER = /\{\{([a-zA-Z0-9_]+)\}\}/g;
const SECTION_MARKER = /<!--\s*prompt:section:([a-z0-9-]+):start\s*-->([\s\S]*?)<!--\s*prompt:section:\1:end\s*-->/g;
const BLOCK_MARKER = /<!--\s*prompt:block:([a-z0-9-]+):start\s*-->([\s\S]*?)<!--\s*prompt:block:\1:end\s*-->/g;

const defaultRoots = [
  new URL("../prompts/", import.meta.url),
  new URL("./prompts/", import.meta.url),
];

const fileCache = new Map<string, string>();

function isSafeFile(file: string): boolean {
  return Boolean(file)
    && !file.startsWith("/")
    && !file.includes("\\")
    && !file.includes("..")
    && !file.includes("://");
}

function readTemplateFile(entry: PromptTemplateEntry, root?: string): string {
  if (!isSafeFile(entry.file)) {
    throw new PromptTemplateError(`Prompt template path escapes prompts/: ${entry.file}`);
  }
  if (!root) {
    const engineFiles: Record<string, string> = core.files;
    const canonical = engineFiles["src/aks/modules/assistants/prompts/" + entry.file];
    if (canonical !== undefined) return canonical;
    const cached = fileCache.get(entry.file);
    if (cached !== undefined) return cached;
  }
  const candidates = root
    ? [new URL(entry.file, root.endsWith("/") ? root : `${root}/`)]
    : defaultRoots.map((base) => new URL(entry.file, base));
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const text = readFileSync(candidate, "utf8");
      if (!root) fileCache.set(entry.file, text);
      return text;
    } catch (error) {
      lastError = error;
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new PromptTemplateError(
    `Prompt template file not found for ${entry.file} (prompts root candidates exhausted): ${reason}`,
  );
}

function collectMatches(text: string, pattern: RegExp): Array<{ name: string; body: string; full: string }> {
  const found: Array<{ name: string; body: string; full: string }> = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found.push({ name: match[1]!, body: match[2]!, full: match[0] });
  }
  return found;
}

function placeholdersOf(text: string): Set<string> {
  const names = new Set<string>();
  PLACEHOLDER.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER.exec(text)) !== null) names.add(match[1]!);
  return names;
}

function assertExactParams(id: PromptTemplateId, entry: PromptTemplateEntry, text: string): void {
  const declared = new Set(entry.params);
  const present = placeholdersOf(text);
  for (const name of present) {
    if (!declared.has(name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) uses unknown placeholder {{${name}}}; `
        + `declared params: ${entry.params.join(", ") || "none"}.`,
      );
    }
  }
  for (const name of declared) {
    if (!present.has(name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) declares unused param ${name}; `
        + `placeholders in file: ${[...present].join(", ") || "none"}.`,
      );
    }
  }
}

function extractSection(
  id: PromptTemplateId,
  entry: PromptTemplateEntry,
  text: string,
  section: string | undefined,
): string {
  const found = collectMatches(text, SECTION_MARKER);
  const names = found.map((item) => item.name);
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) defines duplicate section ${name}.`,
      );
    }
    seen.add(name);
    if (!entry.sections?.includes(name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) has undeclared section ${name}; `
        + `declared sections: ${entry.sections?.join(", ") || "none"}.`,
      );
    }
  }
  if (!entry.sections) {
    if (section) {
      throw new PromptTemplateError(`Prompt template ${id} (${entry.file}) has no sections to pick.`);
    }
    if (found.length) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) contains section markers but declares none.`,
      );
    }
    return text;
  }
  if (!section) {
    throw new PromptTemplateError(
      `Prompt template ${id} (${entry.file}) requires a section: ${entry.sections.join(", ")}.`,
    );
  }
  if (!entry.sections.includes(section)) {
    throw new PromptTemplateError(
      `Prompt template ${id} has no section ${section}; declared: ${entry.sections.join(", ")}.`,
    );
  }
  const picked = found.find((item) => item.name === section);
  if (!picked) {
    throw new PromptTemplateError(
      `Prompt template ${id} (${entry.file}) declares section ${section} but the file has no such markers.`,
    );
  }
  if (found.length !== entry.sections.length) {
    const missing = entry.sections.filter((name) => !names.includes(name));
    throw new PromptTemplateError(
      `Prompt template ${id} (${entry.file}) is missing section markers: ${missing.join(", ")}.`,
    );
  }
  return picked.body;
}

function applyBlocks(
  id: PromptTemplateId,
  entry: PromptTemplateEntry,
  text: string,
  include: readonly string[] | undefined,
): string {
  const found = collectMatches(text, BLOCK_MARKER);
  const declared = entry.blocks ?? [];
  const seen = new Set<string>();
  for (const item of found) {
    if (seen.has(item.name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) defines duplicate block ${item.name}.`,
      );
    }
    seen.add(item.name);
    if (!declared.includes(item.name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) has undeclared block ${item.name}; `
        + `declared blocks: ${declared.join(", ") || "none"}.`,
      );
    }
  }
  for (const name of declared) {
    if (!found.some((item) => item.name === name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) declares block ${name} but the file has no such markers.`,
      );
    }
  }
  for (const name of include ?? []) {
    if (!declared.includes(name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} cannot include undeclared block ${name}; `
        + `declared blocks: ${declared.join(", ") || "none"}.`,
      );
    }
  }
  let result = text;
  for (const item of found) {
    result = result.replace(item.full, include?.includes(item.name) ? item.body : "");
  }
  return result;
}

function validateParams(id: PromptTemplateId, entry: PromptTemplateEntry, params: object): void {
  for (const key of Object.keys(params)) {
    if (!entry.params.includes(key)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) received unknown param ${key}; `
        + `declared params: ${entry.params.join(", ") || "none"}.`,
      );
    }
  }
  for (const name of entry.params) {
    if (!Object.prototype.hasOwnProperty.call(params, name)) {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) requires param ${name}.`,
      );
    }
    const value = (params as Record<string, unknown>)[name];
    if (typeof value !== "string") {
      throw new PromptTemplateError(
        `Prompt template ${id} (${entry.file}) param ${name} must be a string, got ${typeof value}.`,
      );
    }
  }
}

/** Render one registered template. Deterministic: same id, params, options — same text. */
export function renderPrompt<K extends PromptTemplateId>(
  id: K,
  params: PromptParams<K>,
  options: RenderOptions = {},
): string {
  const entry = PROMPT_TEMPLATES[id] as PromptTemplateEntry | undefined;
  if (!entry) {
    throw new PromptTemplateError(`Unknown prompt template id: ${String(id)}`);
  }
  validateParams(id, entry, params);
  const raw = readTemplateFile(entry, options.root);
  const section = extractSection(id, entry, raw, options.section);
  const withBlocks = applyBlocks(id, entry, section, options.include);
  assertExactParams(id, entry, section);
  const collapsed = withBlocks.replace(/\n{3,}/g, "\n\n");
  const rendered = collapsed.replace(PLACEHOLDER, (_, name: string) => (
    (params as Record<string, string>)[name]!
  ));
  return rendered.trim();
}

/** Registered template ids — the only ids renderPrompt accepts. */
export const PROMPT_TEMPLATE_IDS = Object.keys(PROMPT_TEMPLATES) as PromptTemplateId[];

/** Absolute prompts/ files for every registered template (tests and tooling). */
export function promptTemplateFiles(): Record<PromptTemplateId, string> {
  return Object.fromEntries(
    PROMPT_TEMPLATE_IDS.map((id) => [id, PROMPT_TEMPLATES[id].file]),
  ) as Record<PromptTemplateId, string>;
}
