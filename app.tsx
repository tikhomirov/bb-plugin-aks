import { AKSApp } from "./components/panel";
import { mountNativeProjectSettings } from "./components/native-project-settings";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import {
  definePluginApp,
  experimental_FileLink as FileLink,
  experimental_ProviderModelPicker as ProviderModelPicker,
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
  PendingThreadModeState,
  PlanningState,
  PluginSettingsValues,
  ProjectState,
  rpcContract,
  SemanticStatus,
  ThreadState,
  TrackerConflictsData,
  TrackerNumbering,
  TrackerStatusData,
} from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { DEFAULT_WORKER_ROLE, requiresPlanMode } from "./lib/role-policy";

import { tabMeta, type TabId } from "./components/navigation";
import { SearchableSelect } from "./components/searchable-select";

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

type Tone = "neutral" | "success" | "info" | "warn" | "danger" | "violet";

const TONE_CLASSES: Record<Tone, string> = {
  neutral: "border-border bg-muted/60 text-muted-foreground",
  success: "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  info: "border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  warn: "border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
  violet: "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400",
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

const THREAD_MODE_HELP: Array<{
  id: AksThreadMode;
  tone: Tone;
  tagline: string;
  readOnly?: boolean;
  points: string[];
  roles?: Array<{ id: string; readOnly?: boolean; summary: string }>;
}> = [
  {
    id: "off",
    tone: "neutral",
    tagline: "обычный BB-агент",
    points: [
      "Только память AKS: aks_recall, aks_remember, aks_get, aks_history, aks_skills.",
      "Без цикла задач, ролей и worker-диалогов.",
      "Код и файлы доступны как в обычном BB-агенте.",
      "Переход в orchestrator: /aks или «используй AKS».",
    ],
  },
  {
    id: "strategist",
    tone: "violet",
    tagline: "направление и стратегия",
    points: [
      "Ценность, стратегии, планы, циклы, метрики и guardrails: aks_strategy, aks_plan, aks_cycle, aks_decision.",
      "Blocking-решения блокируют старт и разблокировку задач.",
      "Может запускать worker-диалоги для декомпозиции и проверки направления.",
      "Plan mode не навязывается: режим BB выбирает пользователь, делегирование остаётся предпочтительным.",
      "Отличие от orchestrator: определяет «зачем и что делать», а не исполняет конкретные задачи.",
    ],
  },
  {
    id: "orchestrator",
    tone: "success",
    tagline: "цикл задач и worker-диалоги",
    points: [
      "DoR, роли, worker-диалоги и закрытие задач: aks_project_status, aks_task_start, aks_task_set_dor, aks_task_assign, aks_spawn_worker, aks_worker_*, aks_task_done, aks_retro.",
      "Предпочитает делегировать реализацию ролям; Plan mode не навязывается и не блокирует работу в выбранном режиме BB.",
      "Проверяет доказательства на текущей ревизии и закрывает только после гейтов TDD/DoR/DoD.",
      "Отличие от strategist: исполняет задачи в выбранном направлении, а не задаёт продуктовую стратегию.",
    ],
  },
  {
    id: "worker",
    tone: "warn",
    tagline: "дочерний диалог с ролью",
    points: [
      "Запускается оркестратором через aks_spawn_worker или открывается в режиме worker.",
      "Работает только с назначенной задачей из aksTaskId; без оркестрации, субагентов и фоновых процессов.",
      "Роль по умолчанию — implementer.",
    ],
    roles: [
      { id: "planner", readOnly: true, summary: "Строит план и граф задач, заполняет DoR и план тестов." },
      { id: "test-writer", summary: "Пишет падающий RED-тест и фиксирует реальный прогон." },
      { id: "implementer", summary: "Делает минимальное изменение под GREEN, запускает проверки, ведёт отчёт." },
      { id: "verifier", readOnly: true, summary: "Независимо проверяет задачу на той же ревизии и выносит вердикт." },
      { id: "researcher", readOnly: true, summary: "Read-only исследование проекта: факты, риски и рекомендации." },
    ],
  },
];

function Badge({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
  title?: string;
}) {
  return (
    <span title={title} className={cn(
      "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium",
      TONE_CLASSES[tone],
      className,
    )}>
      {children}
    </span>
  );
}

function HoverTip({
  label,
  children,
  focusable = true,
  className,
}: {
  label: string;
  children: ReactNode;
  focusable?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const update = () => {
      const anchor = anchorRef.current;
      const tip = tipRef.current;
      if (!anchor || !tip) return;
      const anchorRect = anchor.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const gap = 6;
      const margin = 8;
      // A portal tooltip is not clipped by the popup or panel it belongs to,
      // so keep it inside the viewport instead of the trigger's container.
      const fitsBelow = anchorRect.bottom + gap + tipRect.height <= viewportHeight - margin;
      const top = fitsBelow
        ? anchorRect.bottom + gap
        : Math.max(margin, anchorRect.top - gap - tipRect.height);
      const left = Math.min(
        Math.max(margin, anchorRect.left),
        Math.max(margin, viewportWidth - tipRect.width - margin),
      );
      setStyle({ position: "fixed", top, left, zIndex: 80 });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (anchorRef.current && resizeObserver) resizeObserver.observe(anchorRef.current);
    if (tipRef.current && resizeObserver) resizeObserver.observe(tipRef.current);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      resizeObserver?.disconnect();
    };
  }, [open]);

  return (
    <span
      ref={anchorRef}
      className={cn("relative inline-flex cursor-default", className)}
      {...(focusable ? { tabIndex: 0 } : {})}
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      {children}
      {open
        ? createPortal(
            <span
              ref={tipRef}
              role="tooltip"
              id={id}
              style={style ?? { position: "fixed", visibility: "hidden" }}
              className="pointer-events-none z-50 block w-max max-w-72 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-normal leading-snug text-foreground shadow-md"
            >
              {label}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

function taskTone(status: string): Tone {
  if (status === "done") return "success";
  if (status === "in_progress") return "info";
  if (status === "blocked") return "warn";
  if (status === "not_done" || status === "cancelled") return "danger";
  return "neutral";
}

function memoryTone(status: string): Tone {
  if (status === "active") return "success";
  if (status === "proposed") return "info";
  if (status === "disputed") return "danger";
  return "neutral";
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

const GATE_TOOLTIPS = {
  tdd: "TDD — сначала падающий тест, потом код",
  dor: "DoR — до старта есть цель, критерии приёмки и план тестов",
  dod: "DoD — перед закрытием пройдены тесты нужных типов, mutation и статанализ, готов отчёт и есть независимая проверка",
} as const;

function projectFileTarget(hostId: string | null | undefined, path: string | null | undefined) {
  if (!hostId || !path) return null;
  return { kind: "host" as const, hostId, path };
}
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
  if (mode === "strategist") return "AKS: strategist";
  if (mode === "orchestrator") return "AKS: orchestrator";
  if (mode === "worker") return `AKS: worker · ${role ?? DEFAULT_WORKER_ROLE}`;
  return "AKS: off";
}

function aksModeDescription(mode: string, role: string | null): string {
  if (mode === "strategist") {
    return "Режим стратега: направление, ценность, стратегии, планы, циклы, решения и оркестрация worker-диалогов";
  }
  if (mode === "orchestrator") {
    return "Режим оркестратора: задачи, гейты, проектные навыки и worker-диалоги BB";
  }
  if (mode === "worker") {
    return `Worker-диалог (${role ?? DEFAULT_WORKER_ROLE}): только инструменты и обязанности этой роли, без оркестрации`;
  }
  return "Обычный BB-агент: доступна только память AKS, задачи и гейты не создаются";
}

function modeNotice(mode: AksThreadMode, role: string | null, forNewThread: boolean): string {
  const label = mode === "worker" ? `worker: ${role ?? DEFAULT_WORKER_ROLE}` : mode;
  return forNewThread
    ? `Режим нового диалога: ${label}. Применится к первому сообщению.`
    : `Режим диалога: ${label}. Изменение применится к следующему сообщению.`;
}

function useAksComposerMode(): { mode: string; role: string | null; readOnlyMode: string | null } {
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

  const load = useCallback(() => {
    if (threadId) {
      rpc.call("aks_thread_state", { threadId }).then((state) => {
        setMode(state.mode);
        setRole(state.role);
        setReadOnlyMode(state.readOnlyMode ?? null);
      }, () => { /* mode indicator is best effort */ });
      return;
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
    const api = composer as unknown as PlanAwareComposer;
    if (typeof api.experimental_setSubmissionData !== "function") return;
    if (isNewThread && projectId && intentId && mode !== "off") {
      api.experimental_setSubmissionData({ intentId });
    } else {
      api.experimental_setSubmissionData(null);
    }
  }, [composer, intentId, isNewThread, mode, projectId]);

  useEffect(() => {
    if (!isNewThread || !projectId || !intentId || !pendingModeSupported) return;
    const api = composer as unknown as PlanAwareComposer;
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

  return { mode, role, readOnlyMode };
}

function AksComposerChip({
  mode,
  role,
  onClick,
}: {
  mode: string;
  role: string | null;
  onClick: () => void;
}) {
  const active = mode !== "off";
  const label = aksModeLabel(mode, role);
  const description = mode === "worker"
    ? `AKS: worker, роль ${role ?? DEFAULT_WORKER_ROLE}`
    : `AKS: ${mode}`;
  const indicatorTone = mode === "strategist"
    ? "bg-violet-400"
    : mode === "orchestrator"
      ? "bg-emerald-500"
      : mode === "worker"
        ? "bg-amber-400"
        : "bg-muted-foreground/50";
  const activeClasses = mode === "worker"
    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
    : mode === "strategist"
      ? "border-violet-500/40 bg-violet-500/10 text-violet-700 hover:bg-violet-500/15 dark:text-violet-300"
      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300";
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={`${description}. Открыть панель AKS`}
      title={`${description}. ${aksModeDescription(mode, role)}`}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
        active
          ? activeClasses
          : "border-border bg-background/60 text-muted-foreground hover:border-primary/40 hover:text-foreground",
      )}
      onClick={onClick}
    >
      <span
        aria-hidden
        data-aks-indicator={mode}
        title={description}
        className={cn("size-1.5 rounded-full", indicatorTone)}
      />
      {label}
    </button>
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
    : `Режим AKS: ${mode}`;
  const badgeClasses = mode === "worker"
    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
    : mode === "strategist"
      ? "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300"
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
  const composer = useComposer();
  const { mode, role } = useAksComposerMode();
  return (
    <AksComposerChip
      mode={mode}
      role={role}
      onClick={() => {
        composer.experimental_openPopup("aks-panel");
      }}
    />
  );
}

function AksComposerBanner() {
  const composer = useComposer();
  const { mode, role } = useAksComposerMode();
  if (composer.layout !== "compact") return null;
  return (
    <div className="flex min-h-7 items-center" data-aks-banner="">
      <AksComposerChip
        mode={mode}
        role={role}
        onClick={() => {
          composer.experimental_openPopup("aks-panel");
        }}
      />
    </div>
  );
}

function AnchoredComposerMenu({
  open,
  anchorRef,
  label,
  menuId,
  widthClass,
  children,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLDivElement | null>;
  label: string;
  menuId: "worker";
  widthClass: string;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const update = () => {
      const anchor = anchorRef.current;
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const anchorRect = anchor.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const gap = 4;
      const margin = 8;
      const fitsBelow = anchorRect.bottom + gap + menuRect.height <= viewportHeight - margin;
      const top = fitsBelow
        ? anchorRect.bottom + gap
        : Math.max(margin, anchorRect.top - gap - menuRect.height);
      const left = Math.min(
        Math.max(margin, anchorRect.right - menuRect.width),
        Math.max(margin, viewportWidth - menuRect.width - margin),
      );
      setStyle({ position: "fixed", top, left, zIndex: 80 });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(update);
    if (anchorRef.current && resizeObserver) resizeObserver.observe(anchorRef.current);
    if (menuRef.current && resizeObserver) resizeObserver.observe(menuRef.current);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      resizeObserver?.disconnect();
    };
  }, [anchorRef, open]);

  if (!open) return null;
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      data-aks-role-menu={menuId}
      style={style ?? { position: "fixed", visibility: "hidden" }}
      className={cn(
        "overflow-hidden rounded-md border border-border bg-background p-1 text-xs text-foreground shadow-md",
        widthClass,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

function AksPanel() {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const scope = composer.scope;
  const threadId = composerThreadId(scope);
  const projectId = composerProjectId(scope);
  const intentId = composerIntentId(composer);
  const isNewThread = !threadId;
  const pendingModeSupported = composerSupportsSubmissionData(composer);
  const [state, setState] = useState<ThreadState | null>(null);
  const [pending, setPending] = useState<PendingThreadModeState | null>(null);
  const [projectState, setProjectState] = useState<ProjectState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [workerMenuOpen, setWorkerMenuOpen] = useState(false);
  const workerMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!workerMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const targetElement = target instanceof Element ? target : null;
      const inWorkerMenu = Boolean(targetElement?.closest("[data-aks-role-menu='worker']"));
      if (workerMenuRef.current && !workerMenuRef.current.contains(target) && !inWorkerMenu) {
        setWorkerMenuOpen(false);
      }

    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setWorkerMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [workerMenuOpen]);

  const load = useCallback(() => {
    setError(null);
    if (threadId) {
      setLoading(true);
      rpc.call("aks_thread_state", { threadId }).then((next) => {
        setState(next);
      }, (cause: unknown) => {
        setError(errorMessage(cause));
      }).finally(() => setLoading(false));
      return;
    }
    if (projectId) {
      setLoading(true);
      if (!pendingModeSupported) {
        setPending(null);
        rpc.call("project_state", { projectId }).then((next) => {
          setProjectState(next);
        }, (cause: unknown) => {
          setError(errorMessage(cause));
        }).finally(() => setLoading(false));
        return;
      }
      void Promise.allSettled([
        rpc.call("project_state", { projectId }),
        rpc.call("aks_thread_pending_state", {
          projectId,
          ...(intentId ? { intentId } : {}),
        }),
      ]).then(([projectResult, pendingResult]) => {
        if (projectResult.status === "fulfilled") {
          setProjectState(projectResult.value);
        } else {
          setError(errorMessage(projectResult.reason));
        }
        setPending(pendingResult.status === "fulfilled"
          ? pendingResult.value
          : { projectId, mode: "off", role: null, updatedAt: null });
      }).finally(() => setLoading(false));
      return;
    }
    setLoading(false);
  }, [intentId, pendingModeSupported, projectId, rpc, threadId]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime("aks-thread-state", () => {
    if (threadId) {
      void load();
      return;
    }
    if (projectId && pendingModeSupported) {
      rpc.call("aks_thread_pending_state", {
        projectId,
        ...(intentId ? { intentId } : {}),
      }).then((next) => {
        setPending(next);
      }, () => { /* pending mode is best effort */ });
    }
  });

  const currentMode: AksThreadMode = threadId
    ? ((state?.mode as AksThreadMode | undefined) ?? "off")
    : ((pending?.mode as AksThreadMode | undefined) ?? "off");
  const currentRole = threadId ? (state?.role ?? null) : (pending?.role ?? null);
  const active = currentMode !== "off";
  const project = state?.project ?? projectState;
  const modeDefaults = parseModeDefaults(project?.modeDefaults);

  const applyModeDefault = async (mode: AksThreadMode, role: string | null) => {
    const profile = mode === "worker" ? workerDefaultKey(role) : null;
    const configured = (profile ? modeDefaults[profile] : undefined) ?? modeDefaults[mode];
    if (!configured) return;
    const api = composer as unknown as PlanAwareComposer;
    if (typeof api.setSelection !== "function") throw new Error("эта версия BB не поддерживает выбор модели через composer");
    const selection: Record<string, unknown> = {
      model: configured.model,
      reasoningLevel: configured.reasoningLevel,
    };
    if (configured.serviceTier) selection.serviceTier = configured.serviceTier;
    if (isNewThread) {
      selection.providerId = configured.providerId;
    } else {
      const currentProviderId = api.selection?.providerId;
      if (!currentProviderId || currentProviderId !== configured.providerId) {
        return;
      }
    }
    await api.setSelection(selection);
  };

  const applyMode = (mode: AksThreadMode, role?: WorkerRoleOption) => {
    setWorkerMenuOpen(false);
    setBusy(true);
    setNotice(null);
    setError(null);
    const workerRole = mode === "worker"
      ? (role ?? (currentRole as WorkerRoleOption | null) ?? DEFAULT_WORKER_ROLE)
      : undefined;
    if (!threadId && !pendingModeSupported) {
      setBusy(false);
      setError("Выбор режима AKS до создания диалога недоступен в этой версии BB: создайте диалог и выберите режим в панели AKS этого диалога.");
      return;
    }
    if (!threadId && !projectId) {
      setBusy(false);
      setError("Не выбран проект для нового диалога");
      return;
    }
    const run = async () => {
      try {
        let nextReadOnlyMode: string | null = null;
        if (threadId) {
          const result = await rpc.call("aks_thread_mode", {
            threadId,
            mode,
            ...(workerRole ? { role: workerRole } : {}),
          });
          setState(result.state);
          nextReadOnlyMode = result.state.readOnlyMode ?? null;
        } else if (projectId) {
          const result = await rpc.call("aks_thread_pending_mode", {
            projectId,
            mode,
            ...(workerRole ? { role: workerRole } : {}),
            ...(intentId ? { intentId } : {}),
          });
          setPending(result.state);
          const api = composer as unknown as PlanAwareComposer;
          if (intentId && pendingModeSupported) {
            api.experimental_setSubmissionData?.(mode === "off" ? null : { intentId });
          }
        }
        const effectiveRole = mode === "worker" ? (workerRole ?? currentRole) : null;
        try {
          await applyModeDefault(mode, effectiveRole);
        } catch (cause) {
          setError(`Режим изменён, но модель по умолчанию не применена: ${errorMessage(cause)}`);
        }
        const needsPlan = modeNeedsPlan(mode, effectiveRole, {
          providerId: composerProviderId(composer),
          readOnlyMode: nextReadOnlyMode,
        });
        const readOnlyRequired = requiresPlanMode({ mode: mode as AksThreadMode, role: effectiveRole });
        if (needsPlan) ensurePlanMention(composer);
        else removePlanMention(composer);
        const readOnlyHint = readOnlyRequired
          ? (needsPlan
            ? " Режим read-only: /plan добавляется автоматически."
            : " Режим read-only: используется Plan mode сессии OpenCode.")
          : "";
        setNotice(`${modeNotice(mode, workerRole ? workerRole : currentRole, isNewThread)}${readOnlyHint}`);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setBusy(false);
      }
    };
    void run();
  };

  const duplicates = project?.duplicates ?? [];
  const hasDuplicates = duplicates.length > 0;
  const [fixPreview, setFixPreview] = useState<string | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  const previewFixDuplicate = () => {
    if (!project?.bbProjectId) return;
    setFixBusy(true);
    setNotice(null);
    setError(null);
    rpc.call("projects_binding", {
      action: "dedupe",
      projectId: project.bbProjectId,
      dryRun: true,
    }).then((result) => {
      if (!result.ok) {
        setError(result.message || "Не удалось проверить перенос");
        return;
      }
      setFixPreview(result.message);
    }, (cause: unknown) => {
      setError(errorMessage(cause));
    }).finally(() => setFixBusy(false));
  };

  const confirmFixDuplicate = () => {
    if (!project?.bbProjectId) return;
    setFixBusy(true);
    setNotice(null);
    setError(null);
    rpc.call("projects_binding", {
      action: "dedupe",
      projectId: project.bbProjectId,
    }).then((result) => {
      if (!result.ok) {
        setError(result.message || "Не удалось убрать дубль");
        return;
      }
      setNotice(result.message || "Дубль убран");
      setFixPreview(null);
      load();
    }, (cause: unknown) => {
      setError(errorMessage(cause));
    }).finally(() => setFixBusy(false));
  };

  const adoptProject = () => {
    const targetProjectId = project?.bbProjectId ?? project?.id ?? projectId;
    if (!targetProjectId) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    rpc.call("project_adopt", {
      projectId: targetProjectId,
      ...(threadId ? { threadId } : {}),
    }).then((result) => {
      if (result.ok) {
        setNotice(result.message);
        load();
      } else {
        setError(result.message || "Не удалось внедрить AKS в проект");
      }
    }, (cause: unknown) => {
      setError(errorMessage(cause));
    }).finally(() => setBusy(false));
  };

  const quality = project?.quality ?? null;
  const gates = quality?.gates ?? {};
  const warnings = quality?.warnings ?? [];
  const projectLoading = loading && !project;
  const gatesReady = Boolean(quality?.hasQualityFile && gates.tdd && gates.dor && gates.dod);
  const adopted = Boolean(quality?.adopted);
  const projectTarget = projectFileTarget(project?.hostId, project?.path);
  const qualityTarget = projectFileTarget(project?.hostId, quality?.qualityFile);

  return (
    <div className="@container/composer w-full min-w-0 space-y-3 p-3 text-sm">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Icon name="Brain" className="size-4 text-muted-foreground" aria-hidden />
            <span className="font-semibold">AKS</span>
            {threadId ? (
              <Badge tone={active ? "violet" : "neutral"}>{state?.mode ?? currentMode}</Badge>
            ) : (
              <>
                <Badge tone="info">новый диалог</Badge>
                <Badge tone={active ? "violet" : "neutral"}>{currentMode}</Badge>
              </>
            )}
            {currentRole ? <Badge tone="info">{currentRole}</Badge> : null}
            {state?.taskId ? <Badge tone="success">{state.taskId}</Badge> : null}
          </div>
          <p className="mt-1 text-xs leading-snug text-muted-foreground">
            {threadId
              ? aksModeDescription(currentMode, currentRole)
              : pendingModeSupported
                ? "Режим AKS нового диалога. Выбранный режим применится к первому сообщению; проект можно проверить и внедрить заранее."
                : "Выбор режима AKS до создания диалога недоступен в этой версии BB: новый диалог стартует как обычный BB-агент (off)."}
          </p>
        </div>
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => composer.experimental_closePopup()}>
          Закрыть
        </Button>
      </header>

      {error ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      <div className="grid min-w-0 items-stretch gap-3 @md/composer:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <section className="flex min-w-0 flex-col border-t border-border pt-3" aria-label="Режим AKS">
        <span className="text-xs font-medium text-muted-foreground">
          {threadId ? "Режим диалога" : "Режим нового диалога"}
        </span>
        {!threadId && !pendingModeSupported ? (
          <div
            role="status"
            data-aks-pending-unavailable=""
            className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            Выбор режима AKS до создания диалога недоступен в этой версии BB: новый диалог стартует как off. Создайте диалог и выберите режим в панели AKS этого диалога.
          </div>
        ) : (
        <>
            <div className="mt-2 grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1" role="group" aria-label="Выбор режима AKS">
              <Button
                type="button"
                size="sm"
                variant={currentMode === "off" ? "default" : "ghost"}
                aria-pressed={currentMode === "off"}
                className="h-9 min-w-0 text-xs px-2"
                disabled={busy || loading}
                onClick={() => applyMode("off")}
              >
                off
              </Button>
              {(["orchestrator", "strategist"] as const).map(mode => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={currentMode === mode ? "default" : "ghost"}
                  aria-pressed={currentMode === mode}
                  className="h-9 min-w-0 text-xs px-1"
                  disabled={busy || loading}
                  onClick={() => applyMode(mode)}
                >
                  {mode}
                </Button>
              ))}
              <div ref={workerMenuRef} className="relative flex min-w-0">
                <Button
                  type="button"
                  size="sm"
                  variant={currentMode === "worker" ? "default" : "ghost"}
                  aria-pressed={currentMode === "worker"}
                  className="h-9 min-w-0 flex-1 rounded-r-none px-1 text-xs"
                  disabled={busy || loading}
                  onClick={() => applyMode("worker")}
                >
                  worker
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={currentMode === "worker" ? "default" : "ghost"}
                  aria-label={`Роль worker${currentRole ? `: ${currentRole}` : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={workerMenuOpen}
                  className={cn(
                    "h-9 w-7 shrink-0 rounded-l-none px-0",
                    currentMode === "worker"
                      ? "border-l border-l-background/25"
                      : "border-l-0",
                  )}
                  disabled={busy || loading}
                  onClick={() => {
                    setWorkerMenuOpen((open) => !open);
                  }}
                >
                  <Icon name="ChevronDown" className="size-3.5" aria-hidden />
                </Button>
                <AnchoredComposerMenu
                  open={workerMenuOpen}
                  anchorRef={workerMenuRef}
                  label="Роль worker"
                  menuId="worker"
                  widthClass="w-44"
                >
                  {WORKER_ROLE_OPTIONS.map((role) => {
                    const selected = currentMode === "worker" && (currentRole ?? DEFAULT_WORKER_ROLE) === role;
                    return (
                      <button
                        key={role}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-1.5 py-1.5 text-left transition-colors hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none",
                          selected ? "font-medium text-foreground" : "text-muted-foreground",
                        )}
                        onClick={() => applyMode("worker", role)}
                      >
                        <span>{role}</span>
                        {selected ? <Icon name="Check" className="size-3.5" aria-hidden /> : null}
                      </button>
                    );
                  })}
                </AnchoredComposerMenu>
              </div>
            </div>
            {loading && (threadId ? !state : !pending) ? (
              <p className="mt-1 text-xs text-muted-foreground">Загрузка состояния…</p>
            ) : null}
            {!threadId && currentMode !== "off" ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Применится к первому сообщению нового диалога и сохранится в его metadata.
              </p>
            ) : null}
            {threadId && state?.mode === "worker" ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Режим worker обычно задаёт оркестратор через aks_spawn_worker; смена режима здесь изменит metadata диалога.
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => navigate.toPluginPanel("status", { experimental_search: "tab=modes" })}
              className="mt-auto self-start pt-2 inline-flex text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline"
            >
              Справка по режимам в настройках
            </button>
        </>
        )}
      </section>

      <section
        className="flex min-w-0 flex-col border-t border-border pt-3"
        aria-label="Проект"
        aria-busy={projectLoading || undefined}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Проект</span>
          {project ? (
            <>
              <span className="min-w-0 truncate font-medium">{project.name}</span>
              {project.code ? <Badge tone="violet">{project.code}</Badge> : null}
              {quality?.hasQualityFile ? (
                qualityTarget ? (
                  <HoverTip label="Открыть .ai/quality.yml" focusable={false}>
                    <FileLink
                      target={qualityTarget}
                      className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                    >
                      <Badge
                        tone="info"
                        className="underline decoration-sky-500/40 underline-offset-2 transition-colors hover:bg-sky-500/20"
                      >
                        quality.yml
                      </Badge>
                    </FileLink>
                  </HoverTip>
                ) : (
                  <Badge tone="info">quality.yml</Badge>
                )
              ) : (
                <Badge tone="warn">нет quality.yml</Badge>
              )}
            </>
          ) : projectLoading ? (
            <div aria-hidden="true" className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="h-4 w-24 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" />
              <span className="h-5 w-10 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
              <span className="h-5 w-16 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
            </div>
          ) : null}
        </div>
        {project ? (
          <div className="mt-1 space-y-1.5">
            {projectTarget ? (
              <HoverTip label="Открыть папку проекта" focusable={false} className="flex w-full min-w-0">
                <FileLink
                  target={projectTarget}
                  className="block min-w-0 max-w-full truncate rounded-sm font-mono text-[11px] text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  {project.path}
                </FileLink>
              </HoverTip>
            ) : (
              <div className="truncate font-mono text-[11px] text-muted-foreground" title={project.path ?? undefined}>
                {project.path ?? project.id}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>Проверки</span>
              <HoverTip label={GATE_TOOLTIPS.tdd}>
                <Badge className="border-transparent bg-transparent px-0.5" tone={gates.tdd ? "success" : "warn"}>TDD {gates.tdd ? "вкл" : "нет"}</Badge>
              </HoverTip>
              <HoverTip label={GATE_TOOLTIPS.dor}>
                <Badge className="border-transparent bg-transparent px-0.5" tone={gates.dor ? "success" : "warn"}>DoR {gates.dor ? "вкл" : "нет"}</Badge>
              </HoverTip>
              <HoverTip label={GATE_TOOLTIPS.dod}>
                <Badge className="border-transparent bg-transparent px-0.5" tone={gates.dod ? "success" : "warn"}>DoD {gates.dod ? "вкл" : "нет"}</Badge>
              </HoverTip>
            </div>
            {!gatesReady ? (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                Гейты не настроены. Кнопка ниже создаст <span className="font-mono">.ai/quality.yml</span>,
                {" "}документы и проектные навыки и проверит историю чатов проекта.
              </p>
            ) : null}
            {warnings.length > 0 ? (
              <ul className="space-y-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                {warnings.slice(0, 3).map((warning) => <li key={warning}>⚠ {warning}</li>)}
              </ul>
            ) : null}
            {hasDuplicates && project?.bbProjectId ? (
              fixPreview ? (
                <div className="rounded-md border border-primary/40 bg-primary/10 px-2 py-1.5 text-[11px]">
                  <p className="font-medium">{fixPreview}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Button size="sm" onClick={confirmFixDuplicate} disabled={fixBusy}>
                      {fixBusy ? "Переношу…" : "Перенести и убрать дубль"}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setFixPreview(null)} disabled={fixBusy}>
                      Отмена
                    </Button>
                  </div>
                </div>
              ) : (
                <Button variant="outline" size="sm" onClick={previewFixDuplicate} disabled={fixBusy}>
                  {fixBusy ? "Проверяю…" : "Убрать дубль"}
                </Button>
              )
            ) : null}
            {adopted ? (
              <div role="status" className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                <Icon name="Check" className="size-3.5" aria-hidden />
                AKS внедрён в проект
              </div>
            ) : (
              <Button variant={gatesReady ? "outline" : "default"} size="sm" onClick={adoptProject} disabled={busy}>
                {busy ? "Внедряю AKS…" : "Внедрить AKS в проект"}
              </Button>
            )}
          </div>
        ) : projectLoading ? (
          <div className="mt-1 space-y-2" role="status" data-testid="aks-project-skeleton">
            <span className="sr-only">Загрузка проекта…</span>
            <div aria-hidden="true" className="space-y-2">
              <div className="h-3 w-4/5 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="h-3 w-10 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" />
                <span className="h-5 w-14 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
                <span className="h-5 w-14 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
                <span className="h-5 w-14 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
              </div>
              <div className="h-8 w-44 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
            </div>
          </div>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">
            Проект не определён или AKS ещё не готов. Выберите проект в композере и проверьте привязку.
          </p>
        )}
      </section>
      </div>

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
    experimental_popups: [
      { id: "aks-panel", label: "AKS", component: AksPanel },
    ],
  });
});
