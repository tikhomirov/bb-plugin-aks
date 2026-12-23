import { useEffect, useMemo } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export type TabId =
  | "overview"
  | "projects"
  | "tasks"
  | "strategy"
  | "modes"
  | "memory"
  | "skills"
  | "cloud"
  | "prompts"
  | "context"
  | "settings"
  | "integrations"
  | "modules";

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "overview", label: "Обзор", icon: "ChartColumn" },
  { id: "projects", label: "Проекты", icon: "Folder" },
  { id: "tasks", label: "Задачи", icon: "ListTodo" },
  { id: "strategy", label: "Стратегия", icon: "Layers" },
  { id: "modes", label: "Режимы диалога", icon: "SlidersHorizontal" },
  { id: "memory", label: "Память", icon: "Brain" },
  { id: "skills", label: "Skills", icon: "Sparkles" },
  { id: "cloud", label: "Граф", icon: "Workflow" },
  { id: "prompts", label: "Промпты", icon: "MessageSquare" },
  { id: "context", label: "Контекст", icon: "Layers" },
  { id: "settings", label: "Настройки", icon: "Settings" },
  { id: "integrations", label: "Интеграции", icon: "Network" },
  { id: "modules", label: "Модули", icon: "Layers" },
];

export function tabFromSearch(search?: string): TabId | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("tab");
  return TABS.find((tab) => tab.id === value)?.id ?? null;
}

const groups: Array<{ label: string; ids: TabId[] }> = [
  { label: "", ids: ["overview", "projects"] },
  { label: "Разработка", ids: ["tasks", "strategy", "modes"] },
  { label: "Знания", ids: ["memory", "skills", "cloud"] },
  { label: "Статистика", ids: ["prompts", "context"] },
  { label: "Настройки", ids: ["settings", "integrations", "modules"] },
];

export const tabMeta = (id: TabId) => TABS.find((item) => item.id === id)!;

export function visibleTabGroups(hiddenTabs: readonly TabId[] = []) {
  const hidden = new Set(hiddenTabs);
  return groups
    .map((group) => ({ label: group.label, ids: group.ids.filter((id) => !hidden.has(id)) }))
    .filter((group) => group.ids.length > 0);
}

export function Navigation({ tab, setTab, badgeFor, hiddenTabs = [] }: {
  tab: TabId;
  setTab: (tab: TabId) => void;
  badgeFor?: (tab: TabId) => string | number | null;
  hiddenTabs?: readonly TabId[];
}) {
  const hiddenKey = hiddenTabs.join(",");
  const visibleGroups = useMemo(
    () => visibleTabGroups(hiddenTabs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hiddenKey],
  );
  const visibleIds = useMemo(
    () => visibleGroups.flatMap((group) => group.ids),
    [visibleGroups],
  );
  const currentTab = visibleIds.includes(tab) ? tab : "overview";

  useEffect(() => {
    if (!visibleIds.includes(tab)) setTab("overview");
  }, [setTab, tab, visibleIds]);

  return (
    <nav className="min-w-0 @[840px]/aks:border-r @[840px]/aks:border-border @[840px]/aks:pr-2.5" aria-label="Разделы AKS">
      <select
        className="mb-3 w-full cursor-pointer rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring @[840px]/aks:hidden"
        aria-label="Раздел"
        value={currentTab}
        onChange={(event) => {
          const next = TABS.find(({ id }) => id === event.target.value);
          if (next && visibleIds.includes(next.id)) setTab(next.id);
        }}
      >
        {visibleIds.map((id) => (
          <option key={id} value={id}>{tabMeta(id).label}</option>
        ))}
      </select>
      <aside className="hidden h-fit @[840px]/aks:block">
        <div className="space-y-0.5" role="tablist" aria-label="Разделы AKS">
          {visibleGroups.map((group) => (
            <div key={group.label || "main"}>
              {group.label ? (
                <small className="block px-2.5 pb-1 pt-5 text-xs text-muted-foreground">{group.label}</small>
              ) : null}
              {group.ids.map((id) => {
                const meta = tabMeta(id);
                const badge = badgeFor?.(id);
                const selected = currentTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`aks-panel-${id}`}
                    onClick={() => setTab(id)}
                    onKeyDown={(event) => {
                      const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
                      if (!keys.includes(event.key)) return;
                      event.preventDefault();
                      const tabs = Array.from(event.currentTarget.closest("nav")!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
                      const delta = keys.indexOf(event.key) < 2 ? 1 : -1;
                      const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                        : (tabs.indexOf(event.currentTarget) + delta + tabs.length) % tabs.length;
                      tabs[index]?.focus();
                      tabs[index]?.click();
                    }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected ? "bg-primary/10 font-medium text-primary" : "hover:bg-primary/10 hover:text-primary",
                    )}
                  >
                    <Icon name={meta.icon} className="size-[17px] shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                    {badge !== null && badge !== undefined ? (
                      <span className="text-[11px] tabular-nums text-muted-foreground">{badge}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>
    </nav>
  );
}
