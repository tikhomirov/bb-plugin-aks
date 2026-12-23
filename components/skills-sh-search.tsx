import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import type { SkillsShSearchItem } from "../lib/skills-sh";

export type SkillsShSearchResponse = {
  ok: boolean;
  message: string;
  query?: string;
  searchUrl?: string;
  items?: SkillsShSearchItem[];
  result?: unknown;
};

function SearchGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

function CloseGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function ExternalGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-3.5 shrink-0", className)}>
      <path d="M14 5h5v5M19 5l-8 8" />
      <path d="M11 7H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-4" />
    </svg>
  );
}

function CopyGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-3.5 shrink-0", className)}>
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

function CheckGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-3.5 shrink-0", className)}>
      <path d="m5 12 4.5 4.5L19 7" />
    </svg>
  );
}

function AlertGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5h.01" />
    </svg>
  );
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-4 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin"
    />
  );
}

function fallbackSearchUrl(query: string): string {
  return query.trim() ? `https://skills.sh/?q=${encodeURIComponent(query.trim())}` : "https://skills.sh/";
}

export function SkillsShSearchModal({
  initialQuery,
  onSearch,
  onClose,
}: {
  initialQuery: string;
  onSearch: (query: string) => Promise<SkillsShSearchResponse>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<SkillsShSearchItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [searchUrl, setSearchUrl] = useState(() => fallbackSearchUrl(initialQuery));
  const [copied, setCopied] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const lastQuery = useRef(initialQuery.trim());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const runSearch = useCallback((raw: string) => {
    const term = raw.trim();
    if (!term) {
      setError("Введите запрос для поиска на skills.sh.");
      setMessage("");
      setItems(null);
      setCopied(null);
      setSearchUrl(fallbackSearchUrl(""));
      inputRef.current?.focus();
      return;
    }
    lastQuery.current = term;
    const seq = ++requestSeq.current;
    setBusy(true);
    setError(null);
    setMessage("");
    setItems(null);
    setCopied(null);
    setSearchUrl(fallbackSearchUrl(term));
    void onSearch(term).then((result) => {
      if (seq !== requestSeq.current) return;
      if (result.searchUrl) setSearchUrl(result.searchUrl);
      if (!result.ok) {
        setError(result.message || "Не удалось выполнить поиск на skills.sh.");
        setItems([]);
        return;
      }
      const found = result.items ?? [];
      setItems(found);
      setMessage(result.message || (found.length > 0 ? `Найдено на skills.sh: ${found.length}` : "На skills.sh ничего не найдено"));
    }, (cause: unknown) => {
      if (seq !== requestSeq.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setItems([]);
    }).finally(() => {
      if (seq === requestSeq.current) setBusy(false);
    });
  }, [onSearch]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialQuery.trim()) {
      void runSearch(initialQuery);
    } else {
      inputRef.current?.focus();
    }
    return () => {
      requestSeq.current += 1;
      previousFocus?.focus?.();
    };
    // Initial query is intentionally read once when the modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ));
      if (focusable.length === 0) return;
      const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey) {
        if (currentIndex <= 0) {
          event.preventDefault();
          focusable[focusable.length - 1]?.focus();
        }
      } else if (currentIndex === focusable.length - 1 || currentIndex === -1) {
        event.preventDefault();
        focusable[0]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const copyCommand = (command: string, pkg: string) => {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      setError("Буфер обмена недоступен. Скопируйте команду вручную.");
      return;
    }
    void clipboard.writeText(command).then(() => {
      setCopied(pkg);
      setError(null);
    }, () => {
      setError("Не удалось скопировать команду установки.");
    });
  };

  const submitting = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    runSearch(query);
  };

  const hasEmptyResult = !busy && !error && items !== null && items.length === 0;

  return createPortal(
    <div data-bb-plugin="aks">
      <div
        role="presentation"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 backdrop-blur-[2px] sm:p-4"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Поиск на skills.sh"
          className="flex max-h-full w-full max-w-[760px] flex-col overflow-hidden overscroll-contain rounded-2xl border border-border bg-background shadow-2xl"
        >
          <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Skills</span>
                <span aria-hidden="true">/</span>
                <span>skills.sh</span>
              </div>
              <h2 className="mt-1 flex items-center gap-2 text-lg font-semibold leading-tight">
                <span className="flex size-7 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
                  <SearchGlyph className="size-4" />
                </span>
                Поиск навыков на skills.sh
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <a
                href={searchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Открыть на skills.sh
                <ExternalGlyph />
              </a>
              <button
                type="button"
                aria-label="Закрыть"
                title="Закрыть (Esc)"
                onClick={onClose}
                className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CloseGlyph />
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
            <form onSubmit={submitting} className="flex flex-wrap items-center gap-2">
              <label htmlFor="aks-skills-sh-query" className="sr-only">Запрос для поиска на skills.sh</label>
              <div className="relative min-w-[200px] flex-1">
                <SearchGlyph className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  ref={inputRef}
                  id="aks-skills-sh-query"
                  name="skills-sh-query"
                  type="search"
                  autoComplete="off"
                  autoFocus
                  aria-label="Запрос для поиска на skills.sh"
                  aria-invalid={Boolean(error && !query.trim()) || undefined}
                  value={query}
                  disabled={busy}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setError(null);
                  }}
                  placeholder="Например, code review…"
                  className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-3 text-base text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 sm:text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                aria-busy={busy || undefined}
                className="inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-70"
              >
                {busy ? <Spinner /> : <SearchGlyph />}
                Найти
              </button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              Результаты — предложения с skills.sh. Установка не выполняется автоматически: скопируйте команду или откройте страницу навыка.
            </p>

            <div role="status" aria-live="polite" className="mt-3 min-h-5 text-xs text-muted-foreground">
              {busy ? "Ищу на skills.sh…" : message}
            </div>

            {error ? (
              <div
                role="alert"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <AlertGlyph className="mt-0.5" />
                  <span>{error}</span>
                </span>
                {lastQuery.current ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runSearch(lastQuery.current)}
                    className="cursor-pointer rounded-lg border border-destructive/30 bg-background px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
                  >
                    Повторить
                  </button>
                ) : null}
              </div>
            ) : null}

            {busy ? (
              <div className="mt-4 grid gap-2.5" aria-hidden="true">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="rounded-xl border border-border bg-background p-3.5">
                    <div className="h-4 w-1/2 rounded bg-muted motion-safe:animate-pulse" />
                    <div className="mt-2 h-3 w-1/3 rounded bg-muted/70 motion-safe:animate-pulse" />
                    <div className="mt-3 h-7 w-full rounded-lg bg-muted/60 motion-safe:animate-pulse" />
                  </div>
                ))}
              </div>
            ) : null}

            {hasEmptyResult ? (
              <div className="mt-4 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-6 text-center">
                <div className="mx-auto flex size-10 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
                  <SearchGlyph className="size-4" />
                </div>
                <p className="mt-2.5 text-sm font-medium text-foreground">Ничего не найдено</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Попробуйте другой запрос или откройте поиск на сайте skills.sh.
                </p>
              </div>
            ) : null}

            {!busy && items && items.length > 0 ? (
              <div className="mt-4 grid gap-2.5">
                {items.map((item) => (
                  <article key={item.package} className="rounded-xl border border-border bg-background p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all font-mono text-sm font-medium text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {item.package}
                        </a>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {item.installs ? <span>{`${item.installs} установок`}</span> : null}
                          {item.installs ? <span aria-hidden="true">·</span> : null}
                          <span className="break-all">{item.repository}</span>
                        </div>
                      </div>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Открыть ${item.package} на skills.sh`}
                        className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Открыть
                        <ExternalGlyph />
                      </a>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                        {item.installCommand}
                      </code>
                      <button
                        type="button"
                        aria-label={`Копировать команду установки ${item.package}`}
                        onClick={() => copyCommand(item.installCommand, item.package)}
                        className="inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {copied === item.package ? <CheckGlyph className="text-emerald-600 dark:text-emerald-400" /> : <CopyGlyph />}
                        {copied === item.package ? "Скопировано" : "Копировать"}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
