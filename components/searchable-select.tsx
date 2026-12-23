import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "./ui/icon";
import { cn } from "../lib/utils";
import { t } from "@/lib/i18n";

export type SearchableSelectOption = {
  value: string;
  label: string;
};

export function SearchableSelect({
  value,
  options,
  onChange,
  ariaLabel,
  label,
  placeholder = t("common.searchPlaceholder"),
  disabled = false,
  className,
  emptyText = t("searchable.empty"),
}: {
  value: string;
  options: SearchableSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  emptyText?: string;
}) {
  const id = useId();
  const listboxId = `${id}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const accessibleLabel = ariaLabel ?? label ?? placeholder;
  const selectedOption = options.find((option) => option.value === value);
  const selectedLabel = selectedOption?.label ?? "";

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => (
      option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle)
    ));
  }, [options, query]);

  const closeList = () => {
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
  };

  const openList = () => {
    if (disabled) return;
    setOpen(true);
    setQuery("");
    const selectedIndex = options.findIndex((option) => option.value === value);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : options.length ? 0 : -1);
  };

  const selectOption = (option: SearchableSelectOption) => {
    onChange(option.value);
    closeList();
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeList();
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  const handleInputChange = (nextQuery: string) => {
    setQuery(nextQuery);
    setOpen(true);
    const needle = nextQuery.trim().toLowerCase();
    const nextFiltered = needle
      ? options.filter((option) => (
        option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle)
      ))
      : options;
    setActiveIndex(nextFiltered.length ? 0 : -1);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openList();
        return;
      }
      if (!filtered.length) return;
      setActiveIndex((current) => {
        if (current < 0) return event.key === "ArrowDown" ? 0 : filtered.length - 1;
        if (event.key === "ArrowDown") return Math.min(filtered.length - 1, current + 1);
        return Math.max(0, current - 1);
      });
      return;
    }
    if (event.key === "Enter") {
      if (!open) {
        openList();
        return;
      }
      event.preventDefault();
      const option = activeIndex >= 0 ? filtered[activeIndex] : filtered.length === 1 ? filtered[0] : undefined;
      if (option) selectOption(option);
      return;
    }
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        closeList();
      }
      return;
    }
    if (event.key === "Tab") closeList();
  };

  const displayValue = open ? (query || selectedLabel) : selectedLabel;

  return (
    <div ref={rootRef} className={cn("relative min-w-0", className)}>
      {label ? <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span> : null}
      <div className="relative min-w-0">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-label={accessibleLabel}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined}
          disabled={disabled}
          value={displayValue}
          placeholder={placeholder}
          onFocus={(event) => {
            if (!open) openList();
            event.currentTarget.select();
          }}
          onClick={(event) => {
            if (!open) {
              openList();
              event.currentTarget.select();
            }
          }}
          onChange={(event) => handleInputChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            if (!rootRef.current?.contains(event.relatedTarget as Node | null)) closeList();
          }}
          className={cn(
            "flex h-9 w-full min-w-0 rounded-md border border-input bg-background pl-3 pr-8 text-sm transition-colors",
            "placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
        />
        <Icon
          name={open ? "ChevronUp" : "ChevronDown"}
          className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
      </div>
      {open ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={accessibleLabel}
          className="absolute left-0 right-0 z-50 mt-1 max-h-60 min-w-0 overflow-y-auto overflow-x-hidden rounded-md border border-border bg-background p-1 text-sm shadow-md"
        >
          {filtered.length === 0 ? (
            <li role="presentation" className="px-2 py-1.5 text-xs text-muted-foreground">{emptyText}</li>
          ) : filtered.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={option.value === value}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => selectOption(option)}
              className={cn(
                "cursor-pointer break-words rounded px-2 py-1.5 text-sm",
                index === activeIndex ? "bg-state-hover text-foreground" : "text-foreground",
                option.value === value ? "font-medium" : "",
              )}
            >
              {option.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
