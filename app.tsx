import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type {
  DashboardData,
  PluginSettingsValues,
  rpcContract,
} from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type TabId =
  | "overview"
  | "projects"
  | "tasks"
  | "prompts"
  | "memory"
  | "skills"
  | "context"
  | "settings";

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "overview", label: "Обзор", icon: "ChartColumn" },
  { id: "projects", label: "Проекты", icon: "Folder" },
  { id: "tasks", label: "Задачи", icon: "ListTodo" },
  { id: "prompts", label: "Промпты", icon: "MessageSquare" },
  { id: "memory", label: "Память", icon: "Brain" },
  { id: "skills", label: "Навыки", icon: "Sparkles" },
  { id: "context", label: "Контекст", icon: "Layers" },
  { id: "settings", label: "Настройки", icon: "Settings" },
];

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

function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={cn(
      "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium",
      TONE_CLASSES[tone],
    )}>
      {children}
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
    <div className="rounded-xl border border-border/80 bg-card/60 p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
        {icon ? <Icon name={icon} className="size-4 text-muted-foreground" aria-hidden /> : null}
      </div>
      <div className="mt-2 text-2xl font-semibold tracking-tight">{value}</div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function SectionCard({
  title,
  hint,
  actions,
  children,
  className,
}: {
  title: string;
  hint?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-xl border border-border/80 bg-card/50", className)}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
        </div>
        {actions}
      </header>
      <div className="p-4">{children}</div>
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
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-background/50 px-2 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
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
  const tasksDone = data.counts.tasksByStatus.done ?? 0;
  const tasksProgress = (data.counts.tasksByStatus.in_progress ?? 0) + (data.counts.tasksByStatus.blocked ?? 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="База данных"
          value={formatBytes(data.storage.totalBytes)}
          hint={`aks.db ${formatBytes(data.storage.memoryDbBytes)} · history ${formatBytes(data.storage.historyDbBytes)}`}
          icon="ChartColumn"
        />
        <StatCard
          label="Проекты"
          value={formatNumber(data.counts.projectsActive)}
          hint={`активных из ${formatNumber(data.counts.projects)} · с кодом ${data.counts.projectsCoded}`}
          icon="Folder"
        />
        <StatCard
          label="Память"
          value={formatNumber(data.counts.memories)}
          hint={`активно ${data.counts.memoriesActive} · предложено ${data.counts.memoriesProposed}`}
          icon="Brain"
        />
        <StatCard
          label="Задачи"
          value={formatNumber(data.counts.tasks)}
          hint={`готово ${tasksDone} · в работе ${tasksProgress}`}
          icon="ListTodo"
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="Состояние подключения"
          hint="Единая система памяти для этой установки BB"
          actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("settings")}>Настроить</Button>}
        >
          <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Состояние</dt>
            <dd><Badge tone={data.activation.ready ? "success" : "danger"}>{data.activation.ready ? "AKS готов" : data.activation.state}</Badge></dd>
            <dt className="text-muted-foreground">Узел памяти</dt>
            <dd className="truncate font-mono text-xs">{data.activation.hostId || "не выбран"}</dd>
            <dt className="text-muted-foreground">Core API</dt>
            <dd>{data.activation.coreApiVersion ?? "—"}</dd>
            <dt className="text-muted-foreground">Отключённые конфликты</dt>
            <dd className="flex flex-wrap gap-1">
              {data.activation.conflictsDisabled.length
                ? data.activation.conflictsDisabled.map((id) => <Badge key={id} tone="warn">{id}</Badge>)
                : <span className="text-muted-foreground">нет</span>}
            </dd>
            <dt className="text-muted-foreground">История</dt>
            <dd>{formatNumber(data.history.turns)} реплик · {formatNumber(data.history.sessions)} сессий</dd>
            <dt className="text-muted-foreground">Язык / retention</dt>
            <dd>{data.config.language} · {data.config.retentionDays} дней</dd>
          </dl>
        </SectionCard>

        <SectionCard
          title="Активные проекты"
          hint="Проекты с кодом, памятью или задачами"
          actions={<Button variant="ghost" size="sm" onClick={() => onOpenTab("projects")}>Все проекты</Button>}
        >
          {activeProjects.length === 0 ? <EmptyState>Пока нет активных проектов.</EmptyState> : (
            <ul className="space-y-1.5">
              {activeProjects.map((project) => (
                <li key={project.id} className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/30 px-3 py-2 text-sm">
                  <Icon name="Folder" className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium">{project.name}</span>
                      {project.code ? <Badge tone="violet">{project.code}</Badge> : null}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">{project.path ?? project.id}</div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">память {project.memoryCount}</Badge>
                      <Badge tone="neutral">задачи {project.taskCount}</Badge>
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
}: {
  data: DashboardData;
  onShowTasks: (projectId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [onlyActive, setOnlyActive] = useState(true);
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
      {visible.length === 0 ? <EmptyState>Проекты не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((project) => (
            <li key={project.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon name="Folder" className="size-4 text-muted-foreground" aria-hidden />
                    <span className="font-medium">{project.name}</span>
                    {project.code ? <Badge tone="violet">{project.code}</Badge> : null}
                    {project.bound ? <Badge tone="success">BB проект</Badge> : null}
                    {project.bbProjectName && project.bbProjectName !== project.name ? (
                      <Badge tone="neutral">BB: {project.bbProjectName}</Badge>
                    ) : null}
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
                  <RepoLink project={project} />
                </div>
              </div>
              {project.updatedAt ? (
                <div className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Icon name="Clock" className="size-3" aria-hidden />
                  обновлён {formatDate(project.updatedAt)}
                  {project.lastMemoryAt ? ` · память ${formatDate(project.lastMemoryAt)}` : ""}
                  {project.lastTaskAt ? ` · задача ${formatDate(project.lastTaskAt)}` : ""}
                </div>
              ) : null}
            </li>
          ))}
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
    return data.tasks.filter((task) => {
      if (status !== "all" && task.status !== status) return false;
      if (projectFilter !== "all" && task.projectId !== projectFilter) return false;
      if (!needle) return true;
      return [task.id, task.projectName, task.description, String(task.score ?? "")]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [data.tasks, projectFilter, query, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по задачам" />
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="Фильтр по статусу"
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
        >
          <option value="all">Все статусы</option>
          {Object.keys(TASK_STATUS_LABEL).map((key) => (
            <option key={key} value={key}>{TASK_STATUS_LABEL[key]}</option>
          ))}
        </select>
        <select
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          aria-label="Фильтр по проекту"
          className="h-9 max-w-[240px] rounded-md border border-input bg-background px-2 text-sm"
        >
          <option value="all">Все проекты</option>
          {projectsWithTasks.map(([id, name]) => (
            <option key={id} value={id}>{name}</option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(data.counts.tasksByStatus).map(([key, count]) => (
          <Badge key={key} tone={taskTone(key)}>{TASK_STATUS_LABEL[key] ?? key}: {count}</Badge>
        ))}
      </div>
      {visible.length === 0 ? <EmptyState>Задачи не найдены.</EmptyState> : (
        <div className="overflow-hidden rounded-xl border border-border/70">
          <div className="hidden grid-cols-[90px_minmax(0,1fr)_140px_120px_90px] gap-3 border-b border-border/60 bg-muted/30 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid">
            <span>ID</span><span>Описание</span><span>Проект</span><span>Статус</span><span>Обновлено</span>
          </div>
          <ul className="divide-y divide-border/50">
            {visible.slice(0, 300).map((task) => (
              <li key={task.id} className="grid gap-1.5 px-3 py-2.5 text-sm md:grid-cols-[90px_minmax(0,1fr)_140px_120px_90px] md:items-center md:gap-3">
                <span className="font-mono text-xs text-muted-foreground">{task.id}</span>
                <div className="min-w-0">
                  <div className="break-words">{task.description}</div>
                  {task.score !== null ? <span className="mt-0.5 inline-block text-[11px] text-muted-foreground">Оценка: {task.score}/10</span> : null}
                </div>
                <span className="truncate text-xs text-muted-foreground" title={task.projectName}>{task.projectName}</span>
                <span><Badge tone={taskTone(task.status)}>{TASK_STATUS_LABEL[task.status] ?? task.status}</Badge></span>
                <span className="text-xs text-muted-foreground">{formatDate(task.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {visible.length > 300 ? <p className="text-xs text-muted-foreground">Показаны первые 300 задач. Уточните фильтр.</p> : null}
    </div>
  );
}

function PromptsTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return data.prompts.items;
    return data.prompts.items.filter((prompt) =>
      prompt.text.toLowerCase().includes(needle)
      || prompt.projectNames.some((name) => name.toLowerCase().includes(needle)));
  }, [data.prompts.items, query]);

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
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="neutral">запросов: {data.prompts.total}</Badge>
          <Badge tone="violet">уникальных: {data.prompts.unique}</Badge>
          <Badge tone="info">с вложениями: {data.prompts.withAttachments}</Badge>
        </div>
      </div>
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

function MemoryTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.memories.filter((memory) => {
      if (status !== "all" && memory.status !== status) return false;
      if (!needle) return true;
      return [memory.title, memory.key, memory.projectName, memory.type, memory.scope]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
  }, [data.memories, query, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по памяти" />
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="Фильтр памяти по статусу"
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
        >
          <option value="all">Все статусы</option>
          {Object.keys(MEMORY_STATUS_LABEL).map((key) => (
            <option key={key} value={key}>{MEMORY_STATUS_LABEL[key]}</option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {data.memoryTypes.map((item) => (
          <Badge key={item.type} tone="neutral">{item.type}: {item.count}</Badge>
        ))}
        {data.memoryScopes.map((item) => (
          <Badge key={item.scope} tone="info">{SCOPE_LABEL[item.scope] ?? item.scope}: {item.count}</Badge>
        ))}
      </div>
      {visible.length === 0 ? <EmptyState>Записи памяти не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((memory) => (
            <li key={memory.id} className="rounded-xl border border-border/70 bg-background/40 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">m_{memory.id}</span>
                    <span className="font-mono text-xs">{memory.key}</span>
                    <Badge tone={memoryTone(memory.status)}>{MEMORY_STATUS_LABEL[memory.status] ?? memory.status}</Badge>
                    <Badge tone="neutral">{memory.type}</Badge>
                    <Badge tone="info">{SCOPE_LABEL[memory.scope] ?? memory.scope}</Badge>
                  </div>
                  <div className="mt-1 break-words text-sm font-medium">{memory.title}</div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    {memory.projectName ? <span>проект: {memory.projectName}</span> : null}
                    <span>rev {memory.revision}</span>
                    <span>conf {memory.confidence.toFixed(2)}</span>
                    {memory.source ? <span>источник: {memory.source}</span> : null}
                    <span>{formatDate(memory.updatedAt)}</span>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SkillsTab({
  data,
  onChanged,
}: {
  data: DashboardData;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftBody, setDraftBody] = useState("");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return data.skills;
    return data.skills.filter((skill) =>
      skill.name.toLowerCase().includes(needle)
      || skill.description.toLowerCase().includes(needle)
      || skill.origin.toLowerCase().includes(needle));
  }, [data.skills, query]);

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
    runAction("sync", rpc.call("skills_sync", {}));
  };

  const transition = (name: string, action: "promote" | "archive") => {
    runAction(`${action}:${name}`, rpc.call("skills_transition", { name, action }));
  };

  const createDraft = () => {
    runAction("draft", rpc.call("skills_draft", {
      name: draftName.trim(),
      description: draftDescription.trim(),
      body: draftBody.trim(),
    }), () => {
      setDraftOpen(false);
      setDraftName("");
      setDraftDescription("");
      setDraftBody("");
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Поиск по навыкам" />
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="success">активных: {data.counts.skillsActive}</Badge>
          <Badge tone="warn">черновиков: {data.counts.skillsDraft}</Badge>
          <Badge tone="neutral">всего: {data.counts.skills}</Badge>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={syncSkills} disabled={busy !== null}>
          <Icon name={busy === "sync" ? "Spinner" : "RotateCcw"} className={cn("mr-1.5 size-4", busy === "sync" && "animate-spin")} aria-hidden />
          Синхронизировать источники
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDraftOpen((open) => !open)}>
          <Icon name="Sparkles" className="mr-1.5 size-4" aria-hidden />
          Новый черновик
        </Button>
        {message ? <span className="text-xs text-emerald-600 dark:text-emerald-400">{message}</span> : null}
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
      </div>
      {draftOpen ? (
        <section className="rounded-xl border border-border/80 bg-background/40 p-4">
          <h3 className="text-sm font-semibold">Черновик навыка</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Черновик не виден агентам, пока вы не активируете его. Описание должно начинаться с «Use when …» или «Используй …».
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="aks-skill-name" className="text-xs font-medium">Имя (slug)</label>
              <Input
                id="aks-skill-name"
                className="mt-1 font-mono text-xs"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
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
              onClick={createDraft}
              disabled={busy !== null || !draftName.trim() || !draftDescription.trim() || !draftBody.trim()}
            >
              {busy === "draft" ? "Создание…" : "Создать черновик"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDraftOpen(false)} disabled={busy !== null}>
              Отмена
            </Button>
          </div>
        </section>
      ) : null}
      {visible.length === 0 ? <EmptyState>Навыки не найдены.</EmptyState> : (
        <ul className="space-y-2">
          {visible.map((skill) => (
            <li key={skill.name} className="rounded-xl border border-border/70 bg-background/40 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{skill.name}</span>
                    <Badge tone={skill.status === "active" ? "success" : skill.status === "draft" ? "warn" : "neutral"}>
                      {skill.status}
                    </Badge>
                    <Badge tone="neutral">{skill.scope}</Badge>
                    <Badge tone="info">{skill.origin}</Badge>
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
                  {skill.status === "draft" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => transition(skill.name, "promote")}
                      disabled={busy !== null}
                    >
                      {busy === `promote:${skill.name}` ? "Активация…" : "Активировать"}
                    </Button>
                  ) : null}
                  {(skill.status === "draft" || skill.origin === "agent") && skill.status !== "archived" ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => transition(skill.name, "archive")}
                      disabled={busy !== null}
                    >
                      В архив
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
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
          hint={`${formatNumber(context.skillSummaryTokens)} — описание навыка, ${formatNumber(context.toolInstructionsTokens)} — инструкции инструментов`}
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
            <dd>{context.toolCount}: aks_recall, aks_remember, aks_get, aks_history, aks_skills</dd>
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
      <SectionCard title="Конфигурация AKS" hint="Путь и бюджеты из ~/.config/aks/config.json">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">AKS_HOME (узлы памяти)</dt><dd className="font-mono text-xs break-all">{data.storage.memoryDb}</dd></div>
          <div><dt className="text-xs text-muted-foreground">История</dt><dd className="font-mono text-xs break-all">{data.storage.historyDb}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Проекты (корень)</dt><dd className="font-mono text-xs">{data.config.projectsRoot}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Retention</dt><dd>{data.config.retentionDays} дней</dd></div>
        </dl>
      </SectionCard>
    </div>
  );
}

function SettingsTab({
  data,
  onSaved,
}: {
  data: DashboardData;
  onSaved: () => void;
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

      <SectionCard title="Диагностика" hint="Текущее состояние подключения и хранилища">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Состояние</dt><dd><Badge tone={data.activation.ready ? "success" : "danger"}>{data.activation.ready ? "AKS готов" : data.activation.state}</Badge></dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Core API</dt><dd>{data.activation.coreApiVersion ?? "—"}</dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Узел памяти</dt><dd className="font-mono text-xs">{data.activation.hostId || "не выбран"}</dd></div>
          <div className="flex gap-2"><dt className="w-44 text-muted-foreground">Конфликты отключены</dt><dd>{data.activation.conflictsDisabled.length ? data.activation.conflictsDisabled.join(", ") : "нет"}</dd></div>
          <div className="flex gap-2 sm:col-span-2"><dt className="w-44 text-muted-foreground">AKS_HOME</dt><dd className="font-mono text-xs break-all">{data.storage.memoryDb || "—"}</dd></div>
        </dl>
      </SectionCard>
    </div>
  );
}

function AKSApp() {
  const rpc = useRpc<typeof rpcContract>();
  const [tab, setTab] = useState<TabId>("overview");
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [taskProjectId, setTaskProjectId] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback((options: { silent?: boolean } = {}) => {
    const seq = ++requestSeq.current;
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
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime("activation-changed", () => {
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

  const groups: Array<{ label: string; ids: TabId[] }> = [
    { label: "Обзор", ids: ["overview", "projects", "tasks", "prompts"] },
    { label: "Знания", ids: ["memory", "skills", "context"] },
    { label: "Управление", ids: ["settings"] },
  ];
  const tabMeta = (id: TabId) => TABS.find((item) => item.id === id)!;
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

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-6xl px-4 pb-10 pt-5 md:px-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight">AKS Memory</h1>
              {data ? (
                <Badge tone={ready ? "success" : "danger"}>
                  {ready ? "готово" : active?.state === "error" ? "ошибка" : "проверка"}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              Единая долговременная память для агентов BB: один узел, статистика, настройки и быстрый обзор состояния.
            </p>
            {data ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>База: <strong className="font-medium text-foreground">{formatBytes(data.storage.totalBytes)}</strong></span>
                <span>Проекты: <strong className="font-medium text-foreground">{data.counts.projectsActive}</strong> / {data.counts.projects}</span>
                <span>Память: <strong className="font-medium text-foreground">{data.counts.memories}</strong></span>
                <span>Задачи: <strong className="font-medium text-foreground">{data.counts.tasks}</strong></span>
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={recheck} disabled={refreshing}>
              <Icon name={refreshing ? "Spinner" : "RotateCcw"} className={cn("mr-1.5 size-4", refreshing && "animate-spin")} aria-hidden />
              {refreshing ? "Проверка…" : "Проверить AKS"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void load()} disabled={refreshing}>
              <Icon name="ChartColumn" className="mr-1.5 size-4" aria-hidden />
              Обновить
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
          <div className="mt-5 grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
            <aside className="h-fit rounded-xl border border-border/80 bg-card/40 p-2 lg:sticky lg:top-4">
              {groups.map((group) => (
                <div key={group.label} className="mb-2 last:mb-0">
                  <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {group.label}
                  </div>
                  <div role="tablist" aria-label={group.label} className="space-y-0.5">
                    {group.ids.map((id) => {
                      const meta = tabMeta(id);
                      const badge = badgeFor(id);
                      const selected = tab === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          aria-controls={`aks-panel-${id}`}
                          onClick={() => setTab(id)}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors",
                            selected
                              ? "border-primary/50 bg-accent text-foreground shadow-sm"
                              : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                          )}
                        >
                          <Icon name={meta.icon} className="size-4 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                          {badge !== null ? (
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                              {badge}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </aside>

            <main
              id={`aks-panel-${tab}`}
              role="tabpanel"
              aria-label={tabMeta(tab).label}
              className="min-w-0 rounded-xl border border-border/80 bg-card/30 p-4 shadow-sm md:p-5"
            >
              <div className="mb-4">
                <h2 className="text-lg font-semibold tracking-tight">{tabMeta(tab).label}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tab === "overview" && "Ключевые показатели, состояние подключения и последние данные"}
                  {tab === "projects" && "Проекты AKS с памятью, задачами и ссылками на репозитории"}
                  {tab === "tasks" && "Задачи AKS по проектам, статусам и оценкам качества"}
                  {tab === "prompts" && "Промпты из истории BB: частота, размер, проекты и время"}
                  {tab === "memory" && "Последние записи долговременной памяти"}
                  {tab === "skills" && "Реестр навыков AKS и их состояние"}
                  {tab === "context" && "Сколько контекста добавляется агенту и лимиты выборки"}
                  {tab === "settings" && "Живые настройки узла памяти и диагностика"}
                </p>
              </div>
              {tab === "overview" ? <OverviewTab data={data} onOpenTab={setTab} /> : null}
              {tab === "projects" ? (
                <ProjectsTab
                  data={data}
                  onShowTasks={(projectId) => {
                    setTaskProjectId(projectId);
                    setTab("tasks");
                  }}
                />
              ) : null}
              {tab === "tasks" ? <TasksTab data={data} initialProjectId={taskProjectId} /> : null}
              {tab === "prompts" ? <PromptsTab data={data} /> : null}
              {tab === "memory" ? <MemoryTab data={data} /> : null}
              {tab === "skills" ? (
                <SkillsTab data={data} onChanged={() => { void load({ silent: true }); }} />
              ) : null}
              {tab === "context" ? <ContextTab data={data} /> : null}
              {tab === "settings" ? (
                <SettingsTab
                  data={data}
                  onSaved={() => { void load({ silent: true }); }}
                />
              ) : null}
            </main>
          </div>
        )}
      </div>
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
});
