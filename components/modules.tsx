import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { DashboardData, ModuleStatus, rpcContract } from "../server";
import { cn } from "@/lib/utils";
import { t, type MessageKey } from "@/lib/i18n";

const MODULE_ORDER = [
  "memory", "skills", "context", "tasks", "quality", "models",
  "orchestrator", "strategy", "cycles", "analytics", "history", "integrations",
];

const MODULE_NAME_KEYS: Record<string, MessageKey> = {
  memory: "common.memory",
  skills: "nav.skills",
  context: "nav.context",
  tasks: "common.tasks",
  quality: "module.quality",
  models: "module.models",
  orchestrator: "module.orchestrator",
  strategy: "nav.strategy",
  cycles: "module.cycles",
  analytics: "module.analytics",
  history: "module.history",
  integrations: "nav.integrations",
};

function moduleName(id: string): string {
  const key = MODULE_NAME_KEYS[id];
  return key ? t(key) : id;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function scopeSource(source: string, scoped: boolean): string {
  if (source === "project") return t("common.project");
  if (source === "global") return scoped ? t("common.inherited") : t("common.global");
  return t("common.default");
}

export function ModulesTab({
  projects,
  onChanged,
  projectId,
}: {
  projects: DashboardData["projects"];
  onChanged?: () => void;
  projectId?: string;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [project, setProject] = useState(projectId ?? "");
  const [current, setCurrent] = useState<ModuleStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (projectId) setProject(projectId);
  }, [projectId]);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    return rpc.call("modules", { ...(project ? { project } : {}), args: [], preview: false }).then(
      (result) => { setCurrent(result); },
      (cause: unknown) => { setError(errorText(cause)); },
    ).finally(() => { setLoading(false); });
  }, [project, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (id: string, args: string[]) => {
    setBusy(id);
    setError("");
    try {
      await rpc.call("modules", { ...(project ? { project } : {}), args, preview: false });
      await load();
      onChanged?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const entries = current ? Object.entries(current.modules) : [];
  const labels = Object.fromEntries(entries.map(([id, state]) => [id, state.name]));
  const ordered = [
    ...MODULE_ORDER.filter((id) => current?.modules[id]).map((id) => [id, current!.modules[id]!] as const),
    ...entries.filter(([id]) => !MODULE_ORDER.includes(id)),
  ];

  return (
    <div className="space-y-3 text-sm" aria-busy={busy !== null || loading || undefined}>
      {projectId ? null : (
        <select
          aria-label={t("modules.scope")}
          value={project}
          disabled={busy !== null}
          onChange={(event) => setProject(event.target.value)}
          className="max-w-full cursor-pointer rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{t("common.global")}</option>
          {projects.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {loading && !current ? <p className="text-sm text-muted-foreground">{t("modules.loading")}</p> : null}
      <div>
        {ordered.map(([id, state]) => {
          const status = state.active
            ? t("common.enabled")
            : state.enabled
              ? t("common.paused")
              : t("common.disabled");
          const blocked = state.blockedBy.length > 0
            ? t("modules.requires", { names: state.blockedBy.map((dep) => labels[dep] ?? dep).join(", ") })
            : "";
          return (
            <div key={id} className="flex flex-wrap items-start justify-between gap-2 border-b border-border py-3">
              <div className="min-w-0 flex-1 basis-[155px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <b className="font-medium">{state.name || moduleName(id)}</b>
                  {state.dependencies.map((dep) => (
                    <span
                      key={dep}
                      data-aks-module-dependency={dep}
                      className="inline-block rounded-md bg-primary/10 px-1.5 py-0.5 text-xs text-primary"
                    >
                      {labels[dep] ?? dep}
                    </span>
                  ))}
                </div>
                <small className="block text-xs text-muted-foreground">
                  {status}{blocked} · {scopeSource(state.source, Boolean(project))}
                </small>
                {state.source !== "legacy" ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void change(id, ["reset", id])}
                    className="mt-1 border-0 bg-transparent p-0 text-xs text-primary hover:underline disabled:opacity-50"
                  >
                    {t("modules.reset")}
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={state.enabled}
                aria-label={state.name || moduleName(id)}
                disabled={busy !== null}
                onClick={() => void change(id, [state.enabled ? "disable" : "enable", id])}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50",
                  state.enabled ? "justify-end bg-primary" : "justify-start bg-muted-foreground/40",
                )}
              >
                <span className="size-4 rounded-full bg-background shadow-sm" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
