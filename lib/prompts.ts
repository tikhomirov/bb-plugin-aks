// Prompt assembly built on top of Markdown templates and role policy.
// Policy tables and access checks stay in lib/role-policy.ts; this module only
// selects template ids and passes structured data to renderPrompt().
import {
  AKS_CORE_BLOCK_ID,
  wrapInstructionBlock,
  type InstructionBlock,
} from "./instruction-blocks";
import { renderPrompt, type RenderOptions } from "./prompt-templates";
import {
  DEFAULT_WORKER_ROLE,
  assistants,
  modeInstructionBlockId,
  type ThreadModeState,
  type WorkerRole,
} from "./role-policy";

export type ToolInstructionKey =
  | "recall"
  | "remember"
  | "history"
  | "skills"
  | "tdd"
  | "verify"
  | "project"
  | "strategy"
  | "tracker";

export type SkillAiTarget = "description" | "body" | "skill";

export interface SkillAiPromptInput {
  target: SkillAiTarget;
  name?: string;
  description?: string;
  body?: string;
  skillScope?: "global" | "project";
}

export interface WorkerSpawnPromptInput {
  role: WorkerRole;
  taskId?: string | null;
  projectName: string;
  projectCode?: string | null;
  projectPath?: string | null;
  gates: { tdd: boolean; dor: boolean; dod: boolean };
  qualityYml: string;
  task?: {
    id: string;
    status: string;
    description: string;
    dor: string;
    tddFailing: string;
    tddPass: string;
    tddArtifact: string;
    tddVerifier: string;
  } | null;
  tools: readonly string[];
  skillsEnabled: boolean;
  readOnlyMemory: boolean;
  extra?: string;
}

export interface ProjectContextInput {
  title: string;
  code: string | null;
  path: string | null;
  activeTasks: readonly string[];
  gates: Record<string, unknown>;
}

export function coreInstructionBlock(options?: RenderOptions): InstructionBlock {
  return {
    id: AKS_CORE_BLOCK_ID,
    body: renderPrompt("core/memory", {}, options),
    legacyCore: true,
  };
}

function instructionsBodyForState(state: ThreadModeState, options?: RenderOptions): string {
  if (state.mode === "off") return renderPrompt("mode/off", {}, options);
  const id = state.mode === "worker" ? state.role ?? DEFAULT_WORKER_ROLE : state.mode;
  const definition = assistants[id];
  if (!definition) return `Unknown AKS role ${id}. Select a configured role before continuing.`;
  const taskLine = state.taskId ? ` Current AKS task: ${JSON.stringify(state.taskId)}.` : "";
  let body = definition.mode.replace("{{taskLine}}", () => taskLine);
  if (state.mode === "strategist") {
    body = body.replace(/2\. \*\*Единственный артефакт\.\*\*[^\n]*/u,
      "2. **Единственный артефакт.** Создавай и изменяй только `STRATEGY.md` в корне текущего проекта. Не изменяй исходный код, конфигурацию или другие файлы. Инструменты AKS используй только для чтения.");
    body = body.replace(/3\. Создай или обнови `STRATEGY\.md`[^\n]*/u,
      "3. Создай или обнови корневой `STRATEGY.md` по шаблону ниже. Укажи текущий этап и проверяемые условия перехода; сохраняй согласованные решения.");
    body = body.replace(/4\. Режим хоста выбирает пользователь\.[\s\S]*?(?=\n5\. В ответе)/u,
      "4. Запиши полный текст стратегии только в корневой `STRATEGY.md`. Не создавай другие файлы и не меняй код.");
  }
  return body;
}

export function modeInstructionBlock(state: ThreadModeState, options?: RenderOptions): InstructionBlock {
  return {
    id: modeInstructionBlockId(state),
    body: instructionsBodyForState(state, options),
  };
}

export function instructionsForState(state: ThreadModeState, options?: RenderOptions): string {
  return wrapInstructionBlock(modeInstructionBlockId(state), instructionsBodyForState(state, options));
}

