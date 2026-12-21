import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { DashboardData, ModuleStatus, rpcContract } from "../server";
import { Button } from "./ui/button";

const labels: Record<string, string> = {
  memory: "Память", skills: "Навыки", context: "Контекст", tasks: "Задачи",
  quality: "Проверки", models: "Модели", orchestrator: "Оркестратор",
  strategy: "Стратегия", cycles: "Циклы", analytics: "Статистика",
  history: "История", integrations: "Интеграции",
};
const description: Record<string, string> = {
  memory: "Запись и поиск знаний", skills: "Каталог и инструкции", context: "Лимиты контекста",
  tasks: "Доска и статусы", quality: "Тесты и приёмка", models: "Выбор провайдера",
  orchestrator: "Распределение работы", strategy: "Планы и решения", cycles: "Повторные запуски",
  analytics: "Расходы и метрики", history: "Поиск по диалогам", integrations: "Связь с трекерами",
};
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
      if (preview) setDraft({ args, status });
      else { setCurrent(status); setDraft(undefined); }
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  const view = draft?.status ?? current;
  const entries = Object.entries(view?.modules ?? {});
  const changed = entries.filter(([id, state]) => current?.modules[id]?.active !== state.active);
  return <div className="space-y-3 text-sm" aria-busy={busy}>
    {error && <p role="alert">{error}</p>}
    {!view && !error && <p>Загрузка профиля…</p>}
    {view && <>
      <p className="font-medium">{draft ? "Предпросмотр" : "Профиль"} · {view.profile} · MCP {view.tools.length}</p>
      <p className="text-xs text-muted-foreground">Профиль заменяет настройки выбранного уровня. Данные сохраняются. Ограничения действуют для MCP и части операций BB.</p>
      <p>Активно {entries.filter(([, item]) => item.active).length} из {entries.length}</p>
      {draft && <p role="status">{changed.length ? changed.map(([id, state]) =>
        (state.active ? "+ " : "− ") + (labels[id] ?? id)).join(" · ") : "Состав активных модулей не изменится"}</p>}
      {draft ? <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => change(draft.args, false)}>Применить</Button>
        <Button variant="outline" disabled={busy} onClick={() => setDraft(undefined)}>Отмена</Button>
      </div> : <div className="flex flex-wrap gap-2">
        {["Minimal", "Assistant", "Developer", "Team", "Autonomous", "Custom"].map(name =>
          <Button key={name} disabled={busy} variant={view.profile === name ? "default" : "outline"}
            onClick={() => change(["profile", name])}>{name}</Button>)}
        <Button disabled={busy} variant="outline" onClick={() => change(["reset"])}>{project ? "Наследовать всё" : "Сбросить всё"}</Button>
      </div>}
      <input type="search" aria-label="Поиск модулей" placeholder="Поиск модулей" value={query}
        onChange={event => search(event.target.value)} className="w-full rounded-md border border-border bg-card p-2" />
      <div className="divide-y divide-border">
        {entries.map(([id, state]) => {
          const label = labels[id] ?? id;
          if (![label, id, description[id]].join(" ").toLowerCase().includes(query.trim().toLowerCase())) return null;
          return <div key={id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div><div className="font-medium">{label}</div>
              <div className="text-xs text-muted-foreground">{description[id]}</div>
              <div className="text-xs text-muted-foreground">{sources[state.source]} · {state.active ? "Включён" :
                state.enabled ? "Требуется " + state.blockedBy.map(dep => labels[dep] ?? dep).join(", ") : "Отключён"}</div>
            </div>
            {!draft && <div className="flex flex-wrap gap-1">
              <Button variant="ghost" disabled={busy} aria-label={"Сбросить " + label} onClick={() => change(["reset", id])}>Сбросить</Button>
              <Button variant="outline" disabled={busy} aria-label={(state.enabled ? "Отключить " : "Включить ") + label}
                onClick={() => change([state.enabled ? "disable" : "enable", id])}>{state.enabled ? "Отключить" : "Включить"}</Button>
            </div>}
          </div>;
        })}
      </div>
    </>}
  </div>;
}
