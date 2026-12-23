import { useEffect, useMemo } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { t, type MessageKey } from "@/lib/i18n";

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

const TABS: Array<{ id: TabId; labelKey: MessageKey; icon: string }> = [
  { id: "overview", labelKey: "nav.overview", icon: "ChartColumn" },
  { id: "projects", labelKey: "nav.projects", icon: "Folder" },
  { id: "tasks", labelKey: "nav.tasks", icon: "ListTodo" },
  { id: "strategy", labelKey: "nav.strategy", icon: "Layers" },
  { id: "modes", labelKey: "nav.modes", icon: "SlidersHorizontal" },
  { id: "memory", labelKey: "nav.memory", icon: "Brain" },
  { id: "skills", labelKey: "nav.skills", icon: "Sparkles" },
  { id: "cloud", labelKey: "nav.graph", icon: "Workflow" },
  { id: "prompts", labelKey: "nav.prompts", icon: "MessageSquare" },
  { id: "context", labelKey: "nav.context", icon: "Layers" },
  { id: "settings", labelKey: "nav.settings", icon: "Settings" },
  { id: "integrations", labelKey: "nav.integrations", icon: "Network" },
  { id: "modules", labelKey: "nav.modules", icon: "Layers" },
];

export function tabFromSearch(search?: string): TabId | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("tab");
  return TABS.find((tab) => tab.id === value)?.id ?? null;
}

const groups: Array<{ labelKey: MessageKey | null; ids: TabId[] }> = [
  { labelKey: null, ids: ["overview", "projects"] },
  { labelKey: "nav.group.development", ids: ["tasks", "strategy", "modes"] },
  { labelKey: "nav.group.knowledge", ids: ["memory", "skills", "cloud"] },
  { labelKey: "nav.group.statistics", ids: ["prompts", "context"] },
  { labelKey: "nav.group.settings", ids: ["settings", "integrations", "modules"] },
];

export const tabMeta = (id: TabId) => TABS.find((item) => item.id === id)!;

export const tabLabel = (id: TabId) => t(tabMeta(id).labelKey);

export function visibleTabGroups(hiddenTabs: readonly TabId[] = []) {
  const hidden = new Set(hiddenTabs);
  return groups
    .map((group) => ({ labelKey: group.labelKey, ids: group.ids.filter((id) => !hidden.has(id)) }))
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
    <nav className="min-w-0 @[840px]/aks:border-r @[840px]/aks:border-border @[840px]/aks:pr-2.5" aria-label={t("nav.sections")}>
      <select
        className="mb-3 w-full cursor-pointer rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring @[840px]/aks:hidden"
        aria-label={t("nav.section")}
        value={currentTab}
        onChange={(event) => {
          const next = TABS.find(({ id }) => id === event.target.value);
          if (next && visibleIds.includes(next.id)) setTab(next.id);
        }}
      >
        {visibleIds.map((id) => (
          <option key={id} value={id}>{tabLabel(id)}</option>
        ))}
      </select>
      <aside className="hidden h-fit @[840px]/aks:block">
        <div className="space-y-0.5" role="tablist" aria-label={t("nav.sections")}>
          {visibleGroups.map((group) => (
            <div key={group.labelKey ?? "main"}>
              {group.labelKey ? (
                <small className="block px-2.5 pb-1 pt-5 text-xs text-muted-foreground">{t(group.labelKey)}</small>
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
                    <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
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
