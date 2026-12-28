import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LOCALES, LOCALE_LABELS, applyLocale, normalizeLocale, t, type MessageKey } from "@/lib/i18n";
import { createPortal } from "react-dom";
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  useBbContext,
  useBbNavigate,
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
  SemanticStatus,
  TrackerStatusData,
  rpcContract,
} from "../server";
import { cn } from "@/lib/utils";
import { Navigation, tabFromSearch, tabLabel, type TabId } from "./navigation";
import { ModulesTab } from "./modules";
import { SkillEditorModal, type SkillAiUpdateInput, type SkillAiUpdateResult, type SkillEditorValue } from "./skill-editor";
import { SkillsShSearchModal } from "./skills-sh-search";

const TASK_STATUS_KEY: Record<string, MessageKey> = {
  in_progress: "in-progress",
  blocked: "blocked",
  done: "done",
  not_done: "not-done",
  cancelled: "cancelled",
};

function taskStatusLabel(status: string): string {
  const key = TASK_STATUS_KEY[status];
  return key ? t(key) : status;
}

const MEMORY_STATUS_KEY: Record<string, MessageKey> = {
  active: "active-2",
  proposed: "proposed",
  disputed: "disputed",
  stale: "stale",
  superseded: "superseded",
  archived: "archived",
};

function memoryStatusLabel(status: string): string {
  const key = MEMORY_STATUS_KEY[status];
  return key ? t(key) : status;
}

const MEMORY_TYPE_KEY: Record<string, MessageKey> = {
  preference: "preference",
  decision: "decision",
  fact: "fact",
  feedback: "feedback",
  lesson: "lesson",
  negative: "negative",
  rule: "rule",
  reference: "reference",
  state: "state",
};

function memoryTypeLabel(type: string): string {
  const key = MEMORY_TYPE_KEY[type];
  return key ? t(key) : type;
}

const inputClass = "min-w-0 max-w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(value);
}

function formatAge(createdAt: number | null): string {
  if (!createdAt) return "—";
  const days = Math.max(0, Math.floor((Date.now() - createdAt) / 86_400_000));
  if (days === 0) return t("today");
  return t("common.daysAgo", { count: days });
}

function formatDateTime(ms: number | null): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function Tag({ children, tone = "primary" }: { children: ReactNode; tone?: "primary" | "emerald" | "amber" | "muted" }) {
  const tones = {
    primary: "bg-primary/10 text-primary",
    emerald: "border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    amber: "border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    muted: "border border-border bg-muted/50 text-muted-foreground",
  };
  return (
    <span className={cn("inline-block rounded-md px-1.5 py-0.5 text-xs", tones[tone])}>
      {children}
    </span>
  );
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-[10px] bg-muted/40 p-3.5", className)}>{children}</div>;
}

function Btn({
  children,
  active,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      aria-pressed={props["aria-pressed"] ?? active}
      className={cn(
        "inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm leading-tight text-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 aria-pressed:bg-primary/10 aria-pressed:text-primary",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="my-1.5 grid gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Row({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2">
      <div className="min-w-0 flex-1 basis-[155px]">{left}</div>
      <div className="min-w-0 max-w-full">{right}</div>
    </div>
  );
}

function Bar({ children }: { children: ReactNode }) {
  return <div className="my-2 flex flex-wrap items-center gap-2">{children}</div>;
}

function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50",
        checked ? "justify-end bg-primary" : "justify-start bg-muted-foreground/40",
      )}
    >
      <span className="size-4 rounded-full bg-background shadow-sm" />
    </button>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div data-bb-plugin="aks">
      <div
        role="presentation"
        className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/25 p-3 sm:p-6"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="max-h-[95vh] w-full max-w-[490px] overflow-y-auto rounded-xl border border-border bg-background p-4 shadow-lg"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <b className="min-w-0 break-words text-base font-semibold">{title}</b>
            <button
              type="button"
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={onClose}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="size-4">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-4 text-sm text-muted-foreground">{children}</p>;
}

function projectFromSearch(search?: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const projectId = params.get("project")?.trim();
  return projectId ? projectId : null;
}

function memoryTidyPrompt(): string {
  return [
    t("review-aks-memory-go-through-every-memory-record"),
    t("keep-the-records-that-are-needed-if-the-wording"),
    t("delete-unneeded-duplicate-or-outdated-records-vi"),
    t("do-not-change-anything-without-analysis-at-the-e"),
  ].join(" ");
}

function TidyMemoryButton() {
  const navigate = useBbNavigate();
  const context = useBbContext();
  return (
    <Btn
      onClick={() => navigate.toCompose({
        ...(context.projectId ? { projectId: context.projectId } : {}),
        initialPrompt: memoryTidyPrompt(),
        experimental_replacePrompt: true,
        focusPrompt: true,
      })}
    >
      {t("tidy-up-with-the-agent")}
    </Btn>
  );
}

function OverviewTab({
  data,
  onOpenMemory,
}: {
  data: DashboardData;
  onOpenMemory: () => void;
}) {
  const adopted = data.projects.filter((project) => project.health?.adopted === true).length;
  const weekAgo = Date.now() - 7 * 86_400_000;
  const doneWeek = data.tasks.filter((task) => (
    task.status === "done" && (task.closedAt ?? task.updatedAt ?? 0) >= weekAgo
  )).length;
  const memoryPercent = data.counts.memories > 0
    ? Math.round((data.counts.memoriesActive / data.counts.memories) * 100)
    : 0;
  const days = Array.from({ length: 7 }, (_, index) => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (6 - index));
    const from = start.getTime();
    const to = from + 86_400_000;
    const count = data.memories.filter((memory) => memory.updatedAt >= from && memory.updatedAt < to).length
      + data.tasks.filter((task) => {
        const at = task.updatedAt ?? task.createdAt ?? 0;
        return at >= from && at < to;
      }).length;
    return count;
  });
  const maxDay = Math.max(1, ...days);
  const scored = data.tasks.filter((task) => task.status === "done" && task.score !== null);
  const accepted = scored.filter((task) => (task.score ?? 0) >= 8).length;
  const notAccepted = scored.length - accepted;
  const qualityMax = Math.max(1, scored.length);
  const pending = data.counts.memoriesProposed + data.counts.memoriesDisputed;
  const nodeStatus = data.activation.ready
    ? t("ready")
    : data.activation.state === "error" ? t("error") : t("check");

  return (
    <div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(190px,100%),1fr))] gap-3">
        <Card>
          <small className="text-xs text-muted-foreground">{t("aks-host")}</small>
          <div className="text-[25px] font-semibold tabular-nums">{nodeStatus}</div>
        </Card>
        <Card>
          <small className="text-xs text-muted-foreground">{t("adoption")}</small>
          <div className="text-[25px] font-semibold tabular-nums">{adopted} / {data.projects.length}</div>
        </Card>
        <Card>
          <small className="text-xs text-muted-foreground">{t("completed-this-week")}</small>
          <div className="text-[25px] font-semibold tabular-nums">{doneWeek}</div>
        </Card>
        <Card>
          <small className="text-xs text-muted-foreground">{t("answers-with-memory")}</small>
          <div className="text-[25px] font-semibold tabular-nums">{memoryPercent}%</div>
        </Card>
      </div>

      <h2 className="mb-2 mt-5 text-[15px] font-semibold">{t("useful-memory-lookups-7-days")}</h2>
      <Card>
        <div className="flex h-[126px] items-end gap-1.5">
          {days.map((count, index) => (
            <div
              key={index}
              className="flex flex-1 items-start justify-center rounded-t bg-primary pt-0.5 text-center text-xs text-background"
              style={{ height: `${Math.max(8, (count / maxDay) * 100)}%` }}
              title={`${count}`}
            >
              {count}
            </div>
          ))}
        </div>
      </Card>

      <h2 className="mb-2 mt-5 text-[15px] font-semibold">{t("work-quality")}</h2>
      <div className="my-3 flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary" style={{ width: `${(accepted / qualityMax) * 100}%` }} />
        <div className="h-full bg-primary" style={{ width: `${(notAccepted / qualityMax) * 100}%` }} />
      </div>
      <Row
        left={t("accepted-on-the-first-check")}
        right={`${t("p0-of-p1", { p0: accepted, p1: scored.length })} · ${Math.round((accepted / qualityMax) * 100)}%`}
      />
      <Row
        left={t("not-accepted-on-first-check")}
        right={`${t("p0-of-p1", { p0: notAccepted, p1: scored.length })} · ${Math.round((notAccepted / qualityMax) * 100)}%`}
      />
      <Row
        left={t("need-a-decision")}
        right={(
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Btn onClick={onOpenMemory}>{pending} {t("memory-suggestions")}</Btn>
            <TidyMemoryButton />
          </div>
        )}
      />
    </div>
  );
}

