import { useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nProvider, getLocale, normalizeLocale, t } from "@/lib/i18n";

type NativeProject = {
  id: string;
  name: string;
  code: string | null;
  path: string | null;
  repoUrl?: string | null;
  bbProjectId: string | null;
  bbProjectName: string | null;
  bound: boolean;
  memoryActive: number;
  memoryCount: number;
  taskCount: number;
  updatedAt: number | null;
  health?: {
    hasQualityFile: boolean;
    qualityFile: string | null;
    gates?: { tdd?: boolean; dor?: boolean; dod?: boolean };
    duplicate?: boolean;
    adopted?: boolean;
    warnings?: string[];
  } | null;
};

type NativeDashboard = {
  projects: NativeProject[];
  settings?: { uiLanguage?: string } | null;
};

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; projects: NativeProject[]; uiLanguage?: string };

const PROJECT_PANEL_HREF = "/plugins/aks/status?tab=projects";

export function parseNativeProjectSettingsRoute(pathname: string): string | null {
  const legacy = pathname.match(/^\/projects\/([^/]+)\/settings\/?$/u);
  if (legacy?.[1]) return decodeURIComponent(legacy[1]);
  const settings = pathname.match(/^\/settings\/projects\/([^/]+)\/?$/u);
  if (settings?.[1]) return decodeURIComponent(settings[1]);
  return null;
}

async function callPluginRpc<T>(
  method: string,
  input: unknown,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(
    `/api/v1/plugins/${encodeURIComponent("aks")}/rpc/${encodeURIComponent(method)}`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input ?? null),
      signal,
    },
  );
  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    result?: unknown;
    error?: unknown;
  } | null;
  if (!response.ok || body?.ok !== true) {
    const structured = typeof body?.error === "object" && body.error !== null
      ? body.error as { message?: unknown }
      : null;
    const message = typeof structured?.message === "string"
      ? structured.message
      : typeof body?.error === "string"
        ? body.error
        : `AKS RPC "${method}" failed (HTTP ${response.status})`;
    throw new Error(message);
  }
  return body.result as T;
}

function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(getLocale(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function projectHref(project: NativeProject): string {
  return `${PROJECT_PANEL_HREF}&project=${encodeURIComponent(project.id)}`;
}

function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "info" | "warn" | "violet";
}) {
  const tones: Record<string, string> = {
    neutral: "border-border bg-muted/60 text-muted-foreground",
    success: "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    info: "border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400",
    warn: "border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    violet: "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400",
  };
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-3">
      <span className="shrink-0 text-sm text-foreground">{label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground sm:ml-auto sm:justify-end sm:text-right">
        {children}
      </div>
    </div>
  );
}

