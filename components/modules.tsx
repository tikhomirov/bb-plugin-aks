import { Icon } from "./ui/icon";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { DashboardData, ModuleStatus, rpcContract } from "../server";
import { Button } from "./ui/button";

const sources: Record<string, string> = { legacy: "По умолчанию", global: "Глобально", project: "Проект" };

export function ModulesTab({ projects }: { projects: DashboardData["projects"] }) {
  const [project, select] = useState("");
  return <div className="space-y-4">
    <select aria-label="Область настроек" value={project} onChange={event => select(event.target.value)}
      className="w-full rounded-md border border-border bg-card p-2 text-sm">
      <option value="">Глобальные настройки</option>
      {projects.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
    </select>
    <Profile key={project} project={project || undefined} />
  </div>;
}

function Profile({ project }: { project?: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [current, setCurrent] = useState<ModuleStatus>();
  const [draft, setDraft] = useState<{ args: string[]; status: ModuleStatus }>();
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    rpc.call("modules", { ...(project ? { project } : {}), args: [], preview: false }).then(
      result => { if (live) setCurrent(result); },
      reason => { if (live) setError(String(reason)); },
    );
    return () => { live = false; };
  }, [project, rpc]);
  async function change(args: string[], preview = true) {
    setBusy(true);
    setError("");
    try {
      const status = await rpc.call("modules", { ...(project ? { project } : {}), args, preview });
      if (preview) {
        setDraft({ args, status });
        requestAnimationFrame(() => document.getElementById("aks-confirm-modules")?.focus());
      }
      else { setCurrent(status); setDraft(undefined); }
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  const view = draft?.status ?? current;
  const entries = Object.entries(view?.modules ?? {});
  const labels = Object.fromEntries(entries.map(([id, state]) => [id, state.name]));
  const changed = entries.filter(([id, state]) => current?.modules[id]?.active !== state.active);
  const visible = entries.filter(([id, state]) => draft || [state.name, id, state.description]
    .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const active = entries.filter(([, item]) => item.active).length;
  return <div className="space-y-4 text-sm" aria-busy={busy}>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!view && !error && <p>Загрузка профиля…</p>}
    {view && <>
      <section className="space-y-3 rounded-lg bg-muted/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{draft ? "Предпросмотр" : "Профиль"} · {view.profile}</h3>
          <span className="text-xs tabular-nums text-muted-foreground">{active} из {entries.length} включено · MCP {view.tools.length}</span>
        </div>
        {draft ? <>
          <div role="status" className="space-y-1 text-xs">
            {changed.length === 0 && "Состав активных модулей не изменится"}
            {[true, false].map(enabled => {
              const names = changed.filter(([, state]) => state.active === enabled).map(([, state]) => state.name);
              return names.length ? <p key={String(enabled)}>{enabled ? "Включатся" : "Остановятся"} · {names.join(", ")}</p> : null;
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button id="aks-confirm-modules" size="sm" disabled={busy} onClick={() => change(draft.args, false)}>Применить</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setError(""); setDraft(undefined); }}>Отмена</Button>
          </div>
        </> : <>
          <div className="flex flex-wrap gap-1">
            {["Minimal", "Assistant", "Developer", "Team", "Autonomous", "Custom"].map(name =>
              <Button key={name} size="sm" disabled={busy} aria-pressed={view.profile === name}
                className="h-8 px-2.5 text-xs" variant={view.profile === name ? "default" : "ghost"}
                onClick={() => change(["profile", name])}>{name}</Button>)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">Выберите профиль для просмотра изменений.</span>
            <button type="button" className="cursor-pointer text-primary hover:underline" disabled={busy}
              onClick={() => change(["reset"])}>{project ? "Наследовать всё" : "Сбросить всё"}</button>
          </div>
        </>}
      </section>
      {!draft && <label className="flex items-center gap-2 rounded-md border border-input px-3 focus-within:ring-2 focus-within:ring-ring">
        <Icon name="Search" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input type="search" aria-label="Поиск модулей" placeholder="Поиск модулей" value={query}
          onChange={event => search(event.target.value)} className="h-9 w-full min-w-0 bg-transparent text-base outline-none sm:text-sm" />
      </label>}
      {!visible.length && <div role="status" className="py-4 text-center text-muted-foreground">
        Ничего не найдено <Button variant="link" onClick={() => search("")}>Очистить поиск</Button>
      </div>}
      <div className="divide-y divide-border">
        {visible.map(([id, state]) => (
          <div key={id} className="flex items-start gap-3 py-3">
            <details className="min-w-0 flex-1">
              <summary className="group flex cursor-pointer list-none items-start gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring">
                <Icon name="ChevronRight" className="mt-1 size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" aria-hidden />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="font-medium">{state.name}</span>
                    {state.source !== "legacy" && <span className="text-[11px] text-muted-foreground">{sources[state.source]}</span>}
                  </span>
                  <span className="block text-xs leading-5 text-muted-foreground">{state.description}</span>
                  {state.blockedBy.length > 0 && <span className="block text-xs text-amber-700 dark:text-amber-300">
                    Приостановлен · требуется {state.blockedBy.map(dep => labels[dep] ?? dep).join(", ")}
                  </span>}
                </span>
              </summary>
              <div className="ml-5 mt-2 space-y-1 text-xs text-muted-foreground">
                <p>{sources[state.source]} · {state.active ? "Включён" : state.enabled ? "Приостановлен" : "Отключён"}</p>
                <p>{state.dependencies.length ? "Зависимости · " + state.dependencies.map(dep => labels[dep] ?? dep).join(", ") : "Нет обязательных зависимостей"}</p>
                {!draft && <Button variant="link" size="sm" className="px-0 text-xs" disabled={busy}
                  onClick={() => change(["reset", id])}>Сбросить настройку</Button>}
              </div>
            </details>
            <button type="button" role="switch" aria-checked={state.enabled} aria-label={state.name}
              disabled={busy || Boolean(draft)} onClick={() => change([state.enabled ? "disable" : "enable", id])}
              className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
              <span className={cn("flex h-5 w-9 items-center rounded-full p-0.5 transition-colors", state.enabled ? "justify-end bg-primary" : "justify-start bg-muted-foreground/40")}>
                <span className="size-4 rounded-full bg-background shadow-sm" />
              </span>
            </button>
          </div>
        ))}
      </div>
    </>}
  </div>;
}
