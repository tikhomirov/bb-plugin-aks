import { ModulesTab } from "./components/modules";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_FileLink as FileLink,
  experimental_ProviderModelPicker as ProviderModelPicker,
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

import { Navigation, tabFromSearch, tabMeta, type TabId } from "./components/navigation";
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

function ProposalBadge({ className }: { className?: string }) {
  return (
    <Badge
      tone="warn"
      className={className}
      title="Предложение: такой функции пока нет в плагине"
    >
      предложение
    </Badge>
  );
}

function ProposalNote({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      <span className="mr-1 inline-flex align-middle"><ProposalBadge /></span>
      {children}
    </p>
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
  return (
    <span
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
      {open ? (
        <span
          role="tooltip"
          id={id}
          className="pointer-events-none absolute left-0 top-full z-50 mt-1.5 w-max max-w-72 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-normal leading-snug text-foreground shadow-md"
        >
          {label}
        </span>
      ) : null}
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

function OverviewTab({
  data,
  onOpenTab,
}: {
  data: DashboardData;
  onOpenTab: (tab: TabId) => void;
}) {
  const activeProjects = [...data.projects]
    .filter((project) => project.code || project.memoryCount > 0 || project.taskCount > 0)
    .slice(0, 5);
  const recentTasks = data.tasks.slice(0, 6);
  const recentMemories = data.memories.slice(0, 6);
  const topPrompts = data.prompts.items.slice(0, 4);
  const tasksProgress = (data.counts.tasksByStatus.in_progress ?? 0) + (data.counts.tasksByStatus.blocked ?? 0);
  const [memoryPeriod, setMemoryPeriod] = useState<7 | 30 | 90>(7);
  const pendingDecisions = data.counts.memoriesProposed + data.counts.memoriesDisputed;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 @[620px]/aks:grid-cols-4">
        <StatCard
          label="База данных"
          value={formatBytes(data.storage.totalBytes)}
          hint={`История · ${formatBytes(data.storage.historyDbBytes)}`}
          icon="ChartColumn"
        />
        <StatCard
          label="Проекты"
          value={formatNumber(data.counts.projectsActive)}
          hint={`из ${formatNumber(data.counts.projects)} проектов`}
          icon="Folder"
        />
        <StatCard
          label="Память"
          value={formatNumber(data.counts.memories)}
          hint={`Активных · ${formatNumber(data.counts.memoriesActive)}`}
          icon="Brain"
        />
        <StatCard
          label="Задачи"
          value={formatNumber(data.counts.tasks)}
          hint={`В работе · ${tasksProgress}`}
          icon="ListTodo"
        />
      </div>

      <div className="grid gap-4 @[1060px]/aks:grid-cols-2">
        <SectionCard
          title="Польза от памяти"
          mark={<ProposalBadge />}
          hint="Сколько раз агенты использовали память и что это дало"
          actions={(
            <div className="inline-flex rounded-lg border border-border p-0.5" role="group" aria-label="Период обзора">
              {([7, 30, 90] as const).map((days) => (
                <Button
                  key={days}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={memoryPeriod === days}
                  onClick={() => setMemoryPeriod(days)}
                >
                  {days} дней
                </Button>
              ))}
            </div>
          )}
        >
          <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-5 text-center">
            <p className="text-sm font-medium">Метрик пользы пока нет</p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
              За период {memoryPeriod} дней в плагине не собираются счётчики обращений к памяти,
              закрытых задач и ответов с памятью. Блок показывает, какие данные понадобятся для графика.
            </p>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <StatCard label="Обращения к памяти" value="—" hint="нужен счётчик вызовов" />
            <StatCard label="Закрыто задач" value="—" hint="за выбранный период" />
            <StatCard label="Ответы с памятью" value="—" hint="доля ответов агентов" />
          </div>
        </SectionCard>
        <SectionCard
          title="Требует решения"
          mark={<ProposalBadge />}
          hint="Сводка того, что ждёт вашего решения"
          actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("memory")}>Открыть память</Button>}
        >
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-sm">
            <dt>
              <span className="font-medium">{formatNumber(data.counts.memoriesProposed)}</span>{" "}
              <span className="text-muted-foreground">предложений памяти ждут решения</span>
            </dt>
            <dd><Badge tone={data.counts.memoriesProposed > 0 ? "warn" : "neutral"}>{data.counts.memoriesProposed > 0 ? "открыть" : "нет"}</Badge></dd>
            <dt>
              <span className="font-medium">{formatNumber(data.counts.memoriesDisputed)}</span>{" "}
              <span className="text-muted-foreground">спорных записей памяти</span>
            </dt>
            <dd><Badge tone={data.counts.memoriesDisputed > 0 ? "danger" : "neutral"}>{data.counts.memoriesDisputed > 0 ? "разобрать" : "нет"}</Badge></dd>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            {pendingDecisions > 0
              ? "Откройте раздел «Память», чтобы принять или отклонить предложения."
              : "Сейчас записей, ожидающих решения, нет."}
            {" "}Конфликты синхронизации Jira открываются в разделе «Интеграции».
          </p>
        </SectionCard>
      </div>

      <div className="grid gap-4 @[1060px]/aks:grid-cols-2">
        <SectionCard
          title="Состояние подключения"
          actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("settings")}>Настроить</Button>}
        >
          <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Состояние</dt>
            <dd><Badge tone={data.activation.ready ? "success" : "danger"}>{data.activation.ready ? "AKS готов" : data.activation.state}</Badge></dd>
            <dt className="text-muted-foreground">Узел памяти</dt>
            <dd className="truncate font-mono text-xs">{data.activation.hostId || "не выбран"}</dd>
            <dt className="text-muted-foreground">Core API</dt>
            <dd>{data.activation.coreApiVersion ?? "—"}</dd>
            <dt className="text-muted-foreground">Конфликты</dt>
            <dd className="flex flex-wrap gap-1">
              {data.activation.conflictsDisabled.length
                ? data.activation.conflictsDisabled.map((id) => <Badge key={id} tone="warn">{id}</Badge>)
                : <span className="text-muted-foreground">нет</span>}
            </dd>
            <dt className="text-muted-foreground">История</dt>
            <dd>{formatNumber(data.history.turns)} реплик · {formatNumber(data.history.sessions)} сессий</dd>
            <dt className="text-muted-foreground">Хранение</dt>
            <dd>{data.config.language} · {data.config.retentionDays} дней</dd>
          </dl>
        </SectionCard>

        <SectionCard
          title="Активные проекты"
          actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("projects")}>Все проекты</Button>}
        >
          {activeProjects.length === 0 ? <EmptyState>Пока нет активных проектов.</EmptyState> : (
            <ul className="space-y-1.5">
              {activeProjects.map((project) => (
                <li key={project.id} className="flex items-start gap-2 border-b border-border/60 py-2 text-sm last:border-0">
                  <Icon name="Folder" className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium">{project.name}</span>
                      {project.code ? <Badge tone="violet">{project.code}</Badge> : null}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">{project.path ?? project.id}</div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-muted-foreground">Записей {project.memoryCount}</span>
                      <span className="text-xs text-muted-foreground">· Задач {project.taskCount}</span>
                      <RepoLink project={project} />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <SectionCard title="Последние задачи" actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("tasks")}>Все</Button>}>
          {recentTasks.length === 0 ? <EmptyState>Задач пока нет.</EmptyState> : (
            <ul className="space-y-2">
              {recentTasks.map((task) => (
                <li key={task.id} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{task.id}</span>
                    <Badge tone={taskTone(task.status)}>{TASK_STATUS_LABEL[task.status] ?? task.status}</Badge>
                  </div>
                  <div className="mt-0.5 line-clamp-1">{task.description}</div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Последняя память" actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("memory")}>Все</Button>}>
          {recentMemories.length === 0 ? <EmptyState>Записей пока нет.</EmptyState> : (
            <ul className="space-y-2">
              {recentMemories.map((memory) => (
                <li key={memory.id} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs text-muted-foreground">{memory.key}</span>
                    <Badge tone={memoryTone(memory.status)}>{MEMORY_STATUS_LABEL[memory.status] ?? memory.status}</Badge>
                  </div>
                  <div className="mt-0.5 line-clamp-1">{memory.title}</div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Частые промпты" actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("prompts")}>Все</Button>}>
          {topPrompts.length === 0 ? <EmptyState>История промптов пуста или недоступна.</EmptyState> : (
            <ul className="space-y-2">
              {topPrompts.map((prompt) => (
                <li key={`${prompt.lastUsedAt}-${prompt.preview}`} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-1">{prompt.preview}</span>
                    {prompt.count > 1 ? <Badge tone="violet">×{prompt.count}</Badge> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

function ProjectsTab({
  data,
  onShowTasks,
  onChanged,
}: {
  data: DashboardData;
  onShowTasks: (projectId: string) => void;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [onlyActive, setOnlyActive] = useState(true);
  const [bindingTargets, setBindingTargets] = useState<Record<string, string>>({});
  const [bindingBusy, setBindingBusy] = useState<string | null>(null);
  const [bindingNotice, setBindingNotice] = useState<string | null>(null);
  const [bindingError, setBindingError] = useState<string | null>(null);
  const [fixPreview, setFixPreview] = useState<Record<string, string>>({});
  const [fixBusy, setFixBusy] = useState<string | null>(null);

  const previewFixDuplicate = (project: DashboardData["projects"][number]) => {
    if (!project.bbProjectId) return;
    setFixBusy(project.id);
    setBindingError(null);
    setBindingNotice(null);
    rpc.call("projects_binding", {
      action: "dedupe",
      projectId: project.bbProjectId,
      dryRun: true,
    }).then((result) => {
      if (!result.ok) {
        setBindingError(result.message || "Не удалось проверить перенос");
        return;
      }
      setFixPreview((current) => ({ ...current, [project.id]: result.message }));
    }, (cause: unknown) => {
      setBindingError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setFixBusy(null));
  };

  const confirmFixDuplicate = (project: DashboardData["projects"][number]) => {
    if (!project.bbProjectId) return;
    setFixBusy(project.id);
    setBindingError(null);
    setBindingNotice(null);
    rpc.call("projects_binding", {
      action: "dedupe",
      projectId: project.bbProjectId,
    }).then((result) => {
      if (result.ok) {
        setBindingNotice(result.message || "Дубль убран");
        setFixPreview((current) => {
          const next = { ...current };
          delete next[project.id];
          return next;
        });
        onChanged();
      } else {
        setBindingError(result.message || "Не удалось убрать дубль");
      }
    }, (cause: unknown) => {
      setBindingError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setFixBusy(null));
  };

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.projects.filter((project) => {
      if (onlyActive && !project.code && project.memoryCount === 0 && project.taskCount === 0 && !project.repoUrl) return false;
      if (!needle) return true;
      return [project.name, project.code, project.path, project.repoUrl, project.bbProjectName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
  }, [data.projects, onlyActive, query]);
  const totalActive = data.projects.filter((project) => project.code || project.memoryCount > 0 || project.taskCount > 0 || project.repoUrl).length;
  const bindProject = async (project: DashboardData["projects"][number], targetId: string) => {
    if (!project.bbProjectId || !targetId) return;
    setBindingBusy(project.id);
    setBindingNotice(null);
    setBindingError(null);
    try {
      const result = await rpc.call("projects_binding", {
        action: project.bound ? "rebind" : "bind",
        projectId: project.bbProjectId,
        aksProjectId: targetId,
      });
      if (result.ok) {
        setBindingNotice(result.message || `Проект ${project.name} привязан`);
        onChanged();
      } else {
        setBindingError(result.message || "Не удалось изменить привязку");
      }
    } catch (cause) {
      setBindingError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBindingBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по проектам, коду, пути, репозиторию" />
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={onlyActive} onChange={(event) => setOnlyActive(event.target.checked)} className="accent-primary" />
          Только активные
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        Показано {visible.length} из {data.projects.length} · активных {totalActive} (код, память, задачи или репозиторий)
      </p>
      {bindingNotice ? (
        <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
          {bindingNotice}
        </div>
      ) : null}
      {bindingError ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {bindingError}
        </div>
      ) : null}
      {visible.length === 0 ? <EmptyState>Проекты не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((project) => {
            const health = project.health ?? null;
            const warnings = health?.warnings ?? [];
            const candidates = data.projects.filter((item) => item.id !== project.id && (item.code || item.path));
            const preferred = candidates.find((item) => (
              (project.path && item.path && item.path === project.path)
              || item.name.trim().toLowerCase() === project.name.trim().toLowerCase()
            ));
            const target = bindingTargets[project.id] ?? preferred?.id ?? candidates[0]?.id ?? "";
            const showBinding = Boolean(project.bbProjectId && candidates.length && (
              warnings.length > 0 || !project.bound || health?.duplicate || (health && !health.hasQualityFile)
            ));
            return (
              <li key={project.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Icon name="Folder" className="size-4 text-muted-foreground" aria-hidden />
                      <span className="font-medium">{project.name}</span>
                      {project.code ? <Badge tone="violet">{project.code}</Badge> : null}
                      {project.bound ? <Badge tone="success">BB проект</Badge> : null}
                      {health?.adopted === true ? <Badge tone="success">AKS внедрён</Badge> : null}
                      {health?.adopted === false ? <Badge tone="neutral">Не внедрён</Badge> : null}
                      {project.bbProjectName && project.bbProjectName !== project.name ? (
                        <Badge tone="neutral">BB: {project.bbProjectName}</Badge>
                      ) : null}
                      {health?.hasQualityFile ? <Badge tone="info">quality.yml</Badge> : null}
                      {health && !health.hasQualityFile ? <Badge tone="warn">нет quality.yml</Badge> : null}
                      {health?.duplicate ? <Badge tone="warn">дубль</Badge> : null}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={project.path ?? undefined}>
                      {project.path ?? project.id}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {project.memoryCount > 0 ? (
                      <Badge tone="info">память {project.memoryActive}/{project.memoryCount}</Badge>
                    ) : null}
                    {Object.entries(project.taskByStatus).map(([status, count]) => (
                      <Badge key={status} tone={taskTone(status)}>{TASK_STATUS_LABEL[status] ?? status}: {count}</Badge>
                    ))}
                    {project.taskCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => onShowTasks(project.id)}
                        className="text-xs text-primary underline-offset-2 hover:underline"
                      >
                        задачи ({project.taskCount})
                      </button>
                    ) : null}
                    <span title="Предложение: переход к диалогам проекта в BB пока не реализован">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled
                      >
                        Диалоги
                        <ProposalBadge />
                      </Button>
                    </span>
                    <RepoLink project={project} />
                  </div>
                </div>
                {health ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>здоровье: {warnings.length > 0 || health.duplicate || !health.hasPath || !health.hasCode || !health.hasQualityFile ? "есть замечания" : "ок"}</span>
                    <span>· path: {health.hasPath ? "есть" : "нет"}</span>
                    <span>· code: {health.hasCode ? "есть" : "нет"}</span>
                    <span>· гейты TDD/DoR/DoD: {[
                      health.gates?.tdd ? "TDD" : null,
                      health.gates?.dor ? "DoR" : null,
                      health.gates?.dod ? "DoD" : null,
                    ].filter(Boolean).join("/") || "нет"}</span>
                  </div>
                ) : null}
                {warnings.length > 0 ? (
                  <ul role="alert" className="mt-2 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                    {warnings.map((warning) => <li key={warning}>⚠ {warning}</li>)}
                  </ul>
                ) : null}
                {health?.duplicate && project.bbProjectId ? (
                  fixPreview[project.id] ? (
                    <div className="mt-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
                      <p className="font-medium">{fixPreview[project.id]}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          disabled={fixBusy === project.id}
                          onClick={() => void confirmFixDuplicate(project)}
                        >
                          {fixBusy === project.id ? "Переношу…" : "Перенести и убрать дубль"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={fixBusy === project.id}
                          onClick={() => setFixPreview((current) => {
                            const next = { ...current };
                            delete next[project.id];
                            return next;
                          })}
                        >
                          Отмена
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      disabled={fixBusy === project.id}
                      onClick={() => void previewFixDuplicate(project)}
                    >
                      {fixBusy === project.id ? "Проверяю…" : "Убрать дубль"}
                    </Button>
                  )
                ) : null}
                {showBinding ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <SearchableSelect
                      ariaLabel={`Привязать ${project.name} к AKS-проекту`}
                      value={target}
                      onChange={(next) => setBindingTargets((current) => ({ ...current, [project.id]: next }))}
                      placeholder="Выберите AKS-проект…"
                      className="w-[240px] max-w-full"
                      options={[
                        { value: "", label: "Выберите AKS-проект…" },
                        ...candidates.map((item) => ({
                          value: item.id,
                          label: `${item.code ? `${item.code} · ` : ""}${item.name} (${item.id})`,
                        })),
                      ]}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!target || bindingBusy === project.id}
                      onClick={() => void bindProject(project, target)}
                    >
                      {bindingBusy === project.id ? "Привязка…" : "Привязать к AKS"}
                    </Button>
                  </div>
                ) : null}
                {project.updatedAt ? (
                  <div className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Icon name="Clock" className="size-3" aria-hidden />
                    обновлён {formatDate(project.updatedAt)}
                    {project.lastMemoryAt ? ` · память ${formatDate(project.lastMemoryAt)}` : ""}
                    {project.lastTaskAt ? ` · задача ${formatDate(project.lastTaskAt)}` : ""}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TasksTab({
  data,
  initialProjectId,
}: {
  data: DashboardData;
  initialProjectId: string | null;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [projectFilter, setProjectFilter] = useState<string>(initialProjectId ?? "all");
  const [view, setView] = useState<"list" | "kanban">("list");
  const [sort, setSort] = useState<"new" | "old">("new");

  useEffect(() => {
    setProjectFilter(initialProjectId ?? "all");
  }, [initialProjectId]);

  const projectsWithTasks = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of data.tasks) map.set(task.projectId, task.projectName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data.tasks]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = data.tasks.filter((task) => {
      if (status !== "all" && task.status !== status) return false;
      if (projectFilter !== "all" && task.projectId !== projectFilter) return false;
      if (!needle) return true;
      return [task.id, task.projectName, task.description, String(task.score ?? "")]
        .some((value) => value.toLowerCase().includes(needle));
    });
    return [...filtered].sort((a, b) => {
      const left = a.updatedAt ?? a.createdAt ?? 0;
      const right = b.updatedAt ?? b.createdAt ?? 0;
      return sort === "old" ? left - right : right - left;
    });
  }, [data.tasks, projectFilter, query, sort, status]);

  const statusColumns = useMemo(() => {
    const ids = Object.keys(TASK_STATUS_LABEL);
    for (const task of data.tasks) {
      if (!ids.includes(task.status)) ids.push(task.status);
    }
    return ids;
  }, [data.tasks]);

  const renderTaskCard = (task: DashboardData["tasks"][number]) => (
    <article key={task.id} className="rounded-lg border border-border/70 bg-background/60 p-3 text-sm shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted-foreground">{task.id}</span>
        <span className="text-[11px] text-muted-foreground">{formatDate(task.updatedAt)}</span>
      </div>
      <p className="mt-1.5 break-words">{task.description}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="truncate" title={task.projectName}>{task.projectName}</span>
        {task.score !== null ? <Badge tone="info">Оценка: {task.score}/10</Badge> : null}
        <span>{formatDateTime(task.updatedAt)}</span>
        <span>возраст: {formatAge(task.createdAt)}</span>
      </div>
    </article>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по задачам" />
        <SearchableSelect
          ariaLabel="Фильтр по статусу"
          value={status}
          onChange={setStatus}
          placeholder="Все статусы"
          className="w-[180px] max-w-full"
          options={[
            { value: "all", label: "Все статусы" },
            ...Object.entries(TASK_STATUS_LABEL).map(([value, label]) => ({ value, label })),
          ]}
        />
        <SearchableSelect
          ariaLabel="Фильтр по проекту"
          value={projectFilter}
          onChange={setProjectFilter}
          placeholder="Поиск проекта"
          className="w-[220px] max-w-full"
          options={[
            { value: "all", label: "Все проекты" },
            ...projectsWithTasks.map(([id, name]) => ({ value: id, label: name })),
          ]}
        />
        <SearchableSelect
          ariaLabel="Сортировка задач"
          value={sort}
          onChange={(value) => setSort(value === "old" ? "old" : "new")}
          placeholder="Сортировка"
          className="w-[200px] max-w-full"
          options={[
            { value: "new", label: "Сначала новые" },
            { value: "old", label: "Сначала старые" },
          ]}
        />
        <div className="inline-flex rounded-lg border border-border p-0.5" role="group" aria-label="Представление задач">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            Список
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={view === "kanban"}
            onClick={() => setView("kanban")}
          >
            Канбан
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(data.counts.tasksByStatus).map(([key, count]) => (
          <Badge key={key} tone={taskTone(key)}>{TASK_STATUS_LABEL[key] ?? key}: {count}</Badge>
        ))}
      </div>
      {visible.length === 0 ? <EmptyState>Задачи не найдены.</EmptyState> : view === "list" ? (
        <div className="overflow-x-auto rounded-xl border border-border/70">
          <div className="hidden grid-cols-[80px_minmax(0,1fr)_110px_120px_60px_110px_100px] gap-3 border-b border-border/60 bg-muted/30 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid">
            <span>ID</span><span>Описание</span><span>Проект</span><span>Статус</span><span>Оценка</span><span>Обновлена</span>
            <span className="flex flex-wrap items-center gap-1">Возраст <ProposalBadge /></span>
          </div>
          <ul className="divide-y divide-border/50">
            {visible.slice(0, 300).map((task) => (
              <li key={task.id} className="grid gap-1.5 px-3 py-2.5 text-sm md:grid-cols-[80px_minmax(0,1fr)_110px_120px_60px_110px_100px] md:items-center md:gap-3">
                <span className="font-mono text-xs text-muted-foreground">{task.id}</span>
                <div className="min-w-0">
                  <div className="break-words">{task.description}</div>
                </div>
                <span className="truncate text-xs text-muted-foreground" title={task.projectName}>{task.projectName}</span>
                <span><Badge tone={taskTone(task.status)}>{TASK_STATUS_LABEL[task.status] ?? task.status}</Badge></span>
                <span className="text-xs text-muted-foreground">{task.score !== null ? `${task.score}/10` : "—"}</span>
                <span className="text-xs text-muted-foreground">{formatDateTime(task.updatedAt)}</span>
                <span className="text-xs text-muted-foreground">{formatAge(task.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="overflow-x-auto pb-2">
          <div className="flex min-w-full gap-3">
            {statusColumns.map((columnStatus) => {
              const tasks = visible.filter((task) => task.status === columnStatus);
              return (
                <section key={columnStatus} className="min-w-[220px] flex-1 rounded-xl border border-border/70 bg-muted/20 p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{TASK_STATUS_LABEL[columnStatus] ?? columnStatus}</h3>
                    <Badge tone={taskTone(columnStatus)}>{tasks.length}</Badge>
                  </div>
                  {tasks.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                      Нет задач в этом статусе
                    </p>
                  ) : (
                    <div className="space-y-2">{tasks.map(renderTaskCard)}</div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
      <ProposalNote>
        Возраст задачи — предложение: он считается от даты создания и не сохраняется отдельным полем.
      </ProposalNote>
      {visible.length > 300 && view === "list" ? <p className="text-xs text-muted-foreground">Показаны первые 300 задач. Уточните фильтр.</p> : null}
    </div>
  );
}

type PlanningAction =
  | "strategy_create"
  | "plan_create"
  | "cycle_budget_set"
  | "cycle_start"
  | "cycle_close"
  | "decision_create"
  | "decision_resolve"
  | "decision_reopen";

function parsePlanningList(value: string): string[] {
  return value
    .split(/[|\n]/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function compactRecord(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => (
    value !== undefined && value !== null && value !== ""
  )));
}

function planningStatusTone(status: string): Tone {
  if (["active", "ready", "in_progress", "keep", "resolved", "closed"].includes(status)) return "success";
  if (["draft", "open", "iterate", "blocked", "candidate"].includes(status)) return "warn";
  if (["abandoned", "revert", "stop", "superseded"].includes(status)) return "danger";
  if (["done", "achieved"].includes(status)) return "info";
  return "neutral";
}

function planningMetricsText(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "—";
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length ? entries.map(([key, item]) => `${key}=${String(item)}`).join("; ") : "—";
}

function firstNumericMetric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const match = value.match(/-?\d+(?:[.,]\d+)?/u);
    if (!match) return null;
    const parsed = Number(match[0].replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const item of Object.values(value as Record<string, unknown>)) {
      const parsed = firstNumericMetric(item);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function StrategyTab({
  data,
  onChanged,
}: {
  data: DashboardData;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const projects = useMemo(
    () => data.projects.filter((project) => Boolean(project.bbProjectId)),
    [data.projects],
  );
  const [projectId, setProjectId] = useState<string>(() => projects[0]?.bbProjectId ?? "");
  const [state, setState] = useState<PlanningState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [strategyOpen, setStrategyOpen] = useState(false);
  const [strategyForm, setStrategyForm] = useState({
    title: "", vision: "", valueProposition: "", differentiation: "",
    goals: "", metrics: "", guardrails: "", horizon: "",
  });
  const [planOpen, setPlanOpen] = useState(false);
  const [planForm, setPlanForm] = useState({
    strategyId: "", title: "", goal: "", scope: "", assumptions: "", risks: "", rollbackPlan: "",
  });
  const [cycleOpen, setCycleOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetForm, setBudgetForm] = useState({ taskId: "", maxCycles: "" });
  const budgetMax = Number(budgetForm.maxCycles);
  const budgetValid = Boolean(budgetForm.taskId.trim()) && Number.isInteger(budgetMax) && budgetMax >= 1 && budgetMax <= 1000;
  useEffect(() => {
    setBudgetForm({ taskId: "", maxCycles: "" });
    setBudgetOpen(false);
  }, [projectId]);
  const [cycleForm, setCycleForm] = useState({
    kind: "implementation", planId: "", strategyId: "", taskId: "",
    hypothesis: "", baseline: "", guardrails: "",
  });
  const [closingCycleId, setClosingCycleId] = useState<number | null>(null);
  const [closeForm, setCloseForm] = useState({ evaluation: "", verdict: "keep", note: "" });
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [decisionForm, setDecisionForm] = useState({
    key: "", title: "", context: "", options: "", blocking: false,
  });
  const [resolvingDecisionId, setResolvingDecisionId] = useState<number | null>(null);
  const [resolveForm, setResolveForm] = useState({ choice: "1", rationale: "" });

  useEffect(() => {
    if (!projectId && projects[0]?.bbProjectId) setProjectId(projects[0].bbProjectId);
  }, [projectId, projects]);

  const reload = useCallback(() => {
    if (!projectId) {
      setState(null);
      return;
    }
    setLoading(true);
    setError(null);
    return rpc.call("planning_state", { projectId }).then((result) => {
      setState(result);
    }, (cause: unknown) => {
      setError(errorMessage(cause));
    }).finally(() => setLoading(false));
  }, [projectId, rpc]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = (
    key: string,
    action: PlanningAction,
    input: Record<string, unknown>,
    onSuccess?: () => void,
  ) => {
    if (!projectId) return;
    setBusy(key);
    setMessage(null);
    setError(null);
    rpc.call("planning_action", { projectId, action, input }).then((result) => {
      if (result.ok) {
        setMessage(result.message);
        onSuccess?.();
        onChanged();
        void reload();
      } else {
        setError(result.message);
      }
    }, (cause: unknown) => {
      setError(errorMessage(cause));
    }).finally(() => setBusy(null));
  };

  const strategies = state?.strategies ?? [];
  const plans = state?.plans ?? [];
  const cycles = state?.cycles ?? [];
  const decisions = state?.decisions ?? [];
  const openBlocking = decisions.filter((decision) => decision.status === "open" && Number(decision.blocking) === 1);
  const strategyTitles = new Map(strategies.map((strategy) => [strategy.id, strategy.title]));
  const planTitles = new Map(plans.map((plan) => [plan.id, plan.title]));

  const submitStrategy = () => {
    if (!strategyForm.title.trim()) return;
    act("strategy", "strategy_create", compactRecord({
      title: strategyForm.title.trim(),
      vision: strategyForm.vision.trim(),
      valueProposition: strategyForm.valueProposition.trim(),
      differentiation: strategyForm.differentiation.trim(),
      goals: parsePlanningList(strategyForm.goals),
      metrics: parsePlanningList(strategyForm.metrics),
      guardrails: parsePlanningList(strategyForm.guardrails),
      horizon: strategyForm.horizon.trim(),
    }), () => {
      setStrategyOpen(false);
      setStrategyForm({ title: "", vision: "", valueProposition: "", differentiation: "", goals: "", metrics: "", guardrails: "", horizon: "" });
    });
  };

  const submitPlan = () => {
    if (!planForm.title.trim() || !planForm.goal.trim()) return;
    act("plan", "plan_create", compactRecord({
      strategyId: planForm.strategyId ? Number(planForm.strategyId) : undefined,
      title: planForm.title.trim(),
      goal: planForm.goal.trim(),
      scope: planForm.scope.trim(),
      assumptions: planForm.assumptions.trim(),
      risks: planForm.risks.trim(),
      rollbackPlan: planForm.rollbackPlan.trim(),
    }), () => {
      setPlanOpen(false);
      setPlanForm({ strategyId: "", title: "", goal: "", scope: "", assumptions: "", risks: "", rollbackPlan: "" });
    });
  };

  const submitCycle = () => {
    if (!cycleForm.hypothesis.trim()) return;
    act("cycle", "cycle_start", compactRecord({
      kind: cycleForm.kind,
      planId: cycleForm.planId ? Number(cycleForm.planId) : undefined,
      strategyId: cycleForm.strategyId ? Number(cycleForm.strategyId) : undefined,
      taskId: cycleForm.taskId.trim(),
      hypothesis: cycleForm.hypothesis.trim(),
      baseline: cycleForm.baseline.trim(),
      guardrails: parsePlanningList(cycleForm.guardrails),
    }), () => {
      setCycleOpen(false);
      setCycleForm({ kind: "implementation", planId: "", strategyId: "", taskId: "", hypothesis: "", baseline: "", guardrails: "" });
    });
  };

  const submitCloseCycle = () => {
    if (closingCycleId === null) return;
    act(`close:${closingCycleId}`, "cycle_close", compactRecord({
      id: closingCycleId,
      evaluation: closeForm.evaluation.trim(),
      verdict: closeForm.verdict,
      note: closeForm.note.trim(),
    }), () => {
      setClosingCycleId(null);
      setCloseForm({ evaluation: "", verdict: "keep", note: "" });
    });
  };

  const submitDecision = () => {
    if (!decisionForm.key.trim() || !decisionForm.title.trim()) return;
    const options = parsePlanningList(decisionForm.options);
    if (!options.length) return;
    act("decision", "decision_create", compactRecord({
      key: decisionForm.key.trim(),
      title: decisionForm.title.trim(),
      context: decisionForm.context.trim(),
      options,
      blocking: decisionForm.blocking || undefined,
    }), () => {
      setDecisionOpen(false);
      setDecisionForm({ key: "", title: "", context: "", options: "", blocking: false });
    });
  };

  const submitResolve = (memoryId: number) => {
    if (!resolveForm.rationale.trim()) return;
    act(`resolve:${memoryId}`, "decision_resolve", compactRecord({
      id: `m_${memoryId}`,
      choice: Number(resolveForm.choice),
      rationale: resolveForm.rationale.trim(),
    }), () => {
      setResolvingDecisionId(null);
      setResolveForm({ choice: "1", rationale: "" });
    });
  };

  if (projects.length === 0) {
    return <EmptyState>Нет проектов, привязанных к BB. Привяжите проект, чтобы работать со стратегиями и циклами.</EmptyState>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchableSelect
          ariaLabel="Проект стратегии"
          value={projectId}
          onChange={setProjectId}
          placeholder="Поиск проекта"
          className="w-[260px] max-w-full"
          options={projects.map((project) => ({
            value: project.bbProjectId ?? "",
            label: `${project.name}${project.code ? ` (${project.code})` : ""}`,
          }))}
        />
        <Button variant="outline" size="sm" onClick={() => void reload()} disabled={loading || busy !== null}>
          <Icon name={loading ? "Spinner" : "RefreshCw"} className={cn("mr-1.5 size-4", loading && "animate-spin")} aria-hidden />
          Обновить
        </Button>
        {message ? <span className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
      </div>

      {openBlocking.length > 0 ? (
        <div role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          Открытые blocking-решения блокируют старт задач: {openBlocking.map((decision) => `m_${decision.memory_id} — ${decision.title}`).join("; ")}
        </div>
      ) : null}

      <SectionCard title="Зачем эта страница" mark={<ProposalBadge />} hint="Пояснение к разделам стратегии">
        <dl className="grid gap-2 text-sm sm:grid-cols-[160px_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Вопрос</dt>
          <dd>Продолжать ли работу и в каком направлении.</dd>
          <dt className="text-muted-foreground">Стратегия</dt>
          <dd>Цель, метрики и ограничения (guardrails).</dd>
          <dt className="text-muted-foreground">План</dt>
          <dd>Что именно делаем и как откатываемся.</dd>
          <dt className="text-muted-foreground">Цикл</dt>
          <dd>Одна попытка улучшения: гипотеза, замер до и после, вердикт.</dd>
          <dt className="text-muted-foreground">Решение</dt>
          <dd>Выбор между вариантами, который может блокировать старт задач.</dd>
        </dl>
        <ProposalNote>В плагине пояснения к странице не было — это предложение.</ProposalNote>
      </SectionCard>

      <SectionCard
        title="Статус циклов"
        hint="Рекомендация stop-rule по текущему проекту"
      >
        {!state?.cycleStatus ? (
          <p className="text-sm text-muted-foreground">{loading ? "Загрузка…" : "Циклов пока нет."}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <Badge tone={state.cycleStatus.recommended === "stop" ? "danger" : "success"}>
              рекомендация: {state.cycleStatus.recommended}
            </Badge>
            <span className="text-muted-foreground">{state.cycleStatus.reason}</span>
            <span className="text-xs text-muted-foreground">
              без улучшений: {state.cycleStatus.no_improvement_streak}/{state.cycleStatus.patience}
            </span>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Стратегии"
        hint="Направление, ценность, цели, метрики и guardrails (режим strategist)"
        actions={(
          <Button variant="outline" size="sm" onClick={() => setStrategyOpen((open) => !open)}>
            {strategyOpen ? "Скрыть форму" : "Новая стратегия"}
          </Button>
        )}
      >
        {strategyOpen ? (
          <div className="mb-4 space-y-3 rounded-lg border border-border/70 bg-background/40 p-3">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-xs font-medium">
                Название
                <Input className="mt-1" aria-label="Название стратегии" value={strategyForm.title} onChange={(event) => setStrategyForm({ ...strategyForm, title: event.target.value })} placeholder="Направление продукта" />
              </label>
              <label className="text-xs font-medium">
                Горизонт
                <Input className="mt-1" aria-label="Горизонт стратегии" value={strategyForm.horizon} onChange={(event) => setStrategyForm({ ...strategyForm, horizon: event.target.value })} placeholder="quarter" />
              </label>
              <label className="text-xs font-medium">
                Видение
                <Input className="mt-1" aria-label="Видение стратегии" value={strategyForm.vision} onChange={(event) => setStrategyForm({ ...strategyForm, vision: event.target.value })} placeholder="Зачем это нужно" />
              </label>
              <label className="text-xs font-medium">
                Ценность
                <Input className="mt-1" aria-label="Ценность стратегии" value={strategyForm.valueProposition} onChange={(event) => setStrategyForm({ ...strategyForm, valueProposition: event.target.value })} placeholder="Польза для пользователя" />
              </label>
              <label className="text-xs font-medium">
                Отличие
                <Input className="mt-1" aria-label="Отличие стратегии" value={strategyForm.differentiation} onChange={(event) => setStrategyForm({ ...strategyForm, differentiation: event.target.value })} placeholder="Чем отличаемся" />
              </label>
              <label className="text-xs font-medium">
                Цели (через |)
                <Input className="mt-1" aria-label="Цели стратегии" value={strategyForm.goals} onChange={(event) => setStrategyForm({ ...strategyForm, goals: event.target.value })} placeholder="Adoption|Trust" />
              </label>
              <label className="text-xs font-medium">
                Метрики (через |)
                <Input className="mt-1" aria-label="Метрики стратегии" value={strategyForm.metrics} onChange={(event) => setStrategyForm({ ...strategyForm, metrics: event.target.value })} placeholder="quality=8|coverage=90" />
              </label>
              <label className="text-xs font-medium">
                Guardrails (через |)
                <Input className="mt-1" aria-label="Guardrails стратегии" value={strategyForm.guardrails} onChange={(event) => setStrategyForm({ ...strategyForm, guardrails: event.target.value })} placeholder="coverage>=80" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submitStrategy} disabled={busy !== null || !strategyForm.title.trim()}>
                {busy === "strategy" ? "Создание…" : "Создать стратегию"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setStrategyOpen(false)} disabled={busy !== null}>Отмена</Button>
            </div>
          </div>
        ) : null}
        {strategies.length === 0 ? <EmptyState>Стратегий пока нет.</EmptyState> : (
          <ul className="space-y-2">
            {strategies.map((strategy) => (
              <li key={strategy.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">#{strategy.id} {strategy.title}</span>
                      <Badge tone={planningStatusTone(strategy.status ?? "active")}>{strategy.status ?? "active"}</Badge>
                      {strategy.horizon ? <Badge tone="neutral">{strategy.horizon}</Badge> : null}
                    </div>
                    {strategy.vision ? <p className="mt-1.5 text-sm text-muted-foreground">{strategy.vision}</p> : null}
                    {strategy.value_proposition || strategy.differentiation ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {strategy.value_proposition ?? ""}{strategy.value_proposition && strategy.differentiation ? " · " : ""}{strategy.differentiation ?? ""}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(strategy.goals ?? []).map((goal) => <Badge key={`goal:${goal}`} tone="info">цель: {goal}</Badge>)}
                      {(strategy.metrics ?? []).map((metric) => <Badge key={`metric:${metric}`} tone="neutral">{metric}</Badge>)}
                      {(strategy.guardrails ?? []).map((guardrail) => <Badge key={`guard:${guardrail}`} tone="warn">{guardrail}</Badge>)}
                    </div>
                    <div className="mt-1.5 text-[11px] text-muted-foreground">
                      создана {formatDate(strategy.created_at ?? null)}{strategy.owner ? ` · владелец ${strategy.owner}` : ""}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        title="Планы"
        hint="Декомпозиция стратегии: цель, scope, риски и rollback (роль planner)"
        actions={(
          <Button variant="outline" size="sm" onClick={() => setPlanOpen((open) => !open)}>
            {planOpen ? "Скрыть форму" : "Новый план"}
          </Button>
        )}
      >
        {planOpen ? (
          <div className="mb-4 space-y-3 rounded-lg border border-border/70 bg-background/40 p-3">
            <div className="grid gap-3 md:grid-cols-2">
              <SearchableSelect
                label="Стратегия"
                ariaLabel="Стратегия плана"
                value={planForm.strategyId}
                onChange={(next) => setPlanForm({ ...planForm, strategyId: next })}
                placeholder="Поиск стратегии"
                className="w-full"
                options={[
                  { value: "", label: "Без стратегии" },
                  ...strategies.map((strategy) => ({ value: String(strategy.id), label: `#${strategy.id} ${strategy.title}` })),
                ]}
              />
              <label className="text-xs font-medium">
                Название
                <Input className="mt-1" aria-label="Название плана" value={planForm.title} onChange={(event) => setPlanForm({ ...planForm, title: event.target.value })} placeholder="MVP плана" />
              </label>
              <label className="text-xs font-medium">
                Цель
                <Input className="mt-1" aria-label="Цель плана" value={planForm.goal} onChange={(event) => setPlanForm({ ...planForm, goal: event.target.value })} placeholder="Что должно быть достигнуто" />
              </label>
              <label className="text-xs font-medium">
                Scope
                <Input className="mt-1" aria-label="Scope плана" value={planForm.scope} onChange={(event) => setPlanForm({ ...planForm, scope: event.target.value })} placeholder="Границы работ" />
              </label>
              <label className="text-xs font-medium">
                Допущения
                <Input className="mt-1" aria-label="Допущения плана" value={planForm.assumptions} onChange={(event) => setPlanForm({ ...planForm, assumptions: event.target.value })} placeholder="На что опираемся" />
              </label>
              <label className="text-xs font-medium">
                Риски
                <Input className="mt-1" aria-label="Риски плана" value={planForm.risks} onChange={(event) => setPlanForm({ ...planForm, risks: event.target.value })} placeholder="Основные риски" />
              </label>
              <label className="text-xs font-medium">
                Rollback
                <Input className="mt-1" aria-label="Rollback плана" value={planForm.rollbackPlan} onChange={(event) => setPlanForm({ ...planForm, rollbackPlan: event.target.value })} placeholder="Как откатить" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submitPlan} disabled={busy !== null || !planForm.title.trim() || !planForm.goal.trim()}>
                {busy === "plan" ? "Создание…" : "Создать план"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setPlanOpen(false)} disabled={busy !== null}>Отмена</Button>
            </div>
          </div>
        ) : null}
        {plans.length === 0 ? <EmptyState>Планов пока нет.</EmptyState> : (
          <ul className="space-y-2">
            {plans.map((plan) => (
              <li key={plan.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">#{plan.id} {plan.title}</span>
                  <Badge tone={planningStatusTone(plan.status ?? "ready")}>{plan.status ?? "ready"}</Badge>
                  {plan.strategy_id ? <Badge tone="violet">стратегия #{plan.strategy_id}{strategyTitles.get(plan.strategy_id) ? ` · ${strategyTitles.get(plan.strategy_id)}` : ""}</Badge> : null}
                </div>
                <p className="mt-1.5 text-sm">{plan.goal}</p>
                {plan.scope ? <p className="mt-1 text-xs text-muted-foreground">scope: {plan.scope}</p> : null}
                {plan.risks ? <p className="mt-1 text-xs text-muted-foreground">риски: {plan.risks}</p> : null}
                {plan.rollback_plan ? <p className="mt-1 text-xs text-muted-foreground">rollback: {plan.rollback_plan}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        title="Циклы разработки"
        hint="Гипотеза → baseline → оценка → вердикт и stop-rule"
        actions={(
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setBudgetOpen((open) => !open)}>
              Лимит циклов
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCycleOpen((open) => !open)}>
              {cycleOpen ? "Скрыть форму" : "Запустить цикл"}
            </Button>
          </div>
        )}
      >
        {budgetOpen ? (
          <div className="mb-4 space-y-3 rounded-lg border border-border/70 bg-background/40 p-3">
            <p className="text-xs text-muted-foreground">Общий лимит для задачи действует во всех её планах и типах циклов. Уже начатые циклы тоже считаются.</p>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-xs font-medium">
                Задача
                <Input aria-label="Задача для лимита циклов" className="mt-1" value={budgetForm.taskId}
                  onChange={(event) => setBudgetForm({ ...budgetForm, taskId: event.target.value })} placeholder="ABC-1" />
              </label>
              <label className="text-xs font-medium">
                Максимум циклов
                <Input aria-label="Максимум циклов задачи" className="mt-1" type="number" min={1} max={1000} step={1}
                  value={budgetForm.maxCycles} onChange={(event) => setBudgetForm({ ...budgetForm, maxCycles: event.target.value })} />
              </label>
            </div>
            <Button size="sm" disabled={busy !== null || !budgetValid}
              onClick={() => act("cycle-budget", "cycle_budget_set", { taskId: budgetForm.taskId.trim(), maxCycles: budgetMax })}>
              Сохранить лимит
            </Button>
          </div>
        ) : null}
        {cycleOpen ? (
          <div className="mb-4 space-y-3 rounded-lg border border-border/70 bg-background/40 p-3">
            <div className="grid gap-3 md:grid-cols-2">
              <SearchableSelect
                label="Тип"
                ariaLabel="Тип цикла"
                value={cycleForm.kind}
                onChange={(value) => setCycleForm({ ...cycleForm, kind: value })}
                placeholder="Поиск типа"
                className="w-full"
                options={[
                  { value: "implementation", label: "implementation" },
                  { value: "planning", label: "planning" },
                  { value: "strategy", label: "strategy" },
                ]}
              />
              <SearchableSelect
                label="План"
                ariaLabel="План цикла"
                value={cycleForm.planId}
                onChange={(next) => setCycleForm({ ...cycleForm, planId: next })}
                placeholder="Поиск плана"
                className="w-full"
                options={[
                  { value: "", label: "Без плана" },
                  ...plans.map((plan) => ({ value: String(plan.id), label: `#${plan.id} ${plan.title}` })),
                ]}
              />
              <SearchableSelect
                label="Стратегия"
                ariaLabel="Стратегия цикла"
                value={cycleForm.strategyId}
                onChange={(next) => setCycleForm({ ...cycleForm, strategyId: next })}
                placeholder="Поиск стратегии"
                className="w-full"
                options={[
                  { value: "", label: "Без стратегии" },
                  ...strategies.map((strategy) => ({ value: String(strategy.id), label: `#${strategy.id} ${strategy.title}` })),
                ]}
              />
              <label className="text-xs font-medium">
                Задача
                <Input className="mt-1" aria-label="Задача цикла" value={cycleForm.taskId} onChange={(event) => setCycleForm({ ...cycleForm, taskId: event.target.value })} placeholder="ABC-1" />
              </label>
              <label className="text-xs font-medium md:col-span-2">
                Гипотеза
                <Input className="mt-1" aria-label="Гипотеза цикла" value={cycleForm.hypothesis} onChange={(event) => setCycleForm({ ...cycleForm, hypothesis: event.target.value })} placeholder="Что проверяем и какой результат ожидаем" />
              </label>
              <label className="text-xs font-medium">
                Baseline (метрики)
                <Input className="mt-1" aria-label="Baseline цикла" value={cycleForm.baseline} onChange={(event) => setCycleForm({ ...cycleForm, baseline: event.target.value })} placeholder="score=7;coverage=88" />
              </label>
              <label className="text-xs font-medium">
                Guardrails (через |)
                <Input className="mt-1" aria-label="Guardrails цикла" value={cycleForm.guardrails} onChange={(event) => setCycleForm({ ...cycleForm, guardrails: event.target.value })} placeholder="coverage>=80" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submitCycle} disabled={busy !== null || !cycleForm.hypothesis.trim()}>
                {busy === "cycle" ? "Запуск…" : "Запустить цикл"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCycleOpen(false)} disabled={busy !== null}>Отмена</Button>
            </div>
          </div>
        ) : null}
        {cycles.length === 0 ? <EmptyState>Циклов пока нет.</EmptyState> : (
          <ul className="space-y-2">
            {cycles.map((cycle) => (
              <li key={cycle.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">#{cycle.id} {cycle.kind}</span>
                  <Badge tone={cycle.status === "open" ? "warn" : "neutral"}>{cycle.status}</Badge>
                  {cycle.verdict ? <Badge tone={planningStatusTone(cycle.verdict)}>{cycle.verdict}</Badge> : null}
                  {cycle.iteration ? <Badge tone="neutral">итерация {cycle.iteration}</Badge> : null}
                  {cycle.plan_id ? <Badge tone="violet">план #{cycle.plan_id}{planTitles.get(cycle.plan_id) ? ` · ${planTitles.get(cycle.plan_id)}` : ""}</Badge> : null}
                  {cycle.task_id ? <Badge tone="info">задача {cycle.task_id}</Badge> : null}
                </div>
                {cycle.hypothesis ? <p className="mt-1.5 text-sm">{cycle.hypothesis}</p> : null}
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span>baseline: {planningMetricsText(cycle.baseline)}</span>
                  <span>оценка: {planningMetricsText(cycle.evaluation)}</span>
                  <span>дельта: {planningMetricsText(cycle.metrics_delta)}</span>
                  {typeof cycle.improvement === "number" ? <span>улучшение: {cycle.improvement}</span> : null}
                  {Number(cycle.guardrail_violation) === 1 ? <span className="text-destructive">guardrail violation</span> : null}
                  {cycle.stop_reason ? <span>stop: {cycle.stop_reason}</span> : null}
                </div>
                {cycle.note ? <p className="mt-1 text-xs text-muted-foreground">заметка: {cycle.note}</p> : null}
                {cycle.status === "open" ? (
                  <div className="mt-2">
                    {closingCycleId === cycle.id ? (
                      <div className="space-y-2 rounded-lg border border-border/70 bg-background/50 p-3">
                        <div className="grid gap-2 md:grid-cols-3">
                          <label className="text-xs font-medium">
                            Оценка (метрики)
                            <Input className="mt-1" aria-label={`Оценка цикла ${cycle.id}`} value={closeForm.evaluation} onChange={(event) => setCloseForm({ ...closeForm, evaluation: event.target.value })} placeholder="score=8;coverage=90" />
                          </label>
                          <SearchableSelect
                            label="Вердикт"
                            ariaLabel={`Вердикт цикла ${cycle.id}`}
                            value={closeForm.verdict}
                            onChange={(value) => setCloseForm({ ...closeForm, verdict: value })}
                            placeholder="Поиск вердикта"
                            className="w-full"
                            options={[
                              { value: "keep", label: "keep" },
                              { value: "iterate", label: "iterate" },
                              { value: "revert", label: "revert" },
                              { value: "stop", label: "stop" },
                            ]}
                          />
                          <label className="text-xs font-medium">
                            Заметка
                            <Input className="mt-1" aria-label={`Заметка цикла ${cycle.id}`} value={closeForm.note} onChange={(event) => setCloseForm({ ...closeForm, note: event.target.value })} placeholder="Что изменилось" />
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={submitCloseCycle} disabled={busy !== null}>
                            {busy === `close:${cycle.id}` ? "Закрытие…" : "Закрыть цикл"}
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setClosingCycleId(null)} disabled={busy !== null}>Отмена</Button>
                        </div>
                      </div>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => { setClosingCycleId(cycle.id); setCloseForm({ evaluation: "", verdict: "keep", note: "" }); }}>
                        Закрыть цикл #{cycle.id}
                      </Button>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        title="Метрика по циклам"
        mark={<ProposalBadge />}
        hint="Первая числовая оценка из закрытых циклов"
      >
        {(() => {
          const points = cycles
            .filter((cycle) => cycle.status === "closed")
            .map((cycle) => ({ id: cycle.id, iteration: cycle.iteration ?? null, value: firstNumericMetric(cycle.evaluation) }))
            .filter((point): point is { id: number; iteration: number | null; value: number } => point.value !== null);
          if (points.length === 0) {
            return (
              <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-xs text-muted-foreground">
                В циклах пока нет числовых оценок — график появится после закрытия циклов с метриками.
              </div>
            );
          }
          const width = 320;
          const height = 130;
          const pad = 26;
          const values = points.map((point) => point.value);
          const min = Math.min(...values);
          const max = Math.max(...values);
          const span = max - min || 1;
          const x = (index: number) => pad + ((width - pad * 2) * (points.length === 1 ? 0.5 : index / (points.length - 1)));
          const y = (value: number) => height - pad - ((height - pad * 2) * (value - min)) / span;
          return (
            <div>
              <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Метрика по циклам" className="h-auto w-full max-w-xl text-primary">
                <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} className="stroke-border" />
                <polyline
                  points={points.map((point, index) => `${x(index)},${y(point.value)}`).join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                />
                {points.map((point, index) => (
                  <g key={`${point.id}-${index}`}>
                    <circle cx={x(index)} cy={y(point.value)} r={4} fill="currentColor" />
                    <text x={x(index)} y={y(point.value) - 8} textAnchor="middle" fontSize={10} className="fill-foreground">
                      {point.value}
                    </text>
                    <text x={x(index)} y={height - 8} textAnchor="middle" fontSize={10} className="fill-muted-foreground">
                      цикл {point.iteration ?? point.id}
                    </text>
                  </g>
                ))}
              </svg>
              <ProposalNote>В плагине метрики цикла показаны текстом; график — предложение.</ProposalNote>
            </div>
          );
        })()}
      </SectionCard>

      <SectionCard
        title="Решения"
        hint="Варианты, обоснование и blocking-блокировка задач"
        actions={(
          <Button variant="outline" size="sm" onClick={() => setDecisionOpen((open) => !open)}>
            {decisionOpen ? "Скрыть форму" : "Новое решение"}
          </Button>
        )}
      >
        {decisionOpen ? (
          <div className="mb-4 space-y-3 rounded-lg border border-border/70 bg-background/40 p-3">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-xs font-medium">
                Ключ
                <Input className="mt-1" aria-label="Ключ решения" value={decisionForm.key} onChange={(event) => setDecisionForm({ ...decisionForm, key: event.target.value })} placeholder="storage" />
              </label>
              <label className="text-xs font-medium">
                Название
                <Input className="mt-1" aria-label="Название решения" value={decisionForm.title} onChange={(event) => setDecisionForm({ ...decisionForm, title: event.target.value })} placeholder="Выбор хранилища" />
              </label>
              <label className="text-xs font-medium md:col-span-2">
                Контекст
                <Input className="mt-1" aria-label="Контекст решения" value={decisionForm.context} onChange={(event) => setDecisionForm({ ...decisionForm, context: event.target.value })} placeholder="Почему нужно решить" />
              </label>
              <label className="text-xs font-medium">
                Варианты (через |)
                <Input className="mt-1" aria-label="Варианты решения" value={decisionForm.options} onChange={(event) => setDecisionForm({ ...decisionForm, options: event.target.value })} placeholder="SQLite|Postgres" />
              </label>
              <label className="flex items-center gap-2 pt-5 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={decisionForm.blocking}
                  onChange={(event) => setDecisionForm({ ...decisionForm, blocking: event.target.checked })}
                />
                Blocking: блокировать старт задач до решения
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submitDecision} disabled={busy !== null || !decisionForm.key.trim() || !decisionForm.title.trim() || parsePlanningList(decisionForm.options).length === 0}>
                {busy === "decision" ? "Создание…" : "Создать решение"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setDecisionOpen(false)} disabled={busy !== null}>Отмена</Button>
            </div>
          </div>
        ) : null}
        {decisions.length === 0 ? <EmptyState>Решений пока нет.</EmptyState> : (
          <ul className="space-y-2">
            {decisions.map((decision) => (
              <li key={decision.memory_id} className="rounded-xl border border-border/70 bg-background/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">m_{decision.memory_id}</span>
                  <span className="font-medium">{decision.title}</span>
                  <Badge tone={planningStatusTone(decision.status)}>{decision.status}</Badge>
                  {Number(decision.blocking) === 1 ? <Badge tone={decision.status === "open" ? "danger" : "neutral"}>blocking</Badge> : null}
                </div>
                {decision.context ? <p className="mt-1 text-xs text-muted-foreground">{decision.context}</p> : null}
                <ul className="mt-1.5 space-y-0.5 text-sm">
                  {decision.options.map((option) => (
                    <li key={option.idx} className={cn(option.chosen ? "font-medium text-foreground" : "text-muted-foreground")}>
                      {option.idx}. {option.label}{option.chosen ? " ✓" : ""}
                    </li>
                  ))}
                </ul>
                {decision.rationale ? <p className="mt-1 text-xs text-muted-foreground">обоснование: {decision.rationale}</p> : null}
                {decision.status === "open" || decision.status === "candidate" ? (
                  <div className="mt-2">
                    {resolvingDecisionId === decision.memory_id ? (
                      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border/70 bg-background/50 p-3">
                        <SearchableSelect
                          label="Вариант"
                          ariaLabel={`Выбор решения m_${decision.memory_id}`}
                          value={resolveForm.choice}
                          onChange={(next) => setResolveForm({ ...resolveForm, choice: next })}
                          placeholder="Поиск варианта"
                          className="w-[220px] max-w-full"
                          options={decision.options.map((option) => ({
                            value: String(option.idx),
                            label: `${option.idx}. ${option.label}`,
                          }))}
                        />
                        <label className="min-w-[220px] flex-1 text-xs font-medium">
                          Обоснование
                          <Input className="mt-1" aria-label={`Обоснование решения m_${decision.memory_id}`} value={resolveForm.rationale} onChange={(event) => setResolveForm({ ...resolveForm, rationale: event.target.value })} placeholder="Почему выбран этот вариант" />
                        </label>
                        <Button size="sm" onClick={() => submitResolve(decision.memory_id)} disabled={busy !== null || !resolveForm.rationale.trim()}>
                          {busy === `resolve:${decision.memory_id}` ? "Сохранение…" : "Принять"}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setResolvingDecisionId(null)} disabled={busy !== null}>Отмена</Button>
                      </div>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => { setResolvingDecisionId(decision.memory_id); setResolveForm({ choice: String(decision.options[0]?.idx ?? 1), rationale: "" }); }}>
                        Принять решение
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="mt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => act(`reopen:${decision.memory_id}`, "decision_reopen", { id: `m_${decision.memory_id}` })}
                      disabled={busy !== null}
                    >
                      {busy === `reopen:${decision.memory_id}` ? "Открытие…" : "Переоткрыть"}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

function PromptsTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [sort, setSort] = useState("count");
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? data.prompts.items.filter((prompt) =>
        prompt.text.toLowerCase().includes(needle)
        || prompt.projectNames.some((name) => name.toLowerCase().includes(needle)))
      : data.prompts.items;
    if (sort === "chars") return [...filtered].sort((a, b) => b.chars - a.chars);
    if (sort === "text") return [...filtered].sort((a, b) => a.text.localeCompare(b.text, "ru"));
    return [...filtered].sort((a, b) => b.count - a.count);
  }, [data.prompts.items, query, sort]);

  const copyPrompt = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(text);
      window.setTimeout(() => setCopied((current) => current === text ? null : current), 1500);
    }).catch(() => {});
  };

  if (!data.prompts.available) {
    return <EmptyState>История промптов недоступна: {data.prompts.error ?? "неизвестная ошибка"}</EmptyState>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по промптам и проектам" />
        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            ariaLabel="Сортировка промптов"
            value={sort}
            onChange={setSort}
            placeholder="Сортировка"
            className="w-[210px] max-w-full"
            options={[
              { value: "count", label: "По числу повторов" },
              { value: "chars", label: "По длине" },
              { value: "text", label: "По алфавиту" },
            ]}
          />
          <ProposalBadge />
          <Badge tone="neutral">запросов: {data.prompts.total}</Badge>
          <Badge tone="violet">уникальных: {data.prompts.unique}</Badge>
          <Badge tone="info">с вложениями: {data.prompts.withAttachments}</Badge>
        </div>
      </div>
      <ProposalNote>Сортировка промптов — предложение: в плагине показывались последние повторяющиеся запросы.</ProposalNote>
      {visible.length === 0 ? <EmptyState>Промпты не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((prompt, index) => (
            <li key={`${prompt.lastUsedAt}-${index}`} className="rounded-xl border border-border/70 bg-background/40 p-3">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{prompt.text}</p>
                <div className="flex shrink-0 items-center gap-1">
                  {prompt.count > 1 ? <Badge tone="violet">×{prompt.count}</Badge> : null}
                  <Button variant="ghost" size="sm" onClick={() => copyPrompt(prompt.text)} aria-label="Скопировать промпт">
                    <Icon name={copied === prompt.text ? "Check" : "Copy"} className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span>≈ {formatNumber(prompt.approxTokens)} токенов</span>
                <span>{formatNumber(prompt.chars)} симв.</span>
                {prompt.lastUsedAt ? <span>{formatDateTime(prompt.lastUsedAt)}</span> : null}
                {prompt.projectNames.length ? <span>проекты: {prompt.projectNames.join(", ")}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const MEMORY_VIEWS_KEY = "aks-memory-views-v1";
const MEMORY_COLUMNS = [
  { id: "id", label: "ID" },
  { id: "record", label: "Запись" },
  { id: "project", label: "Проект" },
  { id: "type", label: "Тип" },
  { id: "status", label: "Статус" },
  { id: "scope", label: "Область" },
  { id: "updated", label: "Обновлено" },
] as const;
type MemoryColumnId = (typeof MEMORY_COLUMNS)[number]["id"];

type MemoryViewFilter = "all" | "proposed" | "disputed";
type MemoryGroupBy = "none" | "project" | "type" | "status" | "scope";

type MemorySavedView = {
  name: string;
  query: string;
  status: string;
  project: string;
  type: string;
  sortDesc: boolean;
  hiddenColumns: MemoryColumnId[];
  view?: MemoryViewFilter;
  group?: MemoryGroupBy;
};

function loadMemoryViews(): MemorySavedView[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(MEMORY_VIEWS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const record = item as Record<string, unknown>;
      if (typeof record.name !== "string" || !record.name.trim()) return [];
      const hidden = Array.isArray(record.hiddenColumns)
        ? record.hiddenColumns.filter((id): id is MemoryColumnId => (
          typeof id === "string" && MEMORY_COLUMNS.some((column) => column.id === id)
        ))
        : [];
      return [{
        name: record.name.trim(),
        query: typeof record.query === "string" ? record.query : "",
        status: typeof record.status === "string" ? record.status : "all",
        project: typeof record.project === "string" ? record.project : "all",
        type: typeof record.type === "string" ? record.type : "all",
        sortDesc: typeof record.sortDesc === "boolean" ? record.sortDesc : true,
        hiddenColumns: [...new Set(hidden)],
        view: record.view === "proposed" || record.view === "disputed" ? record.view : "all",
        group: record.group === "project" || record.group === "type" || record.group === "status" || record.group === "scope" ? record.group : "none",
      }];
    });
  } catch {
    return [];
  }
}

function saveMemoryViews(views: MemorySavedView[]) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(MEMORY_VIEWS_KEY, JSON.stringify(views));
  } catch {
    // localStorage may be unavailable (private mode, quota, jsdom restrictions)
  }
}

function MemoryTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortDesc, setSortDesc] = useState(true);
  const [view, setView] = useState<MemoryViewFilter>("all");
  const [group, setGroup] = useState<MemoryGroupBy>("none");
  const [hiddenColumns, setHiddenColumns] = useState<Set<MemoryColumnId>>(() => new Set());
  const [savedViews, setSavedViews] = useState<MemorySavedView[]>(() => loadMemoryViews());

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of data.projects) map.set(project.id, project.name);
    for (const memory of data.memories) {
      if (memory.projectId && !map.has(memory.projectId)) {
        map.set(memory.projectId, memory.projectName ?? memory.projectId);
      }
    }
    return [...map.entries()];
  }, [data.projects, data.memories]);

  const typeOptions = useMemo(() => {
    const types = new Set<string>();
    for (const item of data.memoryTypes) if (item.type) types.add(item.type);
    for (const memory of data.memories) if (memory.type) types.add(memory.type);
    return [...types];
  }, [data.memoryTypes, data.memories]);

  const visibleColumns = useMemo(
    () => MEMORY_COLUMNS.filter((column) => !hiddenColumns.has(column.id)),
    [hiddenColumns],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = data.memories.filter((memory) => {
      if (view === "proposed" && memory.status !== "proposed") return false;
      if (view === "disputed" && memory.status !== "disputed") return false;
      if (status !== "all" && memory.status !== status) return false;
      if (projectFilter !== "all" && (memory.projectId ?? "") !== projectFilter) return false;
      if (typeFilter !== "all" && memory.type !== typeFilter) return false;
      if (!needle) return true;
      return [memory.title, memory.key, memory.projectName, memory.type, memory.scope, memory.status]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
    return filtered.sort((a, b) => (sortDesc ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt));
  }, [data.memories, projectFilter, query, sortDesc, status, typeFilter, view]);

  const toggleColumn = (id: MemoryColumnId, show: boolean) => {
    setHiddenColumns((current) => {
      const next = new Set(current);
      if (show) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const saveView = () => {
    let rawName: string | null = null;
    try {
      rawName = typeof window !== "undefined" && typeof window.prompt === "function"
        ? window.prompt("Имя представления")
        : null;
    } catch {
      rawName = null;
    }
    const name = rawName?.trim();
    if (!name) return;
    const next = [
      ...savedViews.filter((view) => view.name !== name),
      {
        name,
        query,
        status,
        project: projectFilter,
        type: typeFilter,
        sortDesc,
        hiddenColumns: [...hiddenColumns],
        view,
        group,
      },
    ];
    setSavedViews(next);
    saveMemoryViews(next);
  };

  const applyView = (saved: MemorySavedView) => {
    setQuery(saved.query);
    setStatus(saved.status);
    setProjectFilter(saved.project);
    setTypeFilter(saved.type);
    setSortDesc(saved.sortDesc);
    setHiddenColumns(new Set(saved.hiddenColumns));
    setView(saved.view ?? "all");
    setGroup(saved.group ?? "none");
  };

  const deleteView = (name: string) => {
    const next = savedViews.filter((view) => view.name !== name);
    setSavedViews(next);
    saveMemoryViews(next);
  };

  const renderCell = (memory: DashboardData["memories"][number], column: MemoryColumnId) => {
    if (column === "id") {
      return <span className="font-mono text-xs text-muted-foreground">m_{memory.id}</span>;
    }
    if (column === "record") {
      return (
        <div className="min-w-[220px] max-w-sm">
          <div className="break-words font-medium">{memory.title}</div>
          <div className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">{memory.key}</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            rev {memory.revision} · conf {memory.confidence.toFixed(2)}
            {memory.source ? ` · ${memory.source}` : ""}
          </div>
        </div>
      );
    }
    if (column === "project") {
      return <span className="text-xs text-muted-foreground">{memory.projectName ?? "—"}</span>;
    }
    if (column === "type") {
      return <Badge tone="neutral">{memory.type}</Badge>;
    }
    if (column === "status") {
      return <Badge tone={memoryTone(memory.status)}>{MEMORY_STATUS_LABEL[memory.status] ?? memory.status}</Badge>;
    }
    if (column === "scope") {
      return <Badge tone="info">{SCOPE_LABEL[memory.scope] ?? memory.scope}</Badge>;
    }
    return <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDate(memory.updatedAt)}</span>;
  };

  return (
    <div className="space-y-4">
      <div className="inline-flex flex-wrap rounded-lg border border-border p-0.5" role="tablist" aria-label="Представления памяти">
        {([
          ["all", "Все записи"],
          ["proposed", "Предложения"],
          ["disputed", "Спорные"],
        ] as const).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            role="tab"
            variant="ghost"
            size="sm"
            aria-selected={view === value}
            aria-pressed={view === value}
            onClick={() => setView(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по памяти" />
        <SearchableSelect
          ariaLabel="Фильтр памяти по статусу"
          value={status}
          onChange={setStatus}
          placeholder="Все статусы"
          className="w-[190px] max-w-full"
          options={[
            { value: "all", label: "Все статусы" },
            ...Object.entries(MEMORY_STATUS_LABEL).map(([value, label]) => ({ value, label })),
          ]}
        />
        <SearchableSelect
          ariaLabel="Фильтр памяти по проекту"
          value={projectFilter}
          onChange={setProjectFilter}
          placeholder="Поиск проекта"
          className="w-[220px] max-w-full"
          options={[
            { value: "all", label: "Все проекты" },
            ...projectOptions.map(([id, name]) => ({ value: id, label: name })),
          ]}
        />
        <SearchableSelect
          ariaLabel="Фильтр памяти по типу"
          value={typeFilter}
          onChange={setTypeFilter}
          placeholder="Поиск типа"
          className="w-[180px] max-w-full"
          options={[
            { value: "all", label: "Все типы" },
            ...typeOptions.map((type) => ({ value: type, label: type })),
          ]}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setSortDesc((current) => !current)}
        >
          <Icon name="Clock" className="size-3.5" aria-hidden />
          {sortDesc ? "Сначала новые" : "Сначала старые"}
        </Button>
        <div className="flex min-w-[220px] flex-wrap items-center gap-1.5">
          <SearchableSelect
            ariaLabel="Группировка памяти"
            value={group}
            onChange={(value) => setGroup(value as MemoryGroupBy)}
            placeholder="Без группировки"
            className="w-[200px] max-w-full"
            options={[
              { value: "none", label: "Без группировки" },
              { value: "project", label: "По проекту" },
              { value: "type", label: "По типу" },
              { value: "status", label: "По статусу" },
              { value: "scope", label: "По области" },
            ]}
          />
          <ProposalBadge />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={saveView}>
          Сохранить вид
        </Button>
      </div>
      {savedViews.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Сохранённые виды">
          <span className="text-xs text-muted-foreground">Сохранённые виды:</span>
          {savedViews.map((view) => (
            <span key={view.name} className="inline-flex items-center gap-0.5 rounded-full border border-border bg-muted/40 p-0.5">
              <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full px-2.5" onClick={() => applyView(view)}>
                {view.name}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 rounded-full px-2"
                aria-label={`Удалить вид ${view.name}`}
                onClick={() => deleteView(view.name)}
              >
                ×
              </Button>
            </span>
          ))}
        </div>
      ) : null}
      <details className="rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-xs">
        <summary className="cursor-pointer select-none font-medium text-muted-foreground">Поля таблицы</summary>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
          {MEMORY_COLUMNS.map((column) => (
            <label key={column.id} className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={!hiddenColumns.has(column.id)}
                onChange={(event) => toggleColumn(column.id, event.target.checked)}
                className="accent-primary"
              />
              {column.label}
            </label>
          ))}
        </div>
      </details>
      <div className="flex flex-wrap gap-1.5">
        {data.memoryTypes.map((item) => (
          <Badge key={item.type} tone="neutral">{item.type}: {item.count}</Badge>
        ))}
        {data.memoryScopes.map((item) => (
          <Badge key={item.scope} tone="info">{SCOPE_LABEL[item.scope] ?? item.scope}: {item.count}</Badge>
        ))}
      </div>
      <ProposalNote>
        Вкладки-представления и группировка — предложение: в плагине были только фильтры, сохранённые виды и поля таблицы.
      </ProposalNote>
      {visible.length === 0 ? <EmptyState>Записи памяти не найдены.</EmptyState> : (
        <div className="overflow-x-auto rounded-xl border border-border/70">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-border/60 bg-muted/30 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <tr>
                {visibleColumns.map((column) => (
                  <th key={column.id} scope="col" className="whitespace-nowrap px-3 py-2">{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {visibleColumns.length === 0 ? (
                <tr>
                  <td colSpan={1} className="px-3 py-6 text-center text-muted-foreground">Нет выбранных колонок</td>
                </tr>
              ) : group === "none" ? visible.map((memory) => (
                <tr key={memory.id} data-aks-memory-id={memory.id} className="align-top">
                  {visibleColumns.map((column) => (
                    <td key={column.id} className="px-3 py-2.5">{renderCell(memory, column.id)}</td>
                  ))}
                </tr>
              )) : (() => {
                const groupLabel = (memory: DashboardData["memories"][number]) => {
                  if (group === "project") return memory.projectName ?? "Без проекта";
                  if (group === "type") return memory.type;
                  if (group === "status") return MEMORY_STATUS_LABEL[memory.status] ?? memory.status;
                  return SCOPE_LABEL[memory.scope] ?? memory.scope;
                };
                const grouped = new Map<string, DashboardData["memories"]>();
                for (const memory of visible) {
                  const label = groupLabel(memory);
                  const list = grouped.get(label) ?? [];
                  list.push(memory);
                  grouped.set(label, list);
                }
                return [...grouped.entries()].flatMap(([label, items]) => [
                  <tr key={`group-${label}`} className="bg-muted/30">
                    <td colSpan={visibleColumns.length} className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
                      {label} · {items.length}
                    </td>
                  </tr>,
                  ...items.map((memory) => (
                    <tr key={memory.id} data-aks-memory-id={memory.id} className="align-top">
                      {visibleColumns.map((column) => (
                        <td key={column.id} className="px-3 py-2.5">{renderCell(memory, column.id)}</td>
                      ))}
                    </tr>
                  )),
                ]);
              })()}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const SKILLS_SH_ORIGIN = "https:" + "//skills.sh";

function SkillsTab({
  data,
  onChanged,
}: {
  data: DashboardData;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState("default");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<
    { scope: "global" } | { scope: "project"; projectId: string } | null
  >(null);
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [projectTarget, setProjectTarget] = useState("");
  const [online, setOnline] = useState<{
    local: Array<Record<string, unknown>>;
    output: string | null;
  } | null>(null);
  const projectTargets = useMemo(
    () => data.projects.filter((project) => Boolean(project.bbProjectId)),
    [data.projects],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = data.skills.filter((skill) => {
      if (scopeFilter !== "all" && skill.scope !== scopeFilter) return false;
      if (statusFilter !== "all" && skill.status !== statusFilter) return false;
      if (!needle) return true;
      return skill.name.toLowerCase().includes(needle)
        || skill.description.toLowerCase().includes(needle)
        || skill.origin.toLowerCase().includes(needle)
        || (skill.projectName ?? "").toLowerCase().includes(needle);
    });
    if (sort === "uses") return [...rows].sort((a, b) => b.usageCount - a.usageCount);
    if (sort === "name") return [...rows].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "upd") return [...rows].sort((a, b) => b.updatedAt - a.updatedAt);
    return rows;
  }, [data.skills, query, scopeFilter, sort, statusFilter]);

  const runAction = (key: string, action: Promise<{ ok: boolean; message: string }>, onDone?: () => void) => {
    setBusy(key);
    setMessage(null);
    setError(null);
    action.then((result) => {
      if (result.ok) {
        setMessage(result.message);
        onDone?.();
        onChanged();
      } else {
        setError(result.message);
      }
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setBusy(null));
  };

  const syncSkills = () => {
    setSyncResult(null);
    runAction("sync", rpc.call("skills_sync", {}).then((result) => {
      setSyncResult({ ok: result.ok, message: result.message });
      return result;
    }));
  };

  const syncProjectSkills = () => {
    if (!projectTarget) return;
    setSyncResult(null);
    runAction("project-sync", rpc.call("project_skills_sync", { projectId: projectTarget }).then((result) => {
      setSyncResult({ ok: result.ok, message: result.message });
      return result;
    }));
  };

  const toggleSkillsRouter = (enabled: boolean) => {
    runAction("router", rpc.call("skills_router_update", { enabled }).then((result) => ({
      ok: result.ok,
      message: result.message,
    })));
  };

  const projectIdForSkill = (skill: DashboardData["skills"][number]): string | null => (
    skill.bbProjectId ?? (skill.projectId
      ? data.projects.find((project) => project.id === skill.projectId)?.bbProjectId ?? null
      : null)
  );

  const transition = (skill: DashboardData["skills"][number], action: "promote" | "archive") => {
    if (skill.scope === "project") {
      const projectId = projectIdForSkill(skill);
      if (!projectId) {
        setError("Проектный навык не привязан к проекту BB: сначала привяжите проект.");
        return;
      }
      runAction(`${action}:${skill.name}`, rpc.call("project_skills_transition", {
        projectId,
        name: skill.name,
        action,
      }));
      return;
    }
    runAction(`${action}:${skill.name}`, rpc.call("skills_transition", { name: skill.name, action }));
  };

  const closeDraft = () => {
    setDraftOpen(false);
    setEditingName(null);
    setEditingTarget(null);
    setDraftName("");
    setDraftDescription("");
    setDraftBody("");
  };

  const toggleNewDraft = () => {
    if (draftOpen && editingName === null) {
      closeDraft();
      return;
    }
    setEditingName(null);
    setEditingTarget(null);
    setDraftName("");
    setDraftDescription("");
    setDraftBody("");
    setDraftOpen(true);
  };

  const saveDraft = () => {
    if (editingName && editingTarget?.scope === "project") {
      runAction("draft", rpc.call("project_skills_draft", {
        projectId: editingTarget.projectId,
        name: editingName,
        description: draftDescription.trim(),
        body: draftBody.trim(),
      }), closeDraft);
      return;
    }
    const name = editingName ?? draftName.trim();
    runAction("draft", rpc.call("skills_draft", {
      name,
      description: draftDescription.trim(),
      body: draftBody.trim(),
    }), closeDraft);
  };

  const editHint = (skill: DashboardData["skills"][number]): string | null => {
    if (skill.origin === "agent" || skill.origin === "user") return null;
    return "Управляется источником";
  };

  const loadEdit = (
    skill: DashboardData["skills"][number],
    request: Promise<{ ok: boolean; skill?: unknown; content?: string; message?: string }>,
    target: { scope: "global" } | { scope: "project"; projectId: string },
  ) => {
    setBusy(`edit:${skill.name}`);
    setMessage(null);
    setError(null);
    request.then((result) => {
      if (!result.ok) {
        setError(result.message ?? "Не удалось загрузить навык");
        return;
      }
      const loaded = (result.skill && typeof result.skill === "object"
        ? result.skill as { description?: unknown }
        : null);
      const description = typeof loaded?.description === "string" && loaded.description.trim()
        ? loaded.description
        : skill.description;
      const raw = result.content ?? "";
      const frontmatter = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
      setEditingName(skill.name);
      setEditingTarget(target);
      setDraftName(skill.name);
      setDraftDescription(description);
      setDraftBody((frontmatter ? raw.slice(frontmatter[0].length) : raw).trim());
      setDraftOpen(true);
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setBusy(null));
  };

  const openEdit = (skill: DashboardData["skills"][number]) => {
    if (editHint(skill)) return;
    if (skill.scope === "project") {
      const projectId = projectIdForSkill(skill);
      if (!projectId) {
        setError("Проектный навык не привязан к проекту BB: сначала привяжите проект.");
        return;
      }
      loadEdit(
        skill,
        rpc.call("project_skills_get", { projectId, name: skill.name }),
        { scope: "project", projectId },
      );
      return;
    }
    loadEdit(
      skill,
      rpc.call("skills_get", { name: skill.name, includeDraft: true }),
      { scope: "global" },
    );
  };

  const searchOnline = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setBusy("online-search");
    setMessage(null);
    setError(null);
    setOnline(null);
    rpc.call("skills_search_online", { query: trimmed }).then((result) => {
      const payload = result.result && typeof result.result === "object"
        ? result.result as { local?: unknown; online?: unknown }
        : null;
      const local = Array.isArray(payload?.local)
        ? payload.local.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        : [];
      const onlinePayload = payload?.online && typeof payload.online === "object"
        ? payload.online as { output?: unknown; error?: unknown }
        : null;
      const output = typeof onlinePayload?.output === "string" ? onlinePayload.output : null;
      const onlineError = typeof onlinePayload?.error === "string" ? onlinePayload.error : null;
      if (!result.ok || onlineError) {
        setError(onlineError ?? result.message ?? "Поиск на skills.sh недоступен");
        setOnline({ local, output });
        return;
      }
      setMessage(result.message);
      setOnline({ local, output });
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setBusy(null));
  };

  const routerStats = data.skillsRouterStats;
  const totalPart = routerStats.totalSkills > routerStats.managedSkills
    ? `${routerStats.totalSkills} (AKS: ${routerStats.managedSkills})`
    : `${routerStats.totalSkills}`;
  const routerSavingsText = routerStats.savingsTokens > 0
    ? `оценка экономии в каталоге AKS ≈${routerStats.savingsPercent}% (≈${formatNumber(routerStats.savingsTokens)} токенов)`
    : "для этого каталога экономия не ожидается";

  return (
    <div className="space-y-4">
      <SectionCard title="Роутер навыков">
        <SettingRow
          label="Умный роутер навыков"
          hint={`Сокращает объём контекста каталога за счёт умной маршрутизации по категориям: сейчас в системе ${totalPart} навыков — ${routerSavingsText}. Включён — агенту виден только skill-router и нужные навыки загружаются по запросу; выключен — все активные навыки возвращаются.`}
          htmlFor="aks-skills-router"
        >
          <Switch
            id="aks-skills-router"
            checked={data.settings.skillsRouterEnabled}
            onChange={toggleSkillsRouter}
            label="Умный роутер навыков"
          />
        </SettingRow>
      </SectionCard>
      <SectionCard
        title="Синхронизация"
        mark={<ProposalBadge />}
        hint="Что и куда передаётся и чем закончилась последняя попытка"
      >
        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <div className="text-xs font-medium text-muted-foreground">Направление</div>
            <div className="mt-0.5 text-sm">AKS → агенты</div>
            <p className="mt-0.5 text-xs text-muted-foreground">навыки из AKS попадают в OpenCode, Codex и Claude</p>
          </div>
          <div>
            <div className="text-xs font-medium text-muted-foreground">Область</div>
            <div className="mt-0.5 text-sm">Глобально и проекты</div>
            <p className="mt-0.5 text-xs text-muted-foreground">глобальные навыки читают все, проектные — только свой проект</p>
          </div>
          <div>
            <div className="text-xs font-medium text-muted-foreground">Последняя синхронизация</div>
            <div className="mt-0.5 text-sm">
              {syncResult ? (syncResult.ok ? <Badge tone="success">успешно</Badge> : <Badge tone="danger">ошибка</Badge>) : <Badge tone="neutral">не запускалась в этой сессии</Badge>}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {syncResult ? "результат показан в сообщении над списком действий" : "запустите синхронизацию, чтобы увидеть результат"}
            </p>
          </div>
        </div>
        <ProposalNote>В плагине видны только сообщения об успехе или ошибке синхронизации. Постоянная сводка — предложение.</ProposalNote>
      </SectionCard>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по навыкам" />
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="success">активных: {data.counts.skillsActive}</Badge>
          <Badge tone="warn">черновиков: {data.counts.skillsDraft}</Badge>
          <Badge tone="neutral">всего: {data.counts.skills}</Badge>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchableSelect
          ariaLabel="Область навыка"
          value={scopeFilter}
          onChange={setScopeFilter}
          placeholder="Все области"
          className="w-[170px] max-w-full"
          options={[
            { value: "all", label: "Все области" },
            { value: "global", label: "Глобальные" },
            { value: "project", label: "Проектные" },
          ]}
        />
        <SearchableSelect
          ariaLabel="Статус навыка"
          value={statusFilter}
          onChange={setStatusFilter}
          placeholder="Все статусы"
          className="w-[170px] max-w-full"
          options={[
            { value: "all", label: "Все статусы" },
            { value: "active", label: "Активные" },
            { value: "draft", label: "Черновики" },
            { value: "archived", label: "В архиве" },
          ]}
        />
        <SearchableSelect
          ariaLabel="Сортировка навыков"
          value={sort}
          onChange={setSort}
          placeholder="Сортировка"
          className="w-[200px] max-w-full"
          options={[
            { value: "default", label: "Как в плагине" },
            { value: "uses", label: "По использованию" },
            { value: "name", label: "По имени" },
            { value: "upd", label: "По обновлению" },
          ]}
        />
        <ProposalBadge />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={syncSkills} disabled={busy !== null}>
          <Icon name={busy === "sync" ? "Spinner" : "RotateCcw"} className={cn("mr-1.5 size-4", busy === "sync" && "animate-spin")} aria-hidden />
          Синхронизировать источники
        </Button>
        <SearchableSelect
          ariaLabel="Проект для синхронизации проектных навыков"
          value={projectTarget}
          onChange={setProjectTarget}
          placeholder="Проект…"
          className="w-[220px] max-w-full"
          options={[
            { value: "", label: "Проект…" },
            ...projectTargets.map((project) => ({ value: project.bbProjectId ?? "", label: project.name })),
          ]}
        />
        <Button variant="outline" size="sm" onClick={syncProjectSkills} disabled={busy !== null || !projectTarget}>
          <Icon name={busy === "project-sync" ? "Spinner" : "RotateCcw"} className={cn("mr-1.5 size-4", busy === "project-sync" && "animate-spin")} aria-hidden />
          Синхронизировать проектные
        </Button>
        <Button variant="outline" size="sm" onClick={searchOnline} disabled={busy !== null || !query.trim()}>
          <Icon name={busy === "online-search" ? "Spinner" : "Search"} className={cn("mr-1.5 size-4", busy === "online-search" && "animate-spin")} aria-hidden />
          {busy === "online-search" ? "Поиск…" : "Искать на skills.sh"}
        </Button>
        <a
          href={`${SKILLS_SH_ORIGIN}/?q=${encodeURIComponent(query.trim())}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon name="ExternalLink" className="size-3.5" aria-hidden />
          Открыть на skills.sh
        </a>
        <Button variant="outline" size="sm" onClick={toggleNewDraft}>
          <Icon name="Sparkles" className="mr-1.5 size-4" aria-hidden />
          Новый глобальный черновик
        </Button>
        {message ? <span className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
      </div>
      {online ? (
        <section
          role="region"
          aria-label="Результаты поиска на skills.sh"
          className="rounded-xl border border-border/80 bg-background/40 p-4"
        >
          <h3 className="text-sm font-semibold">Предложения skills.sh</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Ничего не устанавливается автоматически: проверьте источник и установите навык вручную.
          </p>
          {online.local.length ? (
            <ul className="mt-3 space-y-1.5 text-sm">
              {online.local.map((item, index) => (
                <li key={`${String(item.name ?? index)}-${index}`} className="break-words">
                  <span className="font-mono text-xs font-medium">{String(item.name ?? "—")}</span>
                  {typeof item.description === "string" && item.description ? (
                    <span className="text-muted-foreground"> — {item.description}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {online.output ? (
            <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/30 p-3 font-mono text-xs">
              {online.output}
            </pre>
          ) : (
            <p className="mt-3 text-xs text-muted-foreground">Публичных совпадений нет или поиск не вернул текст.</p>
          )}
        </section>
      ) : null}
      {draftOpen ? (
        <section className="rounded-xl border border-border/80 bg-background/40 p-4">
          <h3 className="text-sm font-semibold">
            {editingName ? `Редактирование навыка ${editingName}` : "Черновик глобального навыка"}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {editingName
              ? "Сохранение обновит навык с тем же именем. Проверьте описание и процедуру перед сохранением."
              : "Глобальные навыки управляются человеком; агент не может их менять. Черновик не виден агентам, пока вы не активируете его. Описание должно начинаться с «Use when …» или «Используй …»."}
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="aks-skill-name" className="text-xs font-medium">Имя (slug)</label>
              <Input
                id="aks-skill-name"
                className="mt-1 font-mono text-xs"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                readOnly={editingName !== null}
                placeholder="release-check"
              />
            </div>
            <div>
              <label htmlFor="aks-skill-description" className="text-xs font-medium">Когда использовать</label>
              <Input
                id="aks-skill-description"
                className="mt-1 text-xs"
                value={draftDescription}
                onChange={(event) => setDraftDescription(event.target.value)}
                placeholder="Use when preparing a project release."
              />
            </div>
          </div>
          <div className="mt-3">
            <label htmlFor="aks-skill-body" className="text-xs font-medium">Процедура</label>
            <textarea
              id="aks-skill-body"
              value={draftBody}
              onChange={(event) => setDraftBody(event.target.value)}
              rows={5}
              placeholder="1. Run tests…&#10;2. Update changelog…&#10;3. Tag release…"
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={saveDraft}
              disabled={busy !== null || !draftName.trim() || !draftDescription.trim() || !draftBody.trim()}
            >
              {busy === "draft"
                ? (editingName ? "Сохранение…" : "Создание…")
                : (editingName ? "Сохранить изменения" : "Создать черновик")}
            </Button>
            <Button variant="ghost" size="sm" onClick={closeDraft} disabled={busy !== null}>
              Отмена
            </Button>
          </div>
        </section>
      ) : null}
      <ProposalNote>
        Фильтры по области и статусу и сортировка — предложение: в плагине был только поиск и выбор проекта.
      </ProposalNote>
      {visible.length === 0 ? <EmptyState>Навыки не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((skill) => {
            const hint = editHint(skill);
            return (
            <li key={skill.name} className="rounded-xl border border-border/70 bg-background/40 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{skill.name}</span>
                    <Badge tone={skill.status === "active" ? "success" : skill.status === "draft" ? "warn" : "neutral"}>
                      {skill.status}
                    </Badge>
                    <Badge tone={skill.scope === "project" ? "violet" : "neutral"}>
                      {skill.scope === "project" ? "project" : "global"}
                    </Badge>
                    <Badge tone="info">{skill.origin}</Badge>
                    {skill.projectName ? <Badge tone="neutral">{skill.projectName}</Badge> : null}
                  </div>
                  {skill.description && skill.description !== ">-" ? (
                    <p className="mt-1.5 break-words text-sm text-muted-foreground">{skill.description}</p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
                    <span>использований: {skill.usageCount}</span>
                    <span>успешно: {skill.successCount}</span>
                    <span>ошибок: {skill.failureCount}</span>
                    <span>обновлён {formatDate(skill.updatedAt)}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  {hint ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled
                        aria-describedby={`aks-skill-edit-hint-${skill.name}`}
                      >
                        Редактировать
                      </Button>
                      <span id={`aks-skill-edit-hint-${skill.name}`} className="self-center text-[11px] text-muted-foreground">
                        {hint}
                      </span>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEdit(skill)}
                      disabled={busy !== null}
                    >
                      {busy === `edit:${skill.name}` ? "Загрузка…" : "Редактировать"}
                    </Button>
                  )}
                  {skill.status === "draft" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => transition(skill, "promote")}
                      disabled={busy !== null}
                    >
                      {busy === `promote:${skill.name}` ? "Активация…" : "Активировать"}
                    </Button>
                  ) : null}
                  {(skill.status === "draft" || skill.origin === "agent") && skill.status !== "archived" ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => transition(skill, "archive")}
                      disabled={busy !== null}
                    >
                      В архив
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ContextTab({ data }: { data: DashboardData }) {
  const { context } = data;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        <StatCard
          label="Всегда в контексте"
          value={`≈ ${formatNumber(context.alwaysOnTokens)} токенов`}
          hint={`${formatNumber(context.skillSummaryTokens)} — описание навыка, ${formatNumber(context.toolInstructionsTokens)} — все инструкции инструментов, максимум по режиму с учётом инструкций режима`}
          icon="Layers"
        />
        <StatCard
          label="Навык aks-memory"
          value={`≈ ${formatNumber(context.skillTokens)} токенов`}
          hint={`${formatNumber(context.skillChars)} символов; загружается по запросу`}
          icon="Sparkles"
        />
        <StatCard
          label="Лимиты выдачи"
          value={`${context.recallMaxTokens} / ${context.historyMaxTokens}`}
          hint="maxTokens на один вызов aks_recall / aks_history"
          icon="Target"
        />
      </div>
      <SectionCard
        title="Сколько контекста добавляет AKS"
        hint="Память не загружается целиком заранее — агент запрашивает её через ограниченные инструменты"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <dl className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Инструментов</dt>
            <dd>{context.toolCount}{context.toolNames?.length ? `: ${context.toolNames.join(", ")}` : ""}</dd>
            <dt className="text-muted-foreground">Инструкции инструментов</dt>
            <dd>{formatNumber(context.toolInstructionsChars)} симв. ≈ {formatNumber(context.toolInstructionsTokens)} токенов</dd>
            <dt className="text-muted-foreground">Каталог навыков</dt>
            <dd>{formatNumber(context.skillSummaryChars)} симв. ≈ {formatNumber(context.skillSummaryTokens)} токенов</dd>
            <dt className="text-muted-foreground">Итого постоянно</dt>
            <dd className="font-medium">≈ {formatNumber(context.alwaysOnTokens)} токенов</dd>
          </dl>
          <dl className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Лимит aks_recall</dt>
            <dd>{data.config.recallMaxTokens} токенов, до {data.config.recallLimit} записей по умолчанию</dd>
            <dt className="text-muted-foreground">Лимит aks_history</dt>
            <dd>{data.config.historyMaxTokens} токенов, до {data.config.historyLimit} записей по умолчанию</dd>
            <dt className="text-muted-foreground">Семантический поиск</dt>
            <dd>{data.config.semantic ? "включён" : "выключен (FTS5)"}</dd>
            <dt className="text-muted-foreground">MCP / агенты AKS</dt>
            <dd>MCP: {data.config.mcp ? "да" : "нет"} · {data.config.agents.length ? data.config.agents.join(", ") : "агенты не заданы"}</dd>
          </dl>
        </div>
      </SectionCard>
      {context.modes ? (
        <SectionCard
          title="Наборы инструментов по режимам"
          hint="configure() выдаёт диалогу только инструменты и инструкции его режима/роли"
        >
          <div className="grid gap-3 md:grid-cols-2">
            {Object.entries(context.modes).map(([key, mode]) => (
              <div key={key} className="rounded-lg border border-border/70 bg-background/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium">{key}</span>
                  <Badge tone="neutral">{mode.toolCount} инстр. · ≈{formatNumber(mode.instructionsTokens)} ток.</Badge>
                </div>
                <p className="mt-1.5 break-words text-[11px] text-muted-foreground">{mode.tools.join(", ")}</p>
              </div>
            ))}
          </div>
        </SectionCard>
      ) : null}
      <SectionCard title="Конфигурация AKS" hint="Путь и бюджеты из ~/.config/aks/config.json">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">AKS_HOME (узлы памяти)</dt><dd className="font-mono text-xs break-all">{data.storage.memoryDb}</dd></div>
          <div><dt className="text-xs text-muted-foreground">История</dt><dd className="font-mono text-xs break-all">{data.storage.historyDb}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Проекты (корень)</dt><dd className="font-mono text-xs">{data.config.projectsRoot}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Retention</dt><dd>{data.config.retentionDays} дней</dd></div>
        </dl>
      </SectionCard>
      <SectionCard
        title="Динамика и стоимость"
        mark={<ProposalBadge />}
        hint="Сколько контекста уходит со временем и сколько это стоит"
      >
        <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-5 text-center">
          <p className="text-sm font-medium">Динамики пока нет</p>
          <p className="mx-auto mt-1 max-w-lg text-xs leading-relaxed text-muted-foreground">
            График появится после 30 запросов с учётом потребления. Сейчас AKS видит только состав контекста.
          </p>
        </div>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-[220px_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Стоимость запросов</dt>
          <dd>Нет данных — нужен тариф и учёт потребления провайдера</dd>
          <dt className="text-muted-foreground">Входные и выходные токены</dt>
          <dd>Нет данных — провайдер не отдаёт их в AKS</dd>
          <dt className="text-muted-foreground">Что сделать</dt>
          <dd>Включить учёт потребления в BB — тогда здесь появятся график по дням и стоимость</dd>
        </dl>
        <ProposalNote>Динамика и стоимость — предложение: реальных данных о потреблении провайдера в AKS нет.</ProposalNote>
      </SectionCard>
    </div>
  );
}

type CloudFilters = {
  projectIds: string[];
  search: string;
  types: string;
  statuses: string;
  scopes: string;
  channels: string;
  days: string;
  pinnedOnly: boolean;
  conflictsOnly: boolean;
};

const EMPTY_CLOUD_FILTERS: CloudFilters = {
  projectIds: [],
  search: "",
  types: "",
  statuses: "active",
  scopes: "",
  channels: "",
  days: "",
  pinnedOnly: false,
  conflictsOnly: false,
};

const CLOUD_KIND_COLOR: Record<string, string> = {
  memory: "#38bdf8",
  decision: "#a78bfa",
  task: "#34d399",
  project: "#f59e0b",
  skill: "#f472b6",
  agent: "#facc15",
  strategy: "#fb7185",
  plan: "#2dd4bf",
  cycle: "#c084fc",
};

const CLOUD_KIND_LABEL: Record<string, string> = {
  memory: "память",
  decision: "решение",
  task: "задача",
  project: "проект",
  skill: "навык",
  agent: "агент",
  strategy: "стратегия",
  plan: "план",
  cycle: "цикл",
};

function cloudEdgeColor(relation: string, status?: string) {
  if (status === "open") return "#ef4444";
  if (relation === "conflicts") return "#ef4444";
  if (relation === "drift") return "#f59e0b";
  if (relation === "handoff") return "#34d399";
  if (relation === "claims") return "#facc15";
  if (relation === "supersedes") return "#a78bfa";
  return "#8f8f8f";
}

function cloudLayout(nodes: GraphData["nodes"], edges: GraphData["edges"]): Map<string, { x: number; y: number }> {
  const width = 1400;
  const height = 800;
  const points = new Map<string, { x: number; y: number }>();
  if (!nodes.length) return points;
  const centerX = width / 2;
  const centerY = height / 2;
  const count = nodes.length;
  const discRadius = Math.min(width, height) * 0.39;
  const positions = nodes.map((_, index) => {
    if (count === 1) return { x: centerX, y: centerY };
    const spread = Math.sqrt((index + 0.5) / count) * discRadius * 0.9;
    const angle = index * 2.399963229728653;
    return {
      x: centerX + Math.cos(angle) * spread,
      y: centerY + Math.sin(angle) * spread,
    };
  });
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const links: Array<[number, number]> = [];
  for (const edge of edges) {
    const source = indexById.get(edge.source);
    const target = indexById.get(edge.target);
    if (source !== undefined && target !== undefined && source !== target) links.push([source, target]);
  }
  const iterations = count <= 160 ? 140 : count <= 320 ? 80 : count <= 520 ? 45 : 24;
  const repulsionRange = count > 380 ? 105 : 175;
  const linkDistance = count > 380 ? 42 : 58;
  const maxRadius = Math.min(width, height) * 0.44;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const alpha = 1 - iteration / iterations;
    const forceX = new Array<number>(count).fill(0);
    const forceY = new Array<number>(count).fill(0);
    for (let i = 0; i < count; i += 1) {
      const current = positions[i]!;
      for (let j = i + 1; j < count; j += 1) {
        const other = positions[j]!;
        let dx = current.x - other.x;
        let dy = current.y - other.y;
        let distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 0.5) {
          dx = ((i - j) % 7) * 0.7 + 0.5;
          dy = 0.5;
          distance = Math.sqrt(dx * dx + dy * dy);
        }
        if (distance < repulsionRange) {
          const push = ((repulsionRange - distance) / distance) * 0.015 * alpha;
          forceX[i]! += dx * push;
          forceY[i]! += dy * push;
          forceX[j]! -= dx * push;
          forceY[j]! -= dy * push;
        }
      }
    }
    for (const [source, target] of links) {
      const a = positions[source]!;
      const b = positions[target]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = ((distance - linkDistance) / distance) * 0.0032 * alpha;
      forceX[source]! += dx * pull;
      forceY[source]! += dy * pull;
      forceX[target]! -= dx * pull;
      forceY[target]! -= dy * pull;
    }
    for (let i = 0; i < count; i += 1) {
      const current = positions[i]!;
      forceX[i]! += (centerX - current.x) * 0.0018 * alpha;
      forceY[i]! += (centerY - current.y) * 0.0018 * alpha;
      let nextX = Math.min(width - 34, Math.max(34, current.x + forceX[i]!));
      let nextY = Math.min(height - 28, Math.max(28, current.y + forceY[i]!));
      const dx = nextX - centerX;
      const dy = nextY - centerY;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > maxRadius) {
        nextX = centerX + (dx / distance) * maxRadius;
        nextY = centerY + (dy / distance) * maxRadius;
      }
      current.x = nextX;
      current.y = nextY;
    }
  }
  nodes.forEach((node, index) => {
    points.set(node.id, { x: Math.round(positions[index]!.x), y: Math.round(positions[index]!.y) });
  });
  return points;
}
function ProjectFilterPicker({
  projects,
  selected,
  onChange,
}: {
  projects: Array<{ id: string; name: string; code: string | null }>;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  const selectedProjects = selected
    .map((id) => projects.find((project) => project.id === id))
    .filter((project): project is { id: string; name: string; code: string | null } => Boolean(project));
  const label = selected.length === 0
    ? "Все проекты"
    : selected.length === 1
      ? selectedProjects[0]?.name ?? selected[0]
      : `Проекты: ${selected.length}`;
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? projects.filter((project) => `${project.name} ${project.code ?? ""}`.toLowerCase().includes(needle))
    : projects;
  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Фильтр по проектам"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-9 max-w-64 items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
      >
        <Icon name="Folder" className="size-3.5 shrink-0 text-sky-300" aria-hidden />
        <span className="min-w-0 truncate">{label}</span>
        {selected.length > 1 ? <span className="rounded bg-muted px-1 text-[10px] tabular-nums text-foreground">{selected.length}</span> : null}
        <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Выбор проектов"
          className="absolute left-0 top-11 z-50 w-72 rounded-xl border border-border bg-popover p-2 text-foreground shadow-2xl shadow-black/50 backdrop-blur"
        >
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Найти проект…"
            aria-label="Поиск проекта"
            className="h-8 w-full border-border bg-background text-xs text-foreground placeholder:text-muted-foreground"
          />
          <div className="mt-2 max-h-64 space-y-0.5 overflow-y-auto pr-1">
            <button
              type="button"
              onClick={() => onChange([])}
              className={cn(
                "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                selected.length === 0 ? "bg-sky-500/20 text-sky-700 dark:text-sky-300" : "text-foreground hover:bg-muted",
              )}
            >
              <Icon name="Layers" className="size-3.5" aria-hidden />
              Все проекты
            </button>
            {visible.map((project) => (
              <label key={project.id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs text-foreground transition-colors hover:bg-muted">
                <input
                  type="checkbox"
                  className="size-3.5 accent-sky-400"
                  checked={selected.includes(project.id)}
                  onChange={() => {
                    onChange(selected.includes(project.id)
                      ? selected.filter((id) => id !== project.id)
                      : [...selected, project.id]);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.code ? <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{project.code}</span> : null}
              </label>
            ))}
            {visible.length === 0 ? <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">Проекты не найдены</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ObsidianSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <div className="inline-flex min-w-[150px] items-center gap-1.5 text-[11px] text-muted-foreground">
      <span className="shrink-0">{label}</span>
      <SearchableSelect
        ariaLabel={`Фильтр: ${label}`}
        value={value}
        onChange={onChange}
        placeholder={`Поиск: ${label}`}
        className="w-[130px]"
        options={options}
      />
    </div>
  );
}

function CloudTab({ data }: { data: DashboardData }) {
  const rpc = useRpc<typeof rpcContract>();
  const [filters, setFilters] = useState<CloudFilters>({ ...EMPTY_CLOUD_FILTERS, statuses: "active" });
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 700, y: 400 });
  const graphSvgRef = useRef<SVGSVGElement>(null);
  const viewRef = useRef({ zoom, pan });
  viewRef.current = { zoom, pan };
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [showTasks, setShowTasks] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showMemory, setShowMemory] = useState(true);
  const [showProjects, setShowProjects] = useState(true);
  const [focus, setFocus] = useState("all");
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, { dx: number; dy: number }>>({});
  const nodeDragRef = useRef<{ pointerId: number; id: string; startX: number; startY: number; startDx: number; startDy: number; moved: boolean } | null>(null);
  const suppressNodeClickRef = useRef(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [panel, setPanel] = useState<"details" | "metrics" | null>(null);

  const load = useCallback((next: CloudFilters) => {
    setLoading(true);
    setError(null);
    const input = {
      limit: 600,
      ...(next.projectIds.length ? { projectIds: next.projectIds } : {}),
      ...(next.scopes ? { scopes: next.scopes } : {}),
      ...(next.types ? { types: next.types } : {}),
      ...(next.statuses ? { statuses: next.statuses } : {}),
      ...(next.channels ? { channels: next.channels } : {}),
      ...(next.days ? { days: Number(next.days) } : {}),
      ...(next.pinnedOnly ? { pinnedOnly: true } : {}),
      ...(next.conflictsOnly ? { conflictsOnly: true } : {}),
      ...(next.search.trim() ? { search: next.search.trim() } : {}),
    };
    rpc.call("graph", input).then((result) => {
      setGraph(result);
      setSelectedId((current) => (
        current && result.nodes.some((node) => node.id === current) ? current : null
      ));
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setLoading(false));
  }, [rpc]);

  useEffect(() => {
    load(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = (next: CloudFilters) => {
    setFilters(next);
    load(next);
  };
  const resetFilters = () => apply({ ...EMPTY_CLOUD_FILTERS, statuses: "active" });

  const rawNodes = graph?.nodes ?? [];
  const rawEdges = graph?.edges ?? [];
  const focusOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of data.projects) map.set(project.id, project.name);
    for (const node of rawNodes) {
      if (node.project_id && !map.has(node.project_id)) map.set(node.project_id, node.project_id);
    }
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [data.projects, rawNodes]);
  const visibleNodes = useMemo(() => {
    const base = rawNodes.filter((node) => {
      if (!showTasks && node.kind === "task") return false;
      if (!showSkills && node.kind === "skill") return false;
      if (!showMemory && node.kind === "memory") return false;
      if (!showProjects && node.kind === "project") return false;
      if (focus !== "all" && node.project_id !== focus) return false;
      return true;
    });
    const baseIds = new Set(base.map((node) => node.id));
    const linked = new Set<string>();
    for (const edge of rawEdges) {
      if (baseIds.has(edge.source) && baseIds.has(edge.target)) {
        linked.add(edge.source);
        linked.add(edge.target);
      }
    }
    return base.filter((node) => node.kind !== "project" || linked.has(node.id) || base.length === 1);
  }, [rawNodes, rawEdges, focus, showMemory, showProjects, showSkills, showTasks]);
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(() => (
    rawEdges.filter((edge) => visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target))
  ), [rawEdges, visibleNodeIds]);
  const basePositions = useMemo(() => cloudLayout(visibleNodes, visibleEdges), [visibleNodes, visibleEdges]);
  const positions = useMemo(() => {
    const map = new Map(basePositions);
    for (const [id, offset] of Object.entries(nodeOffsets)) {
      const point = map.get(id);
      if (point) map.set(id, { x: point.x + offset.dx, y: point.y + offset.dy });
    }
    return map;
  }, [basePositions, nodeOffsets]);

  useEffect(() => {
    const svg = graphSvgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const localX = (event.clientX - rect.left) / rect.width;
      const localY = (event.clientY - rect.top) / rect.height;
      const current = viewRef.current;
      const nextZoom = Math.min(3, Math.max(0.35, current.zoom * Math.exp(-event.deltaY * 0.0015)));
      if (Math.abs(nextZoom - current.zoom) < 0.0001) return;
      const worldX = current.pan.x + (localX - 0.5) * (1400 / current.zoom);
      const worldY = current.pan.y + (localY - 0.5) * (800 / current.zoom);
      setZoom(nextZoom);
      setPan({
        x: worldX - (localX - 0.5) * (1400 / nextZoom),
        y: worldY - (localY - 0.5) * (800 / nextZoom),
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [graph, visibleNodes.length]);


  const stats = (graph?.stats ?? {}) as Record<string, unknown>;
  const memoryStats = (stats.memory ?? {}) as {
    total?: number; active?: number; proposed?: number; disputed?: number; stale?: number;
    archived?: number; pinned?: number; conflictsOpen?: number; claimsActive?: number; embeddings?: number;
    decisionsOpen?: number; driftOpen?: number; byType?: Record<string, number>; byScope?: Record<string, number>;
  };
  const taskStats = (stats.tasks ?? {}) as { total?: number; byStatus?: Record<string, number> };
  const cycleStats = (stats.cycles ?? {}) as { total?: number; open?: number };
  const skillStats = (stats.skills ?? {}) as { total?: number };
  const byProject = useMemo(() => (stats.byProject ?? []) as Array<{
    id: string; name: string; code: string | null; memories: number; active: number;
    tasks: number; done: number; conflicts: number; cycles: number;
  }>, [stats.byProject]);
  const meta = (graph?.meta ?? {}) as { nodes?: number; edges?: number; truncated?: boolean; limit?: number };
  const typeEntries = Object.entries(memoryStats.byType ?? {}).sort((a, b) => b[1] - a[1]);
  const scopeEntries = Object.entries(memoryStats.byScope ?? {}).sort((a, b) => b[1] - a[1]);
  const maxType = Math.max(1, ...typeEntries.map(([, count]) => count));
  const maxScope = Math.max(1, ...scopeEntries.map(([, count]) => count));

  const projectOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; code: string | null }>();
    for (const project of data.projects) {
      if (project.memoryCount > 0 || project.taskCount > 0 || filters.projectIds.includes(project.id)) {
        map.set(project.id, { id: project.id, name: project.name, code: project.code });
      }
    }
    for (const project of byProject) map.set(project.id, { id: project.id, name: project.name, code: project.code });
    for (const id of filters.projectIds) {
      if (!map.has(id)) {
        const matched = data.projects.find((project) => project.id === id);
        if (matched) map.set(id, { id, name: matched.name, code: matched.code });
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [byProject, data.projects, filters.projectIds]);

  const selected = visibleNodes.find((node) => node.id === selectedId) ?? null;
  const neighbors = selected
    ? visibleEdges
      .filter((edge) => edge.source === selected.id || edge.target === selected.id)
      .map((edge) => {
        const otherId = edge.source === selected.id ? edge.target : edge.source;
        const node = visibleNodes.find((entry) => entry.id === otherId);
        return node ? { relation: edge.relation, node } : null;
      })
      .filter((entry): entry is { relation: string; node: GraphData["nodes"][number] } => Boolean(entry))
      .slice(0, 14)
    : [];
  const focusId = hoveredId ?? selectedId;
  const focusNeighbors = useMemo(() => {
    if (!focusId || !graph) return null;
    const set = new Set<string>([focusId]);
    for (const edge of visibleEdges) {
      if (edge.source === focusId) set.add(edge.target);
      if (edge.target === focusId) set.add(edge.source);
    }
    return set;
  }, [focusId, graph, visibleEdges]);
  const degrees = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of visibleEdges) {
      map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
      map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
    }
    return map;
  }, [visibleEdges]);
  const hasFilters = Boolean(
    filters.projectIds.length || filters.search.trim() || filters.types || filters.statuses !== "active"
    || filters.scopes || filters.channels || filters.days || filters.pinnedOnly || filters.conflictsOnly,
  );
  const activeFilterCount = [
    filters.projectIds.length > 0, filters.types !== "", filters.statuses !== "active",
    filters.scopes !== "", filters.channels !== "", filters.days !== "", filters.pinnedOnly, filters.conflictsOnly,
  ].filter(Boolean).length;

  const viewWidth = 1400 / zoom;
  const viewHeight = 800 / zoom;
  const viewX = pan.x - viewWidth / 2;
  const viewY = pan.y - viewHeight / 2;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <h3 className="mr-1 text-sm font-semibold tracking-tight text-foreground">Граф знаний</h3>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card/60 px-2.5 py-1">
            <Icon name="Brain" className="size-3 text-sky-500" aria-hidden />
            память <strong className="font-semibold tabular-nums text-foreground">{formatNumber(memoryStats.active ?? 0)}</strong>
            {memoryStats.archived ? <span className="text-muted-foreground/70">/ архив {formatNumber(memoryStats.archived)}</span> : null}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card/60 px-2.5 py-1">
            конфликты <strong className="font-semibold tabular-nums text-foreground">{memoryStats.conflictsOpen ?? 0}</strong>
            <span className="text-muted-foreground/70">· claims {memoryStats.claimsActive ?? 0}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card/60 px-2.5 py-1">
            задачи <strong className="font-semibold tabular-nums text-foreground">{taskStats.total ?? 0}</strong>
            <span className="text-muted-foreground/70">· циклы {cycleStats.total ?? 0} · навыки {skillStats.total ?? 0}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card/60 px-2.5 py-1">
            проекты <strong className="font-semibold tabular-nums text-foreground">{projectOptions.length}</strong>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setPanel((value) => value === "metrics" ? null : "metrics")}>
            <Icon name="ChartColumn" className="size-3.5" aria-hidden />
            Показатели
          </Button>
        </div>
      </div>

      <section className="relative overflow-hidden rounded-lg border border-border bg-card shadow-lg shadow-black/25">

        <div className="relative flex h-[calc(100vh-250px)] min-h-[580px] w-full flex-col">
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-start justify-between gap-2">
            <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card/95 p-1 shadow-lg shadow-black/30 backdrop-blur-sm">
              <form
                className="flex items-center"
                onSubmit={(event) => {
                  event.preventDefault();
                  apply(filters);
                }}
              >
                <div className="relative">
                  <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input
                    value={filters.search}
                    onChange={(event) => setFilters({ ...filters, search: event.target.value })}
                    placeholder="Найти узел…"
                    aria-label="Поиск в графе"
                    className="h-8 w-52 border-border bg-background pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:ring-ring"
                  />
                </div>
              </form>
              <SearchableSelect
                ariaLabel="Фокус графа"
                value={focus}
                onChange={setFocus}
                placeholder="Вся система"
                className="w-[180px] max-w-full"
                options={[
                  { value: "all", label: "Вся система" },
                  ...focusOptions.map((project) => ({ value: project.value, label: `Только ${project.label}` })),
                ]}
              />
              <ProjectFilterPicker
                projects={projectOptions}
                selected={filters.projectIds}
                onChange={(ids) => apply({ ...filters, projectIds: ids })}
              />
              <button
                type="button"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((value) => !value)}
                className={cn(
                  "inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs shadow-lg backdrop-blur transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60",
                  filtersOpen || activeFilterCount > 0
                    ? "border-sky-400/40 bg-sky-500/15 text-sky-800 dark:text-sky-200"
                    : "border-border bg-background text-foreground hover:border-border hover:bg-state-hover",
                )}
              >
                <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
                Фильтры
                {activeFilterCount > 0 ? <span className="rounded bg-sky-400/20 px-1 text-[10px] tabular-nums">{activeFilterCount}</span> : null}
              </button>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-state-hover">
                <input type="checkbox" className="size-3.5 accent-primary" checked={showProjects} onChange={(event) => setShowProjects(event.target.checked)} />
                Проекты
              </label>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-state-hover">
                <input type="checkbox" className="size-3.5 accent-primary" checked={showMemory} onChange={(event) => setShowMemory(event.target.checked)} />
                Память
              </label>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-state-hover">
                <input type="checkbox" className="size-3.5 accent-primary" checked={showTasks} onChange={(event) => setShowTasks(event.target.checked)} />
                Задачи
              </label>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-state-hover">
                <input type="checkbox" className="size-3.5 accent-primary" checked={showSkills} onChange={(event) => setShowSkills(event.target.checked)} />
                Навыки
              </label>
              {hasFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex h-9 items-center rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  Сбросить
                </button>
              ) : null}
            </div>

            {filtersOpen ? (
              <div className="pointer-events-auto w-full max-w-xl rounded-xl border border-border bg-background/95 p-3 text-foreground shadow-2xl shadow-black/50 backdrop-blur-md">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <ObsidianSelect
                    label="Тип"
                    value={filters.types}
                    onChange={(value) => apply({ ...filters, types: value })}
                    options={[
                      { value: "", label: "Все" },
                      ...["fact", "rule", "decision", "preference", "lesson", "state", "feedback", "reference", "negative"].map((type) => ({ value: type, label: type })),
                    ]}
                  />
                  <ObsidianSelect
                    label="Статус"
                    value={filters.statuses}
                    onChange={(value) => apply({ ...filters, statuses: value })}
                    options={[
                      { value: "", label: "Все" },
                      ...Object.entries(MEMORY_STATUS_LABEL).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                  <ObsidianSelect
                    label="Scope"
                    value={filters.scopes}
                    onChange={(value) => apply({ ...filters, scopes: value })}
                    options={[
                      { value: "", label: "Все" },
                      ...Object.entries(SCOPE_LABEL).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                  <ObsidianSelect
                    label="Канал"
                    value={filters.channels}
                    onChange={(value) => apply({ ...filters, channels: value })}
                    options={[
                      { value: "", label: "Все" },
                      { value: "shared", label: "shared" },
                      { value: "handoff", label: "handoff" },
                      { value: "private", label: "private" },
                    ]}
                  />
                  <ObsidianSelect
                    label="Период"
                    value={filters.days}
                    onChange={(value) => apply({ ...filters, days: value })}
                    options={[
                      { value: "", label: "Всё время" },
                      { value: "7", label: "7 дней" },
                      { value: "30", label: "30 дней" },
                      { value: "90", label: "90 дней" },
                      { value: "365", label: "год" },
                    ]}
                  />
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] text-foreground hover:border-border">
                    <input type="checkbox" className="size-3.5 accent-sky-400" checked={filters.pinnedOnly} onChange={(event) => apply({ ...filters, pinnedOnly: event.target.checked })} />
                    Только pinned
                  </label>
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] text-foreground hover:border-border">
                    <input type="checkbox" className="size-3.5 accent-sky-400" checked={filters.conflictsOnly} onChange={(event) => apply({ ...filters, conflictsOnly: event.target.checked })} />
                    Конфликты и drift
                  </label>
                </div>
                {projectOptions.length > 0 ? (
                  <p className="mt-2 text-[10px] text-muted-foreground">Проекты: {projectOptions.length} · выберите один или несколько в меню «Все проекты»</p>
                ) : null}
              </div>
            ) : null}
          </div>

          {error ? (
            <div role="alert" className="absolute inset-x-4 top-16 z-20 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive backdrop-blur">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Не удалось загрузить граф: {error}</span>
                <Button size="sm" variant="outline" onClick={() => load(filters)}>Повторить</Button>
              </div>
            </div>
          ) : null}

          {loading && !graph ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground" aria-busy="true">
              <Icon name="Loader" className="size-5 motion-safe:animate-spin" aria-hidden />
              Собираем граф памяти…
            </div>
          ) : null}

          {!loading && !error && graph && visibleNodes.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center text-foreground">
              <span className="inline-flex size-12 items-center justify-center rounded-2xl border border-border bg-muted/50 text-muted-foreground">
                <Icon name="Workflow" className="size-5" aria-hidden />
              </span>
              <div className="max-w-sm space-y-1">
                <div className="text-sm font-medium text-foreground">Граф пустой</div>
                <p className="text-xs text-muted-foreground">По выбранным фильтрам узлов нет. Сбросьте фильтры или включите задачи.</p>
              </div>
              {hasFilters ? <Button size="sm" variant="outline" onClick={resetFilters}>Сбросить фильтры</Button> : null}
            </div>
          ) : null}

          {graph && visibleNodes.length > 0 ? (
            <svg
              ref={graphSvgRef}
              viewBox={`${viewX} ${viewY} ${viewWidth} ${viewHeight}`}
              className="h-full w-full cursor-grab touch-manipulation select-none active:cursor-grabbing"
              role="img"
              aria-label="Граф памяти AKS"
              onMouseLeave={() => setHoveredId(null)}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const svg = graphSvgRef.current;
                if (!svg) return;
                const nodeElement = (event.target as Element).closest?.("[data-node-id]");
                if (nodeElement) {
                  const id = nodeElement.getAttribute("data-node-id") ?? "";
                  const offset = nodeOffsets[id] ?? { dx: 0, dy: 0 };
                  nodeDragRef.current = {
                    pointerId: event.pointerId,
                    id,
                    startX: event.clientX,
                    startY: event.clientY,
                    startDx: offset.dx,
                    startDy: offset.dy,
                    moved: false,
                  };
                  suppressNodeClickRef.current = false;
                  svg.setPointerCapture(event.pointerId);
                  return;
                }
                dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
                svg.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const svg = graphSvgRef.current;
                const rect = svg?.getBoundingClientRect();
                if (!rect?.width || !rect?.height) return;
                const nodeDrag = nodeDragRef.current;
                if (nodeDrag && nodeDrag.pointerId === event.pointerId) {
                  const dx = (event.clientX - nodeDrag.startX) * (1400 / viewRef.current.zoom / rect.width);
                  const dy = (event.clientY - nodeDrag.startY) * (800 / viewRef.current.zoom / rect.height);
                  if (Math.abs(dx) + Math.abs(dy) > 2) nodeDrag.moved = true;
                  if (nodeDrag.moved) {
                    setNodeOffsets((current) => ({
                      ...current,
                      [nodeDrag.id]: { dx: nodeDrag.startDx + dx, dy: nodeDrag.startDy + dy },
                    }));
                  }
                  return;
                }
                const drag = dragRef.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                const dx = event.clientX - drag.x;
                const dy = event.clientY - drag.y;
                if (Math.abs(dx) + Math.abs(dy) < 1) return;
                drag.x = event.clientX;
                drag.y = event.clientY;
                const current = viewRef.current;
                setPan({
                  x: current.pan.x - (dx / rect.width) * (1400 / current.zoom),
                  y: current.pan.y - (dy / rect.height) * (800 / current.zoom),
                });
              }}
              onPointerUp={(event) => {
                const nodeDrag = nodeDragRef.current;
                if (nodeDrag && nodeDrag.pointerId === event.pointerId) {
                  if (nodeDrag.moved) suppressNodeClickRef.current = true;
                  nodeDragRef.current = null;
                  graphSvgRef.current?.releasePointerCapture(event.pointerId);
                  return;
                }
                if (dragRef.current?.pointerId !== event.pointerId) return;
                dragRef.current = null;
                graphSvgRef.current?.releasePointerCapture(event.pointerId);
              }}
              onPointerCancel={(event) => {
                if (nodeDragRef.current?.pointerId === event.pointerId) {
                  nodeDragRef.current = null;
                  graphSvgRef.current?.releasePointerCapture(event.pointerId);
                  return;
                }
                if (dragRef.current?.pointerId !== event.pointerId) return;
                dragRef.current = null;
                graphSvgRef.current?.releasePointerCapture(event.pointerId);
              }}
            >
              <g aria-hidden="true">
                {visibleEdges.map((edge) => {
                  const from = positions.get(edge.source);
                  const to = positions.get(edge.target);
                  if (!from || !to) return null;
                  const focused = Boolean(focusId && (edge.source === focusId || edge.target === focusId));
                  const dimmed = Boolean(focusId && !focused);
                  const open = edge.status === "open" || edge.status === "proposed";
                  return (
                    <line
                      key={edge.id}
                      x1={from.x}
                      y1={from.y}
                      x2={to.x}
                      y2={to.y}
                      stroke={cloudEdgeColor(edge.relation, edge.status)}
                      strokeWidth={focused ? 1.1 : 0.55}
                      strokeDasharray={open ? "4 3" : undefined}
                      strokeLinecap="round"
                      opacity={dimmed ? 0.03 : focused ? 0.65 : 0.24}
                    />
                  );
                })}
              </g>
              <g>
                {visibleNodes.map((node) => {
                  const point = positions.get(node.id);
                  if (!point) return null;
                  const degree = degrees.get(node.id) ?? 0;
                  const radius = Math.min(7.5, 2.1 + Math.log1p(degree) * 1.45 + Math.log1p(Math.max(0, Number(node.size) || 1)) * 0.55);
                  const active = selectedId === node.id;
                  const hovered = hoveredId === node.id;
                  const conflict = Boolean(node.flags?.includes("conflict") || node.status === "disputed");
                  const dimmed = Boolean(focusNeighbors && !focusNeighbors.has(node.id));
                  const showLabel = true;
                  const faded = node.status === "stale" || node.status === "archived";
                  const common = {
                    className: cn(
                      active || hovered ? "fill-foreground" : conflict ? "fill-destructive" : "fill-muted-foreground",
                      conflict ? "stroke-destructive" : node.pinned ? "stroke-foreground" : "stroke-transparent",
                    ),
                    fillOpacity: faded ? 0.32 : active || hovered ? 1 : 0.88,
                    strokeWidth: conflict || node.pinned ? 1.2 : 0,
                    strokeDasharray: node.status === "proposed" ? "2 2" : undefined,
                  };
                  return (
                    <g
                      key={node.id}
                      data-node-id={node.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${CLOUD_KIND_LABEL[node.kind] ?? node.kind}: ${node.label}`}
                      transform={`translate(${point.x},${point.y})`}
                      className="cursor-pointer focus-visible:outline-none"
                      opacity={dimmed ? 0.16 : 1}
                      onClick={() => {
                        if (suppressNodeClickRef.current) {
                          suppressNodeClickRef.current = false;
                          return;
                        }
                        setSelectedId(node.id);
                        setPanel("details");
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedId(node.id);
                          setPanel("details");
                        }
                      }}
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() => setHoveredId((current) => current === node.id ? null : current)}
                      onFocus={() => setHoveredId(node.id)}
                      onBlur={() => setHoveredId((current) => current === node.id ? null : current)}
                    >
                      <title>{`${node.label}${node.subtitle ? ` — ${node.subtitle}` : ""}`}</title>
                      {active || hovered ? (
                        <circle r={radius + 6} fill="#ffffff" opacity={active ? 0.10 : 0.06} pointerEvents="none" />
                      ) : null}
                      <circle r={radius} {...common} />
                      {node.pinned ? <circle r={radius + 2.2} fill="none" stroke="#e5e5e5" strokeWidth={0.7} opacity={0.7} pointerEvents="none" /> : null}
                      {showLabel ? (
                        <text
                          y={radius + 12}
                          textAnchor="middle"
                          fontSize={active ? 11.5 : 10}
                          className="fill-foreground stroke-background"
                          strokeWidth={2.5}
                          paintOrder="stroke"
                          opacity={active || hovered ? 1 : 0.85}
                          fontWeight={active ? 600 : 400}
                          pointerEvents="none"
                        >
                          {node.label.length > 36 ? `${node.label.slice(0, 35)}…` : node.label}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            </svg>
          ) : null}

          {panel ? (
            <div className="absolute bottom-3 right-3 top-16 z-30 flex w-[min(340px,calc(100%-24px))] flex-col overflow-hidden rounded-lg border border-border bg-card/95 text-foreground shadow-2xl shadow-black/50 backdrop-blur-md">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-foreground">
                  {panel === "metrics" ? "Показатели" : "Детали узла"}
                </div>
                <button
                  type="button"
                  aria-label="Закрыть панель"
                  onClick={() => setPanel(null)}
                  className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {panel === "details" ? (
                  selected ? (
                    <div className="space-y-3 text-xs">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">{CLOUD_KIND_LABEL[selected.kind] ?? selected.kind}</span>
                          {selected.status ? <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] text-foreground">{selected.status}</span> : null}
                          {selected.pinned ? <span className="rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">pinned</span> : null}
                          {selected.flags?.map((flag) => (
                            <span key={flag} className={cn(
                              "rounded-full border px-2 py-0.5 text-[10px]",
                              flag === "conflict" || flag === "blocking"
                                ? "border-red-400/30 bg-red-500/15 text-red-700 dark:text-red-300"
                                : flag === "drift"
                                  ? "border-amber-400/30 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : "border-border bg-muted/50 text-foreground",
                            )}>{flag}</span>
                          ))}
                        </div>
                        <div className="mt-2 break-words text-sm font-semibold leading-snug text-foreground">{selected.label}</div>
                        {selected.subtitle ? <div className="mt-0.5 break-words font-mono text-[10px] text-muted-foreground">{selected.subtitle}</div> : null}
                      </div>
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/50 p-2.5 text-[11px]">
                        <div><dt className="text-muted-foreground">confidence</dt><dd className="font-medium tabular-nums">{selected.confidence !== undefined ? selected.confidence.toFixed(2) : "—"}</dd></div>
                        <div><dt className="text-muted-foreground">evidence</dt><dd className="font-medium tabular-nums">{selected.evidence_count ?? "—"}</dd></div>
                        <div><dt className="text-muted-foreground">scope</dt><dd className="font-medium">{selected.scope ? SCOPE_LABEL[selected.scope] ?? selected.scope : "—"}</dd></div>
                        <div><dt className="text-muted-foreground">канал</dt><dd className="font-medium">{selected.channel ?? "shared"}</dd></div>
                        <div className="col-span-2"><dt className="text-muted-foreground">проект</dt><dd className="truncate font-mono text-[10px]">{selected.project_id ?? "—"}</dd></div>
                      </dl>
                      {neighbors.length ? (
                        <div>
                          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Связи</div>
                          <ul className="space-y-1">
                            {neighbors.map(({ relation, node }) => (
                              <li key={`${relation}-${node.id}`}>
                                <button
                                  type="button"
                                  className="flex w-full items-center gap-2 rounded-lg border border-border bg-muted/50 px-2 py-1.5 text-left text-[11px] transition-colors hover:border-sky-400/40 hover:bg-muted"
                                  onClick={() => setSelectedId(node.id)}
                                >
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">{relation}</span>
                                  <span className="min-w-0 truncate text-foreground">{node.label}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : <p className="text-[11px] text-muted-foreground">У выбранного узла пока нет связей.</p>}
                    </div>
                  ) : <p className="text-[11px] text-muted-foreground">Кликните по узлу графа, чтобы открыть его детали и связи.</p>
                ) : (
                  <div className="space-y-4 text-xs">
                    {typeEntries.length ? (
                      <div>
                        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">По типам</div>
                        <div className="space-y-1.5">
                          {typeEntries.map(([type, count]) => (
                            <div key={type} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
                              <span className="truncate text-foreground">{type}</span>
                              <span className="tabular-nums text-foreground">{count}</span>
                              <div className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted">
                                <div className="h-full rounded-full bg-sky-400/80" style={{ width: `${Math.max(4, (count / maxType) * 100)}%` }} />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {scopeEntries.length ? (
                      <div>
                        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">По scope</div>
                        <div className="space-y-1.5">
                          {scopeEntries.map(([scope, count]) => (
                            <div key={scope} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
                              <span className="truncate text-foreground">{SCOPE_LABEL[scope] ?? scope}</span>
                              <span className="tabular-nums text-foreground">{count}</span>
                              <div className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted">
                                <div className="h-full rounded-full bg-emerald-400/80" style={{ width: `${Math.max(4, (count / maxScope) * 100)}%` }} />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {byProject.length ? (
                      <div>
                        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">По проектам</div>
                        <ul className="space-y-1.5">
                          {byProject.map((project) => (
                            <li key={project.id} className="rounded-lg border border-border bg-muted/50 p-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="min-w-0 truncate font-medium text-foreground">{project.name}</span>
                                {project.code ? <span className="shrink-0 font-mono text-[9px] text-muted-foreground">{project.code}</span> : null}
                              </div>
                              <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-muted-foreground">
                                <span>память {project.memories}</span>
                                <span>актив. {project.active}</span>
                                <span>задачи {project.done}/{project.tasks}</span>
                                <span>конфликты {project.conflicts}</span>
                                <span>циклы {project.cycles}</span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {taskStats.byStatus ? (
                      <div>
                        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Задачи</div>
                        <div className="space-y-1">
                          {Object.entries(taskStats.byStatus).map(([status, count]) => (
                            <div key={status} className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-muted-foreground">{TASK_STATUS_LABEL[status] ?? status}</span>
                              <span className="tabular-nums text-foreground">{count}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-wrap items-end justify-end gap-2">
            {meta.truncated === true ? <span className="pointer-events-auto rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">показано не всё</span> : null}
            <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-card/90 p-1 text-foreground shadow-lg shadow-black/30 backdrop-blur-sm">
              <button type="button" aria-label="Отдалить граф" onClick={() => setZoom((value) => Math.max(0.35, Number((value / 1.25).toFixed(2))))} className="inline-flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60">−</button>
              <button type="button" aria-label="Сбросить масштаб" onClick={() => { setZoom(1); setPan({ x: 700, y: 400 }); }} className="min-w-11 px-1 text-[11px] tabular-nums text-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60">{Math.round(zoom * 100)}%</button>
              <button type="button" aria-label="Приблизить граф" onClick={() => setZoom((value) => Math.min(3, Number((value * 1.25).toFixed(2))))} className="inline-flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60">+</button>
              <button type="button" aria-label="Обновить граф памяти" onClick={() => load(filters)} disabled={loading} className="inline-flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60">
                <Icon name="RefreshCw" className={cn("size-3.5", loading && "motion-safe:animate-spin")} aria-hidden />
              </button>
            </div>
          </div>
        </div>
      </section>
      <ProposalNote>
        Подписи всех узлов и перетаскивание узлов — предложение: раньше подписи были видны только у выбранного узла, а перемещался весь граф.
      </ProposalNote>
    </div>
  );
}

function IntegrationsTab({ data }: { data: DashboardData }) {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<TrackerStatusData | null>(null);
  const [conflicts, setConflicts] = useState<TrackerConflictsData["conflicts"]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [accountForm, setAccountForm] = useState({
    id: "",
    name: "",
    provider: "jira" as "jira" | "confluence",
    baseUrl: "",
    authKind: "pat" as "pat" | "bearer" | "basic" | "oauth",
    email: "",
    secretRef: "",
    token: "",
  });
  const [bindForm, setBindForm] = useState({
    trackerId: "",
    project: "",
    externalProjectKey: "",
    direction: "push" as "push" | "pull" | "both" | "off",
    importPolicy: "off" as "off" | "backlog" | "active",
  });
  type ResolveChoice = "local" | "remote" | "merge";
  const [resolveDraft, setResolveDraft] = useState<Record<number, { choice: ResolveChoice; note: string }>>({});
  const [pendingResolve, setPendingResolve] = useState<{ conflictId: number; choice: ResolveChoice; note: string } | null>(null);
  const [numberingProject, setNumberingProject] = useState("");
  const [numbering, setNumbering] = useState<TrackerNumbering | null>(null);
  const [numberingStart, setNumberingStart] = useState("");
  const [numberingBusy, setNumberingBusy] = useState(false);
  const [numberingError, setNumberingError] = useState<string | null>(null);
  const [pendingNumbering, setPendingNumbering] = useState(false);

  const errorText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

  const loadNumbering = useCallback((project: string) => {
    const code = project.trim();
    if (!code) {
      setNumbering(null);
      return;
    }
    setNumberingBusy(true);
    setNumberingError(null);
    rpc.call("numbering_get", { project: code }).then((result) => {
      setNumbering(result);
      setNumberingStart(String(result.next_number));
    }, (cause: unknown) => {
      setNumbering(null);
      setNumberingError(errorText(cause));
    }).finally(() => setNumberingBusy(false));
  }, [rpc]);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([
      rpc.call("tracker_status", {}),
      rpc.call("tracker_conflicts", {}),
    ]).then(([nextStatus, nextConflicts]) => {
      setStatus(nextStatus);
      setConflicts(nextConflicts.conflicts);
      setLoadError(null);
      setBindForm((form) => ({
        ...form,
        trackerId: form.trackerId || nextStatus.accounts?.[0]?.id || "",
        project: form.project
          || nextStatus.bindings?.find((binding) => binding.project)?.project
          || data.projects.find((project) => project.code)?.code
          || "",
      }));
      const firstNumberingProject = nextStatus.bindings?.find((binding) => binding.project)?.project
        || data.projects.find((project) => project.code)?.code
        || "";
      setNumberingProject((current) => current || firstNumberingProject);
    }, (cause: unknown) => {
      setLoadError(errorText(cause));
    }).finally(() => setLoading(false));
  }, [rpc, data.projects]);

  useEffect(() => {
    load();
  }, [load]);

  const syncJobs = status?.jobs ?? [];
  const latestSyncJob = syncJobs[0];
  const syncJobPending = latestSyncJob?.status === "queued" || latestSyncJob?.status === "running";

  useEffect(() => {
    if (!syncJobPending) return;
    const timer = setInterval(() => { load(); }, 2500);
    return () => clearInterval(timer);
  }, [syncJobPending, load]);

  useEffect(() => {
    if (!numberingProject.trim()) return;
    loadNumbering(numberingProject);
  }, [numberingProject, loadNumbering]);

  const runAction = (
    key: string,
    action: () => Promise<{ ok: boolean; message: string }>,
    onSuccess?: () => void | Promise<void>,
  ) => {
    setBusy(key);
    setActionError(null);
    setNotice(null);
    void action().then(async (result) => {
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setNotice(result.message);
      if (onSuccess) await onSuccess();
    }, (cause: unknown) => {
      setActionError(errorText(cause));
    }).finally(() => {
      setBusy((current) => current === key ? null : current);
    });
  };

  const addAccount = () => {
    const id = accountForm.id.trim();
    const baseUrl = accountForm.baseUrl.trim();
    const name = accountForm.name.trim();
    const email = accountForm.email.trim();
    const secretRef = accountForm.secretRef.trim();
    const token = accountForm.token;
    const payload = {
      id,
      ...(name ? { name } : {}),
      provider: accountForm.provider,
      baseUrl,
      authKind: accountForm.authKind,
      ...(email ? { email } : {}),
      ...(secretRef ? { secretRef } : {}),
      ...(token ? { token } : {}),
      confirm: true,
    };
    runAction("account-add", () => rpc.call("tracker_account_add", payload), () => {
      setAccountForm((form) => ({ ...form, token: "" }));
      load();
    });
  };

  const bindProject = () => {
    const trackerId = bindForm.trackerId.trim();
    const project = bindForm.project.trim();
    const externalProjectKey = bindForm.externalProjectKey.trim();
    runAction("bind", () => rpc.call("tracker_bind", {
      trackerId,
      project,
      externalProjectKey,
      direction: bindForm.direction,
      importPolicy: bindForm.importPolicy,
      confirm: true,
    }), () => {
      load();
    });
  };

  const resolveConflict = (pending: { conflictId: number; choice: ResolveChoice; note: string }) => {
    const note = pending.note.trim();
    runAction(`resolve:${pending.conflictId}`, () => rpc.call("tracker_resolve", {
      conflictId: pending.conflictId,
      choice: pending.choice,
      ...(note ? { note } : {}),
      confirm: true,
    }), () => {
      setPendingResolve(null);
      load();
    });
  };

  const saveNumbering = () => {
    const start = Number(numberingStart);
    if (!Number.isInteger(start) || start < 1) {
      setNumberingError("Следующий номер должен быть положительным целым числом");
      return;
    }
    const project = numberingProject.trim();
    runAction("numbering-set", () => rpc.call("numbering_set", {
      project,
      start,
      confirm: true,
    }), () => {
      setPendingNumbering(false);
      loadNumbering(project);
    });
  };

  const accounts = status?.accounts ?? [];
  const bindings = status?.bindings ?? [];
  const links = status?.links ?? [];

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon name="Spinner" className="size-4 animate-spin" aria-hidden />
          Загрузка интеграций…
        </div>
      ) : null}
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={() => load()} disabled={loading}>Повторить</Button>
        </div>
      ) : null}
      {actionError ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {actionError}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {status ? (
        <>
          <SectionCard title="Как это устроено" hint="Модель аккаунтов, привязок, синхронизаций и конфликтов">
            <dl className="grid gap-2 text-sm sm:grid-cols-[160px_minmax(0,1fr)]">
              <dt className="text-muted-foreground">Аккаунт</dt>
              <dd>Подключение к Jira или Confluence: адрес, тип авторизации и имя секрета. Токен вводится один раз и в интерфейс не возвращается.</dd>
              <dt className="text-muted-foreground">Привязка</dt>
              <dd>Связь проекта AKS с внешним проектом: ключ, направление и политика импорта.</dd>
              <dt className="text-muted-foreground">Синхронизация</dt>
              <dd>Задание, которое выполняет привязку. Видно его состояние и счётчики.</dd>
              <dt className="text-muted-foreground">Конфликт</dt>
              <dd>Поле, которое изменилось и в AKS, и в трекере. Решается выбором local, remote или merge.</dd>
            </dl>
          </SectionCard>
          <SectionCard
            title="Аккаунты трекеров"
            hint="Секреты хранятся только на хосте AKS; интерфейс получает только имя secret_ref и никогда не токен."
          >
            {accounts.length === 0 ? (
              <EmptyState>Аккаунты трекеров не настроены.</EmptyState>
            ) : (
              <div className="space-y-2">
                {accounts.map((account) => (
                  <div key={account.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/70 bg-background/40 p-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{account.name}</span>
                        <Badge tone={account.status === "active" ? "success" : "warn"}>{account.status}</Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">{account.id}</span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {account.provider} · {account.base_url} · auth {account.auth_kind}
                        {account.secret_ref ? ` · secret_ref ${account.secret_ref}` : ""}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Test connection ${account.id}`}
                      disabled={busy !== null}
                      onClick={() => runAction(`test:${account.id}`, () => rpc.call("tracker_test", { accountId: account.id }))}
                    >
                      {busy === `test:${account.id}` ? "Проверка…" : "Test connection"}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Привязки"
            hint="AKS-проект ↔ внешний проект: направление, импорт, счётчики outbox, конфликты и внешние ключи задач."
          >
            {bindings.length === 0 ? (
              <EmptyState>Привязок нет. Добавьте аккаунт и привяжите проект ниже.</EmptyState>
            ) : (
              <div className="space-y-3">
                {bindings.map((binding) => {
                  const externalKey = binding.external_project_key ?? binding.external_key ?? binding.external_project_id;
                  const counts = binding.counts ?? {
                    pending: binding.outbox?.pending ?? 0,
                    running: 0,
                    done: 0,
                    failed: binding.outbox?.failed ?? 0,
                    dead: 0,
                    conflicts: binding.conflicts ?? 0,
                    links: 0,
                  };
                  const bindingLinks = links.filter((link) => link.tracker_project_id === binding.id);
                  const syncDirection = binding.direction === "pull" ? "pull" : binding.direction === "both" ? "both" : "push";
                  const bindingSyncPending = syncJobs.some((job) => {
                    if (job.status !== "queued" && job.status !== "running") return false;
                    const jobStats = job.stats && typeof job.stats === "object" && !Array.isArray(job.stats)
                      ? job.stats as Record<string, unknown>
                      : null;
                    const jobProject = typeof jobStats?.project === "string" ? jobStats.project : null;
                    const jobProjectId = typeof jobStats?.projectId === "string" ? jobStats.projectId : null;
                    if (!jobProject && !jobProjectId) return true;
                    return jobProject === binding.project || jobProjectId === binding.project_id;
                  });
                  return (
                    <div key={binding.id} className="rounded-lg border border-border/70 bg-background/40 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h4 className="text-sm font-medium">
                            {binding.project ?? binding.project_id} ↔ {externalKey}
                          </h4>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <Badge tone="info">direction {binding.direction}</Badge>
                            <Badge tone="violet">import {binding.import ?? "off"}</Badge>
                            <Badge tone={counts.pending > 0 ? "warn" : "neutral"}>pending {counts.pending}</Badge>
                            <Badge tone={counts.failed > 0 ? "danger" : "neutral"}>failed {counts.failed}</Badge>
                            <Badge tone={counts.conflicts > 0 ? "danger" : "neutral"}>conflicts {counts.conflicts}</Badge>
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Последняя синхронизация: {binding.last_sync_at ? formatDate(binding.last_sync_at) : "—"}
                            {binding.numbering ? ` · Следующий номер: ${binding.numbering.next_number}` : ""}
                          </div>
                          {binding.last_error ? (
                            <div className="mt-1 text-xs text-destructive">Ошибка: {binding.last_error}</div>
                          ) : null}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Sync now ${binding.project ?? binding.id}`}
                          disabled={busy !== null || bindingSyncPending}
                          onClick={() => runAction(
                            `sync:${binding.id}`,
                            () => rpc.call("tracker_sync", {
                              project: binding.project ?? undefined,
                              direction: syncDirection,
                            }),
                            () => { load(); },
                          )}
                        >
                          {busy === `sync:${binding.id}` || bindingSyncPending ? "В очереди…" : "Sync now"}
                        </Button>
                      </div>
                      {bindingLinks.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {bindingLinks.map((link) => (
                            <span
                              key={link.id ?? `${link.task_id}-${link.external_key}`}
                              className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 py-1 text-xs"
                            >
                              <Badge tone="neutral">{link.task_id}</Badge>
                              {link.external_url ? (
                                <a
                                  href={link.external_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="font-medium text-primary underline-offset-2 hover:underline"
                                >
                                  {link.external_key}
                                </a>
                              ) : (
                                <span className="font-medium">{link.external_key}</span>
                              )}
                              <Badge tone={link.sync_state === "linked" ? "success" : "warn"}>{link.sync_state}</Badge>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Синхронизации"
            hint="Последние задания tracker-sync. Статус «в очереди» или «выполняется» — ещё не синхронизировано: результат появится после обработки задания."
          >
            {syncJobs.length === 0 ? (
              <EmptyState>Синхронизаций пока нет.</EmptyState>
            ) : (
              <div className="space-y-2">
                {syncJobs.map((job) => {
                  const stats = job.stats && typeof job.stats === "object" && !Array.isArray(job.stats)
                    ? job.stats as Record<string, unknown>
                    : null;
                  const result = stats?.result && typeof stats.result === "object" && !Array.isArray(stats.result)
                    ? stats.result as Record<string, unknown>
                    : null;
                  const num = (value: unknown) => typeof value === "number" ? value : null;
                  const counters = result ? [
                    num(result.done) !== null ? `done ${result.done}` : null,
                    num(result.failed) !== null ? `failed ${result.failed}` : null,
                    num(result.dead) !== null ? `dead ${result.dead}` : null,
                    num(result.imported) !== null ? `imported ${result.imported}` : null,
                  ].filter(Boolean).join(" · ") : "";
                  const label = job.status === "queued" ? "в очереди"
                    : job.status === "running" ? "выполняется"
                    : job.status === "ok" ? "готово"
                    : job.status === "error" ? "ошибка"
                    : job.status;
                  const tone = job.status === "ok" ? "success"
                    : job.status === "error" ? "danger"
                    : job.status === "queued" || job.status === "running" ? "warn"
                    : "neutral";
                  return (
                    <div key={job.id} className="rounded-lg border border-border/70 bg-background/40 p-3">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">Job #{job.id}</span>
                        <Badge tone={tone}>{label}</Badge>
                        {typeof stats?.direction === "string" ? <Badge tone="info">{stats.direction}</Badge> : null}
                        {typeof stats?.project === "string" ? <span className="text-xs text-muted-foreground">{stats.project}</span> : null}
                      </div>
                      {job.status === "ok" ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {typeof result?.human === "string" && result.human ? result.human : "Синхронизация выполнена"}
                          {counters ? ` (${counters})` : ""}
                        </div>
                      ) : null}
                      {job.status === "error" && job.error ? (
                        <div className="mt-1 text-xs text-destructive">Ошибка: {job.error}</div>
                      ) : null}
                      {job.status === "queued" || job.status === "running" ? (
                        <div className="mt-1 text-xs text-muted-foreground">Задание ещё не выполнено, результат появится после обработки.</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Конфликты"
            hint="Конфликты синхронизации с Jira. Решение (local/remote/merge) требует явного подтверждения; gated-задачу нельзя закрыть из Jira."
          >
            {conflicts.length === 0 ? (
              <EmptyState>Открытых конфликтов нет.</EmptyState>
            ) : (
              <div className="space-y-3">
                {conflicts.map((conflict) => {
                  const draft = resolveDraft[conflict.id] ?? { choice: "local" as ResolveChoice, note: "" };
                  const pending = pendingResolve?.conflictId === conflict.id;
                  return (
                    <div key={conflict.id} className="rounded-lg border border-border/70 bg-background/40 p-3">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm">
                        <span className="font-medium">#{conflict.id}</span>
                        <Badge tone="neutral">{conflict.task_id ?? "—"}</Badge>
                        <Badge tone="warn">{conflict.type ?? "conflict"}</Badge>
                        <Badge tone="neutral">{conflict.field}</Badge>
                        {conflict.external_key ? <span className="text-xs text-muted-foreground">{conflict.external_key}</span> : null}
                        <Badge tone={conflict.status === "open" ? "danger" : "success"}>{conflict.status}</Badge>
                      </div>
                      <div className="mt-2 grid gap-1 text-xs md:grid-cols-3">
                        <div><span className="text-muted-foreground">base: </span>{conflict.base_value ?? "—"}</div>
                        <div><span className="text-muted-foreground">local: </span>{conflict.local_value ?? "—"}</div>
                        <div><span className="text-muted-foreground">remote: </span>{conflict.remote_value ?? "—"}</div>
                      </div>
                      {conflict.status === "open" ? (
                        <>
                          <div className="mt-2 flex flex-wrap items-end gap-2">
                            <label className="text-xs text-muted-foreground">
                              Решение
                              <SearchableSelect
                                ariaLabel={`Решение конфликта #${conflict.id}`}
                                value={draft.choice}
                                onChange={(value) => setResolveDraft((previous) => ({
                                  ...previous,
                                  [conflict.id]: { ...draft, choice: value as ResolveChoice },
                                }))}
                                placeholder="Решение"
                                className="w-[200px] max-w-full"
                                options={[
                                  { value: "local", label: "local — оставить AKS" },
                                  { value: "remote", label: "remote — принять Jira" },
                                  { value: "merge", label: "merge — объединить" },
                                ]}
                              />
                            </label>
                            <Input
                              aria-label={`Комментарий к конфликту #${conflict.id}`}
                              className="max-w-xs text-xs"
                              value={draft.note}
                              placeholder="Комментарий (необязательно)"
                              onChange={(event) => setResolveDraft((previous) => ({
                                ...previous,
                                [conflict.id]: { ...draft, note: event.target.value },
                              }))}
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Resolve conflict #${conflict.id}`}
                              disabled={busy !== null}
                              onClick={() => {
                                setPendingResolve({ conflictId: conflict.id, choice: draft.choice, note: draft.note });
                                setActionError(null);
                                setNotice(null);
                              }}
                            >
                              Resolve conflict
                            </Button>
                          </div>
                          {pending && pendingResolve ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-2 py-1.5 text-xs">
                              <span>Подтвердить разрешение конфликта #{pendingResolve.conflictId} ({pendingResolve.choice})?</span>
                              <Button size="sm" disabled={busy !== null} onClick={() => resolveConflict(pendingResolve)}>
                                Подтвердить
                              </Button>
                              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPendingResolve(null)}>
                                Отмена
                              </Button>
                            </div>
                          ) : null}
                        </>
                      ) : conflict.resolution ? (
                        <div className="mt-2 text-xs text-muted-foreground">Решение: {conflict.resolution}</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Добавить аккаунт"
            hint="Токен передаётся только на хост AKS и сохраняется write-only в secrets.env (0600); в БД хранится только secret_ref."
          >
            <div className="grid gap-2 md:grid-cols-2">
              <Input
                aria-label="ID аккаунта"
                placeholder="jira-main"
                value={accountForm.id}
                onChange={(event) => setAccountForm({ ...accountForm, id: event.target.value })}
              />
              <Input
                aria-label="Название аккаунта"
                placeholder="Jira Main"
                value={accountForm.name}
                onChange={(event) => setAccountForm({ ...accountForm, name: event.target.value })}
              />
              <SearchableSelect
                label="Провайдер"
                ariaLabel="Провайдер аккаунта"
                value={accountForm.provider}
                onChange={(value) => setAccountForm({ ...accountForm, provider: value as "jira" | "confluence" })}
                placeholder="Поиск провайдера"
                className="w-full"
                options={[
                  { value: "jira", label: "jira" },
                  { value: "confluence", label: "confluence" },
                ]}
              />
              <Input
                aria-label="URL Jira"
                placeholder="jira.example.com"
                value={accountForm.baseUrl}
                onChange={(event) => setAccountForm({ ...accountForm, baseUrl: event.target.value })}
              />
              <SearchableSelect
                label="Тип авторизации"
                ariaLabel="Тип авторизации"
                value={accountForm.authKind}
                onChange={(value) => setAccountForm({ ...accountForm, authKind: value as "pat" | "bearer" | "basic" | "oauth" })}
                placeholder="Поиск типа авторизации"
                className="w-full"
                options={[
                  { value: "pat", label: "pat" },
                  { value: "bearer", label: "bearer" },
                  { value: "basic", label: "basic" },
                  { value: "oauth", label: "oauth" },
                ]}
              />
              <Input
                aria-label="Email для basic"
                placeholder="agent@example.com"
                value={accountForm.email}
                onChange={(event) => setAccountForm({ ...accountForm, email: event.target.value })}
              />
              <Input
                aria-label="Имя секрета (secret_ref)"
                placeholder="JIRA_PAT (необязательно)"
                value={accountForm.secretRef}
                onChange={(event) => setAccountForm({ ...accountForm, secretRef: event.target.value })}
              />
              <Input
                aria-label="Токен"
                type="password"
                autoComplete="new-password"
                placeholder="Токен (write-only)"
                value={accountForm.token}
                onChange={(event) => setAccountForm({ ...accountForm, token: event.target.value })}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={busy !== null
                  || !accountForm.id.trim()
                  || !accountForm.baseUrl.trim()
                  || (!accountForm.token && !accountForm.secretRef.trim())}
                onClick={addAccount}
              >
                {busy === "account-add" ? "Сохранение…" : "Добавить аккаунт"}
              </Button>
              <span className="text-xs text-muted-foreground">Токен очищается после успешного сохранения.</span>
            </div>
          </SectionCard>

          <SectionCard
            title="Привязать проект"
            hint="Привязка AKS-проекта к внешнему трекеру; операция требует подтверждения."
          >
            <div className="grid gap-2 md:grid-cols-2">
              <SearchableSelect
                label="Аккаунт"
                ariaLabel="Аккаунт для привязки"
                value={bindForm.trackerId}
                onChange={(next) => setBindForm({ ...bindForm, trackerId: next })}
                placeholder="Поиск аккаунта"
                className="w-full"
                options={accounts.map((account) => ({ value: account.id, label: account.id }))}
              />
              <Input
                aria-label="AKS проект для привязки"
                placeholder="BAK"
                value={bindForm.project}
                onChange={(event) => setBindForm({ ...bindForm, project: event.target.value })}
              />
              <Input
                aria-label="Внешний ключ для привязки"
                placeholder="PROJ"
                value={bindForm.externalProjectKey}
                onChange={(event) => setBindForm({ ...bindForm, externalProjectKey: event.target.value })}
              />
              <SearchableSelect
                label="Направление"
                ariaLabel="Направление привязки"
                value={bindForm.direction}
                onChange={(value) => setBindForm({ ...bindForm, direction: value as "push" | "pull" | "both" | "off" })}
                placeholder="Поиск направления"
                className="w-full"
                options={[
                  { value: "push", label: "push" },
                  { value: "pull", label: "pull" },
                  { value: "both", label: "both" },
                  { value: "off", label: "off" },
                ]}
              />
              <SearchableSelect
                label="Политика импорта"
                ariaLabel="Политика импорта"
                value={bindForm.importPolicy}
                onChange={(value) => setBindForm({ ...bindForm, importPolicy: value as "off" | "backlog" | "active" })}
                placeholder="Поиск политики"
                className="w-full"
                options={[
                  { value: "off", label: "off" },
                  { value: "backlog", label: "backlog" },
                  { value: "active", label: "active" },
                ]}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={busy !== null || !bindForm.trackerId.trim() || !bindForm.project.trim() || !bindForm.externalProjectKey.trim()}
                onClick={bindProject}
              >
                {busy === "bind" ? "Привязка…" : "Привязать проект"}
              </Button>
            </div>
          </SectionCard>

          <SectionCard
            title="Следующий номер"
            hint="Нумерация задач AKS-проекта. Понизить следующий номер ниже последнего существующего нельзя."
          >
            <div className="flex flex-wrap items-end gap-2">
              <Input
                aria-label="Проект нумерации"
                className="max-w-[180px] font-mono text-xs"
                placeholder="BAK"
                value={numberingProject}
                onChange={(event) => setNumberingProject(event.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={numberingBusy || !numberingProject.trim()}
                onClick={() => loadNumbering(numberingProject)}
              >
                {numberingBusy ? "Загрузка…" : "Загрузить номер"}
              </Button>
            </div>
            {numberingError ? (
              <div role="alert" className="mt-2 text-xs text-destructive">{numberingError}</div>
            ) : null}
            {numbering ? (
              <div className="mt-2 space-y-1 text-xs">
                <div className="font-medium text-foreground">Следующий номер: {numbering.next_number}</div>
                <div className="text-muted-foreground">
                  Последняя выдача: {numbering.last_issued ?? "—"} · максимум задач: {numbering.max_task_number}
                </div>
              </div>
            ) : null}
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Input
                aria-label="Новый следующий номер"
                type="number"
                min={1}
                className="max-w-[180px] font-mono text-xs"
                value={numberingStart}
                onChange={(event) => setNumberingStart(event.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={numberingBusy || busy !== null || !numberingProject.trim() || !numberingStart}
                onClick={() => {
                  setPendingNumbering(true);
                  setActionError(null);
                  setNotice(null);
                }}
              >
                Сохранить номер
              </Button>
              {pendingNumbering ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-xs">
                  <span>Подтвердить смену номера на {numberingStart}?</span>
                  <Button size="sm" disabled={busy !== null} onClick={saveNumbering}>
                    Подтвердить номер
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPendingNumbering(false)}>
                    Отмена
                  </Button>
                </div>
              ) : null}
            </div>
          </SectionCard>
        </>
      ) : null}
    </div>
  );
}

function SemanticSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<SemanticStatus | null>(null);
  const [form, setForm] = useState({ enabled: false, cmd: "", model: "", dimensions: 0, minScore: 0.25 });
  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    rpc.call("semantic_status", null).then((next) => {
      setStatus(next);
      setForm({
        enabled: next.enabled,
        cmd: next.cmd,
        model: next.model,
        dimensions: next.dimensions,
        minScore: next.minScore,
      });
    }, (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [rpc]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const save = () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    rpc.call("semantic_update", { ...form, provider: "command" }).then((next) => {
      setStatus(next);
      setMessage("Настройки семантики сохранены");
    }, (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setSaving(false));
  };

  const reindex = () => {
    setReindexing(true);
    setError(null);
    setMessage(null);
    rpc.call("semantic_reindex", {}).then((result) => {
      setMessage(`Индекс обновлён: ${result.indexed} новых, ${result.skipped} без изменений, ошибок ${result.errors.length}`);
      loadStatus();
    }, (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setReindexing(false));
  };

  return (
    <SectionCard
      title="Семантический поиск (опционально)"
      hint="По умолчанию выключен: AKS работает на FTS5. Включённая локальная команда эмбеддера получает текст в stdin и возвращает JSON-вектор."
      actions={status ? <Badge tone={status.enabled ? "success" : "neutral"}>{status.enabled ? "включён" : "выключен"}</Badge> : null}
    >
      <div className="space-y-3">
        <SettingRow label="Включить семантический поиск" hint="Настройки хранятся в config.json узла памяти AKS" htmlFor="aks-semantic-enabled">
          <Switch
            id="aks-semantic-enabled"
            checked={form.enabled}
            onChange={(checked) => setForm({ ...form, enabled: checked })}
            label="Включить семантический поиск"
          />
        </SettingRow>
        <SettingRow label="Команда локального эмбеддера" hint="Например: node /path/to/embed.mjs; модель передаётся в AKS_EMBED_MODEL" htmlFor="aks-semantic-cmd">
          <Input id="aks-semantic-cmd" className="w-full font-mono text-xs" value={form.cmd} onChange={(event) => setForm({ ...form, cmd: event.target.value })} placeholder="node /path/to/embed.mjs" />
        </SettingRow>
        <SettingRow label="Модель" hint="Имя локальной модели для хранения и выбора embeddings" htmlFor="aks-semantic-model">
          <Input id="aks-semantic-model" className="w-full font-mono text-xs" value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} placeholder="local-embed-768" />
        </SettingRow>
        <SettingRow label="Размерность и порог" hint="0 — не проверять размерность; порог cosine от 0 до 1" htmlFor="aks-semantic-dims">
          <div className="flex gap-2">
            <Input id="aks-semantic-dims" type="number" min={0} className="w-28 font-mono text-xs" value={form.dimensions} onChange={(event) => setForm({ ...form, dimensions: Number(event.target.value) || 0 })} aria-label="Размерность embedding" />
            <Input type="number" min={0} max={1} step={0.05} className="w-28 font-mono text-xs" value={form.minScore} onChange={(event) => setForm({ ...form, minScore: Number(event.target.value) || 0 })} aria-label="Минимальный cosine" />
          </div>
        </SettingRow>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={save} disabled={saving || !status}>{saving ? "Сохранение…" : "Сохранить семантику"}</Button>
          <Button size="sm" variant="outline" onClick={reindex} disabled={reindexing || !form.enabled || !form.cmd.trim()}>
            {reindexing ? "Индексация…" : "Переиндексировать память"}
          </Button>
          {status ? <span className="text-xs text-muted-foreground">embeddings: {status.embeddings ?? 0}</span> : null}
          {message ? <span className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
          {error ? <span className="text-xs text-destructive" role="alert">{error}</span> : null}
        </div>
      </div>
    </SectionCard>
  );
}

function ModeDefaultPicker({
  mode,
  value,
  onChange,
  onClear,
}: {
  mode: ModeDefaultKey;
  value: ModeDefaultValue | undefined;
  onChange: (value: ModeDefaultValue) => void;
  onClear: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (value && !editing) {
    return (
      <>
        <ProviderModelPicker
          value={value}
          onChange={onChange}
          className="h-7 max-w-full"
        />
        <Button variant="ghost" size="sm" onClick={onClear}>
          Сбросить
        </Button>
      </>
    );
  }
  if (editing) {
    return (
      <>
        <ProviderModelPicker
          value={value ?? { providerId: "", model: "", reasoningLevel: "medium" }}
          onChange={(next) => {
            setEditing(false);
            onChange(next);
          }}
          className="h-7 max-w-full"
        />
        <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
          Отмена
        </Button>
      </>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
      <span className="text-xs text-muted-foreground">Как в проекте / BB</span>
      <Button
        size="sm"
        variant="outline"
        aria-label={mode.startsWith("worker:") ? `Выбрать модель для роли ${mode.slice(7)}` : `Выбрать модель для режима ${mode}`}
        onClick={() => setEditing(true)}
      >
        Выбрать модель
      </Button>
    </div>
  );
}

function SettingsTab({
  data,
  onSaved,
  onOpenModes,
}: {
  data: DashboardData;
  onSaved: () => void;
  onOpenModes: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [form, setForm] = useState<PluginSettingsValues>(data.settings);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settingsKey = JSON.stringify(data.settings);

  useEffect(() => {
    if (!dirty) setForm(data.settings);
  }, [settingsKey, dirty, data.settings]);

  const save = () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    rpc.call("settings_update", {
      autoDisableConflicts: form.autoDisableConflicts,
      extraConflictingPlugins: form.extraConflictingPlugins,
      memoryHostId: form.memoryHostId,
      aksHome: form.aksHome,
      autoHealProjects: form.autoHealProjects,
    }).then(() => {
      setDirty(false);
      setMessage("Настройки сохранены, активация перепроверена");
      onSaved();
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setSaving(false));
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Параметры AKS Memory"
        hint="Изменения проверяются и сразу перезапускают активацию"
        actions={dirty ? <Badge tone="warn">есть изменения</Badge> : null}
      >
        <div className="space-y-4">
          <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/30">
            <SettingRow
              label="Автоматически отключать конфликтующие плагины памяти"
              hint="Отключение выполняется только после успешной подготовки ядра AKS. Данные старого плагина сохраняются."
              htmlFor="aks-auto-disable"
            >
              <Switch
                id="aks-auto-disable"
                checked={form.autoDisableConflicts}
                onChange={(checked) => {
                  setDirty(true);
                  setForm({ ...form, autoDisableConflicts: checked });
                }}
                label="Автоматически отключать конфликтующие плагины памяти"
              />
            </SettingRow>

            <SettingRow
              label="Автоматически исправлять конфликты проектов AKS"
              hint="Фоновая сверка переносит данные из дублей и git-worktree копий в канонический проект, перепривязывает BB-проект и архивирует пустые дубли. Конфликты задач не форсируются."
              htmlFor="aks-auto-heal"
            >
              <Switch
                id="aks-auto-heal"
                checked={form.autoHealProjects}
                onChange={(checked) => {
                  setDirty(true);
                  setForm({ ...form, autoHealProjects: checked });
                }}
                label="Автоматически исправлять конфликты проектов AKS"
              />
            </SettingRow>

            <SettingRow
              label="Дополнительные ID конфликтующих плагинов"
              hint="Точные id через запятую. Указывайте, только если используете нестандартный плагин памяти."
              htmlFor="aks-extra-conflicts"
            >
              <Input
                id="aks-extra-conflicts"
                className="w-full font-mono text-xs"
                value={form.extraConflictingPlugins}
                onChange={(event) => {
                  setDirty(true);
                  setForm({ ...form, extraConflictingPlugins: event.target.value });
                }}
                placeholder="custom-memory, another-memory"
              />
            </SettingRow>

            <SettingRow
              label="ID узла памяти"
              hint="Пусто — используется основной узел (primary host) BB."
              htmlFor="aks-host-id"
            >
              <Input
                id="aks-host-id"
                className="w-full font-mono text-xs"
                value={form.memoryHostId}
                onChange={(event) => {
                  setDirty(true);
                  setForm({ ...form, memoryHostId: event.target.value });
                }}
                placeholder={data.activation.hostId || "host_..."}
              />
            </SettingRow>

            <SettingRow
              label="AKS_HOME на узле памяти"
              hint="Абсолютный путь или пусто для стандартного хранилища AKS. Позволяет запустить изолированную базу."
              htmlFor="aks-home"
            >
              <Input
                id="aks-home"
                className="w-full font-mono text-xs"
                value={form.aksHome}
                onChange={(event) => {
                  setDirty(true);
                  setForm({ ...form, aksHome: event.target.value });
                }}
                placeholder="/home/user/.local/share/aks (пусто = стандартный путь)"
              />
            </SettingRow>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={save} disabled={saving || !dirty}>
              {saving ? "Сохранение…" : "Сохранить и проверить"}
            </Button>
            <Button
              variant="outline"
              disabled={saving || !dirty}
              onClick={() => {
                setDirty(false);
                setForm(data.settings);
                setError(null);
                setMessage(null);
              }}
            >
              Сбросить
            </Button>
            {message ? <span className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
            {error ? <span className="text-xs text-destructive" role="alert">{error}</span> : null}
          </div>
        </div>
      </SectionCard>

      <div className="-mt-1 flex justify-end">
        <button
          type="button"
          onClick={onOpenModes}
          className="text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline"
        >
          Настроить модели по умолчанию для режимов диалога
        </button>
      </div>

      <SemanticSettings />

      <SectionCard title="Диагностика" hint="Текущее состояние подключения и хранилища">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Состояние</dt><dd><Badge tone={data.activation.ready ? "success" : "danger"}>{data.activation.ready ? "AKS готов" : data.activation.state}</Badge></dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Core API</dt><dd>{data.activation.coreApiVersion ?? "—"}</dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Узел памяти</dt><dd className="font-mono text-xs">{data.activation.hostId || "не выбран"}</dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Конфликты отключены</dt><dd>{data.activation.conflictsDisabled.length ? data.activation.conflictsDisabled.join(", ") : "нет"}</dd></div>
          <div className="flex gap-2 sm:col-span-2"><dt className="w-44 text-muted-foreground">AKS_HOME</dt><dd className="font-mono text-xs break-all">{data.storage.memoryDb || "—"}</dd></div>
        </dl>
      </SectionCard>

      <SectionCard title="Профили модулей" hint="Профили доступны только в командной строке">
        <p className="text-sm text-muted-foreground">
          Профили есть только в CLI: <span className="font-mono text-xs">bb aks modules profile ИМЯ</span>.
          В интерфейсе набор модулей задаётся в разделе «Модули» — профили там не используются и данные не теряются.
        </p>
      </SectionCard>

      <SectionCard
        title="Что ещё можно вынести в настройки"
        mark={<ProposalBadge />}
        hint="Параметры есть в системе, но не редактируются в интерфейсе"
      >
        <dl className="grid gap-2 text-sm sm:grid-cols-[220px_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Срок хранения истории</dt>
          <dd>Сейчас только показывается в «Контексте» — {data.config.retentionDays} дней</dd>
          <dt className="text-muted-foreground">Лимит записей при поиске</dt>
          <dd>Сейчас только показывается в «Контексте» — {data.config.recallLimit} записей</dd>
          <dt className="text-muted-foreground">Каталог AKS</dt>
          <dd>Сейчас выбирается в «Модулях» и «Настройках» как AKS_HOME</dd>
        </dl>
        <ProposalNote>Вынос срока хранения и лимита записей в настройки — предложение.</ProposalNote>
      </SectionCard>
    </div>
  );
}

function ModesTab({
  data,
  onChanged,
}: {
  data: DashboardData;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [modeDefaults, setModeDefaults] = useState<ModeDefaultsMap>(() => (
    parseModeDefaults(data.modeDefaults)
  ));
  const [saving, setSaving] = useState(false);
  const [projectScope, setProjectScope] = useState("");
  const [loadedScope, setLoadedScope] = useState("");
  const [scopeLoading, setScopeLoading] = useState(false);
  const [effectiveDefaults, setEffectiveDefaults] = useState<ModeDefaultsMap>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openMode, setOpenMode] = useState<AksThreadMode | null>(null);
  const settingsKey = JSON.stringify(data.modeDefaults ?? {});

  useEffect(() => {
    if (!projectScope) setModeDefaults(parseModeDefaults(data.modeDefaults));
  }, [projectScope, settingsKey, data.modeDefaults]);

  useEffect(() => {
    if (!projectScope) return;
    let active = true;
    rpc.call("aks_mode_defaults_project", { projectId: projectScope }).then((result) => {
      if (!active) return;
      setModeDefaults(parseModeDefaults(result.overrides));
      setEffectiveDefaults(parseModeDefaults(result.defaults));
      setLoadedScope(projectScope);
    }, (cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setScopeLoading(false); });
    return () => { active = false; };
  }, [projectScope]);

  const persist = (next: ModeDefaultsMap) => {
    if (saving || scopeLoading || (projectScope && loadedScope !== projectScope)) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    rpc.call("aks_mode_defaults_update", {
      defaults: next,
      ...(projectScope ? { projectId: projectScope } : {}),
    }).then(async (result) => {
      const updated = parseModeDefaults(result.defaults);
      setModeDefaults(updated);
      if (projectScope) {
        try {
          const scope = await rpc.call("aks_mode_defaults_project", { projectId: projectScope });
          setEffectiveDefaults(parseModeDefaults(scope.defaults));
        } catch { setEffectiveDefaults(updated); }
      }
      setMessage(projectScope ? "Модели по умолчанию сохранены для проекта" : "Модели по умолчанию сохранены");
      onChanged();
    }, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setSaving(false));
  };

  return (
    <div className="space-y-2">
      <div className="space-y-1 px-1">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Режимы задают роль агента и доступные инструменты: strategist выбирает направление и стратегию, orchestrator ведёт задачи AKS и делегирует worker-диалогам, worker выполняет конкретную роль. Модель по умолчанию применяется при выборе режима в новом диалоге и для дочерних worker-диалогов; если она не задана, действуют настройки проекта или раздела и BB.
        </p>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>Область настроек моделей</span>
          <SearchableSelect
            ariaLabel="Область настроек моделей"
            value={projectScope}
            disabled={saving}
            onChange={(scope) => {
              setProjectScope(scope);
              setLoadedScope("");
              setScopeLoading(Boolean(scope));
              setModeDefaults(scope ? {} : parseModeDefaults(data.modeDefaults));
              setEffectiveDefaults({});
              setError(null);
              setMessage(null);
            }}
            placeholder="Поиск проекта"
            className="w-[200px] max-w-full"
            options={[
              { value: "", label: "Глобально" },
              ...data.projects.filter((project) => project.bbProjectId).map((project) => ({
                value: project.bbProjectId ?? "",
                label: project.name,
              })),
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {scopeLoading ? <span role="status" className="text-xs text-muted-foreground">Загрузка настроек проекта…</span> : null}
          {saving ? <span className="text-xs text-muted-foreground">Сохранение…</span> : null}
          {message ? <span role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
          {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
        </div>
      </div>
      <SectionCard title="Как это работает" hint="Кратко о режимах, ролях и моделях">
        <dl className="grid gap-2 text-sm sm:grid-cols-[160px_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Режим</dt>
          <dd>Кто отвечает в диалоге: выключен, стратег, оркестратор или исполнитель.</dd>
          <dt className="text-muted-foreground">Роль</dt>
          <dd>Что именно делает исполнитель: планирует, пишет тесты, реализует или проверяет.</dd>
          <dt className="text-muted-foreground">Модель</dt>
          <dd>Какая модель используется в этом режиме и роли по умолчанию.</dd>
          <dt className="text-muted-foreground">Область</dt>
          <dd>Глобально или для проекта. Проектная настройка наследует глобальную, пока её не изменили.</dd>
          <dt className="text-muted-foreground">Где ещё</dt>
          <dd>Режим и роль выбираются в диалоге кнопкой AKS — явный выбор не перезаписывается.</dd>
        </dl>
      </SectionCard>
      <div className="overflow-hidden min-w-0 border-t border-border">
        {THREAD_MODE_HELP.map((mode, index) => {
          const open = openMode === mode.id;
          const detailsId = `aks-mode-details-${mode.id}`;
          return (
            <div key={mode.id} className={cn(index > 0 && "border-t border-border/60")}>
              <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 sm:px-4">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={detailsId}
                  aria-label={`${open ? "Свернуть" : "Подробнее"} о режиме ${mode.id}`}
                  onClick={() => setOpenMode(open ? null : mode.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <Icon
                    name={open ? "ChevronDown" : "ChevronRight"}
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="font-mono text-sm font-semibold">{mode.id}</span>
                  {mode.readOnly ? <Badge tone="warn">read-only</Badge> : null}
                  <span className="min-w-0 truncate text-xs text-muted-foreground">{mode.tagline}</span>
                </button>
                <div
                  data-aks-mode-default={mode.id}
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 sm:flex-none sm:justify-end"
                >
                  <Icon name="Sparkles" className="size-3.5 shrink-0 text-primary" aria-hidden />
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-end">
                    {projectScope && !modeDefaults[mode.id] && effectiveDefaults[mode.id]?.model ? (
                      <span className="text-xs text-muted-foreground">Наследуется: {effectiveDefaults[mode.id]?.model}</span>
                    ) : null}
                    {(!projectScope || loadedScope === projectScope) ? <ModeDefaultPicker
                      mode={mode.id}
                      value={modeDefaults[mode.id]}
                      onChange={(value) => persist({ ...modeDefaults, [mode.id]: value })}
                      onClear={() => {
                        const next = { ...modeDefaults };
                        delete next[mode.id];
                        persist(next);
                      }}
                    /> : null}
                  </div>
                </div>
              </div>
              {open ? (
                <div id={detailsId} className="border-t border-border/50 bg-muted/20 px-4 pb-3 pl-9 pt-2.5">
                  <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
                    {mode.points.map((point) => <li key={point}>{point}</li>)}
                  </ul>
                  {mode.roles ? (
                    <div className="mt-2.5 grid gap-1.5 md:grid-cols-2">
                      {mode.roles.map((role) => {
                        const profile = workerDefaultKey(role.id);
                        const inherited = projectScope
                          ? (profile ? effectiveDefaults[profile] : undefined) ?? effectiveDefaults.worker
                          : modeDefaults.worker;
                        return <div key={role.id} className="rounded-md border border-border/60 bg-background/40 px-2.5 py-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] font-semibold">{role.id}</span>
                            {role.readOnly ? <Badge tone="warn">read-only</Badge> : null}
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{role.summary}</p>
                          {profile && (!projectScope || loadedScope === projectScope) ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2" data-aks-role-default={role.id}>
                              {!modeDefaults[profile] && inherited?.model ? (
                                <span className="text-xs text-muted-foreground">Наследуется: {inherited.model}</span>
                              ) : null}
                              <ModeDefaultPicker
                                mode={profile}
                                value={modeDefaults[profile]}
                                onChange={(value) => persist({ ...modeDefaults, [profile]: value })}
                                onClear={() => {
                                  const next = { ...modeDefaults };
                                  delete next[profile];
                                  persist(next);
                                }}
                              />
                            </div>
                          ) : null}
                        </div>;
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <SectionCard title="Plan и Build" hint="Что означают режимы провайдера">
        <dl className="grid gap-2 text-sm sm:grid-cols-[180px_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Plan</dt>
          <dd>Агент только читает и предлагает. Запись в файлы и память запрещена.</dd>
          <dt className="text-muted-foreground">Build</dt>
          <dd>Агент может менять файлы и память в рамках прав своей роли.</dd>
          <dt className="text-muted-foreground">Роли только для чтения</dt>
          <dd>Планировщик, проверяющий и исследователь всегда работают в Plan.</dd>
        </dl>
      </SectionCard>
    </div>
  );
}

const TAB_MODULES: Partial<Record<TabId, string>> = {
  skills: "skills",
  memory: "memory",
  tasks: "tasks",
  strategy: "strategy",
  integrations: "integrations",
  context: "context",
  cloud: "analytics",
  prompts: "history",
};

function hiddenTabsFromModules(status: ModuleStatus | null): TabId[] {
  if (!status) return [];
  return (Object.entries(TAB_MODULES) as Array<[TabId, string]>)
    .filter(([, moduleId]) => status.modules[moduleId]?.active === false)
    .map(([tabId]) => tabId);
}

function AKSApp({ experimental_search }: { subPath?: string; experimental_search?: string } = {}) {
  const rpc = useRpc<typeof rpcContract>();
  const [tab, setTab] = useState<TabId>(() => tabFromSearch(experimental_search) ?? "overview");

  useEffect(() => {
    const next = tabFromSearch(experimental_search);
    if (next) setTab(next);
  }, [experimental_search]);
  const [data, setData] = useState<DashboardData | null>(null);
  const [moduleStatus, setModuleStatus] = useState<ModuleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [taskProjectId, setTaskProjectId] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const loadModules = useCallback(() => {
    return Promise.resolve()
      .then(() => rpc.call("modules", { args: [], preview: false }))
      .then((result) => setModuleStatus(result), () => setModuleStatus(null));
  }, [rpc]);

  const load = useCallback((options: { silent?: boolean } = {}) => {
    const seq = ++requestSeq.current;
    void loadModules();
    if (!options.silent) setRefreshing(true);
    return rpc.call("dashboard")
      .then((result) => {
        if (seq !== requestSeq.current) return;
        setData(result);
        setError(null);
      }, (cause: unknown) => {
        if (seq !== requestSeq.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (seq === requestSeq.current && !options.silent) setRefreshing(false);
      });
  }, [rpc, loadModules]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime("activation-changed", () => {
    void load({ silent: true });
  });

  useRealtime("dashboard-changed", () => {
    void load({ silent: true });
  });

  const recheck = () => {
    setRefreshing(true);
    setError(null);
    rpc.call("activation_refresh")
      .then(() => load({ silent: true }), (cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setRefreshing(false));
  };

  const badgeFor = (id: TabId): string | number | null => {
    if (!data) return null;
    if (id === "projects") return data.counts.projectsActive;
    if (id === "tasks") return data.counts.tasks;
    if (id === "prompts") return data.prompts.available ? data.prompts.total : null;
    if (id === "memory") return data.counts.memories;
    if (id === "skills") return data.counts.skills;
    return null;
  };

  const active = data?.activation;
  const ready = active?.ready === true;
  const hiddenTabs = useMemo(() => hiddenTabsFromModules(moduleStatus), [moduleStatus]);
  const currentTab: TabId = hiddenTabs.includes(tab) ? "overview" : tab;

  return (
    <div className="@container/aks h-full min-h-0 flex-1 overflow-y-auto">
      <div className={cn(
        "mx-auto box-border w-full px-3 pb-8 pt-3 md:px-5",
        currentTab === "cloud" ? "max-w-none" : "max-w-6xl",
      )}>
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary">
              <Icon name="Brain" className="size-5" aria-hidden />
            </span>
            <h1 className="text-base font-semibold tracking-tight">AKS Memory</h1>
            {data && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn("size-1.5 rounded-full", ready ? "bg-emerald-500" : "bg-amber-500")} />
              {ready ? "готово" : active?.state === "error" ? "ошибка" : "проверка"}
            </span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" className="px-2" onClick={recheck} disabled={refreshing}>
              <Icon name={refreshing ? "Spinner" : "Check"} className={cn("size-4", refreshing && "animate-spin")} aria-hidden />
              <span className="sr-only @[480px]/aks:not-sr-only">{refreshing ? "Проверка…" : "Проверить AKS"}</span>
            </Button>
            <Button variant="ghost" size="sm" className="px-2" onClick={() => void load()} disabled={refreshing}>
              <Icon name="RotateCcw" className="size-4" aria-hidden />
              <span className="sr-only @[480px]/aks:not-sr-only">Обновить</span>
            </Button>
          </div>
        </header>

        {error ? (
          <div role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}
        {data?.loadError ? (
          <div role="alert" className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            Не удалось загрузить статистику: {data.loadError}
          </div>
        ) : null}
        {active?.error ? (
          <div role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {active.error}
          </div>
        ) : null}

        {data === null && error === null ? (
          <div className="mt-8 flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="Spinner" className="size-4 animate-spin" aria-hidden />
            Загрузка статистики AKS…
          </div>
        ) : !data ? null : (
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 @[840px]/aks:grid-cols-[184px_minmax(0,1fr)] @[840px]/aks:gap-6">
            <Navigation tab={tab} setTab={setTab} badgeFor={badgeFor} hiddenTabs={hiddenTabs} />

            <main
              id={`aks-panel-${currentTab}`}
              role="tabpanel"
              aria-label={tabMeta(currentTab).label}
              className="min-w-0 [overflow-wrap:anywhere]"
            >
              <div className="hidden mb-4 @[840px]/aks:block">
                <h2 className="text-lg font-semibold tracking-tight">{tabMeta(currentTab).label}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground empty:hidden">
                  {currentTab === "projects" && "Проекты AKS с памятью, задачами и ссылками на репозитории"}
                  {currentTab === "tasks" && "Статус и качество по проектам"}
                  {currentTab === "strategy" && "Планы, циклы разработки и решения проекта"}
                  {currentTab === "integrations" && "Подключения Jira и синхронизация задач"}
                  {currentTab === "prompts" && "Промпты из истории BB: частота, размер, проекты и время"}
                  {currentTab === "memory" && "Последние записи долговременной памяти"}
                  {currentTab === "cloud" && "Живой граф памяти, задач, решений и стратегий: связи, фильтры по проектам и показатели"}
                  {currentTab === "skills" && "Реестр навыков AKS и их состояние"}
                  {currentTab === "context" && "Сколько контекста добавляется агенту и лимиты выборки"}
                  {currentTab === "modes" && "Режимы, права и модели по умолчанию"}
                  {currentTab === "settings" && "Живые настройки узла памяти и диагностика"}
                </p>
              </div>
              {currentTab === "modules" ? (
                <ModulesTab projects={data.projects} onChanged={() => { void load({ silent: true }); }} />
              ) : null}
              {currentTab === "overview" ? <OverviewTab data={data} onOpenTab={setTab} /> : null}
              {currentTab === "projects" ? (
                <ProjectsTab
                  data={data}
                  onShowTasks={(projectId) => {
                    setTaskProjectId(projectId);
                    setTab("tasks");
                  }}
                  onChanged={() => { void load({ silent: true }); }}
                />
              ) : null}
              {currentTab === "tasks" ? <TasksTab data={data} initialProjectId={taskProjectId} /> : null}
              {currentTab === "strategy" ? <StrategyTab data={data} onChanged={() => { void load({ silent: true }); }} /> : null}
              {currentTab === "integrations" ? <IntegrationsTab data={data} /> : null}
              {currentTab === "prompts" ? <PromptsTab data={data} /> : null}
              {currentTab === "memory" ? <MemoryTab data={data} /> : null}
              {currentTab === "cloud" ? <CloudTab data={data} /> : null}
              {currentTab === "skills" ? (
                <SkillsTab data={data} onChanged={() => { void load({ silent: true }); }} />
              ) : null}
              {currentTab === "context" ? <ContextTab data={data} /> : null}
              {currentTab === "modes" ? (
                <ModesTab data={data} onChanged={() => { void load({ silent: true }); }} />
              ) : null}
              {currentTab === "settings" ? (
                <SettingsTab
                  data={data}
                  onSaved={() => { void load({ silent: true }); }}
                  onOpenModes={() => setTab("modes")}
                />
              ) : null}
            </main>
          </div>
        )}
      </div>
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
