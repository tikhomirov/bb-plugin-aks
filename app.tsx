import { AKSApp } from "./components/panel";
import { mountNativeProjectSettings } from "./components/native-project-settings";
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import {
  definePluginApp,
  experimental_showErrorToast,
  experimental_ThreadTitleText as ThreadTitleText,
  experimental_threadDisplayTitle as threadDisplayTitle,
  experimental_useThread as useThread,
  useBbNavigate,
  useComposer,
  useRealtime,
  useRpc,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import type {
  DashboardData,
  GraphData,
  ModuleStatus,
  PlanningState,
  PluginSettingsValues,
  rpcContract,
  SemanticStatus,
  ThreadState,
  TrackerConflictsData,
  TrackerNumbering,
  TrackerStatusData,
} from "./server";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { cn } from "@/lib/utils";
import { DEFAULT_WORKER_ROLE, requiresPlanMode } from "./lib/role-policy";

import { tabMeta, type TabId } from "./components/navigation";

type AksThreadMode = "off" | "strategist" | "orchestrator" | "worker";



const TASK_STATUS_LABEL: Record<string, string> = {
  in_progress: "в работе",
  blocked: "заблокирована",
  done: "готово",
  not_done: "не выполнено",
  cancelled: "отменена",
};

const MEMORY_STATUS_LABEL: Record<string, string> = {
  active: "активна",
  proposed: "предложена",
  disputed: "спорная",
  stale: "устарела",
  superseded: "заменена",
  archived: "в архиве",
};

const SCOPE_LABEL: Record<string, string> = {
  project: "проект",
  global: "глобально",
  domain: "домен",
  task: "задача",
  agent: "агент",
};

type ModeDefaultValue = ExperimentalProviderModelPickerValue;
type ModeDefaultKey = AksThreadMode | `worker:${WorkerRoleOption}`;
type ModeDefaultsMap = Partial<Record<ModeDefaultKey, ModeDefaultValue>>;

function workerDefaultKey(role: string | null | undefined): ModeDefaultKey | null {
  return typeof role === "string" && WORKER_ROLE_OPTIONS.some((value) => value === role)
    ? `worker:${role as WorkerRoleOption}`
    : null;
}

function parseModeDefaults(raw: unknown): ModeDefaultsMap {
  let source: unknown;
  if (typeof raw === "string") {
    if (!raw.trim()) return {};
    try {
      source = JSON.parse(raw);
    } catch {
      return {};
    }
  } else {
    source = raw;
  }
  if (!source || typeof source !== "object" || Array.isArray(source)) return {};
  const record = source as Record<string, unknown>;
  const result: ModeDefaultsMap = {};
  const keys: ModeDefaultKey[] = ["off", "strategist", "orchestrator", "worker",
    ...WORKER_ROLE_OPTIONS.map((role): ModeDefaultKey => `worker:${role}`)];
  for (const mode of keys) {
    const entry = record[mode];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const value = entry as Record<string, unknown>;
    if (typeof value.providerId !== "string" || !value.providerId.trim()) continue;
    if (typeof value.model !== "string" || !value.model.trim()) continue;
    const reasoningLevel = typeof value.reasoningLevel === "string" && value.reasoningLevel.trim()
      ? value.reasoningLevel.trim()
      : "medium";
    result[mode] = {
      providerId: value.providerId.trim(),
      model: value.model.trim(),
      reasoningLevel: reasoningLevel as ModeDefaultValue["reasoningLevel"],
      ...(typeof value.serviceTier === "string" && value.serviceTier.trim()
        ? { serviceTier: value.serviceTier.trim() as ModeDefaultValue["serviceTier"] }
        : {}),
    };
  }
  return result;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
  const units = ["Б", "КБ", "МБ", "ГБ"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(value);
}

function formatDate(ms: number | null): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

function formatDateTime(ms: number | null): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatAge(createdAt: number | null): string {
  if (!createdAt) return "—";
  const days = Math.max(0, Math.floor((Date.now() - createdAt) / 86_400_000));
  if (days === 0) return "сегодня";
  return `${days} ${days === 1 ? "день" : days >= 2 && days <= 4 ? "дня" : "дней"}`;
}

function truncateMiddle(value: string, max = 52): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function StatCard({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/40 p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {icon ? <Icon name={icon} className="size-4 text-muted-foreground" aria-hidden /> : null}
      </div>
      <div className="mt-1 text-xl font-semibold tracking-tight tabular-nums">{value}</div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function SectionCard({
  title,
  hint,
  actions,
  mark,
  children,
  className,
}: {
  title: string;
  hint?: ReactNode;
  actions?: ReactNode;
  mark?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0 border-t border-border", className)}>
      <header className="flex flex-wrap items-start justify-between gap-2 py-3">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
            <span>{title}</span>
            {mark}
          </h3>
          {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
        </div>
        {actions}
      </header>
      <div className="pb-2">{children}</div>
    </section>
  );
}

function RepoLink({ project }: { project: DashboardData["projects"][number] }) {
  if (!project.repoUrl) return null;
  return (
    <a
      href={project.repoUrl}
      target="_blank"
      rel="noreferrer"
      className="inline-flex max-w-full items-center gap-1.5 text-xs text-primary hover:underline"
      title={project.repoUrl}
    >
      <Icon name={project.repoLabel === "GitHub" ? "GithubLogo" : "Globe"} className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{project.repoLabel ?? "Репозиторий"}</span>
      <Icon name="ExternalLink" className="size-3 shrink-0" aria-hidden />
    </a>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="relative w-full max-w-sm">
      <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pl-8"
      />
    </div>
  );
}

function Switch({
  id,
  checked,
  onChange,
  label,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        checked ? "border-primary bg-primary" : "border-border bg-muted",
      )}
    >
      <span className={cn(
        "absolute top-[3px] size-4 rounded-full bg-background shadow-sm transition-all",
        checked ? "left-[23px]" : "left-[3px]",
      )} />
    </button>
  );
}

function SettingRow({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2.5 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_minmax(220px,360px)] sm:items-center sm:gap-6">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-sm font-medium">{label}</label>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>
      </div>
      <div className="min-w-0 sm:flex sm:justify-end">{children}</div>
    </div>
  );
}

type ComposerScope = ReturnType<typeof useComposer>["scope"];

const WORKER_ROLE_OPTIONS = ["planner", "test-writer", "implementer", "verifier", "researcher"] as const;
type WorkerRoleOption = (typeof WORKER_ROLE_OPTIONS)[number];

function modeNeedsPlan(
  mode: string,
  role: string | null,
  options: { providerId?: string | null; readOnlyMode?: string | null } = {},
): boolean {
  if (!requiresPlanMode({ mode: mode as AksThreadMode, role })) return false;
  return options.readOnlyMode !== "opencode-session" && options.providerId !== "acp-opencode";
}

function composerProviderId(composer: unknown): string | null {
  const providerId = (composer as unknown as PlanAwareComposer | null | undefined)?.selection?.providerId;
  return typeof providerId === "string" && providerId.trim() ? providerId.trim() : null;
}

function composerThreadId(scope: ComposerScope): string | null {
  return scope.kind === "thread" || scope.kind === "queued-message"
    ? scope.threadId
    : null;
}

function composerProjectId(scope: ComposerScope): string | null {
  return scope.projectId ?? null;
}

type PlanAwareComposer = {
  key?: string;
  experimental_instanceId?: string;
  draft?: { text: string; mentions?: ReadonlyArray<Record<string, any>> };
  replace?: (next: any) => void;
  onSubmitted?: (listener: () => void) => () => void;
  experimental_setSubmissionData?: (data: Record<string, unknown> | null) => void;
  selection?: {
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    serviceTier?: string;
  } | null;
  setSelection?: (selection: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

function composerSupportsSubmissionData(composer: unknown): boolean {
  const api = composer as unknown as PlanAwareComposer | null | undefined;
  return typeof api?.experimental_setSubmissionData === "function";
}

function composerIntentId(composer: unknown): string | undefined {
  const api = composer as unknown as PlanAwareComposer | null | undefined;
  if (typeof api?.experimental_instanceId === "string" && api.experimental_instanceId.length > 0) {
    return api.experimental_instanceId;
  }
  const key = api?.key;
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

function planCommandMention() {
  return {
    from: 0,
    to: "/plan".length,
    label: "plan",
    kind: "command" as const,
    trigger: "/" as const,
    name: "plan",
    source: "command" as const,
    origin: "builtin" as const,
    argumentHint: null,
  };
}

function hasPlanCommandMention(draft: NonNullable<PlanAwareComposer["draft"]>): boolean {
  return Boolean(draft.mentions?.some((entry) => entry.kind === "command" && entry.name === "plan"));
}

function removePlanMention(composer: unknown): void {
  const api = composer as unknown as PlanAwareComposer;
  const draft = api?.draft;
  if (!draft || typeof api.replace !== "function") return;
  const mention = draft.mentions?.find((entry) => entry.kind === "command" && entry.name === "plan");
  if (!mention) return;
  const from = Number(mention.from ?? 0);
  const to = Number(mention.to ?? from);
  const end = draft.text[to] === " " ? to + 1 : to;
  const removed = end - from;
  const text = draft.text.slice(0, from) + draft.text.slice(end);
  const mentions = (draft.mentions ?? [])
    .filter((entry) => entry !== mention)
    .map((entry) => {
      const mf = Number(entry.from ?? 0);
      const mt = Number(entry.to ?? 0);
      return {
        ...entry,
        from: mf >= end ? mf - removed : mf,
        to: mt >= end ? mt - removed : mt,
      };
    });
  api.replace({ text, mentions });
}

function ensurePlanMention(composer: unknown): void {
  const api = composer as unknown as PlanAwareComposer;
  const draft = api?.draft;
  if (!draft || typeof api.replace !== "function") return;
  if (hasPlanCommandMention(draft)) return;
  const mention = planCommandMention();
  const mentions = draft.mentions ?? [];
  if (/^\/plan(?:\s|$)/u.test(draft.text)) {
    api.replace({ text: draft.text, mentions: [mention, ...mentions] });
    return;
  }
  const prefix = "/plan ";
  const shift = prefix.length;
  api.replace({
    text: `${prefix}${draft.text}`,
    mentions: [
      mention,
      ...mentions.map((entry) => ({
        ...entry,
        from: Number(entry.from ?? 0) + shift,
        to: Number(entry.to ?? 0) + shift,
      })),
    ],
  });
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function aksModeLabel(mode: string, role: string | null): string {
  if (mode === "strategist") return "AKS: orchestrator · strategist";
  if (mode === "orchestrator") return "AKS: orchestrator";
  if (mode === "worker") return `AKS: worker · ${role ?? DEFAULT_WORKER_ROLE}`;
  return "AKS: off";
}

function aksModeDescription(mode: string, role: string | null): string {
  if (mode === "strategist") {
    return "Роль стратега в режиме оркестратора: направление, ценность, стратегии, планы, циклы, решения и оркестрация worker-диалогов";
  }
  if (mode === "orchestrator") {
    return "Режим оркестратора: задачи, гейты, проектные навыки, worker-диалоги BB и роль стратега";
  }
  if (mode === "worker") {
    return `Worker-диалог (${role ?? DEFAULT_WORKER_ROLE}): только инструменты и обязанности этой роли, без оркестрации`;
  }
  return "Обычный BB-агент: доступна только память AKS, задачи и гейты не создаются";
}

type ComposerProjectState = ThreadState["project"];

type ProjectReadiness = {
  adopted: boolean;
  ready: boolean;
};

function projectReadiness(project: ComposerProjectState): ProjectReadiness {
  const quality = project?.quality;
  const gates = quality?.gates ?? {};
  const gatesReady = Boolean(quality?.hasQualityFile && gates.tdd && gates.dor && gates.dod);
  const adopted = Boolean(quality?.adopted);
  return { adopted, ready: adopted && gatesReady };
}

function reportModeError(cause: unknown, fallbackMessage: string): void {
  const message = errorMessage(cause);
  experimental_showErrorToast({
    error: cause instanceof Error ? cause : new Error(message),
    fallbackMessage,
  });
}

function useAksComposerMode(): {
  mode: string;
  role: string | null;
  readOnlyMode: string | null;
  project: ComposerProjectState;
  applyMode: (mode: AksThreadMode, role?: WorkerRoleOption) => void;
} {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const scope = composer.scope;
  const threadId = composerThreadId(scope);
  const projectId = composerProjectId(scope);
  const isNewThread = scope.kind === "new-thread";
  const intentId = composerIntentId(composer);
  const pendingModeSupported = composerSupportsSubmissionData(composer);
  const [mode, setMode] = useState<string>("off");
  const [role, setRole] = useState<string | null>(null);
  const [readOnlyMode, setReadOnlyMode] = useState<string | null>(null);
  const [project, setProject] = useState<ComposerProjectState>(null);

  const load = useCallback(() => {
    if (threadId) {
      rpc.call("aks_thread_state", { threadId }).then((state) => {
        setMode(state.mode);
        setRole(state.role);
        setReadOnlyMode(state.readOnlyMode ?? null);
        setProject(state.project);
      }, () => { /* mode indicator is best effort */ });
      return;
    }
    if (projectId) {
      rpc.call("project_state", { projectId }).then((next) => {
        setProject(next);
      }, () => { /* project readiness is best effort */ });
    }
    if (isNewThread && projectId && intentId && pendingModeSupported) {
      rpc.call("aks_thread_pending_state", { projectId, intentId }).then((pending) => {
        setMode(pending.mode);
        setRole(pending.role);
        setReadOnlyMode(null);
      }, () => {
        setMode("off");
        setRole(null);
        setReadOnlyMode(null);
      });
      return;
    }
    setMode("off");
    setRole(null);
    setReadOnlyMode(null);
  }, [intentId, isNewThread, pendingModeSupported, projectId, rpc, threadId]);

  useEffect(() => {
    load();
  }, [load]);

  const api = composer as unknown as PlanAwareComposer;
  const draft = api.draft;
  const draftText = draft?.text ?? "";
  const planMentionPresent = draft ? hasPlanCommandMention(draft) : false;
  const providerId = composerProviderId(composer);
  const needsPlan = modeNeedsPlan(mode, role, { providerId, readOnlyMode });
  useEffect(() => {
    if (needsPlan) ensurePlanMention(composer);
    else removePlanMention(composer);
  }, [composer, draftText, needsPlan, planMentionPresent, providerId]);

  useEffect(() => {
    if (typeof api.experimental_setSubmissionData !== "function") return;
    if (isNewThread && projectId && intentId && mode !== "off") {
      api.experimental_setSubmissionData({ intentId });
    } else {
      api.experimental_setSubmissionData(null);
    }
  }, [composer, intentId, isNewThread, mode, projectId]);

  useEffect(() => {
    if (!isNewThread || !projectId || !intentId || !pendingModeSupported) return;
    if (typeof api.onSubmitted !== "function") return;
    return api.onSubmitted((event?: { pluginSubmission?: { pluginId?: string; data?: unknown } }) => {
      const submission = event?.pluginSubmission;
      if (!submission || submission.pluginId !== "aks") return;
      const data = submission.data && typeof submission.data === "object" && !Array.isArray(submission.data)
        ? submission.data as Record<string, unknown>
        : null;
      if (data?.intentId !== intentId) return;
      setMode("off");
      setRole(null);
      void rpc.call("aks_thread_pending_mode", {
        projectId,
        mode: "off",
        intentId,
      }).catch(() => { /* clearing a spent pending mode is best effort */ });
    });
  }, [composer, intentId, isNewThread, pendingModeSupported, projectId, rpc]);

  useRealtime("aks-thread-state", () => {
    load();
  });

  const applyModeDefault = async (nextMode: AksThreadMode, nextRole: string | null) => {
    const modeDefaults = parseModeDefaults(project?.modeDefaults);
    const profile = nextMode === "worker" ? workerDefaultKey(nextRole) : null;
    const configured = (profile ? modeDefaults[profile] : undefined) ?? modeDefaults[nextMode];
    if (!configured) return;
    if (typeof api.setSelection !== "function") throw new Error("эта версия BB не поддерживает выбор модели через composer");
    const selection: Record<string, unknown> = {
      model: configured.model,
      reasoningLevel: configured.reasoningLevel,
    };
    if (configured.serviceTier) selection.serviceTier = configured.serviceTier;
    if (!threadId) {
      selection.providerId = configured.providerId;
    } else {
      const currentProviderId = api.selection?.providerId;
      if (!currentProviderId || currentProviderId !== configured.providerId) return;
    }
    await api.setSelection(selection);
  };

  const applyMode = (nextMode: AksThreadMode, nextRole?: WorkerRoleOption) => {
    const workerRole = nextMode === "worker"
      ? (nextRole ?? (role as WorkerRoleOption | null) ?? DEFAULT_WORKER_ROLE)
      : undefined;
    if (!threadId && !pendingModeSupported) {
      reportModeError(
        new Error("Выбор режима AKS до создания диалога недоступен в этой версии BB"),
        "Выбор режима AKS до создания диалога недоступен: создайте диалог и выберите режим в панели AKS этого диалога.",
      );
      return;
    }
    if (!threadId && !projectId) {
      reportModeError(new Error("Не выбран проект для нового диалога"), "Не выбран проект для нового диалога");
      return;
    }
    const run = async () => {
      try {
        let nextReadOnlyMode: string | null = readOnlyMode;
        if (threadId) {
          const result = await rpc.call("aks_thread_mode", {
            threadId,
            mode: nextMode,
            ...(workerRole ? { role: workerRole } : {}),
          });
          setMode(result.state.mode);
          setRole(result.state.role);
          nextReadOnlyMode = result.state.readOnlyMode ?? null;
          setReadOnlyMode(nextReadOnlyMode);
          setProject(result.state.project);
        } else if (projectId) {
          const result = await rpc.call("aks_thread_pending_mode", {
            projectId,
            mode: nextMode,
            ...(workerRole ? { role: workerRole } : {}),
            ...(intentId ? { intentId } : {}),
          });
          setMode(result.state.mode);
          setRole(result.state.role);
          if (intentId && pendingModeSupported) {
            api.experimental_setSubmissionData?.(nextMode === "off" ? null : { intentId });
          }
        }
        const effectiveRole = nextMode === "worker" ? (workerRole ?? role) : null;
        try {
          await applyModeDefault(nextMode, effectiveRole);
        } catch (cause) {
          reportModeError(
            cause,
            `Режим изменён, но модель по умолчанию не применена: ${errorMessage(cause)}`,
          );
        }
        const needsPlan = modeNeedsPlan(nextMode, effectiveRole, {
          providerId: composerProviderId(composer),
          readOnlyMode: nextReadOnlyMode,
        });
        if (needsPlan) ensurePlanMention(composer);
        else removePlanMention(composer);
      } catch (cause) {
        reportModeError(cause, errorMessage(cause));
      }
    };
    void run();
  };

  return { mode, role, readOnlyMode, project, applyMode };
}

type ModeTone = "off" | "ready" | "orchestrator" | "worker";

const MODE_TONES: Record<ModeTone, {
  icon: string;
  dot: string;
  active: string;
  menuFocus: string;
}> = {
  off: {
    icon: "text-muted-foreground",
    dot: "bg-muted-foreground/50",
    active: "border-border bg-background/60 text-muted-foreground hover:border-primary/40 hover:text-foreground",
    menuFocus: "focus:bg-state-active",
  },
  ready: {
    icon: "text-sky-500",
    dot: "bg-sky-400",
    active: "border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300",
    menuFocus: "focus:bg-sky-500/10",
  },
  orchestrator: {
    icon: "text-emerald-500",
    dot: "bg-emerald-500",
    active: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300",
    menuFocus: "focus:bg-emerald-500/10",
  },
  worker: {
    icon: "text-amber-500",
    dot: "bg-amber-400",
    active: "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300",
    menuFocus: "focus:bg-amber-500/10",
  },
};

function modeTone(mode: string, readiness: ProjectReadiness): ModeTone {
  if (mode === "worker") return "worker";
  if (mode === "orchestrator" || mode === "strategist") return "orchestrator";
  return readiness.ready ? "ready" : "off";
}

type OrchestratorRoleOption = "orchestrator" | "strategist";

const MODE_MENU_OPTIONS: ReadonlyArray<{
  value: "off";
  label: string;
  hint: string;
}> = [
  { value: "off", label: "off", hint: "Обычный BB-агент: только память AKS" },
];

const ORCHESTRATOR_ROLE_OPTIONS: ReadonlyArray<{
  value: OrchestratorRoleOption;
  label: string;
  hint: string;
}> = [
  { value: "orchestrator", label: "orchestrator", hint: "Цикл задач, worker-диалоги и гейты" },
  { value: "strategist", label: "strategist", hint: "Стратегия, планы и решения" },
];

const WORKER_ROLE_HINTS: Record<WorkerRoleOption, string> = {
  planner: "План, DoR и граф задач",
  "test-writer": "Падающий RED-тест",
  implementer: "Минимальный код до GREEN",
  verifier: "Независимая проверка и вердикт",
  researcher: "Read-only исследование проекта",
};

function projectStatusText(project: ComposerProjectState, readiness: ProjectReadiness): string {
  if (!project) return "Проект не определён — откройте AKS Memory";
  if (readiness.ready) return "AKS внедрён в проект и готов к работе";
  if (readiness.adopted) return "AKS внедрён, но проверки не настроены";
  return "AKS пока не внедрён в проект";
}

function AksModeMenu() {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const { mode, role, project, applyMode } = useAksComposerMode();
  const scope = composer.scope;
  const threadId = composerThreadId(scope);
  const isNewThread = scope.kind === "new-thread";
  const pendingModeSupported = composerSupportsSubmissionData(composer);
  const modesEnabled = !isNewThread || pendingModeSupported;
  const readiness = projectReadiness(project);
  const indicator = modeTone(mode, readiness);
  const tone = MODE_TONES[indicator];
  const active = mode !== "off";
  const label = aksModeLabel(mode, role);
  const description = mode === "worker"
    ? `AKS: worker, роль ${role ?? DEFAULT_WORKER_ROLE}`
    : aksModeLabel(mode, role);
  const activeOrchestratorRole: OrchestratorRoleOption | null = mode === "orchestrator" || mode === "strategist"
    ? mode
    : null;
  const activeWorkerRole = mode === "worker" ? (role ?? DEFAULT_WORKER_ROLE) : null;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-aks-mode={mode}
          aria-label={`${description}. Открыть меню режимов AKS`}
          title={`${description}. ${aksModeDescription(mode, role)}`}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-md border text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS,
            active ? tone.active : MODE_TONES.off.active,
          )}
        >
          <span
            aria-hidden
            data-aks-indicator={indicator}
            className={cn("inline-flex shrink-0", tone.icon)}
          >
            <Icon name="Brain" className="size-4" />
          </span>
          {label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side={threadId ? "bottom" : "top"}
        sideOffset={6}
        aria-label="Режим AKS"
        data-aks-mode-menu=""
        className="w-64"
      >
        <DropdownMenuLabel>Режим диалога</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => applyMode(value as AksThreadMode)}
        >
          {MODE_MENU_OPTIONS.map((option) => {
            const optionTone = modeTone(option.value, readiness);
            const selected = mode === option.value;
            return (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                disabled={!modesEnabled}
                className={cn(selected && MODE_TONES[optionTone].menuFocus)}
              >
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", MODE_TONES[optionTone].dot)}
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{option.label}</span>
                  <span className="text-[11px] font-normal text-muted-foreground">{option.hint}</span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              disabled={!modesEnabled}
              className={cn(activeOrchestratorRole && MODE_TONES.orchestrator.menuFocus)}
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", MODE_TONES.orchestrator.dot)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">orchestrator</span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {activeOrchestratorRole
                    ? `Роль: ${activeOrchestratorRole}`
                    : "Задачи, worker-диалоги и стратегия"}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label="Роль оркестратора" className="w-64">
              <DropdownMenuLabel>Роль оркестратора</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={activeOrchestratorRole ?? ""}
                onValueChange={(value) => applyMode(value as OrchestratorRoleOption)}
              >
                {ORCHESTRATOR_ROLE_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    className={cn(
                      activeOrchestratorRole === option.value && MODE_TONES.orchestrator.menuFocus,
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-1.5 shrink-0 rounded-full", MODE_TONES.orchestrator.dot)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-medium">{option.label}</span>
                      <span className="text-[11px] font-normal text-muted-foreground">
                        {option.hint}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              disabled={!modesEnabled}
              className={cn(activeWorkerRole && MODE_TONES.worker.menuFocus)}
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", MODE_TONES.worker.dot)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">worker</span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {activeWorkerRole ? `Роль: ${activeWorkerRole}` : "Дочерний диалог с ролью"}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label="Роль worker" className="w-56">
              <DropdownMenuLabel>Роль worker</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={activeWorkerRole ?? ""}
                onValueChange={(value) => applyMode("worker", value as WorkerRoleOption)}
              >
                {WORKER_ROLE_OPTIONS.map((workerRole) => (
                  <DropdownMenuRadioItem
                    key={workerRole}
                    value={workerRole}
                    className={cn(
                      activeWorkerRole === workerRole && MODE_TONES.worker.menuFocus,
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-1.5 shrink-0 rounded-full", MODE_TONES.worker.dot)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-medium">{workerRole}</span>
                      <span className="text-[11px] font-normal text-muted-foreground">
                        {WORKER_ROLE_HINTS[workerRole]}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {modesEnabled ? (
          <p
            data-aks-project-status=""
            className="px-2 py-1 text-[11px] leading-snug text-muted-foreground"
          >
            {projectStatusText(project, readiness)}
          </p>
        ) : (
          <p
            role="status"
            data-aks-pending-unavailable=""
            className="px-2 py-1 text-[11px] leading-snug text-amber-700 dark:text-amber-300"
          >
            Выбор режима AKS до создания диалога недоступен в этой версии BB: новый диалог стартует как off.
          </p>
        )}
        <DropdownMenuItem
          onSelect={() => navigate.toPluginPanel("status", { experimental_search: "tab=modes" })}
        >
          <Icon name="Brain" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          Открыть в AKS Memory
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useAksThreadState(threadId: string): ThreadState | null {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<ThreadState | null>(null);
  const load = useCallback(() => {
    if (!threadId) {
      setState(null);
      return;
    }
    rpc.call("aks_thread_state", { threadId }).then((next) => {
      setState(next);
    }, () => {
      setState(null);
    });
  }, [rpc, threadId]);
  useEffect(() => {
    load();
  }, [load]);
  useRealtime("aks-thread-state", () => {
    load();
  });
  return state;
}

function AksThreadHeaderTitle({ threadId }: { threadId: string }) {
  const state = useAksThreadState(threadId);
  const threadState = useThread(threadId);
  if (threadState.status !== "ready") return null;
  const title = threadDisplayTitle(threadState.thread);
  const mode = state?.mode ?? "off";
  const active = mode !== "off";
  const role = state?.role ?? DEFAULT_WORKER_ROLE;
  const roleLabel = mode === "worker" ? role : mode;
  const description = mode === "worker"
    ? `Роль AKS: ${role}`
    : mode === "strategist"
      ? "Роль AKS: strategist (режим orchestrator)"
      : `Режим AKS: ${mode}`;
  const badgeClasses = mode === "worker"
    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ThreadTitleText title={title} />
      {active ? (
        <span
          role="status"
          aria-label={description}
          title={state?.taskId ? `${description} · ${state.taskId}` : description}
          data-aks-thread-role={mode}
          data-aks-thread-role-value={mode === "worker" ? role : undefined}
          className={cn(
            "inline-flex shrink-0 items-center rounded-md border px-2 py-1 text-xs font-medium",
            badgeClasses,
          )}
        >
          {roleLabel}
        </span>
      ) : null}
    </span>
  );
}

function AksComposerAction() {
  return <AksModeMenu />;
}

function AksComposerBanner() {
  const composer = useComposer();
  if (composer.layout !== "compact") return null;
  return (
    <div className="flex min-h-7 items-center" data-aks-banner="">
      <AksModeMenu />
    </div>
  );
}

function ModeSettingsSection() {
  const navigate = useBbNavigate();
  return (
    <div className="flex justify-end">
      <Button
        size="sm"
        variant="outline"
        onClick={() => navigate.toPluginPanel("status", { experimental_search: "tab=modes" })}
      >
        Открыть в AKS Memory
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "aks-status",
    title: "AKS Memory",
    icon: "Brain",
    path: "status",
    component: AKSApp,
  });
  app.slots.settingsSection({
    id: "mode-defaults",
    title: "Режимы диалога",
    description: "Модели по умолчанию для режимов и справка.",
    component: ModeSettingsSection,
  });
  app.slots.experimental_threadHeaderTitle({
    id: "aks-thread-title",
    component: AksThreadHeaderTitle,
  });
  app.contentScripts.register({
    id: "native-project-settings",
    mount: () => mountNativeProjectSettings(),
  });
  app.composer.customize({
    id: "aks-workflow",
    scopes: ["thread", "new-thread", "queued-message"],
    actions: [{ id: "aks", component: AksComposerAction }],
    banners: [{ id: "aks-compact", chrome: "bare", component: AksComposerBanner }],
  });
});
