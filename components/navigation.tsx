import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export type TabId =
  | "overview"
  | "projects"
  | "tasks"
  | "strategy"
  | "integrations"
  | "prompts"
  | "memory"
  | "cloud"
  | "skills"
  | "context"
  | "modes"
  | "modules"
  | "settings";

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "overview", label: "Обзор", icon: "ChartColumn" },
  { id: "projects", label: "Проекты", icon: "Folder" },
  { id: "tasks", label: "Задачи", icon: "ListTodo" },
  { id: "strategy", label: "Стратегия", icon: "Layers" },
  { id: "integrations", label: "Интеграции", icon: "Network" },
  { id: "prompts", label: "Промпты", icon: "MessageSquare" },
  { id: "memory", label: "Память", icon: "Brain" },
  { id: "cloud", label: "Граф", icon: "Workflow" },
  { id: "skills", label: "Навыки", icon: "Sparkles" },
  { id: "context", label: "Контекст", icon: "Layers" },
  { id: "modes", label: "Режимы диалога", icon: "SlidersHorizontal" },
  { id: "modules", label: "Модули", icon: "Layers" },
  { id: "settings", label: "Настройки", icon: "Settings" },
];

export function tabFromSearch(search?: string): TabId | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("tab");
  return TABS.find((tab) => tab.id === value)?.id ?? null;
}

const groups: Array<{ label: string; ids: TabId[] }> = [
  { label: "Обзор", ids: ["overview", "projects"] },
  { label: "Разработка", ids: ["tasks", "strategy", "modes"] },
  { label: "Знания", ids: ["memory", "skills", "cloud"] },
  { label: "Статистика", ids: ["prompts", "context"] },
  { label: "Настройки", ids: ["modules", "settings", "integrations"] },
];

export const tabMeta = (id: TabId) => TABS.find((item) => item.id === id)!;

export function Navigation({ tab, setTab, badgeFor }: {
  tab: TabId;
  setTab: (tab: TabId) => void;
  badgeFor: (tab: TabId) => string | number | null;
}) {
  return (
    <nav aria-label="Разделы AKS">
      <select aria-label="Перейти в раздел" className="w-full rounded-lg border border-border bg-card p-2 text-sm lg:hidden"
        value={tab} onChange={(event) => {
          const next = TABS.find(({ id }) => id === event.target.value);
          if (next) setTab(next.id);
        }}>
        {groups.map(({ label, ids }) => (
          <optgroup key={label} label={label}>
            {ids.map(id => <option key={id} value={id}>{tabMeta(id).label}</option>)}
          </optgroup>
        ))}
      </select>
      <aside className="hidden lg:block h-fit rounded-xl border border-border/80 bg-card/40 p-2 lg:sticky lg:top-4">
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
    </nav>
  );
}
