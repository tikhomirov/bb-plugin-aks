// Registry/loader contract for Markdown prompt templates.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROMPT_TEMPLATES,
  PROMPT_TEMPLATE_IDS,
  PromptTemplateError,
  promptTemplateFiles,
  renderPrompt,
  type PromptTemplateId,
} from "../lib/prompt-templates";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixtureRoot(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "aks-prompts-"));
  dirs.push(root);
  await Promise.all(Object.entries(files).map(async ([file, text]) => {
    const target = join(root, file);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, text);
  }));
  return pathToFileURL(`${root}/`).href;
}

describe("prompt template registry", () => {
  it("exposes literal relative .md paths under prompts/", () => {
    expect(PROMPT_TEMPLATE_IDS.length).toBeGreaterThan(0);
    const files = promptTemplateFiles();
    for (const id of PROMPT_TEMPLATE_IDS) {
      expect(id).toMatch(/^[a-z0-9/-]+$/);
      const file = PROMPT_TEMPLATES[id].file;
      expect(file).toMatch(/^[a-z0-9/-]+\.md$/);
      expect(file.startsWith("/")).toBe(false);
      expect(file.includes("..")).toBe(false);
      expect(files[id]).toBe(file);
    }
  });

  it("covers every role, helper, workflow and tool group", () => {
    const groups = new Set(PROMPT_TEMPLATE_IDS.map((id) => id.split("/")[0]));
    expect([...groups].sort()).toEqual(["common", "core", "helper", "mode", "role", "tool", "workflow"]);
    expect(PROMPT_TEMPLATE_IDS).toContain("mode/off");
    expect(PROMPT_TEMPLATE_IDS).toContain("role/architect");
    for (const helper of ["skill-ai", "skill-description", "skill-body", "skill-full", "skill-draft"]) {
      expect(PROMPT_TEMPLATE_IDS).toContain(`helper/${helper}`);
    }
    for (const tool of ["recall", "remember", "history", "skills", "tdd", "verify", "project", "strategy", "tracker"]) {
      expect(PROMPT_TEMPLATE_IDS).toContain(`tool/${tool}`);
    }
    expect(PROMPT_TEMPLATE_IDS).toContain("workflow/worker-start");
    expect(PROMPT_TEMPLATE_IDS).toContain("workflow/project-context");
  });
});

