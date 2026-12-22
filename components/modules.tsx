import { Icon } from "./ui/icon";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { DashboardData, ModuleStatus, rpcContract } from "../server";
import { Button } from "./ui/button";
import { SearchableSelect } from "./searchable-select";

const sources: Record<string, string> = { legacy: "По умолчанию", global: "Глобально", project: "Проект" };
const MODULE_GROUPS: Record<string, string> = {
  memory: "Знания",
  skills: "Знания",
  context: "Статистика",
  history: "Статистика",
  tasks: "Разработка",
  quality: "Разработка",
  models: "Разработка",
  orchestrator: "Разработка",
  strategy: "Разработка",
  cycles: "Разработка",
  analytics: "Статистика",
  integrations: "Настройки",
};
const MODULE_GROUP_ORDER = ["Знания", "Разработка", "Статистика", "Настройки", "Прочее"];

export function ModulesTab({ projects, onChanged }: { projects: DashboardData["projects"]; onChanged?: () => void }) {
  const [project, select] = useState("");
  return <div className="space-y-4">
    <SearchableSelect
      ariaLabel="Область настроек"
      value={project}
      onChange={select}
      placeholder="Поиск области"
      className="w-full"
      options={[
        { value: "", label: "Глобальные настройки" },
        ...projects.map(item => ({ value: item.id, label: `${item.name} · ${item.id}` })),
      ]}
    />
    <Profile key={project} project={project || undefined} onChanged={onChanged} />
  </div>;
}

function Profile({ project, onChanged }: { project?: string; onChanged?: () => void }) {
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
      else {
        setCurrent(status);
        setDraft(undefined);
        onChanged?.();
      }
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
  const grouped = MODULE_GROUP_ORDER
    .map((label) => ({
      label,
      items: visible.filter(([id]) => (MODULE_GROUPS[id] ?? "Прочее") === label),
    }))
    .filter((group) => group.items.length > 0);
  return <div className="space-y-4 text-sm" aria-busy={busy}>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!view && !error && <p>Загрузка модулей…</p>}
    {view && <>
      <section className="space-y-3 rounded-lg bg-muted/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{draft ? "Предпросмотр" : "Модули"}</h3>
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
        </> : <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">Переключайте модули: изменения сначала показываются в предпросмотре.</span>
        </div>}
      </section>
      {!draft && <label className="flex items-center gap-2 rounded-md border border-input px-3 focus-within:ring-2 focus-within:ring-ring">
        <Icon name="Search" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input type="search" aria-label="Поиск модулей" placeholder="Поиск модулей" value={query}
          onChange={event => search(event.target.value)} className="h-9 w-full min-w-0 bg-transparent text-base outline-none sm:text-sm" />
      </label>}
      {!visible.length && <div role="status" className="py-4 text-center text-muted-foreground">
        Ничего не найдено <Button variant="link" onClick={() => search("")}>Очистить поиск</Button>
      </div>}
      <div className="space-y-4">
        {grouped.map((group) => (
          <section key={group.label} aria-label={`Группа модулей ${group.label}`}>
            <h4 className="pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{group.label}</h4>
            <div className="divide-y divide-border">
        {group.items.map(([id, state]) => (
          <div key={id} className="flex items-start gap-3 py-3">
            <details className="min-w-0 flex-1">
              <summary className="group flex cursor-pointer list-none items-start gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring">
                <Icon name="ChevronRight" className="mt-1 size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" aria-hidden />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{state.name}</span>
                    {state.source !== "legacy" && <span className="text-[11px] text-muted-foreground">{sources[state.source]}</span>}
                    {state.dependencies.map(dep => (
                      <span
                        key={dep}
                        data-aks-module-dependency={dep}
                        className="inline-flex items-center rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                      >
                        {labels[dep] ?? dep}
                      </span>
                    ))}
                  </span>
                  <span className="block text-xs leading-5 text-muted-foreground">{state.description}</span>
                  {state.blockedBy.length > 0 && <span className="block text-xs text-amber-700 dark:text-amber-300">
                    Приостановлен · требуется {state.blockedBy.map(dep => labels[dep] ?? dep).join(", ")}
                  </span>}
                </span>
              </summary>
              <div className="ml-5 mt-2 space-y-1 text-xs text-muted-foreground">
                <p>{sources[state.source]} · {state.active ? "Включён" : state.enabled ? "Приостановлен" : "Отключён"}</p>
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
          </section>
        ))}
      </div>
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400" title="Предложение: такой функции пока нет в плагине">
          предложение
        </span>
        Отключённые разделы могли бы оставаться в меню с замком и объяснением вместо скрытия — это нужно согласовать отдельно.
      </p>
    </>}
  </div>;
}