function PanelLink({
  href,
  children,
  primary = false,
}: {
  href: string;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <a
      href={href}
      className={primary
        ? "inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-foreground px-3 text-xs font-medium text-background transition-colors hover:bg-foreground/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        : "inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-input bg-transparent px-3 text-xs font-medium transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"}
    >
      {children}
    </a>
  );
}

export function NativeProjectSettingsSection({ bbProjectId }: { bbProjectId: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    callPluginRpc<NativeDashboard>("dashboard", undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setState({ status: "ready", projects: result.projects, uiLanguage: result.settings?.uiLanguage });
      }, (cause: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => controller.abort();
  }, [reloadKey]);

  const project = state.status === "ready"
    ? state.projects.find((item) => item.bbProjectId === bbProjectId)
      ?? state.projects.find((item) => item.id === bbProjectId)
      ?? null
    : null;

  return (
    <I18nProvider locale={normalizeLocale(state.status === "ready" ? state.uiLanguage : undefined)}>
    <section className="min-w-0 space-y-3" aria-label="AKS Memory">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">AKS Memory</h2>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
            {t("native.subtitle")}
          </p>
        </div>
        <PanelLink href={PROJECT_PANEL_HREF}>{t("settings.openInAks")}</PanelLink>
      </div>

      <div className="rounded-lg border border-border bg-card px-4 py-3.5">
        {state.status === "loading" ? (
          <p className="text-sm text-muted-foreground" role="status">{t("native.loading")}</p>
        ) : state.status === "error" ? (
          <div className="space-y-3">
            <p className="text-sm text-destructive" role="alert">
              {t("native.loadError", { message: state.message })}
            </p>
            <button
              type="button"
              onClick={() => setReloadKey((key) => key + 1)}
              className="inline-flex h-8 items-center justify-center rounded-md border border-input bg-transparent px-3 text-xs font-medium transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : project === null ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("native.unboundHint")}
            </p>
            <PanelLink href={PROJECT_PANEL_HREF} primary>{t("native.openProjects")}</PanelLink>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">{project.name}</span>
              {project.code ? <Pill tone="violet">{project.code}</Pill> : null}
              {project.health?.adopted === true ? <Pill tone="success">{t("native.adopted")}</Pill> : null}
              {project.health?.adopted === false ? <Pill>{t("native.notAdopted")}</Pill> : null}
              {project.health?.duplicate ? <Pill tone="warn">{t("native.duplicate")}</Pill> : null}
            </div>

            <div className="divide-y divide-border">
              <DetailRow label={t("native.aksProject")}>
                <span className="font-mono text-xs">{project.id}</span>
              </DetailRow>
              <DetailRow label={t("common.path")}>
                <span className="break-all font-mono text-xs">{project.path ?? t("common.notSet")}</span>
              </DetailRow>
              <DetailRow label={t("native.bbBinding")}>
                <span>{project.bound ? t("native.bound") : t("native.notBound")}</span>
              </DetailRow>
              <DetailRow label={t("common.memory")}>
                <span>{t("native.memoryCount", { active: project.memoryActive, total: project.memoryCount })}</span>
              </DetailRow>
              <DetailRow label={t("common.tasks")}>
                <span>{project.taskCount}</span>
              </DetailRow>
              <DetailRow label={t("native.checks")}>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <Pill tone={project.health?.hasQualityFile ? "info" : "warn"}>
                    {project.health?.hasQualityFile ? "quality.yml" : t("native.noQualityFile")}
                  </Pill>
                  {(() => {
                    const gates = [
                      project.health?.gates?.tdd ? "TDD" : null,
                      project.health?.gates?.dor ? "DoR" : null,
                      project.health?.gates?.dod ? "DoD" : null,
                    ].filter(Boolean).join("/");
                    return <Pill tone={gates ? "neutral" : "warn"}>{t("native.gates", { gates: gates || t("native.gatesNotConfigured") })}</Pill>;
                  })()}
                </div>
              </DetailRow>
              <DetailRow label={t("native.updated")}>
                <span className="text-xs text-muted-foreground">{formatDateTime(project.updatedAt)}</span>
              </DetailRow>
            </div>

            {project.health?.warnings?.length ? (
              <ul className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                {project.health.warnings.map((warning) => <li key={warning}>⚠ {warning}</li>)}
              </ul>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <PanelLink href={projectHref(project)} primary>{t("native.openProjectSettings")}</PanelLink>
              <PanelLink href={PROJECT_PANEL_HREF}>{t("common.allProjects")}</PanelLink>
            </div>
          </div>
        )}
      </div>
    </section>
    </I18nProvider>
  );
}

function dangerSection(): HTMLElement | null {
  const sections = Array.from(document.querySelectorAll<HTMLElement>("section"));
  return sections.find((section) => {
    const heading = section.querySelector("h2")?.textContent ?? "";
    return /danger zone|опасн(ая|ой) зон/iu.test(heading)
      || /delete project|удалить проект/iu.test(section.textContent ?? "");
  }) ?? null;
}

function settingsContainer(): HTMLElement | null {
  const danger = dangerSection();
  if (danger?.parentElement) return danger.parentElement;
  return document.querySelector<HTMLElement>("div.max-w-3xl");
}

export function mountNativeProjectSettings(): () => void {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  let mountedProjectId: string | null = null;
  let frame: number | null = null;
  let disposed = false;

  const unmount = () => {
    root?.unmount();
    root = null;
    host?.remove();
    host = null;
    mountedProjectId = null;
  };

  const placeHost = (container: HTMLElement, element: HTMLElement) => {
    const danger = dangerSection();
    if (danger && danger.parentElement === container) {
      container.insertBefore(element, danger);
    } else {
      container.appendChild(element);
    }
  };

  const sync = () => {
    frame = null;
    if (disposed) return;
    const projectId = parseNativeProjectSettingsRoute(window.location.pathname);
    if (!projectId) {
      unmount();
      return;
    }
    const container = settingsContainer();
    if (!container) return;
    if (host && root && mountedProjectId === projectId) {
      if (!host.isConnected || host.parentElement !== container) {
        placeHost(container, host);
      }
      return;
    }
    unmount();
    host = document.createElement("div");
    host.setAttribute("data-bb-plugin", "aks");
    host.setAttribute("data-aks-native-project-settings", projectId);
    placeHost(container, host);
    root = createRoot(host);
    root.render(<NativeProjectSettingsSection bbProjectId={projectId} />);
    mountedProjectId = projectId;
  };

  const schedule = () => {
    if (disposed || frame !== null) return;
    frame = window.requestAnimationFrame(sync);
  };

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);
  schedule();

  return () => {
    disposed = true;
    observer.disconnect();
    window.removeEventListener("popstate", schedule);
    if (frame !== null) window.cancelAnimationFrame(frame);
    unmount();
  };
}