describe("renderPrompt validation and safety", () => {
  it("fails on unknown template ids and missing files", async () => {
    const root = await fixtureRoot({});
    expect(() => renderPrompt("does/not-exist" as PromptTemplateId, {} as never, { root }))
      .toThrowError(PromptTemplateError);
    expect(() => renderPrompt("core/memory", {}, { root }))
      .toThrowError(/Prompt template file not found/);
  });

  it("substitutes placeholders deterministically and never double-interpolates values", async () => {
    const root = await fixtureRoot({
      "workflows/project-context.md": "{{projectTitle}}|{{projectCode}}|{{projectPath}}|{{activeTasks}}|{{gates}}<!-- prompt:block:gates:start --><!-- prompt:block:gates:end -->",
    });
    const params = {
      projectTitle: "Demo",
      projectCode: "",
      projectPath: "/work",
      activeTasks: "Keep {{projectTitle}} literal in data.",
      gates: "tdd",
    };
    const first = renderPrompt("workflow/project-context", params, { root });
    const second = renderPrompt("workflow/project-context", params, { root });
    expect(first).toBe("Demo||/work|Keep {{projectTitle}} literal in data.|tdd");
    expect(second).toBe(first);
  });

  it("accepts empty strings for declared params and rejects missing, extra, or non-string params", async () => {
    const root = await fixtureRoot({
      "workflows/project-context.md": "{{projectTitle}}|{{projectCode}}|{{projectPath}}|{{activeTasks}}|{{gates}}<!-- prompt:block:gates:start --><!-- prompt:block:gates:end -->",
    });
    const params = { projectTitle: "", projectCode: "", projectPath: "", activeTasks: "", gates: "" };
    expect(renderPrompt("workflow/project-context", params, { root }))
      .toBe("||||");
    expect(() => renderPrompt("workflow/project-context", { projectTitle: "x", projectCode: "", projectPath: "", activeTasks: "" } as never, { root }))
      .toThrowError(/requires param gates/);
    expect(() => renderPrompt("workflow/project-context", { ...params, extra: "1" } as never, { root }))
      .toThrowError(/unknown param extra/);
    expect(() => renderPrompt("workflow/project-context", { ...params, projectTitle: 42 } as never, { root }))
      .toThrowError(/must be a string/);
  });

  it("fails when file placeholders drift from declared registry params", async () => {
    const unknownPlaceholder = await fixtureRoot({
      "common/memory.md": "Core {{unexpected}}",
    });
    expect(() => renderPrompt("core/memory", {}, { root: unknownPlaceholder }))
      .toThrowError(/unknown placeholder \{\{unexpected\}\}/);

    const unusedParam = await fixtureRoot({
      "workflows/project-context.md": "{{projectTitle}}<!-- prompt:block:gates:start -->{{gates}}<!-- prompt:block:gates:end -->",
    });
    expect(() => renderPrompt("workflow/project-context", { projectTitle: "a", projectCode: "", projectPath: "", activeTasks: "", gates: "tdd" }, { root: unusedParam }))
      .toThrowError(/unused param projectCode/);
  });

  it("requires, selects and validates sections strictly", async () => {
    const root = await fixtureRoot({
      "roles/architect.md": [
        "<!-- prompt:section:mode:start -->",
        "Mode body.",
        "<!-- prompt:section:mode:end -->",
        "<!-- prompt:section:spawn:start -->",
        "Spawn body.",
        "<!-- prompt:section:spawn:end -->",
      ].join("\n"),
    });
    expect(renderPrompt("role/architect", {}, { root, section: "mode" })).toBe("Mode body.");
    expect(renderPrompt("role/architect", {}, { root, section: "spawn" })).toBe("Spawn body.");
    expect(() => renderPrompt("role/architect", {}, { root }))
      .toThrowError(/requires a section/);
    expect(() => renderPrompt("role/architect", {}, { root, section: "other" }))
      .toThrowError(/has no section other/);

    const missingSection = await fixtureRoot({
      "roles/architect.md": "<!-- prompt:section:mode:start -->\nOnly mode\n<!-- prompt:section:mode:end -->",
    });
    expect(() => renderPrompt("role/architect", {}, { root: missingSection, section: "mode" }))
      .toThrowError(/missing section markers: spawn/);

    const duplicateSection = await fixtureRoot({
      "roles/architect.md": [
        "<!-- prompt:section:mode:start -->A<!-- prompt:section:mode:end -->",
        "<!-- prompt:section:mode:start -->B<!-- prompt:section:mode:end -->",
        "<!-- prompt:section:spawn:start -->C<!-- prompt:section:spawn:end -->",
      ].join("\n"),
    });
    expect(() => renderPrompt("role/architect", {}, { root: duplicateSection, section: "mode" }))
      .toThrowError(/duplicate section mode/);
  });

  it("strips excluded blocks, includes opted-in blocks and rejects unknown or duplicate blocks", async () => {
    const root = await fixtureRoot({
      "workflows/project-context.md": [
        "### AKS project context",
        "Project: {{projectTitle}}{{projectCode}}{{projectPath}}",
        "Active AKS tasks: {{activeTasks}}<!-- prompt:block:gates:start -->",
        "Quality gates: {{gates}}<!-- prompt:block:gates:end -->",
      ].join("\n"),
    });
    const baseParams = {
      projectTitle: "Demo",
      projectCode: " (code DM)",
      projectPath: ", path /work",
      activeTasks: "none",
      gates: "tdd, dod",
    };
    expect(renderPrompt("workflow/project-context", baseParams, { root })).toBe([
      "### AKS project context",
      "Project: Demo (code DM), path /work",
      "Active AKS tasks: none",
    ].join("\n"));
    expect(renderPrompt("workflow/project-context", baseParams, { root, include: ["gates"] })).toBe([
      "### AKS project context",
      "Project: Demo (code DM), path /work",
      "Active AKS tasks: none",
      "Quality gates: tdd, dod",
    ].join("\n"));
    expect(() => renderPrompt("workflow/project-context", baseParams, { root, include: ["typo"] }))
      .toThrowError(/undeclared block typo/);

    const duplicateBlock = await fixtureRoot({
      "workflows/project-context.md": [
        "{{projectTitle}}{{projectCode}}{{projectPath}}{{activeTasks}}",
        "<!-- prompt:block:gates:start -->{{gates}}<!-- prompt:block:gates:end -->",
        "<!-- prompt:block:gates:start -->{{gates}}<!-- prompt:block:gates:end -->",
      ].join("\n"),
    });
    expect(() => renderPrompt("workflow/project-context", baseParams, { root: duplicateBlock }))
      .toThrowError(/duplicate block gates/);
  });

  it("ships every registered prompts/*.md file and validates its placeholders and markers", async () => {
    for (const id of PROMPT_TEMPLATE_IDS) {
      const entry = PROMPT_TEMPLATES[id];
      const params = Object.fromEntries(entry.params.map((name) => [name, `[${name}]`]));
      const sections = "sections" in entry ? entry.sections : [undefined];
      for (const section of sections) {
        const rendered = renderPrompt(id, params as never, section ? { section } : {});
        expect(rendered.length).toBeGreaterThan(0);
      }
    }
  });
});