function ProjectDetailsModal({
  project,
  projects,
  onClose,
  onChanged,
}: {
  project: DashboardData["projects"][number];
  projects: DashboardData["projects"];
  onClose: () => void;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const health = project.health ?? null;
  const warnings = health?.warnings ?? [];
  const gates = [
    health?.gates?.tdd ? "TDD" : null,
    health?.gates?.dor ? "DoR" : null,
    health?.gates?.dod ? "DoD" : null,
  ].filter(Boolean).join("/");
  const candidates = projects.filter((item) => item.id !== project.id && (item.code || item.path));
  const preferred = candidates.find((item) => (
    (project.path && item.path && item.path === project.path)
    || item.name.trim().toLowerCase() === project.name.trim().toLowerCase()
  ));
  const [targetId, setTargetId] = useState(preferred?.id ?? candidates[0]?.id ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dedupePreview, setDedupePreview] = useState<string | null>(null);
  const showBinding = Boolean(project.bbProjectId && candidates.length && (
    warnings.length > 0
    || !project.bound
    || health?.duplicate
    || (health && !health.hasQualityFile)
  ));

  const adopt = async () => {
    setBusy("adopt");
    setMessage(null);
    setError(null);
    try {
      const result = await rpc.call("project_adopt", { projectId: project.bbProjectId ?? project.id });
      if (result.ok) {
        setMessage(result.message || t("aks-adopted-in-the-project"));
        onChanged();
      } else {
        setError(result.message || t("could-not-adopt-aks"));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const bind = async () => {
    if (!project.bbProjectId || !targetId) return;
    setBusy("bind");
    setMessage(null);
    setError(null);
    try {
      const result = await rpc.call("projects_binding", {
        action: project.bound ? "rebind" : "bind",
        projectId: project.bbProjectId,
        aksProjectId: targetId,
      });
      if (result.ok) {
        setMessage(result.message || t("binding-changed"));
        onChanged();
      } else {
        setError(result.message || t("could-not-change-the-binding"));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const previewDedupe = async () => {
    if (!project.bbProjectId) return;
    setBusy("preview");
    setMessage(null);
    setError(null);
    try {
      const result = await rpc.call("projects_binding", {
        action: "dedupe",
        projectId: project.bbProjectId,
        dryRun: true,
      });
      if (result.ok) setDedupePreview(result.message || t("the-duplicate-can-be-removed"));
      else setError(result.message || t("could-not-check-the-migration"));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const confirmDedupe = async () => {
    if (!project.bbProjectId) return;
    setBusy("dedupe");
    setMessage(null);
    setError(null);
    try {
      const result = await rpc.call("projects_binding", {
        action: "dedupe",
        projectId: project.bbProjectId,
      });
      if (result.ok) {
        setMessage(result.message || t("duplicate-removed"));
        setDedupePreview(null);
        onChanged();
      } else {
        setError(result.message || t("could-not-remove-the-duplicate"));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title={project.name} onClose={onClose}>
      <div>
        <Row left={t("common.code")} right={<span className="font-mono text-xs">{project.code ?? t("not-set")}</span>} />
        <Row left={t("path")} right={<span className="break-all font-mono text-xs">{project.path ?? project.id}</span>} />
        <Row left={t("bb-project")} right={project.bbProjectName ?? t("not-bound")} />
        <Row left={t("memory")} right={`${project.memoryActive} / ${project.memoryCount}`} />
        <Row left={t("tasks")} right={project.taskCount} />
        <Row left={t("checks")} right={health?.hasQualityFile ? `quality.yml${gates ? ` · ${gates}` : ""}` : t("no-quality-yml")} />
        {project.repoUrl ? (
          <Row
            left={t("repository")}
            right={<a className="text-primary hover:underline" href={project.repoUrl} target="_blank" rel="noreferrer">{project.repoLabel ?? t("open")}</a>}
          />
        ) : null}
      </div>
      {warnings.length > 0 ? (
        <ul className="my-2 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {warnings.map((warning) => <li key={warning}>⚠ {warning}</li>)}
        </ul>
      ) : null}
      {message ? <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{message}</p> : null}
      {error ? <p role="alert" className="mt-2 text-sm text-destructive">{error}</p> : null}
      {health?.duplicate && project.bbProjectId ? (
        <div className="mt-3">
          {dedupePreview ? (
            <Card>
              <p className="text-sm">{dedupePreview}</p>
              <Bar>
                <Btn disabled={busy !== null} onClick={() => void confirmDedupe()}>{t("migrate-and-remove-the-duplicate")}</Btn>
                <Btn disabled={busy !== null} onClick={() => setDedupePreview(null)}>{t("common.cancel")}</Btn>
              </Bar>
            </Card>
          ) : (
            <Btn disabled={busy !== null} onClick={() => void previewDedupe()}>
              {busy === "preview" ? t("checking") : t("remove-duplicate")}
            </Btn>
          )}
        </div>
      ) : null}
      {showBinding ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            aria-label={t("bind-p0-to-an-aks-project", { p0: project.name })}
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            className={cn(inputClass, "cursor-pointer")}
          >
            <option value="">{t("choose-an-aks-project")}</option>
            {candidates.map((item) => (
              <option key={item.id} value={item.id}>{item.name} ({item.id})</option>
            ))}
          </select>
          <Btn disabled={!targetId || busy !== null} onClick={() => void bind()}>
            {busy === "bind" ? t("binding") : project.bound ? t("rebind") : t("bind")}
          </Btn>
        </div>
      ) : null}
      <Bar>
        {project.bbProjectId ? (
          <Btn onClick={() => { navigate.toProject(project.bbProjectId!); onClose(); }}>{t("chats")}</Btn>
        ) : null}
        {health?.adopted === true ? (
          <Tag>{t("aks-adopted")}</Tag>
        ) : (
          <Btn disabled={busy !== null} onClick={() => void adopt()}>
            {busy === "adopt" ? t("adopting-aks") : t("adopt-aks-in-the-project")}
          </Btn>
        )}
      </Bar>
    </Modal>
  );
}

function ProjectsTab({
  data,
  onChanged,
  initialProjectId,
}: {
  data: DashboardData;
  onChanged: () => void;
  initialProjectId?: string | null;
}) {
  const navigate = useBbNavigate();
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [detailId, setDetailId] = useState<string | null>(initialProjectId ?? null);

  useEffect(() => {
    if (initialProjectId) setDetailId(initialProjectId);
  }, [initialProjectId]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.projects.filter((project) => {
      if (projectFilter !== "all" && project.id !== projectFilter) return false;
      const adopted = project.health?.adopted === true;
      if (statusFilter === "adopted" && !adopted) return false;
      if (statusFilter === "not-adopted" && adopted) return false;
      if (!needle) return true;
      return [project.name, project.code, project.path, project.repoUrl, project.bbProjectName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
  }, [data.projects, projectFilter, query, statusFilter]);

  const detail = detailId ? data.projects.find((project) => project.id === detailId) ?? null : null;

  return (
    <div>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {data.projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
        <input
          aria-label={t("search")}
          type="search"
          placeholder={t("search-2")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "min-w-[140px] flex-1")}
        />
        <select
          aria-label={t("filter")}
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all")}</option>
          <option value="adopted">{t("adopted")}</option>
          <option value="not-adopted">{t("not-adopted")}</option>
        </select>
      </Bar>
      {visible.length === 0 ? <Empty>{t("no-matches")}</Empty> : visible.map((project) => {
        const adopted = project.health?.adopted === true;
        const warnings = project.health?.warnings ?? [];
        return (
          <div key={project.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-3">
            <div className="min-w-0 flex-1 basis-[155px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDetailId(project.id)}
                  className="border-0 bg-transparent p-0 text-left text-sm font-semibold hover:text-primary hover:underline"
                >
                  {project.name}
                </button>
                <Tag>{adopted ? t("adopted") : t("not-adopted")}</Tag>
              </div>
              <small className="block text-xs text-muted-foreground">
                {[project.code, project.path].filter(Boolean).join(" · ")}
                {" · "}{t("memory-2")} {project.memoryActive}/{project.memoryCount} {t("tasks-2")} {project.taskCount}
              </small>
              {warnings.length > 0 ? (
                <small className="block text-xs text-amber-700 dark:text-amber-300">{warnings[0]}</small>
              ) : null}
            </div>
            <Btn
              onClick={() => {
                if (project.bbProjectId) navigate.toProject(project.bbProjectId);
                else setDetailId(project.id);
              }}
            >
              {t("chats")}
            </Btn>
          </div>
        );
      })}
      {detail ? (
        <ProjectDetailsModal
          project={detail}
          projects={data.projects}
          onClose={() => setDetailId(null)}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}

function TasksTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [board, setBoard] = useState(false);
  const [selected, setSelected] = useState<DashboardData["tasks"][number] | null>(null);

  const projectsWithTasks = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of data.tasks) map.set(task.projectId, task.projectName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data.tasks]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.tasks.filter((task) => {
      if (projectFilter !== "all" && task.projectId !== projectFilter) return false;
      if (statusFilter !== "all" && task.status !== statusFilter) return false;
      if (!needle) return true;
      return [task.id, task.projectName, task.description, String(task.score ?? "")]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [data.tasks, projectFilter, query, statusFilter]);

  const statusColumns = useMemo(() => {
    const ids = Object.keys(TASK_STATUS_KEY);
    for (const task of data.tasks) if (!ids.includes(task.status)) ids.push(task.status);
    return ids;
  }, [data.tasks]);

  return (
    <div>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {projectsWithTasks.map(([id, name]) => (
            <option key={id} value={id}>{name}</option>
          ))}
        </select>
        <input
          aria-label={t("search")}
          type="search"
          placeholder={t("search-2")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "min-w-[140px] flex-1")}
        />
        <select
          aria-label={t("filter")}
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all")}</option>
          {Object.entries(TASK_STATUS_KEY).map(([value, key]) => (
            <option key={value} value={value}>{t(key)}</option>
          ))}
        </select>
        <Btn active={!board} onClick={() => setBoard(false)}>{t("list")}</Btn>
        <Btn active={board} onClick={() => setBoard(true)}>{t("kanban")}</Btn>
      </Bar>
      {visible.length === 0 ? <Empty>{t("no-matches")}</Empty> : board ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(190px,100%),1fr))] gap-3">
          {statusColumns.map((status) => {
            const tasks = visible.filter((task) => task.status === status);
            return (
              <div key={status} className="flex flex-col gap-2">
                <b className="text-sm">{taskStatusLabel(status)} · {tasks.length}</b>
                {tasks.length === 0 ? (
                  <small className="text-xs text-muted-foreground">{t("no-tasks")}</small>
                ) : tasks.map((task) => (
                  <Card key={task.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(task)}
                      className="border-0 bg-transparent p-0 text-left text-sm font-medium hover:text-primary hover:underline"
                    >
                      {task.description}
                    </button>
                    <small className="mt-1 block text-xs text-muted-foreground">
                      {task.projectName} · {formatAge(task.createdAt)}
                    </small>
                  </Card>
                ))}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                {[t("task"), t("common.project"), t("common.status"), t("created")].map((header) => (
                  <th key={header} className="whitespace-nowrap border-b border-border px-2 py-2.5 text-sm font-medium text-muted-foreground">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((task) => (
                <tr key={task.id} className="hover:bg-primary/5">
                  <td className="border-b border-border px-2 py-2.5 text-sm">
                    <button
                      type="button"
                      onClick={() => setSelected(task)}
                      className="border-0 bg-transparent p-0 text-left font-medium hover:text-primary hover:underline"
                    >
                      {task.description}
                    </button>
                    <div className="font-mono text-xs text-muted-foreground">{task.id}</div>
                  </td>
                  <td className="border-b border-border px-2 py-2.5 text-sm">{task.projectName}</td>
                  <td className="border-b border-border px-2 py-2.5 text-sm">
                    <Tag>{taskStatusLabel(task.status)}</Tag>
                  </td>
                  <td className="whitespace-nowrap border-b border-border px-2 py-2.5 text-sm">
                    {formatAge(task.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected ? (
        <Modal title={selected.id} onClose={() => setSelected(null)}>
          <p className="my-2 break-words text-sm font-medium">{selected.description}</p>
          <div>
            <Row left={t("common.project")} right={selected.projectName} />
            <Row left={t("common.status")} right={<Tag>{taskStatusLabel(selected.status)}</Tag>} />
            <Row left={t("score")} right={selected.score !== null ? `${selected.score}/10` : "—"} />
            <Row left={t("created")} right={formatDateTime(selected.createdAt)} />
            <Row left={t("updated")} right={formatDateTime(selected.updatedAt)} />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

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

function planningMetricsText(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "—";
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length ? entries.map(([key, item]) => `${key}=${String(item)}`).join("; ") : "—";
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

function StrategyTab({
  data,
  onChanged,
  onOpenTasks,
}: {
  data: DashboardData;
  onChanged: () => void;
  onOpenTasks: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const projects = useMemo(
    () => data.projects.filter((project) => Boolean(project.bbProjectId)),
    [data.projects],
  );
  const [projectId, setProjectId] = useState(() => projects[0]?.bbProjectId ?? "");
  const [state, setState] = useState<PlanningState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strategyOpen, setStrategyOpen] = useState(false);
  const [strategyForm, setStrategyForm] = useState({ title: "", goals: "", metrics: "", guardrails: "" });
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetForm, setBudgetForm] = useState({ taskId: "", maxCycles: "" });
  const [resolving, setResolving] = useState<PlanningState["decisions"][number] | null>(null);
  const [resolveForm, setResolveForm] = useState({ choice: "1", rationale: "" });

  useEffect(() => {
    if (!projectId && projects[0]?.bbProjectId) setProjectId(projects[0]!.bbProjectId);
  }, [projectId, projects]);

  const reload = useCallback(() => {
    if (!projectId) {
      setState(null);
      return Promise.resolve();
    }
    setLoading(true);
    setError(null);
    return rpc.call("planning_state", { projectId }).then((result) => {
      setState(result);
    }, (cause: unknown) => {
      setError(errorText(cause));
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
      setError(errorText(cause));
    }).finally(() => setBusy(null));
  };

  const strategies = state?.strategies ?? [];
  const plans = state?.plans ?? [];
  const cycles = state?.cycles ?? [];
  const decisions = state?.decisions ?? [];
  const openDecisions = decisions.filter((decision) => decision.status === "open");
  const openBlocking = openDecisions.filter((decision) => Number(decision.blocking) === 1);
  const strategy = strategies[0] ?? null;
  const nextDecision = openDecisions[0] ?? null;

  const submitStrategy = () => {
    if (!strategyForm.title.trim()) return;
    act("strategy", "strategy_create", compactRecord({
      title: strategyForm.title.trim(),
      goals: parsePlanningList(strategyForm.goals),
      metrics: parsePlanningList(strategyForm.metrics),
      guardrails: parsePlanningList(strategyForm.guardrails),
    }), () => {
      setStrategyOpen(false);
      setStrategyForm({ title: "", goals: "", metrics: "", guardrails: "" });
    });
  };

  const submitBudget = () => {
    const maxCycles = Number(budgetForm.maxCycles);
    if (!budgetForm.taskId.trim() || !Number.isInteger(maxCycles) || maxCycles < 1) return;
    act("budget", "cycle_budget_set", { taskId: budgetForm.taskId.trim(), maxCycles }, () => {
      setBudgetOpen(false);
      setBudgetForm({ taskId: "", maxCycles: "" });
    });
  };

  const submitDecision = () => {
    if (!resolving || !resolveForm.rationale.trim()) return;
    act(`resolve:${resolving.memory_id}`, "decision_resolve", {
      id: `m_${resolving.memory_id}`,
      choice: Number(resolveForm.choice),
      rationale: resolveForm.rationale.trim(),
    }, () => {
      setResolving(null);
      setResolveForm({ choice: "1", rationale: "" });
    });
  };

  if (projects.length === 0) {
    return <Empty>{t("no-bb-bound-projects-bind-a-project-to-work-with")}</Empty>;
  }

  return (
    <div>
      <Bar>
        <select
          aria-label={t("strategy-project")}
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          {projects.map((project) => (
            <option key={project.bbProjectId ?? project.id} value={project.bbProjectId ?? ""}>
              {project.name}
            </option>
          ))}
        </select>
        {loading ? <small className="text-xs text-muted-foreground">{t("loading")}</small> : null}
        {message ? <small role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{message}</small> : null}
        {error ? <small role="alert" className="text-xs text-destructive">{error}</small> : null}
      </Bar>

      <p className="my-2 text-sm">
        {t("here-you-decide-whether-to-keep-going-set-a-goal")}
      </p>
      {openBlocking.length > 0 ? (
        <p role="alert" className="my-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t("open-blocking-decisions-block-task-starts")} {openBlocking.map((decision) => `m_${decision.memory_id} — ${decision.title}`).join("; ")}
        </p>
      ) : null}

      <Card>
        <Field label={t("goal")}>
          <input readOnly value={strategy?.title ?? ""} placeholder={t("not-set-2")} className={inputClass} />
        </Field>
        <Field label={t("metric")}>
          <input readOnly value={(strategy?.metrics ?? []).join("; ")} placeholder={t("not-set-2")} className={inputClass} />
        </Field>
        <Field label={t("target-value")}>
          <input readOnly value={(strategy?.goals ?? []).join("; ")} placeholder={t("not-set-3")} className={inputClass} />
        </Field>
        <Field label={t("stop-after-cycles-without-improvement")}>
          <input readOnly value={state?.cycleStatus?.patience ?? 2} className={inputClass} />
        </Field>
      </Card>
      <Bar>
        <Btn onClick={() => setStrategyOpen(true)}>{t("new-strategy")}</Btn>
        <Btn onClick={() => setBudgetOpen(true)}>{t("cycle-limit")}</Btn>
      </Bar>

      <h2 className="mb-1 mt-5 text-[15px] font-semibold">{t("strategies-and-plans")}</h2>
      {strategies.length === 0 && plans.length === 0 ? <Empty>{t("no-strategies-or-plans-yet")}</Empty> : null}
      {strategies.map((item) => (
        <Row
          key={`strategy-${item.id}`}
          left={(
            <div>
              <b>#{item.id} {item.title}</b>
              {item.vision ? <small className="block text-xs text-muted-foreground">{item.vision}</small> : null}
            </div>
          )}
          right={<Tag>{item.status ?? "active"}</Tag>}
        />
      ))}
      {plans.map((item) => (
        <Row
          key={`plan-${item.id}`}
          left={(
            <div>
              <b>#{item.id} {item.title}</b>
              {item.goal ? <small className="block text-xs text-muted-foreground">{item.goal}</small> : null}
            </div>
          )}
          right={<Tag>{item.status ?? "ready"}</Tag>}
        />
      ))}

      <h2 className="mb-1 mt-5 text-[15px] font-semibold">{t("experiment-results")}</h2>
      {cycles.length === 0 ? <Empty>{t("no-cycles-yet")}</Empty> : cycles.map((cycle) => (
        <Row
          key={`cycle-${cycle.id}`}
          left={(
            <div>
              <b>{cycle.hypothesis ?? t("cycle-p0", { p0: cycle.id })}</b>
              <small className="block text-xs text-muted-foreground">
                {t("cycle")} {cycle.iteration ?? cycle.id} · {cycle.verdict ?? cycle.status}
              </small>
            </div>
          )}
          right={<span className="text-sm tabular-nums">{planningMetricsText(cycle.baseline)} → {planningMetricsText(cycle.evaluation)}</span>}
        />
      ))}

      <h2 className="mb-1 mt-5 text-[15px] font-semibold">{t("decisions")}</h2>
      {decisions.length === 0 ? <Empty>{t("no-decisions-yet")}</Empty> : decisions.map((decision) => (
        <Row
          key={`decision-${decision.memory_id}`}
          left={(
            <div>
              <b>{decision.title}</b>
              <small className="block text-xs text-muted-foreground">
                m_{decision.memory_id} · {decision.status}{Number(decision.blocking) === 1 ? " · blocking" : ""}
              </small>
            </div>
          )}
          right={decision.status === "open" ? (
            <Btn onClick={() => {
              setResolving(decision);
              setResolveForm({ choice: String(decision.options[0]?.idx ?? 1), rationale: "" });
            }}>
              {t("make-a-decision")}
            </Btn>
          ) : <Tag>{t("accepted")}</Tag>}
        />
      ))}

      <Card className="mt-4">
        <Field label={t("next-decision")}>
          <input readOnly value={nextDecision?.title ?? ""} placeholder={t("no-open-decisions")} className={inputClass} />
        </Field>
        <Btn onClick={onOpenTasks}>{t("open-tasks")}</Btn>
      </Card>

      {strategyOpen ? (
        <Modal title={t("new-strategy")} onClose={() => setStrategyOpen(false)}>
          <Field label={t("strategy-name")}>
            <input
              aria-label={t("strategy-name")}
              value={strategyForm.title}
              onChange={(event) => setStrategyForm({ ...strategyForm, title: event.target.value })}
              className={inputClass}
            />
          </Field>
          <Field label={t("strategy-goals-separated-by")}>
            <input
              aria-label={t("strategy-goals")}
              value={strategyForm.goals}
              onChange={(event) => setStrategyForm({ ...strategyForm, goals: event.target.value })}
              placeholder="Adoption|Trust"
              className={inputClass}
            />
          </Field>
          <Field label={t("strategy-metrics-separated-by")}>
            <input
              aria-label={t("strategy-metrics")}
              value={strategyForm.metrics}
              onChange={(event) => setStrategyForm({ ...strategyForm, metrics: event.target.value })}
              placeholder="quality=8"
              className={inputClass}
            />
          </Field>
          <Field label={t("guardrails-separated-by")}>
            <input
              aria-label={t("strategy-guardrails")}
              value={strategyForm.guardrails}
              onChange={(event) => setStrategyForm({ ...strategyForm, guardrails: event.target.value })}
              placeholder="coverage>=80"
              className={inputClass}
            />
          </Field>
          <Bar>
            <Btn disabled={busy !== null || !strategyForm.title.trim()} onClick={submitStrategy}>
              {busy === "strategy" ? t("creating") : t("create-strategy")}
            </Btn>
          </Bar>
        </Modal>
      ) : null}

      {budgetOpen ? (
        <Modal title={t("cycle-limit")} onClose={() => setBudgetOpen(false)}>
          <Field label={t("task")}>
            <input
              aria-label={t("task-for-the-cycle-limit")}
              value={budgetForm.taskId}
              onChange={(event) => setBudgetForm({ ...budgetForm, taskId: event.target.value })}
              placeholder="DEM-1"
              className={inputClass}
            />
          </Field>
          <Field label={t("maximum-cycles")}>
            <input
              aria-label={t("maximum-cycles-for-the-task")}
              type="number"
              min={1}
              value={budgetForm.maxCycles}
              onChange={(event) => setBudgetForm({ ...budgetForm, maxCycles: event.target.value })}
              className={inputClass}
            />
          </Field>
          <Bar>
            <Btn disabled={busy !== null || !budgetForm.taskId.trim() || !budgetForm.maxCycles} onClick={submitBudget}>
              {busy === "budget" ? t("saving") : t("save-limit")}
            </Btn>
          </Bar>
        </Modal>
      ) : null}

      {resolving ? (
        <Modal title={t("decision-m-p0", { p0: resolving.memory_id })} onClose={() => setResolving(null)}>
          <p className="my-2 text-sm">{resolving.title}</p>
          {resolving.context ? <p className="my-2 text-xs text-muted-foreground">{resolving.context}</p> : null}
          <Field label={t("option")}>
            <select
              aria-label={t("decision-option")}
              value={resolveForm.choice}
              onChange={(event) => setResolveForm({ ...resolveForm, choice: event.target.value })}
              className={cn(inputClass, "cursor-pointer")}
            >
              {resolving.options.map((option) => (
                <option key={option.idx} value={String(option.idx)}>{option.label}</option>
              ))}
            </select>
          </Field>
          <Field label={t("rationale")}>
            <textarea
              aria-label={t("rationale-for-decision-m-p0", { p0: resolving.memory_id })}
              value={resolveForm.rationale}
              onChange={(event) => setResolveForm({ ...resolveForm, rationale: event.target.value })}
              className={cn(inputClass, "min-h-[110px] w-full")}
            />
          </Field>
          <Bar>
            <Btn disabled={busy !== null || !resolveForm.rationale.trim()} onClick={submitDecision}>
              {busy?.startsWith("resolve") ? t("saving") : t("accept")}
            </Btn>
          </Bar>
        </Modal>
      ) : null}
    </div>
  );
}

type ModeDefaultValue = ExperimentalProviderModelPickerValue;
type WorkerRoleOption = string;
import { WORKER_ROLES as WORKER_ROLE_OPTIONS } from "../lib/role-policy";
type ModeDefaultKey = "off" | "strategist" | "orchestrator" | "worker" | `worker:${WorkerRoleOption}`;
type ModeDefaultsMap = Record<string, ModeDefaultValue>;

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
    ...Object.keys(record).filter((key): key is `worker:${string}` => /^worker:[a-z][a-z0-9-]{0,39}$/.test(key))];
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
      <div className="flex flex-wrap items-center gap-2">
        <ProviderModelPicker value={value} onChange={onChange} className="h-7 max-w-full" />
        <Btn onClick={onClear}>{t("reset")}</Btn>
      </div>
    );
  }
  if (editing) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <ProviderModelPicker
          value={value ?? { providerId: "", model: "", reasoningLevel: "medium" }}
          onChange={(next) => {
            setEditing(false);
            onChange(next);
          }}
          className="h-7 max-w-full"
        />
        <Btn onClick={() => setEditing(false)}>{t("common.cancel")}</Btn>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <small className="text-xs text-muted-foreground">{t("default")}</small>
      <Btn
        aria-label={mode.startsWith("worker:") ? t("choose-a-model-for-the-p0-role", { p0: mode.slice(7) }) : t("choose-a-model-for-the-p0-mode", { p0: mode })}
        onClick={() => setEditing(true)}
      >
        {t("choose-a-model")}
      </Btn>
    </div>
  );
}

function ModesTab({
  data,
  onChanged,
  initialProjectScope = "",
  lockProjectScope = false,
}: {
  data: DashboardData;
  onChanged: () => void;
  initialProjectScope?: string;
  lockProjectScope?: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [modeDefaults, setModeDefaults] = useState<ModeDefaultsMap>(() => parseModeDefaults(data.modeDefaults));
  const [saving, setSaving] = useState(false);
  const [projectScope, setProjectScope] = useState(initialProjectScope);
  const [loadedScope, setLoadedScope] = useState("");
  const [scopeLoading, setScopeLoading] = useState(Boolean(initialProjectScope));
  const [effectiveDefaults, setEffectiveDefaults] = useState<ModeDefaultsMap>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      if (active) setError(errorText(cause));
    }).finally(() => { if (active) setScopeLoading(false); });
    return () => { active = false; };
  }, [projectScope, rpc]);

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
        } catch {
          setEffectiveDefaults(updated);
        }
      }
      setMessage(projectScope ? t("default-models-saved-for-the-project") : t("default-models-saved"));
      onChanged();
    }, (cause: unknown) => {
      setError(errorText(cause));
    }).finally(() => setSaving(false));
  };

  const rows: Array<{ key: ModeDefaultKey; label: string }> = [
    { key: "strategist", label: "Strategist" },
    { key: "orchestrator", label: "Orchestrator" },
    ...(data.assistantIds ?? WORKER_ROLE_OPTIONS).map((role) => ({
      key: `worker:${role}` as ModeDefaultKey,
      label: role.charAt(0).toUpperCase() + role.slice(1),
    })),
  ];

  return (
    <div className="space-y-3">
      <div role="note" className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
        <b className="block text-sm font-medium text-foreground">{t("assistants.info.title")}</b>
        <p>{t("assistants.info.lead")}</p>
        <ul className="list-disc space-y-1 pl-4">
          <li>{t("assistants.info.off")}</li>
          <li>{t("assistants.info.orchestrator")}</li>
          <li>{t("assistants.info.worker")}</li>
        </ul>
        <p>{t("assistants.info.models")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {lockProjectScope && initialProjectScope ? (
          <span className="text-sm text-muted-foreground">
            {t("model-settings-scope")} {data.projects.find((project) => project.bbProjectId === initialProjectScope)?.name ?? initialProjectScope}
          </span>
        ) : (
          <select
            aria-label={t("model-settings-scope-2")}
            value={projectScope}
            disabled={saving}
            onChange={(event) => {
              const scope = event.target.value;
              setProjectScope(scope);
              setLoadedScope("");
              setScopeLoading(Boolean(scope));
              setModeDefaults(scope ? {} : parseModeDefaults(data.modeDefaults));
              setEffectiveDefaults({});
              setError(null);
              setMessage(null);
            }}
            className={cn(inputClass, "cursor-pointer")}
          >
            <option value="">{t("common.global")}</option>
            {data.projects.filter((project) => project.bbProjectId).map((project) => (
              <option key={project.id} value={project.bbProjectId ?? ""}>{project.name}</option>
            ))}
          </select>
        )}
        {projectScope ? (
          <Btn disabled={saving || scopeLoading} onClick={() => persist({})}>{t("inherit-everything")}</Btn>
        ) : null}
        {scopeLoading ? <small className="text-xs text-muted-foreground">{t("loading")}</small> : null}
        {saving ? <small className="text-xs text-muted-foreground">{t("saving")}</small> : null}
        {message ? <small role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{message}</small> : null}
        {error ? <small role="alert" className="text-xs text-destructive">{error}</small> : null}
      </div>
      <div className="border-b border-border pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <div className="min-w-0">
            <b className="block text-sm font-medium">{t("default-model")}</b>
            <small className="block text-xs text-muted-foreground">
              {t("for-roles-without-their-own-model-and-new-worker")}
            </small>
          </div>
          {(!projectScope || loadedScope === projectScope) ? (
            <div data-aks-mode-default="worker" className="flex flex-wrap items-center gap-2">
              {!modeDefaults.worker && (projectScope ? effectiveDefaults.worker?.model : undefined) ? (
                <small className="text-xs text-muted-foreground">
                  {t("inherited")} {projectScope ? effectiveDefaults.worker?.model : undefined}
                </small>
              ) : null}
              <ModeDefaultPicker
                mode="worker"
                value={modeDefaults.worker}
                onChange={(value) => persist({ ...modeDefaults, worker: value })}
                onClear={() => {
                  const next = { ...modeDefaults };
                  delete next.worker;
                  persist(next);
                }}
              />
            </div>
          ) : <small className="text-xs text-muted-foreground">{t("loading")}</small>}
        </div>
      </div>
      <div>
        {rows.map((row) => {
          const current = modeDefaults[row.key];
          const inherited = projectScope
            ? (row.key.startsWith("worker:") && row.key !== "worker"
              ? (effectiveDefaults[row.key] ?? effectiveDefaults.worker)
              : effectiveDefaults[row.key])
            : (row.key.startsWith("worker:") ? modeDefaults.worker : undefined);
          const modelLabel = current?.model ?? (inherited?.model ? t("inherited-p0", { p0: inherited.model }) : t("default"));
          return (
            <details key={row.key} className="border-b border-border py-2.5">
              <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{row.label}</span>
                <small className="text-xs text-muted-foreground">{modelLabel}</small>
              </summary>
              <div className="grid gap-2 pb-2 pt-2">
                {(!projectScope || loadedScope === projectScope) ? (
                  <div data-aks-mode-default={row.key} className="flex flex-wrap items-center gap-2">
                    {!current && inherited?.model ? (
                      <small className="text-xs text-muted-foreground">{t("inherited")} {inherited.model}</small>
                    ) : null}
                    <ModeDefaultPicker
                      mode={row.key}
                      value={current}
                      onChange={(value) => persist({ ...modeDefaults, [row.key]: value })}
                      onClear={() => {
                        const next = { ...modeDefaults };
                        delete next[row.key];
                        persist(next);
                      }}
                    />
                  </div>
                ) : <small className="text-xs text-muted-foreground">{t("loading")}</small>}
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}

const MEMORY_VIEWS_KEY = "aks-memory-views-v1";
const MEMORY_COLUMNS = [
  { id: "project", labelKey: "common.project" },
  { id: "type", labelKey: "type" },
  { id: "status", labelKey: "common.status" },
  { id: "version", labelKey: "version" },
] as const;
type MemoryColumnId = (typeof MEMORY_COLUMNS)[number]["id"];
type MemorySavedView = {
  name: string;
  project: string;
  q: string;
  filter: string;
  sortDesc: boolean;
  hidden: MemoryColumnId[];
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
      const hidden = Array.isArray(record.hidden)
        ? record.hidden.filter((id): id is MemoryColumnId => (
          typeof id === "string" && MEMORY_COLUMNS.some((column) => column.id === id)
        ))
        : [];
      return [{
        name: record.name.trim(),
        project: typeof record.project === "string" ? record.project : "all",
        q: typeof record.q === "string" ? record.q : "",
        filter: typeof record.filter === "string" && MEMORY_FILTERS.some((option) => option.id === record.filter) ? record.filter : "all",
        sortDesc: typeof record.sortDesc === "boolean" ? record.sortDesc : true,
        hidden: [...new Set(hidden)],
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
    // localStorage may be unavailable
  }
}

const MEMORY_FILTERS = [
  { id: "all", labelKey: "all" },
  { id: "active", labelKey: "active-2" },
  { id: "proposed", labelKey: "proposed" },
  { id: "decision", labelKey: "decision" },
  { id: "fact", labelKey: "fact" },
  { id: "rule", labelKey: "rule" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: MessageKey }>;

function matchesMemoryFilter(memory: DashboardData["memories"][number], filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "active" || filter === "proposed") return memory.status === filter;
  return memory.type === filter;
}

function MemoryTab({
  data,
  initialFilter,
  onChanged,
}: {
  data: DashboardData;
  initialFilter?: string | null;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [filter, setFilter] = useState(initialFilter || "all");
  const [sortDesc, setSortDesc] = useState(true);
  const [hidden, setHidden] = useState<Set<MemoryColumnId>>(() => new Set());
  const [savedViews, setSavedViews] = useState<MemorySavedView[]>(() => loadMemoryViews());
  const [selected, setSelected] = useState<DashboardData["memories"][number] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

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

  const visibleColumns = MEMORY_COLUMNS.filter((column) => !hidden.has(column.id));

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = data.memories.filter((memory) => {
      if (projectFilter !== "all" && (memory.projectId ?? "") !== projectFilter) return false;
      const statusLabel = memoryStatusLabel(memory.status);
      const typeLabel = memoryTypeLabel(memory.type);
      if (!matchesMemoryFilter(memory, filter)) return false;
      if (!needle) return true;
      return [memory.title, memory.key, memory.projectName, memory.type, memory.scope, memory.status, statusLabel, typeLabel]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
    return filtered.sort((a, b) => (sortDesc ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt));
  }, [data.memories, filter, projectFilter, query, sortDesc]);

  const openMemory = (memory: DashboardData["memories"][number]) => {
    setSelected(memory);
    setDraft(memory.body ?? memory.title);
    setSaveMessage(null);
    setSaveError(null);
  };

  const closeMemory = () => {
    setSelected(null);
    setSaveMessage(null);
    setSaveError(null);
  };

  const memoryProjectId = (memory: DashboardData["memories"][number]) => {
    const selectedProject = memory.projectId
      ? data.projects.find((project) => project.id === memory.projectId)
      : null;
    return selectedProject?.bbProjectId
      ?? data.projects.find((project) => project.bbProjectId)?.bbProjectId
      ?? "";
  };

  const saveMemory = () => {
    if (!selected || busy) return;
    const text = draft.trim();
    if (!text) {
      setSaveError(t("content-cannot-be-empty"));
      return;
    }
    const projectId = memoryProjectId(selected);
    if (!projectId) {
      setSaveError(t("no-bb-project-for-the-memory-context"));
      return;
    }
    setBusy("save");
    setSaveMessage(null);
    setSaveError(null);
    rpc.call("memory_update", {
      id: selected.id,
      text,
      expectedRevision: selected.revision,
      projectId,
    }).then((result) => {
      if (!result.ok) {
        setSaveError(result.message);
        return;
      }
      const updated = result.memory;
      setSelected((current) => {
        if (!current) return current;
        return {
          ...current,
          ...(updated
            ? {
              title: updated.title,
              body: updated.body,
              status: updated.status,
              revision: updated.revision,
            }
            : { body: text }),
        };
      });
      setDraft(updated?.body ?? text);
      setSaveMessage(result.message);
      onChanged();
    }, (cause: unknown) => {
      setSaveError(errorText(cause));
    }).finally(() => setBusy(null));
  };

  const deleteMemory = () => {
    if (!selected || busy) return;
    const projectId = memoryProjectId(selected);
    if (!projectId) {
      setSaveError(t("no-bb-project-for-the-memory-context"));
      return;
    }
    setBusy("delete");
    setSaveMessage(null);
    setSaveError(null);
    rpc.call("memory_delete", {
      id: selected.id,
      expectedRevision: selected.revision,
      projectId,
    }).then((result) => {
      if (!result.ok) {
        setSaveError(result.message);
        return;
      }
      onChanged();
      closeMemory();
    }, (cause: unknown) => {
      setSaveError(errorText(cause));
    }).finally(() => setBusy(null));
  };

  const saveView = () => {
    let rawName: string | null = null;
    try {
      rawName = typeof window !== "undefined" && typeof window.prompt === "function"
        ? window.prompt(t("view-name"))
        : null;
    } catch {
      rawName = null;
    }
    const name = rawName?.trim();
    if (!name) return;
    const next = [
      ...savedViews.filter((view) => view.name !== name),
      { name, project: projectFilter, q: query, filter, sortDesc, hidden: [...hidden] },
    ];
    setSavedViews(next);
    saveMemoryViews(next);
  };

  return (
    <div>
      <Bar>
        <Btn onClick={saveView}>{t("save-view")}</Btn>
        {savedViews.map((view) => (
          <span key={view.name} className="inline-flex items-center gap-0.5">
            <Btn onClick={() => {
              setProjectFilter(view.project);
              setQuery(view.q);
              setFilter(view.filter);
              setSortDesc(view.sortDesc);
              setHidden(new Set(view.hidden));
            }}>{view.name}</Btn>
            <Btn
              aria-label={t("delete-view-p0", { p0: view.name })}
              onClick={() => {
                const next = savedViews.filter((item) => item.name !== view.name);
                setSavedViews(next);
                saveMemoryViews(next);
              }}
              className="px-2"
            >
              ×
            </Btn>
          </span>
        ))}
        <Btn onClick={() => setSortDesc((current) => !current)}>{t("by-date")}</Btn>
        <div className="ml-auto">
          <TidyMemoryButton />
        </div>
      </Bar>
      <details className="mb-2">
        <summary className="cursor-pointer text-xs text-muted-foreground">{t("table-fields")}</summary>
        <Bar>
          {MEMORY_COLUMNS.map((column) => (
            <label key={column.id} className="inline-flex cursor-pointer items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={!hidden.has(column.id)}
                onChange={(event) => {
                  setHidden((current) => {
                    const next = new Set(current);
                    if (event.target.checked) next.delete(column.id);
                    else next.add(column.id);
                    return next;
                  });
                }}
                className="accent-primary"
              />
              {t(column.labelKey)}
            </label>
          ))}
        </Bar>
      </details>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {projectOptions.map(([id, name]) => (
            <option key={id} value={id}>{name}</option>
          ))}
        </select>
        <input
          aria-label={t("search")}
          type="search"
          placeholder={t("search-2")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "min-w-[140px] flex-1")}
        />
        <select
          aria-label={t("filter")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          {MEMORY_FILTERS.map((option) => <option key={option.id} value={option.id}>{t(option.labelKey)}</option>)}
        </select>
      </Bar>
      {visible.length === 0 ? <Empty>{t("no-matches")}</Empty> : (
        <div className="overflow-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th className="whitespace-nowrap border-b border-border px-2 py-2.5 text-sm font-medium text-muted-foreground">{t("record")}</th>
                {visibleColumns.map((column) => (
                  <th key={column.id} className="whitespace-nowrap border-b border-border px-2 py-2.5 text-sm font-medium text-muted-foreground">
                    {t(column.labelKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((memory) => (
                <tr key={memory.id} data-aks-memory-id={memory.id} className="hover:bg-primary/5">
                  <td className="border-b border-border px-2 py-2.5 text-sm">
                    <button
                      type="button"
                      onClick={() => openMemory(memory)}
                      className="border-0 bg-transparent p-0 text-left font-medium hover:text-primary hover:underline"
                    >
                      m_{memory.id} · {memory.title}
                    </button>
                  </td>
                  {visibleColumns.map((column) => (
                    <td key={column.id} className="border-b border-border px-2 py-2.5 text-sm">
                      {column.id === "project" ? (memory.projectName ?? "—") : null}
                      {column.id === "type" ? <Tag>{memoryTypeLabel(memory.type)}</Tag> : null}
                      {column.id === "status" ? <Tag>{memoryStatusLabel(memory.status)}</Tag> : null}
                      {column.id === "version" ? `v${memory.revision}` : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected ? (
        <Modal title={`m_${selected.id}`} onClose={closeMemory}>
          <Field label={t("content")}>
            <textarea
              aria-label={t("record-content")}
              value={draft}
              disabled={busy !== null}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaveMessage(null);
                setSaveError(null);
              }}
              className={cn(inputClass, "min-h-[80px] w-full")}
            />
          </Field>
          <Row left={t("key")} right={<span className="break-all font-mono text-xs">{selected.key}</span>} />
          <Row left={t("common.project")} right={selected.projectName ?? "—"} />
          <Row left={t("type")} right={<Tag>{memoryTypeLabel(selected.type)}</Tag>} />
          <Row left={t("common.status")} right={<Tag>{memoryStatusLabel(selected.status)}</Tag>} />
          <Row left={t("version")} right={`v${selected.revision}`} />
          <Bar>
            <Btn
              disabled={busy !== null || !draft.trim() || draft.trim() === (selected.body ?? selected.title).trim()}
              onClick={saveMemory}
            >
              {busy === "save" ? t("saving") : t("common.save")}
            </Btn>
            <Btn
              disabled={busy !== null}
              onClick={deleteMemory}
              className="hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            >
              {busy === "delete" ? t("deleting") : t("delete")}
            </Btn>
          </Bar>
          {saveMessage ? <small role="status" className="block text-xs text-emerald-700 dark:text-emerald-300">{saveMessage}</small> : null}
          {saveError ? <small role="alert" className="block text-xs text-destructive">{saveError}</small> : null}
          <small className="mt-2 block text-xs text-muted-foreground">
            {t("the-change-is-saved-in-aks-and-creates-a-new-ver")}
          </small>
        </Modal>
      ) : null}
    </div>
  );
}

const HTTPS_PREFIX = "https:" + "//";

function SkillsTab({ data, onChanged }: { data: DashboardData; onChanged: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const bbContext = useBbContext();
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [filter, setFilter] = useState(t("all"));
  const [sortUses, setSortUses] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skillsShOpen, setSkillsShOpen] = useState(false);
  const [editor, setEditor] = useState<{
    mode: "new" | "edit";
    skill: DashboardData["skills"][number] | null;
    initial: SkillEditorValue;
  } | null>(null);
  const [projectTarget, setProjectTarget] = useState("");
  const projectTargets = useMemo(
    () => data.projects.filter((project) => Boolean(project.bbProjectId)),
    [data.projects],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const project = data.projects.find((item) => item.id === projectFilter);
    const rows = data.skills.filter((skill) => {
      if (project && skill.scope !== "global" && skill.projectId !== project.id && skill.projectName !== project.name) return false;
      if (filter === t("global") && skill.scope !== "global") return false;
      if (filter === t("project") && skill.scope !== "project") return false;
      if (filter === t("common.draft") && skill.status !== "draft") return false;
      if (filter === t("active") && skill.status !== "active") return false;
      if (!needle) return true;
      return skill.name.toLowerCase().includes(needle)
        || skill.description.toLowerCase().includes(needle)
        || (skill.projectName ?? "").toLowerCase().includes(needle);
    });
    return sortUses ? [...rows].sort((a, b) => b.usageCount - a.usageCount) : rows;
  }, [data.projects, data.skills, filter, projectFilter, query, sortUses]);

  const runAction = (
    key: string,
    action: Promise<{ ok: boolean; message: string }>,
    onDone?: () => void,
  ) => {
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
      setError(errorText(cause));
    }).finally(() => setBusy(null));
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
        setError(t("the-project-skill-is-not-bound-to-a-bb-project-b"));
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

  const closeEditor = () => setEditor(null);

  const openNewDraft = () => {
    setMessage(null);
    setError(null);
    setEditor({
      mode: "new",
      skill: null,
      initial: { name: "", description: "", body: "", projectId: "" },
    });
  };

  const saveEditor = (value: SkillEditorValue): Promise<{ ok: boolean; message: string }> => {
    if (!editor) {
      return Promise.resolve({ ok: false, message: t("the-skill-editor-is-already-closed") });
    }
    if (value.projectId) {
      return rpc.call("project_skills_draft", {
        projectId: value.projectId,
        name: value.name,
        description: value.description,
        body: value.body,
      });
    }
    return rpc.call("skills_draft", {
      name: value.name,
      description: value.description,
      body: value.body,
    });
  };

  const finishEditor = (savedMessage: string) => {
    setEditor(null);
    setMessage(savedMessage);
    setError(null);
    onChanged();
  };

  const aiUpdateSkill = (input: SkillAiUpdateInput): Promise<SkillAiUpdateResult> => {
    const projectId = input.projectId.trim() || bbContext.projectId?.trim() || undefined;
    return rpc.call("skills_ai_update", {
      target: input.target,
      ...(input.name.trim() ? { name: input.name.trim() } : {}),
      description: input.description.trim(),
      body: input.body.trim(),
      skillScope: input.skillScope,
      ...(projectId ? { projectId } : {}),
      ...(bbContext.threadId ? { threadId: bbContext.threadId } : {}),
    });
  };

  const editableSkill = (skill: DashboardData["skills"][number]): boolean => (
    skill.origin === "agent" || skill.origin === "user"
  );

  const editHint = (skill: DashboardData["skills"][number]): string | null => (
    editableSkill(skill) ? null : t("managed-by-the-source")
  );

  const openEdit = (skill: DashboardData["skills"][number]) => {
    if (editHint(skill)) return;
    let request: Promise<{ ok: boolean; skill?: unknown; content?: string; message?: string }>;
    let target: { scope: "global" } | { scope: "project"; projectId: string };
    if (skill.scope === "project") {
      const projectId = projectIdForSkill(skill);
      if (!projectId) {
        setError(t("the-project-skill-is-not-bound-to-a-bb-project-b"));
        return;
      }
      request = rpc.call("project_skills_get", { projectId, name: skill.name });
      target = { scope: "project", projectId };
    } else {
      request = rpc.call("skills_get", { name: skill.name, includeDraft: true });
      target = { scope: "global" };
    }
    setBusy(`edit:${skill.name}`);
    setMessage(null);
    setError(null);
    request.then((result) => {
      if (!result.ok) {
        setError(result.message ?? t("could-not-load-the-skill"));
        return;
      }
      const loaded = result.skill && typeof result.skill === "object"
        ? result.skill as { description?: unknown }
        : null;
      const description = typeof loaded?.description === "string" && loaded.description.trim()
        ? loaded.description
        : skill.description;
      const raw = result.content ?? "";
      const frontmatter = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
      setMessage(null);
      setError(null);
      setEditor({
        mode: "edit",
        skill,
        initial: {
          name: skill.name,
          description,
          body: (frontmatter ? raw.slice(frontmatter[0].length) : raw).trim(),
          projectId: target.scope === "project" ? target.projectId : "",
        },
      });
    }, (cause: unknown) => {
      setError(errorText(cause));
    }).finally(() => setBusy(null));
  };

  const routerStats = data.skillsRouterStats;
  const totalPart = routerStats.totalSkills > routerStats.managedSkills
    ? `${routerStats.totalSkills} (AKS: ${routerStats.managedSkills})`
    : `${routerStats.totalSkills}`;
  const routerSavingsText = routerStats.savingsTokens > 0
    ? t("estimated-savings-in-the-aks-catalog-p0-p1-token", { p0: routerStats.savingsPercent, p1: formatNumber(routerStats.savingsTokens) })
    : t("no-savings-expected-for-this-catalog");

  return (
    <div>
      <details className="mb-2">
        <summary className="cursor-pointer text-sm font-medium">{t("router-and-sync")}</summary>
        <div className="mt-2">
          <Row
            left={(
              <div>
                <b className="font-medium">{t("show-only-the-needed-category-to-the-agent")}</b>
                <small className="block text-xs text-muted-foreground">
                  {t("in-the-system")} {totalPart} {t("skills")} {routerSavingsText}.
                </small>
              </div>
            )}
            right={(
              <Toggle
                label={t("smart-skill-router")}
                checked={data.settings.skillsRouterEnabled}
                disabled={busy !== null}
                onChange={(enabled) => runAction(
                  "router",
                  rpc.call("skills_router_update", { enabled }).then((result) => ({ ok: result.ok, message: result.message })),
                )}
              />
            )}
          />
          <Row
            left={t("refresh-the-shared-catalog-from-local-sources")}
            right={(
              <Btn disabled={busy !== null} onClick={() => runAction("sync", rpc.call("skills_sync", {}))}>
                {busy === "sync" ? t("syncing") : t("re-read-sources")}
              </Btn>
            )}
          />
          <Row
            left={(
              <div className="flex flex-wrap items-center gap-2">
                <span>{t("apply-active-skills-to-the-selected-project")}</span>
                <select
                  aria-label={t("project-for-syncing-project-skills")}
                  value={projectTarget}
                  onChange={(event) => setProjectTarget(event.target.value)}
                  className={cn(inputClass, "cursor-pointer")}
                >
                  <option value="">{t("project-2")}</option>
                  {projectTargets.map((project) => (
                    <option key={project.id} value={project.bbProjectId ?? ""}>{project.name}</option>
                  ))}
                </select>
              </div>
            )}
            right={(
              <Btn
                disabled={busy !== null || !projectTarget}
                onClick={() => runAction("project-sync", rpc.call("project_skills_sync", { projectId: projectTarget }))}
              >
                {busy === "project-sync" ? t("applying") : t("apply-to-project")}
              </Btn>
            )}
          />
        </div>
      </details>

      <Bar>
        <Btn onClick={openNewDraft}>{t("new-skill-3")}</Btn>
        <Btn
          onClick={() => {
            setMessage(null);
            setError(null);
            setSkillsShOpen(true);
          }}
        >
          {t("search-on-skills-sh")}
        </Btn>
      </Bar>
      {message ? <p role="status" className="my-2 text-sm text-emerald-700 dark:text-emerald-300">{message}</p> : null}
      {error ? <p role="alert" className="my-2 text-sm text-destructive">{error}</p> : null}
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {data.projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
        <input
          aria-label={t("search")}
          type="search"
          placeholder={t("search-2")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "min-w-[140px] flex-1")}
        />
        <select
          aria-label={t("filter")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          {[t("all"), t("global"), t("project"), t("common.draft"), t("active")].map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        <Btn active={sortUses} onClick={() => setSortUses((current) => !current)}>{t("by-usage")}</Btn>
      </Bar>
      {visible.length === 0 ? <Empty>{t("no-matches")}</Empty> : visible.map((skill) => {
        const hint = editHint(skill);
        const scopeLabel = skill.scope === "project"
          ? (skill.projectName ?? t("common.project"))
          : t("common.global");
        return (
          <div key={`${skill.scope}:${skill.projectId ?? ""}:${skill.name}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-3">
            <div className="min-w-0 flex-1 basis-[155px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <b className="break-all font-mono text-sm font-medium">{skill.name}</b>
                <Tag>{scopeLabel}</Tag>
                <Tag tone={skill.status === "active" ? "emerald" : skill.status === "draft" ? "amber" : "muted"}>
                  {skill.status === "draft" ? t("common.draft") : skill.status === "active" ? t("active") : skill.status}
                </Tag>
              </div>
              <small className="mt-1 block text-xs text-muted-foreground">
                {skill.description} · {skill.usageCount} {t("uses-in-30-days")}
              </small>
              {hint ? <small className="block text-xs text-muted-foreground">{hint}</small> : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {editableSkill(skill) ? (
                <Btn
                  disabled={busy !== null}
                  onClick={() => openEdit(skill)}
                >
                  {busy === `edit:${skill.name}` ? t("loading") : t("edit")}
                </Btn>
              ) : null}
              {skill.status === "draft" ? (
                <Btn disabled={busy !== null} onClick={() => transition(skill, "promote")}>
                  {busy === `promote:${skill.name}` ? t("activating") : t("publish")}
                </Btn>
              ) : null}
            </div>
          </div>
        );
      })}
      {skillsShOpen ? (
        <SkillsShSearchModal
          initialQuery={query.trim()}
          onSearch={(term) => rpc.call("skills_search_online", { query: term })}
          onClose={() => setSkillsShOpen(false)}
        />
      ) : null}
      {editor ? (
        <SkillEditorModal
          mode={editor.mode}
          meta={editor.skill ? {
            status: editor.skill.status,
            scope: editor.skill.scope,
            usageCount: editor.skill.usageCount,
            updatedAt: editor.skill.updatedAt,
            projectName: editor.skill.projectName,
          } : null}
          initial={editor.initial}
          projects={data.projects}
          onSave={saveEditor}
          onSuccess={finishEditor}
          onClose={closeEditor}
          onAiUpdate={aiUpdateSkill}
        />
      ) : null}
    </div>
  );
}

const GRAPH_COLORS = ["#658dd6", "#24ad90", "#a480da", "#da9445"];

function graphType(kind: string): number {
  if (kind === "project") return 0;
  if (kind === "skill") return 2;
  if (kind === "task") return 3;
  return 1;
}

function GraphTab({ data }: { data: DashboardData }) {
  const rpc = useRpc<typeof rpcContract>();
  const [projectId, setProjectId] = useState("all");
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [offsets, setOffsets] = useState<Record<string, { dx: number; dy: number }>>({});
  const [size, setSize] = useState({ w: 800, h: 440 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; baseDx: number; baseDy: number } | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setSelectedId(null);
    setOffsets({});
    rpc.call("graph", {
      limit: 600,
      statuses: "active",
      ...(projectId !== "all" ? { projectIds: [projectId] } : {}),
    }).then((result) => {
      setGraph(result);
    }, (cause: unknown) => {
      setError(errorText(cause));
    }).finally(() => setLoading(false));
  }, [projectId, rpc]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0) {
        setSize({ w: Math.round(rect.width), h: Math.round(rect.height) || 440 });
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const nodes = useMemo(() => graph?.nodes ?? [], [graph]);
  const edges = useMemo(() => graph?.edges ?? [], [graph]);

  const basePositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    nodes.forEach((node, index) => {
      const angle = index * 2.39996;
      const distance = Math.sqrt((index + 0.3) / Math.max(1, nodes.length));
      map.set(node.id, {
        x: size.w * (0.5 + 0.43 * distance * Math.cos(angle)),
        y: size.h * (0.5 + 0.43 * distance * Math.sin(angle)),
      });
    });
    return map;
  }, [nodes, size]);

  const positions = useMemo(() => {
    const map = new Map(basePositions);
    for (const [id, offset] of Object.entries(offsets)) {
      const point = map.get(id);
      if (point) map.set(id, { x: point.x + offset.dx, y: point.y + offset.dy });
    }
    return map;
  }, [basePositions, offsets]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(size.w * dpr));
    canvas.height = Math.max(1, Math.round(size.h * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size.w, size.h);
    context.save();
    context.translate(size.w / 2, size.h / 2);
    context.scale(zoom, zoom);
    context.translate(-size.w / 2, -size.h / 2);
    for (const edge of edges) {
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      if (!source || !target) continue;
      context.strokeStyle = selectedId && (edge.source === selectedId || edge.target === selectedId)
        ? GRAPH_COLORS[graphType(nodes.find((node) => node.id === edge.target)?.kind ?? "memory")]
        : "#8191aa66";
      context.beginPath();
      context.moveTo(source.x, source.y);
      context.lineTo(target.x, target.y);
      context.stroke();
    }
    const textColor = getComputedStyle(canvas).color || "#222b39";
    for (const node of nodes) {
      const point = positions.get(node.id);
      if (!point) continue;
      const type = graphType(node.kind);
      const selected = selectedId === node.id;
      context.fillStyle = GRAPH_COLORS[type] ?? GRAPH_COLORS[1]!;
      context.beginPath();
      context.arc(point.x, point.y, selected ? 10 : type === 0 ? 9 : 5, 0, Math.PI * 2);
      context.fill();
      if (type === 0 || selected) {
        context.fillStyle = textColor;
        context.font = "12px system-ui";
        context.textAlign = "center";
        context.fillText(node.label.slice(0, 18), point.x, point.y - 14);
      }
    }
    context.restore();
  }, [edges, nodes, positions, selectedId, size, zoom]);

  const selectedNode = nodes.find((node) => node.id === selectedId) ?? null;
  const neighborLabels = selectedNode
    ? edges
      .filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id)
      .map((edge) => nodes.find((node) => node.id === (edge.source === selectedNode.id ? edge.target : edge.source))?.label)
      .filter((label): label is string => Boolean(label))
    : [];

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    return {
      x: (x - size.w / 2) / zoom + size.w / 2,
      y: (y - size.h / 2) / zoom + size.h / 2,
    };
  };

  return (
    <div>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {data.projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
        <input
          aria-label={t("zoom")}
          type="range"
          min={0.5}
          max={2}
          step={0.1}
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
          className="max-w-full accent-primary"
        />
      </Bar>
      <div className="mb-2 flex flex-wrap gap-x-2 gap-y-1 text-xs">
        {[t("projects"), t("memory"), "Skills", t("tasks")].map((label, index) => (
          <span key={label}>
            <span style={{ color: GRAPH_COLORS[index] }}>● </span>
            {label}
            {index < 3 ? " ·" : ""}
          </span>
        ))}
      </div>
      {loading ? <p className="text-sm text-muted-foreground">{t("loading-the-graph")}</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <canvas
        ref={canvasRef}
        aria-label={t("relationship-graph")}
        className="h-[350px] w-full cursor-grab touch-none rounded-[10px] bg-muted/40 @[840px]/aks:h-[440px]"
        onPointerDown={(event) => {
          const point = pointFromEvent(event);
          const nearest = nodes
            .map((node) => ({ node, position: positions.get(node.id) }))
            .filter((entry): entry is { node: GraphData["nodes"][number]; position: { x: number; y: number } } => Boolean(entry.position))
            .find((entry) => Math.hypot(entry.position.x - point.x, entry.position.y - point.y) < 14);
          setSelectedId(nearest?.node.id ?? null);
          if (nearest) {
            const offset = offsets[nearest.node.id] ?? { dx: 0, dy: 0 };
            dragRef.current = {
              id: nearest.node.id,
              startX: point.x,
              startY: point.y,
              baseDx: offset.dx,
              baseDy: offset.dy,
            };
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // jsdom may not implement pointer capture
            }
          }
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag) return;
          const point = pointFromEvent(event);
          setOffsets((current) => ({
            ...current,
            [drag.id]: {
              dx: drag.baseDx + point.x - drag.startX,
              dy: drag.baseDy + point.y - drag.startY,
            },
          }));
        }}
        onPointerUp={() => { dragRef.current = null; }}
        onPointerCancel={() => { dragRef.current = null; }}
      />
      <p className="my-2 text-sm text-muted-foreground">
        {selectedNode
          ? `${selectedNode.label} → ${neighborLabels.join(", ") || "—"}`
          : t("select-a-node-to-see-its-relationships-nodes-can")}
      </p>
    </div>
  );
}

function PromptsTab({ data }: { data: DashboardData }) {
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [sortLength, setSortLength] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const project = data.projects.find((item) => item.id === projectFilter);
    const filtered = data.prompts.items.filter((prompt) => {
      if (project && !prompt.projectNames.includes(project.name)) return false;
      if (!needle) return true;
      return prompt.text.toLowerCase().includes(needle)
        || prompt.projectNames.some((name) => name.toLowerCase().includes(needle));
    });
    return sortLength
      ? [...filtered].sort((a, b) => b.chars - a.chars)
      : [...filtered].sort((a, b) => b.count - a.count);
  }, [data.projects, data.prompts.items, projectFilter, query, sortLength]);

  const copyPrompt = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(text);
      window.setTimeout(() => setCopied((current) => current === text ? null : current), 1500);
    }).catch(() => {});
  };

  if (!data.prompts.available) {
    return <Empty>{t("prompt-history-is-unavailable")} {data.prompts.error ?? t("unknown-error")}</Empty>;
  }

  return (
    <div>
      <p className="my-2 text-sm">
        {t("repeated-requests-over-30-days-are-grouped-by-te")}
      </p>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={projectFilter}
          onChange={(event) => setProjectFilter(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          <option value="all">{t("all-projects")}</option>
          {data.projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
        <input
          aria-label={t("search")}
          type="search"
          placeholder={t("search-2")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "min-w-[140px] flex-1")}
        />
        <Btn active={sortLength} onClick={() => setSortLength((current) => !current)}>{t("by-length")}</Btn>
      </Bar>
      {visible.length === 0 ? <Empty>{t("no-matches")}</Empty> : visible.map((prompt, index) => (
        <div key={`${prompt.lastUsedAt}-${index}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-3">
          <div className="min-w-0 flex-1 basis-[155px]">
            <b className="block break-words text-sm font-medium">{prompt.text}</b>
            <small className="block text-xs text-muted-foreground">
              {prompt.projectNames.join(", ") || t("all-projects")} · {prompt.count} {t("repeats")} {formatNumber(prompt.chars)} {t("characters")}
            </small>
          </div>
          <Btn onClick={() => copyPrompt(prompt.text)}>
            {copied === prompt.text ? t("copied") : t("copy")}
          </Btn>
        </div>
      ))}
    </div>
  );
}

function ContextTab({ data }: { data: DashboardData }) {
  const rpc = useRpc<typeof rpcContract>();
  const bbContext = useBbContext();
  const [bbSystem, setBbSystem] = useState<{
    loading: boolean;
    available: boolean;
    tokens: number | null;
  }>({ loading: true, available: false, tokens: null });
  const { context } = data;
  const items = [
    { label: t("tool-instructions"), value: context.toolInstructionsTokens },
    { label: t("skill-catalog"), value: context.skillSummaryTokens },
    { label: t("memory-output-limit"), value: data.config.recallMaxTokens },
  ];
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const max = Math.max(1, total);

  useEffect(() => {
    let live = true;
    setBbSystem({ loading: true, available: false, tokens: null });
    Promise.resolve()
      .then(() => rpc.call("thread_system_context", {
        ...(bbContext.threadId ? { threadId: bbContext.threadId } : {}),
        ...(bbContext.projectId ? { projectId: bbContext.projectId } : {}),
      }))
      .then((result) => {
        if (!live) return;
        setBbSystem({
          loading: false,
          available: result.available && result.systemInstructionsTokens !== null,
          tokens: result.systemInstructionsTokens,
        });
      }, () => {
        if (live) setBbSystem({ loading: false, available: false, tokens: null });
      });
    return () => { live = false; };
  }, [bbContext.projectId, bbContext.threadId, rpc]);

  return (
    <div>
      <Card className="mb-3">
        <small className="block text-xs text-muted-foreground">
          {t("bb-adds-at-the-start-of-the-chat")} <code className="font-mono">&lt;system_instructions&gt;</code>
        </small>
        <div className="text-[25px] font-semibold tabular-nums">
          {bbSystem.loading
            ? t("loading")
            : bbSystem.available && bbSystem.tokens !== null
              ? t("p0-tokens", { p0: formatNumber(bbSystem.tokens) })
              : t("no-data")}
        </div>
        <small className="block text-xs text-muted-foreground">
          {t("system-instructions-from-bb-plugins-and-the-proj")}
        </small>
      </Card>
      <Card className="mb-4">
        <small className="block text-xs text-muted-foreground">{t("aks-adds-to-the-bb-context")}</small>
        <div className="text-[25px] font-semibold tabular-nums">≈ {formatNumber(total)} {t("tokens")}</div>
        <small className="block text-xs text-muted-foreground">
          {t("per-request-instructions")} {formatNumber(context.toolInstructionsTokens)} {t("catalog")} {formatNumber(context.skillSummaryTokens)} {t("memory-limit")} {formatNumber(data.config.recallMaxTokens)}.
          {" "}{t("skill")} {context.skillName} ≈ {formatNumber(context.skillTokens)} {t("tokens-are-loaded-separately-per-request")}
        </small>
      </Card>
      <h2 className="mb-2 mt-2 text-[15px] font-semibold">{t("context-composition-estimate-per-request")}</h2>
      <div className="my-3 flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
        {items.map((item) => (
          <div key={item.label} className="h-full bg-primary" style={{ width: `${(item.value / max) * 100}%` }} />
        ))}
      </div>
      {items.map((item) => (
        <Row
          key={item.label}
          left={item.label}
          right={`${t("p0-tokens-2", { p0: formatNumber(item.value) })} · ${Math.round((item.value / max) * 100)}%`}
        />
      ))}
      <small className="mt-2 block text-xs text-muted-foreground">
        {t("skill")} {context.skillName} ≈ {formatNumber(context.skillTokens)} {t("tokens-are-loaded-per-request")}
      </small>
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

  useEffect(() => {
    rpc.call("semantic_status", null).then((next) => {
      setStatus(next);
      setForm({
        enabled: next.enabled,
        cmd: next.cmd,
        model: next.model,
        dimensions: next.dimensions,
        minScore: next.minScore,
      });
    }, (cause: unknown) => {
      setError(errorText(cause));
    });
  }, [rpc]);

  const save = () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    rpc.call("semantic_update", { ...form, provider: "command" }).then((next) => {
      setStatus(next);
      setMessage(t("semantic-settings-saved"));
    }, (cause: unknown) => setError(errorText(cause)))
      .finally(() => setSaving(false));
  };

  const reindex = () => {
    setReindexing(true);
    setError(null);
    setMessage(null);
    rpc.call("semantic_reindex", {}).then((result) => {
      setMessage(t("index-updated-p0-new-p1-unchanged-p2-errors", { p0: result.indexed, p1: result.skipped, p2: result.errors.length }));
    }, (cause: unknown) => setError(errorText(cause)))
      .finally(() => setReindexing(false));
  };

  return (
    <div className="mt-2">
      <Row
        left={(
          <div>
            <b className="font-medium">{t("semantic-search-optional")}</b>
            <small className="block text-xs text-muted-foreground">
              {t("off-by-default-aks-runs-on-fts5")}
            </small>
          </div>
        )}
        right={(
          <Toggle
            label={t("enable-semantic-search")}
            checked={form.enabled}
            onChange={(checked) => setForm({ ...form, enabled: checked })}
          />
        )}
      />
      <Field label={t("local-embedder-command")}>
        <input
          value={form.cmd}
          onChange={(event) => setForm({ ...form, cmd: event.target.value })}
          placeholder="node /path/to/embed.mjs"
          className={cn(inputClass, "w-full font-mono text-xs")}
        />
      </Field>
      <Field label={t("model")}>
        <input
          value={form.model}
          onChange={(event) => setForm({ ...form, model: event.target.value })}
          placeholder="local-embed-768"
          className={cn(inputClass, "w-full font-mono text-xs")}
        />
      </Field>
      <Field label={t("dimensions-and-threshold")}>
        <div className="flex flex-wrap gap-2">
          <input
            type="number"
            min={0}
            aria-label={t("embedding-dimensions")}
            value={form.dimensions}
            onChange={(event) => setForm({ ...form, dimensions: Number(event.target.value) || 0 })}
            className={cn(inputClass, "w-28 font-mono text-xs")}
          />
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            aria-label={t("minimum-cosine")}
            value={form.minScore}
            onChange={(event) => setForm({ ...form, minScore: Number(event.target.value) || 0 })}
            className={cn(inputClass, "w-28 font-mono text-xs")}
          />
        </div>
      </Field>
      <Bar>
        <Btn disabled={saving || !status} onClick={save}>{saving ? t("saving") : t("save-semantics")}</Btn>
        <Btn disabled={reindexing || !form.enabled || !form.cmd.trim()} onClick={reindex}>
          {reindexing ? t("indexing") : t("reindex-memory")}
        </Btn>
        {status ? <small className="text-xs text-muted-foreground">embeddings: {status.embeddings ?? 0}</small> : null}
        {message ? <small className="text-xs text-emerald-700 dark:text-emerald-300">{message}</small> : null}
        {error ? <small role="alert" className="text-xs text-destructive">{error}</small> : null}
      </Bar>
    </div>
  );
}

function SettingsTab({
  data,
  onSaved,
  onOpenModes,
  onRecheck,
}: {
  data: DashboardData;
  onSaved: () => void;
  onOpenModes: () => void;
  onRecheck: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [form, setForm] = useState<PluginSettingsValues>(data.settings);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settingsKey = JSON.stringify(data.settings);
  const previewLocaleRef = useRef<string | null>(null);

  useEffect(() => {
    if (!dirty) setForm(data.settings);
  }, [settingsKey, dirty, data.settings]);

  useEffect(() => {
    return () => {
      if (previewLocaleRef.current !== null) {
        applyLocale(normalizeLocale(previewLocaleRef.current));
      }
    };
  }, []);

  const applyPreviewLocale = (locale: string) => {
    if (previewLocaleRef.current === null) previewLocaleRef.current = data.settings.uiLanguage;
    applyLocale(normalizeLocale(locale));
  };

  const resetForm = () => {
    setDirty(false);
    setForm(data.settings);
    setError(null);
    setMessage(null);
    if (previewLocaleRef.current !== null) {
      applyLocale(normalizeLocale(data.settings.uiLanguage));
      previewLocaleRef.current = null;
    }
  };

  const save = () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    rpc.call("settings_update", {
      uiLanguage: form.uiLanguage,
      autoDisableConflicts: form.autoDisableConflicts,
      extraConflictingPlugins: form.extraConflictingPlugins,
      memoryHostId: form.memoryHostId,
      aksHome: form.aksHome,
      autoHealProjects: form.autoHealProjects,
    }).then(() => {
      setDirty(false);
      previewLocaleRef.current = null;
      setMessage(t("settings-saved-activation-rechecked"));
      onSaved();
    }, (cause: unknown) => {
      setError(errorText(cause));
    }).finally(() => setSaving(false));
  };

  return (
    <div>
      <p className="my-2 text-sm">
        {t("global-parameters-define-where-aks-looks-for-kno")}
      </p>
      <Field label={t("settings.language")}>
        <div>
          <select
            aria-label={t("settings.language")}
            value={form.uiLanguage}
            onChange={(event) => {
              const nextLocale = event.target.value;
              setDirty(true);
              setForm({ ...form, uiLanguage: nextLocale });
              applyPreviewLocale(nextLocale);
            }}
            className={cn(inputClass, "cursor-pointer")}
          >
            {LOCALES.map((locale) => (
              <option key={locale} value={locale}>{LOCALE_LABELS[locale]}</option>
            ))}
          </select>
          <small className="block text-xs text-muted-foreground">{t("settings.languageHint")}</small>
        </div>
      </Field>
      <Field label={t("memory-host")}>
        <input
          value={form.memoryHostId}
          placeholder={data.activation.hostId || "host_..."}
          onChange={(event) => {
            setDirty(true);
            setForm({ ...form, memoryHostId: event.target.value });
          }}
          className={cn(inputClass, "w-full font-mono text-xs")}
        />
      </Field>
      <Field label={t("aks-directory")}>
        <input
          value={form.aksHome}
          placeholder={t("default")}
          onChange={(event) => {
            setDirty(true);
            setForm({ ...form, aksHome: event.target.value });
          }}
          className={cn(inputClass, "w-full font-mono text-xs")}
        />
      </Field>
      <Field label={t("history-retention-days")}>
        <input readOnly value={data.config.retentionDays} className={inputClass} />
      </Field>
      <Field label={t("search-result-limit")}>
        <input readOnly value={data.config.recallLimit} className={inputClass} />
      </Field>
      <Bar>
        <Btn disabled={saving || !dirty} onClick={save}>
          {saving ? t("saving") : t("save-and-check")}
        </Btn>
        <Btn
          disabled={saving || !dirty}
          onClick={resetForm}
        >
          {t("reset")}
        </Btn>
        {message ? <small role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{message}</small> : null}
        {error ? <small role="alert" className="text-xs text-destructive">{error}</small> : null}
      </Bar>
      <Bar>
        <Btn onClick={onOpenModes}>{t("configure-default-models-for-chat-modes")}</Btn>
      </Bar>

      <details className="my-2">
        <summary className="cursor-pointer text-sm font-medium">{t("connection-diagnostics")}</summary>
        <div className="mt-2">
          <Row left="Core API" right={data.activation.coreApiVersion ?? "—"} />
          <Row left={t("state")} right={data.activation.ready ? t("aks-is-ready") : data.activation.state} />
          <Row left={t("memory-host")} right={<span className="break-all font-mono text-xs">{data.activation.hostId || t("not-selected")}</span>} />
          <Bar>
            <Btn onClick={onRecheck}>{t("check-2")}</Btn>
          </Bar>
        </div>
      </details>

      <details className="my-2">
        <summary className="cursor-pointer text-sm font-medium">{t("advanced")}</summary>
        <div className="mt-2">
          <Row
            left={t("automatically-disable-conflicting-memory-plugins")}
            right={(
              <Toggle
                label={t("automatically-disable-conflicting-memory-plugins")}
                checked={form.autoDisableConflicts}
                onChange={(checked) => {
                  setDirty(true);
                  setForm({ ...form, autoDisableConflicts: checked });
                }}
              />
            )}
          />
          <Row
            left={t("automatically-repair-aks-project-conflicts")}
            right={(
              <Toggle
                label={t("automatically-repair-aks-project-conflicts")}
                checked={form.autoHealProjects}
                onChange={(checked) => {
                  setDirty(true);
                  setForm({ ...form, autoHealProjects: checked });
                }}
              />
            )}
          />
          <Field label={t("additional-conflicting-plugin-ids")}>
            <input
              value={form.extraConflictingPlugins}
              placeholder="custom-memory, another-memory"
              onChange={(event) => {
                setDirty(true);
                setForm({ ...form, extraConflictingPlugins: event.target.value });
              }}
              className={cn(inputClass, "w-full font-mono text-xs")}
            />
          </Field>
          <SemanticSettings />
        </div>
      </details>
    </div>
  );
}

function IntegrationsTab({ data }: { data: DashboardData }) {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<TrackerStatusData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [service, setService] = useState<0 | 1>(0);
  const [projectId, setProjectId] = useState(() => (
    data.projects.find((project) => project.bbProjectId) ?? data.projects[0]
  )?.id ?? "");
  const [form, setForm] = useState({ url: "", email: "", token: "", code: "" });
  const project = data.projects.find((item) => item.id === projectId) ?? data.projects[0] ?? null;
  const provider = service === 0 ? "jira" : "confluence";

  const loadStatus = useCallback(() => {
    return rpc.call("tracker_status", {}).then((result) => {
      setStatus(result);
    }, () => {
      // The simplified form still works without the optional status request.
    });
  }, [rpc]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const binding = useMemo(() => (
    status?.bindings.find((item) => (
      (project?.code && (item.aks_code === project.code || item.project === project.code))
      || (project && item.project_id === project.id)
    )) ?? null
  ), [project, status]);

  const account = useMemo(() => (
    status?.accounts.find((item) => item.id === binding?.tracker_id && item.provider === provider)
    ?? status?.accounts.find((item) => item.provider === provider)
    ?? null
  ), [binding?.tracker_id, provider, status]);

  useEffect(() => {
    setForm({
      url: account?.base_url ?? "",
      email: account?.email ?? "",
      token: "",
      code: binding?.external_project_key ?? binding?.external_key ?? project?.code ?? "",
    });
  }, [account?.id, account?.base_url, account?.email, binding?.external_project_key, binding?.external_key, project?.code, project?.id, service]);

  if (!project) {
    return <Empty>{t("choose-a-project-to-configure-jira-and-confluenc")}</Empty>;
  }

  const accountId = account?.id ?? `${provider}-${(project.code || project.id).toLowerCase().replace(/[^a-z0-9_-]+/gu, "-")}`.slice(0, 64);
  const direction = binding?.direction && ["push", "pull", "both", "off"].includes(binding.direction)
    ? binding.direction as "push" | "pull" | "both" | "off"
    : "push";

  const testConnection = async () => {
    setMessage(null);
    setError(null);
    if (account) {
      setBusy("test");
      try {
        const result = await rpc.call("tracker_test", { accountId: account.id });
        if (result.ok) setMessage(result.message);
        else setError(result.message);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(null);
      }
      return;
    }
    if (!form.url.trim().startsWith(HTTPS_PREFIX) || !form.email.trim() || !form.token) {
      setError(t("check-https-email-and-token"));
      return;
    }
    setMessage(t("fields-are-filled-in-save-the-settings-to-create"));
  };

  const save = async () => {
    const url = form.url.trim();
    if (!url) {
      setError(t("enter-the-site-url"));
      return;
    }
    setBusy("save");
    setMessage(null);
    setError(null);
    try {
      const accountResult = await rpc.call("tracker_account_add", {
        id: accountId,
        name: `${project.name} · ${provider}`,
        provider,
        baseUrl: url,
        authKind: "pat",
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
        ...(form.token ? { token: form.token } : account?.secret_ref ? { secretRef: account.secret_ref } : {}),
        confirm: true,
      });
      if (!accountResult.ok) {
        setError(accountResult.message);
        return;
      }
      const parts = [accountResult.message];
      const externalKey = form.code.trim();
      if (externalKey) {
        if (!project.code) {
          parts.push(t("account-saved-but-the-project-has-no-aks-code-to"));
        } else {
          const bindResult = await rpc.call("tracker_bind", {
            trackerId: accountId,
            project: project.code,
            externalProjectKey: externalKey,
            direction,
            importPolicy: "off",
            confirm: true,
          });
          parts.push(bindResult.message);
          if (!bindResult.ok) setError(bindResult.message);
        }
      }
      setForm((current) => ({ ...current, token: "" }));
      setMessage(parts.join(" · "));
      void loadStatus();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <Bar>
        <select
          aria-label={t("common.project")}
          value={project.id}
          onChange={(event) => setProjectId(event.target.value)}
          className={cn(inputClass, "cursor-pointer")}
        >
          {data.projects.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        <Btn active={service === 0} onClick={() => setService(0)}>Jira</Btn>
        <Btn active={service === 1} onClick={() => setService(1)}>Confluence</Btn>
      </Bar>
      <p className="my-2 text-sm text-muted-foreground">
        {t("settings")} {project.name} · {service ? "Confluence" : "Jira"}
        {account ? t("connection-p0", { p0: account.status }) : ""}
      </p>
      <Field label={t("site-url")}>
        <input
          type="url"
          placeholder={`${HTTPS_PREFIX}team.atlassian.net`}
          value={form.url}
          onChange={(event) => setForm({ ...form, url: event.target.value })}
          className={inputClass}
        />
      </Field>
      <Field label={t("user-email")}>
        <input
          type="email"
          value={form.email}
          onChange={(event) => setForm({ ...form, email: event.target.value })}
          className={inputClass}
        />
      </Field>
      <Field label={t("api-token-enter-a-test-value-only")}>
        <input
          type="password"
          autoComplete="off"
          placeholder={account?.secret_ref ? t("set") : t("not-set-4")}
          value={form.token}
          onChange={(event) => setForm({ ...form, token: event.target.value })}
          className={inputClass}
        />
      </Field>
      <Field label={service ? t("space-key") : t("jira-project-key")}>
        <input
          value={form.code}
          onChange={(event) => setForm({ ...form, code: event.target.value })}
          className={inputClass}
        />
      </Field>
      <Bar>
        <Btn disabled={busy !== null} onClick={() => void testConnection()}>
          {busy === "test" ? t("checking-2") : t("test-connection")}
        </Btn>
        <Btn disabled={busy !== null} onClick={() => void save()}>
          {busy === "save" ? t("saving") : t("common.save")}
        </Btn>
      </Bar>
      {message ? <p role="status" className="my-2 text-sm text-emerald-700 dark:text-emerald-300">{message}</p> : null}
      {error ? <p role="alert" className="my-2 text-sm text-destructive">{error}</p> : null}
      <small className="block text-xs text-muted-foreground">
        {t("the-token-is-stored-only-on-the-aks-host-and-is")}
      </small>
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

export function AKSApp({ experimental_search }: { subPath?: string; experimental_search?: string } = {}) {
  const rpc = useRpc<typeof rpcContract>();
  const [tab, setTab] = useState<TabId>(() => tabFromSearch(experimental_search) ?? "overview");
  const [data, setData] = useState<DashboardData | null>(null);
  const [moduleStatus, setModuleStatus] = useState<ModuleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [memorySeed, setMemorySeed] = useState<string | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    const next = tabFromSearch(experimental_search);
    if (next) setTab(next);
  }, [experimental_search]);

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
        setError(errorText(cause));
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
        setError(errorText(cause));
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
  const initialProjectId = projectFromSearch(experimental_search);

  const openTab = (next: TabId) => {
    setMemorySeed(null);
    setTab(next);
  };

  return (
    <div className="@container/aks h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[1360px]">
        <header className="mx-3 flex flex-wrap items-center justify-between gap-2 border-b border-border py-3 md:mx-5">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[17px] font-semibold">AKS Memory</b>
            {data ? (
              <small className={cn("text-xs", ready ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
                {ready ? t("done") : active?.state === "error" ? t("error-2") : t("checking-3")}
              </small>
            ) : null}
          </div>
          <Bar>
            <Btn onClick={recheck} disabled={refreshing}>{refreshing ? t("checking-2") : t("check-2")}</Btn>
            <Btn onClick={() => void load()} disabled={refreshing}>{t("refresh")}</Btn>
          </Bar>
        </header>

        {error ? (
          <div role="alert" className="mx-3 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive md:mx-5">
            {error}
          </div>
        ) : null}
        {data?.loadError ? (
          <div role="alert" className="mx-3 mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300 md:mx-5">
            {t("could-not-load-statistics")} {data.loadError}
          </div>
        ) : null}
        {active?.error ? (
          <div role="alert" className="mx-3 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive md:mx-5">
            {active.error}
          </div>
        ) : null}

        {data === null && error === null ? (
          <p className="p-5 text-sm text-muted-foreground">{t("loading-aks-statistics")}</p>
        ) : !data ? null : (
          <article className="grid grid-cols-[minmax(0,1fr)] gap-4 p-3 md:p-5 @[840px]/aks:grid-cols-[197px_minmax(0,1fr)] @[840px]/aks:gap-6">
            <Navigation
              tab={tab}
              setTab={openTab}
              badgeFor={badgeFor}
              hiddenTabs={hiddenTabs}
            />
            <section className="min-w-0">
              <main id={`aks-panel-${currentTab}`} role="tabpanel" aria-label={tabLabel(currentTab)} className="min-w-0 [overflow-wrap:anywhere]">
                <h1 className="mb-4 text-[19px] font-semibold">{tabLabel(currentTab)}</h1>
                {currentTab === "overview" ? (
                  <OverviewTab
                    data={data}
                    onOpenMemory={() => {
                      setMemorySeed("proposed");
                      setTab("memory");
                    }}
                  />
                ) : null}
                {currentTab === "projects" ? (
                  <ProjectsTab
                    data={data}
                    initialProjectId={initialProjectId}
                    onChanged={() => { void load({ silent: true }); }}
                  />
                ) : null}
                {currentTab === "tasks" ? <TasksTab data={data} /> : null}
                {currentTab === "strategy" ? (
                  <StrategyTab
                    data={data}
                    onChanged={() => { void load({ silent: true }); }}
                    onOpenTasks={() => openTab("tasks")}
                  />
                ) : null}
                {currentTab === "modes" ? (
                  <ModesTab data={data} onChanged={() => { void load({ silent: true }); }} />
                ) : null}
                {currentTab === "memory" ? (
                  <MemoryTab
                    data={data}
                    initialFilter={memorySeed}
                    onChanged={() => { void load({ silent: true }); }}
                  />
                ) : null}
                {currentTab === "skills" ? (
                  <SkillsTab data={data} onChanged={() => { void load({ silent: true }); }} />
                ) : null}
                {currentTab === "cloud" ? <GraphTab data={data} /> : null}
                {currentTab === "prompts" ? <PromptsTab data={data} /> : null}
                {currentTab === "context" ? <ContextTab data={data} /> : null}
                {currentTab === "settings" ? (
                  <SettingsTab
                    data={data}
                    onSaved={() => { void load({ silent: true }); }}
                    onOpenModes={() => openTab("modes")}
                    onRecheck={recheck}
                  />
                ) : null}
                {currentTab === "integrations" ? <IntegrationsTab data={data} /> : null}
                {currentTab === "modules" ? (
                  <ModulesTab projects={data.projects} onChanged={() => { void load({ silent: true }); }} />
                ) : null}
              </main>
            </section>
          </article>
        )}
      </div>
    </div>
  );
}