export function toolInstruction(key: ToolInstructionKey, options?: RenderOptions): string {
  return renderPrompt(`tool/${key}`, {}, options);
}

export function renderToolInstructions(options?: RenderOptions): Record<ToolInstructionKey, string> {
  return {
    recall: toolInstruction("recall", options),
    remember: toolInstruction("remember", options),
    history: toolInstruction("history", options),
    skills: toolInstruction("skills", options),
    tdd: toolInstruction("tdd", options),
    verify: toolInstruction("verify", options),
    project: toolInstruction("project", options),
    strategy: toolInstruction("strategy", options),
    tracker: toolInstruction("tracker", options),
  };
}

export function renderSkillAiPrompt(
  input: SkillAiPromptInput,
  limits: { descriptionMax: number; bodyMax: number },
  options?: RenderOptions,
): string {
  const helperId = input.target === "description"
    ? "helper/skill-description"
    : input.target === "body"
      ? "helper/skill-body"
      : "helper/skill-full";
  return renderPrompt("helper/skill-ai", {
    task: renderPrompt(helperId, {}, { ...options, section: "task" }),
    format: renderPrompt(helperId, {}, { ...options, section: "format" }),
    descriptionMax: String(limits.descriptionMax),
    bodyMax: String(limits.bodyMax),
    skillName: input.name?.trim() || "(не указан)",
    skillScope: input.skillScope === "project" ? "проектный" : "глобальный",
    skillDescription: input.description?.trim() || "",
    skillBody: input.body?.trim() || "",
  }, options);
}

export function renderWorkerSpawnPrompt(input: WorkerSpawnPromptInput, options?: RenderOptions): string {
  const taskId = input.taskId?.trim() || "";
  const include: string[] = [input.task ? "task-bound" : "task-unbound"];
  if (input.task) include.push("dor", "tdd");
  if (input.skillsEnabled) include.push("skills");
  if (input.readOnlyMemory) include.push("read-only");
  if (input.extra) include.push("extra");

  return renderPrompt("workflow/worker-start", {
    role: input.role,
    taskSuffix: taskId ? ` for task ${taskId}` : "",
    projectName: input.projectName,
    projectCode: input.projectCode ? ` (${input.projectCode})` : "",
    projectPath: input.projectPath ?? "—",
    gateTdd: String(Boolean(input.gates.tdd)),
    gateDor: String(Boolean(input.gates.dor)),
    gateDod: String(Boolean(input.gates.dod)),
    qualityYml: input.qualityYml,
    taskId: input.task?.id ?? "",
    taskStatus: input.task?.status ?? "",
    taskDescription: input.task?.description ?? "",
    dor: input.task?.dor ?? "",
    tddFailing: input.task?.tddFailing ?? "",
    tddPass: input.task?.tddPass ?? "",
    tddArtifact: input.task?.tddArtifact ?? "",
    tddVerifier: input.task?.tddVerifier ?? "",
    hierarchy: renderPrompt("common/strategy", {}, options),
    duties: assistants[input.role]!.handoff,
    tools: input.tools.length ? input.tools.join(", ") : "none",
    extra: input.extra ?? "",
    finishReport: taskId ? " plus the report path when applicable" : "",
    finishTask: taskId ? ` Task ID: ${taskId}.` : "",
  }, { ...options, include });
}

export function renderProjectContext(snapshot: ProjectContextInput, options?: RenderOptions): string {
  const enabledGates = ["tdd", "dor", "dod"].filter((gate) => Boolean(snapshot.gates[gate]));
  const include = enabledGates.length ? ["gates"] : [];
  return renderPrompt("workflow/project-context", {
    projectTitle: snapshot.title,
    projectCode: snapshot.code ? ` (code ${snapshot.code})` : "",
    projectPath: snapshot.path ? `, path ${snapshot.path}` : "",
    activeTasks: snapshot.activeTasks.length
      ? snapshot.activeTasks.slice(0, 5).join("; ")
      : "none",
    gates: enabledGates.join(", "),
  }, { ...options, include });
}
