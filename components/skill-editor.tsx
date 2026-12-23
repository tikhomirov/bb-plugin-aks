import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export type SkillEditorMode = "new" | "edit";

export type SkillEditorValue = {
  name: string;
  description: string;
  body: string;
  projectId: string;
};

export type SkillEditorProject = {
  id: string;
  name: string;
  bbProjectId?: string | null;
};

export type SkillEditorMeta = {
  status?: string | null;
  scope?: string | null;
  usageCount?: number | null;
  updatedAt?: number | null;
  projectName?: string | null;
};

type Template = {
  id: string;
  title: string;
  hint: string;
  description: string;
  body: string;
};

const TEMPLATES: Template[] = [
  {
    id: "review",
    title: "Код-ревью",
    hint: "Проверка изменений перед коммитом или PR",
    description: "Use when reviewing code changes for bugs, regressions, and missing tests.",
    body: [
      "## Когда применять",
      "Используйте, когда нужно проверить изменения перед коммитом или PR.",
      "",
      "## Порядок действий",
      "1. Прочитайте описание задачи и просмотрите дифф целиком.",
      "2. Проверьте граничные случаи, обработку ошибок и обратную совместимость.",
      "3. Убедитесь, что изменения покрыты тестами, и запустите нужные проверки.",
      "4. Перечислите найденные проблемы по важности и дайте конкретные рекомендации.",
      "",
      "## Результат",
      "Краткий отчёт: блокеры, замечания и что именно было проверено.",
    ].join("\n"),
  },
  {
    id: "debug",
    title: "Отладка",
    hint: "Поиск причины ошибки или падающего теста",
    description: "Use when investigating a bug, failing test, or unexpected behavior.",
    body: [
      "## Когда применять",
      "Используйте при воспроизведении ошибки, падении теста или неожиданном поведении.",
      "",
      "## Порядок действий",
      "1. Сформулируйте ожидаемое и фактическое поведение.",
      "2. Соберите минимальный воспроизводимый пример и логи.",
      "3. Проверяйте гипотезы по одной, фиксируя результат каждой проверки.",
      "4. Исправьте причину, добавьте регрессионный тест и прогоните проверки.",
      "",
      "## Результат",
      "Причина, исправление и тест, который не позволит ошибке вернуться.",
    ].join("\n"),
  },
  {
    id: "docs",
    title: "Документация",
    hint: "Обновление README, гайдов и описаний команд",
    description: "Use when updating README, guides, or API documentation.",
    body: [
      "## Когда применять",
      "Используйте, когда изменился публичный контракт, команда или пользовательский сценарий.",
      "",
      "## Порядок действий",
      "1. Найдите все места, где упоминается изменившееся поведение.",
      "2. Обновите примеры и команды так, чтобы их можно было скопировать.",
      "3. Проверьте ссылки, скриншоты и формулировки на актуальность.",
      "4. Пройдите инструкцию глазами нового пользователя.",
      "",
      "## Результат",
      "Документация совпадает с фактическим поведением продукта.",
    ].join("\n"),
  },
];

type GlyphName =
  | "alert"
  | "bold"
  | "bulb"
  | "check"
  | "close"
  | "code"
  | "edit"
  | "expand"
  | "eye"
  | "file"
  | "heading"
  | "list"
  | "save"
  | "sparkles";

const GLYPHS: Record<GlyphName, ReactNode> = {
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5h.01" />
    </>
  ),
  bold: <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7V5Zm0 7h7a3.5 3.5 0 0 1 0 7H7v-7Z" />,
  bulb: (
    <>
      <path d="M9 18h6M10 21h4" />
      <path d="M8.5 14.5a6 6 0 1 1 7 0c-.8.6-1.5 1.4-1.5 2.5h-4c0-1.1-.7-1.9-1.5-2.5Z" />
    </>
  ),
  check: <path d="m5 12 4.5 4.5L19 7" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  code: <path d="m8 9-4 3 4 3M16 9l4 3-4 3M13.5 6l-3 12" />,
  edit: (
    <>
      <path d="M4 20h4l10.5-10.5-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  expand: <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />,
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  heading: <path d="M6 5v14M18 5v14M6 12h12" />,
  list: (
    <>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  save: (
    <>
      <path d="M5 3h11l3 3v15H5V3Z" />
      <path d="M8 3v6h8V3M8 21v-7h8v7" />
    </>
  ),
  sparkles: (
    <>
      <path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z" />
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />
    </>
  ),
};

function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
    >
      {GLYPHS[name]}
    </svg>
  );
}

const FIELD_CLASS = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";

const MONO_FIELD_CLASS = "font-mono text-[13px] leading-6";

function formatUpdatedAt(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(value);
}

function usageWord(value: number): string {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return "использование";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "использования";
  return "использований";
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-${index++}`} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      nodes.push(
        <code key={`${keyPrefix}-${index++}`} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.92em]">
          {token.slice(1, -1)}
        </code>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function MarkdownPreview({ body }: { body: string }) {
  const blocks = useMemo(() => {
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    const result: ReactNode[] = [];
    let index = 0;
    let key = 0;
    const isBlockStart = (line: string) => (
      /^#{1,4}\s+/.test(line)
      || /^\s*[-*]\s+/.test(line)
      || /^\s*\d+\.\s+/.test(line)
      || line.trim().startsWith("```")
    );
    while (index < lines.length) {
      const line = lines[index] ?? "";
      if (!line.trim()) {
        index += 1;
        continue;
      }
      if (line.trim().startsWith("```")) {
        const code: string[] = [];
        index += 1;
        while (index < lines.length && !(lines[index] ?? "").trim().startsWith("```")) {
          code.push(lines[index] ?? "");
          index += 1;
        }
        if (index < lines.length) index += 1;
        result.push(
          <pre key={key++} className="my-3 overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-5">
            <code>{code.join("\n")}</code>
          </pre>,
        );
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const level = heading[1]?.length ?? 1;
        const text = heading[2] ?? "";
        const className = level === 1
          ? "mt-4 mb-2 text-xl font-semibold first:mt-0"
          : level === 2
            ? "mt-4 mb-2 text-lg font-semibold first:mt-0"
            : level === 3
              ? "mt-3 mb-1.5 text-base font-semibold first:mt-0"
              : "mt-3 mb-1 text-sm font-semibold first:mt-0";
        result.push(
          <div key={key++} role="heading" aria-level={level} className={className}>
            {renderInline(text, `h-${key}`)}
          </div>,
        );
        index += 1;
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        const items: string[] = [];
        while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? "")) {
          items.push((lines[index] ?? "").replace(/^\s*[-*]\s+/, ""));
          index += 1;
        }
        result.push(
          <ul key={key++} className="my-2 list-disc space-y-1.5 pl-5">
            {items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item, `ul-${key}-${itemIndex}`)}</li>)}
          </ul>,
        );
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index] ?? "")) {
          items.push((lines[index] ?? "").replace(/^\s*\d+\.\s+/, ""));
          index += 1;
        }
        result.push(
          <ol key={key++} className="my-2 list-decimal space-y-1.5 pl-5">
            {items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item, `ol-${key}-${itemIndex}`)}</li>)}
          </ol>,
        );
        continue;
      }
      const paragraph: string[] = [line];
      index += 1;
      while (index < lines.length && (lines[index] ?? "").trim() && !isBlockStart(lines[index] ?? "")) {
        paragraph.push(lines[index] ?? "");
        index += 1;
      }
      result.push(
        <p key={key++} className="my-2 leading-relaxed">
          {renderInline(paragraph.join(" "), `p-${key}`)}
        </p>,
      );
    }
    return result;
  }, [body]);

  return (
    <div className="min-h-[320px] px-4 py-3 text-sm text-foreground md:min-h-[380px]">
      {blocks.length > 0 ? blocks : (
        <p className="text-sm text-muted-foreground">
          Здесь появится предпросмотр навыка: заголовки, списки, команды и примеры кода.
        </p>
      )}
    </div>
  );
}

function CheckItem({ ok, soft, children }: { ok: boolean; soft?: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-xs">
      <span
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
          ok
            ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            : soft
              ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
              : "border-border bg-muted text-muted-foreground",
        )}
      >
        {ok ? <Glyph name="check" className="size-2.5" /> : null}
      </span>
      <span className={ok ? "text-foreground" : "text-muted-foreground"}>{children}</span>
    </li>
  );
}

export function SkillEditorModal({
  mode,
  meta,
  initial,
  projects,
  onSave,
  onSuccess,
  onClose,
}: {
  mode: SkillEditorMode;
  meta?: SkillEditorMeta | null;
  initial: SkillEditorValue;
  projects: SkillEditorProject[];
  onSave: (value: SkillEditorValue) => Promise<{ ok: boolean; message: string }>;
  onSuccess: (message: string) => void;
  onClose: () => void;
}) {
  const projectOptions = useMemo(
    () => projects.filter((project) => Boolean(project.bbProjectId)),
    [projects],
  );
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [body, setBody] = useState(initial.body);
  const [projectId, setProjectId] = useState(initial.projectId);
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyId = useId();
  const descriptionId = useId();
  const nameId = useId();

  const isNew = mode === "new";
  const targetProject = projectOptions.find((project) => project.bbProjectId === projectId) ?? null;
  const nameMax = projectId ? 200 : 80;
  const descriptionMax = projectId ? 1000 : 180;
  const bodyMax = projectId ? 20000 : 8000;
  const dirty = name !== initial.name
    || description !== initial.description
    || body !== initial.body
    || projectId !== initial.projectId;
  const canSave = !saving
    && dirty
    && name.trim().length > 0
    && name.trim().length <= nameMax
    && description.trim().length > 0
    && description.trim().length <= descriptionMax
    && body.trim().length > 0
    && body.trim().length <= bodyMax;
  const nameLooksUnusual = name.trim().length > 0 && !/^[a-z0-9][a-z0-9._-]*$/.test(name.trim());
  const bodyChars = body.trim().length;
  const linesCount = body ? body.split(/\r?\n/).length : 0;
  const checks = [
    { ok: name.trim().length > 0, soft: false, label: "Имя навыка заполнено" },
    { ok: description.trim().length >= 10, soft: false, label: "Понятно, когда открывать навык" },
    { ok: bodyChars >= 40, soft: true, label: "Процедура описана подробно (от 40 символов)" },
  ];
  const completeCount = checks.filter((check) => check.ok).length;
  const completeness = Math.round((completeCount / checks.length) * 100);
  const shortcutModifier = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "")
    ? "⌘"
    : "Ctrl";

  const requestClose = useCallback(() => {
    if (saving) return;
    if (confirmDiscard) {
      setConfirmDiscard(false);
      return;
    }
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [confirmDiscard, dirty, onClose, saving]);

  const submit = useCallback(() => {
    if (!canSave || saving) return;
    setSaving(true);
    setSaveError(null);
    void onSave({
      name: name.trim(),
      description: description.trim(),
      body: body.trim(),
      projectId,
    }).then((result) => {
      if (result.ok) {
        onSuccess(result.message);
        return;
      }
      setSaveError(result.message || "Не удалось сохранить навык");
    }, (cause: unknown) => {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setSaving(false));
  }, [body, canSave, description, name, onSave, onSuccess, projectId, saving]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!confirmDiscard) submit();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]):not([readonly]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => !element.closest(".hidden"));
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
  }, [confirmDiscard, requestClose, submit]);

  const updateDescription = (value: string) => {
    setDescription(value);
    setSaveError(null);
  };
  const updateBody = (value: string) => {
    setBody(value);
    setSaveError(null);
  };
  const updateName = (value: string) => {
    setName(value);
    setSaveError(null);
  };

  const insertMarkdown = (before: string, after = "", placeholder = "текст") => {
    const node = bodyRef.current;
    const start = node && typeof node.selectionStart === "number" ? node.selectionStart : body.length;
    const end = node && typeof node.selectionEnd === "number" ? node.selectionEnd : body.length;
    const selected = body.slice(start, end) || placeholder;
    const next = `${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`;
    updateBody(next);
    setTab("edit");
    const selectionStart = start + before.length;
    const selectionEnd = selectionStart + selected.length;
    window.setTimeout(() => {
      const current = bodyRef.current;
      if (!current) return;
      current.focus();
      current.setSelectionRange?.(selectionStart, selectionEnd);
    }, 0);
  };

  const applyTemplate = (template: Template) => {
    setDescription(template.description);
    setBody(template.body);
    setTab("edit");
    setSaveError(null);
  };

  const scopeBadge = mode === "edit"
    ? meta?.scope === "project" ? (meta.projectName ?? "Проект") : "Глобально"
    : targetProject ? targetProject.name : "Глобально";
  const statusLabel = meta?.status === "draft" ? "Черновик" : meta?.status === "active" ? "Активен" : null;
  const ariaTitle = mode === "edit" ? `Редактор Skills · ${initial.name}` : "Новый Skill";

  return createPortal(
    <div data-bb-plugin="aks">
      <div
        role="presentation"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 backdrop-blur-[2px] sm:p-4"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) requestClose();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={ariaTitle}
          className={cn(
            "flex h-full w-full flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl",
            expanded ? "max-h-full max-w-none" : "max-h-[900px] max-w-[1120px]",
          )}
        >
          <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <Glyph name="sparkles" className="size-3.5 text-primary" />
                  Skills
                </span>
                <span aria-hidden="true">/</span>
                <span>{isNew ? "Новый навык" : "Редактор навыка"}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold leading-tight">
                  {isNew ? "Новый Skill" : "Редактор навыка"}
                </h2>
                {!isNew ? (
                  <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                    {initial.name}
                  </span>
                ) : null}
                <span className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground">
                  {scopeBadge}
                </span>
                {statusLabel ? (
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                      meta?.status === "draft"
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                    )}
                  >
                    {statusLabel}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-label={expanded ? "Свернуть редактор" : "Развернуть редактор"}
                title={expanded ? "Свернуть редактор" : "Развернуть на весь экран"}
                onClick={() => setExpanded((current) => !current)}
                className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Glyph name="expand" className={cn("size-4", expanded && "rotate-180")} />
              </button>
              <button
                type="button"
                aria-label="Закрыть"
                title="Закрыть (Esc)"
                onClick={requestClose}
                className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Glyph name="close" className="size-4" />
              </button>
            </div>
          </header>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
            <main className="min-w-0 p-5 sm:p-6 md:flex-1 md:overflow-y-auto">
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_230px]">
                <div className="min-w-0">
                  <label htmlFor={nameId} className="block">
                    <span className="flex items-center justify-between gap-2 text-sm font-medium">
                      <span>Имя (slug)</span>
                      <span className={cn("font-mono text-[11px] tabular-nums", name.length > nameMax ? "text-destructive" : "text-muted-foreground")}>
                        {name.length} / {nameMax}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {isNew
                        ? "Короткое уникальное имя: строчные латинские буквы, цифры, дефис или подчёркивание."
                        : "Имя существующего навыка нельзя изменить, чтобы не сломать ссылки на него."}
                    </span>
                    <input
                      id={nameId}
                      aria-label="Имя навыка"
                      value={name}
                      readOnly={!isNew}
                      autoFocus={isNew}
                      maxLength={nameMax}
                      onChange={(event) => updateName(event.target.value)}
                      placeholder="release-check"
                      className={cn(
                        FIELD_CLASS,
                        MONO_FIELD_CLASS,
                        "mt-2",
                        !isNew && "cursor-default bg-muted/50 text-muted-foreground focus-visible:border-border focus-visible:ring-0",
                      )}
                    />
                  </label>
                  {nameLooksUnusual ? (
                    <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">
                      Обычно имя пишут строчными латинскими буквами, цифрами и дефисом — например, release-check.
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0">
                  <span className="block text-sm font-medium">Область</span>
                  {isNew ? (
                    <>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Глобально или в одном проекте BB.
                      </span>
                      <select
                        aria-label="Область навыка"
                        value={projectId}
                        disabled={saving}
                        onChange={(event) => {
                          setProjectId(event.target.value);
                          setSaveError(null);
                        }}
                        className={cn(FIELD_CLASS, "mt-2 cursor-pointer")}
                      >
                        <option value="">Глобально</option>
                        {projectOptions.map((project) => (
                          <option key={project.id} value={project.bbProjectId ?? ""}>{project.name}</option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {meta?.scope === "project" ? "Проектный навык" : "Общий каталог AKS"}
                      </span>
                      <div className="mt-2 flex min-h-10 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                        <Glyph name="file" className="size-4" />
                        <span className="min-w-0 truncate">{scopeBadge}</span>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <label htmlFor={descriptionId} className="mt-5 block">
                <span className="flex items-center justify-between gap-2 text-sm font-medium">
                  <span>Когда использовать</span>
                  <span className={cn("font-mono text-[11px] tabular-nums", description.length > descriptionMax ? "text-destructive" : description.length > descriptionMax * 0.9 ? "text-amber-600 dark:text-amber-300" : "text-muted-foreground")}>
                    {description.length} / {descriptionMax}
                  </span>
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Одно-два предложения о ситуации, в которой агент должен вспомнить этот навык. Начните с «Use when…».
                </span>
                <input
                  id={descriptionId}
                  aria-label="Когда использовать"
                  value={description}
                  autoFocus={!isNew}
                  maxLength={descriptionMax}
                  onChange={(event) => updateDescription(event.target.value)}
                  placeholder="Use when preparing a project release."
                  className={cn(FIELD_CLASS, "mt-2")}
                />
              </label>

              <div className="mt-5">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <label htmlFor={bodyId} className="text-sm font-medium">Процедура</label>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Пошаговая инструкция для агента. Поддерживается Markdown: заголовки, списки, команды и блоки кода.
                    </p>
                  </div>
                  <div className="inline-flex shrink-0 rounded-lg border border-border bg-muted/40 p-0.5">
                    <button
                      type="button"
                      aria-pressed={tab === "edit"}
                      onClick={() => setTab("edit")}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        tab === "edit" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Glyph name="edit" className="size-3.5" />
                      Редактор
                    </button>
                    <button
                      type="button"
                      aria-pressed={tab === "preview"}
                      onClick={() => setTab("preview")}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        tab === "preview" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Glyph name="eye" className="size-3.5" />
                      Предпросмотр
                    </button>
                  </div>
                </div>

                <div className="mt-2 overflow-hidden rounded-xl border border-border bg-background focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/60">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-3 py-2">
                    {tab === "edit" ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          aria-label="Добавить заголовок"
                          title="Заголовок раздела"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMarkdown("## ", "\n", "Заголовок раздела")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Glyph name="heading" className="size-3.5" />
                          H2
                        </button>
                        <button
                          type="button"
                          aria-label="Добавить жирный текст"
                          title="Жирный текст"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMarkdown("**", "**", "важно")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Glyph name="bold" className="size-3.5" />
                          Жирный
                        </button>
                        <button
                          type="button"
                          aria-label="Добавить список"
                          title="Маркированный список"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMarkdown("- ", "\n", "Пункт списка")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Glyph name="list" className="size-3.5" />
                          Список
                        </button>
                        <button
                          type="button"
                          aria-label="Добавить блок кода"
                          title="Блок кода"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertMarkdown("\n```\n", "\n```\n", "команда")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Glyph name="code" className="size-3.5" />
                          Код
                        </button>
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Glyph name="eye" className="size-3.5" />
                        Так навык увидят агенты после публикации
                      </span>
                    )}
                    <span className="text-[11px] text-muted-foreground">Markdown</span>
                  </div>

                  <div className={cn(tab !== "edit" && "hidden")}>
                    <textarea
                      ref={bodyRef}
                      id={bodyId}
                      aria-label="Процедура навыка"
                      value={body}
                      maxLength={bodyMax}
                      spellCheck={false}
                      onChange={(event) => updateBody(event.target.value)}
                      placeholder={"## Порядок действий\n1. Проверьте условие.\n2. Выполните команду `npm test`.\n3. Опишите результат."}
                      className="block min-h-[320px] w-full resize-y border-0 bg-background px-4 py-3 font-mono text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:ring-0 md:min-h-[380px]"
                    />
                  </div>
                  {tab === "preview" ? (
                    <div className="rounded-none border-0 bg-background">
                      <div className="border-b border-border bg-muted/15 px-4 py-3">
                        <div className="break-all font-mono text-sm font-medium text-foreground">
                          {name.trim() || "skill-name"}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {description.trim() || "Описание появится здесь"}
                        </p>
                      </div>
                      <MarkdownPreview body={body} />
                    </div>
                  ) : null}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {linesCount} строк · {body.length} / {bodyMax} символов
                  </span>
                  <span className={bodyChars >= 40 ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}>
                    {bodyChars >= 40
                      ? "Процедура достаточно подробная"
                      : `Ещё ${Math.max(0, 40 - bodyChars)} симв. до рекомендуемого минимума`}
                  </span>
                </div>
              </div>
            </main>

            <aside className="shrink-0 border-t border-border bg-muted/20 p-5 md:w-[300px] md:overflow-y-auto md:border-l md:border-t-0">
              <div className="space-y-4">
                {!isNew && meta ? (
                  <section className="rounded-xl border border-border bg-background p-3.5">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      О навыке
                    </h3>
                    <dl className="mt-2.5 grid gap-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">Использований</dt>
                        <dd className="font-medium tabular-nums">
                          {`${formatNumber(meta.usageCount ?? 0)} ${usageWord(meta.usageCount ?? 0)} за 30 дней`}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">Обновлён</dt>
                        <dd className="font-medium">{formatUpdatedAt(meta.updatedAt)}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">Статус</dt>
                        <dd className="font-medium">{statusLabel ?? "—"}</dd>
                      </div>
                    </dl>
                    <p className="mt-2.5 border-t border-border pt-2.5 text-[11px] leading-4 text-muted-foreground">
                      Изменения сохраняются как черновик. Опубликуйте навык в списке, чтобы он стал доступен агентам.
                    </p>
                  </section>
                ) : null}

                {isNew ? (
                  <section className="rounded-xl border border-border bg-background p-3.5">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Glyph name="file" className="size-3.5 text-primary" />
                      Быстрый старт
                    </h3>
                    <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                      Готовая основа процедуры — её можно сразу дополнить под задачу.
                    </p>
                    <div className="mt-2.5 grid gap-1.5">
                      {TEMPLATES.map((template) => (
                        <button
                          key={template.id}
                          type="button"
                          onClick={() => applyTemplate(template)}
                          className="group w-full cursor-pointer rounded-lg border border-border bg-background px-2.5 py-2 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="block text-xs font-medium text-foreground group-hover:text-primary">
                            {template.title}
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                            {template.hint}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="rounded-xl border border-border bg-background p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">Готовность</h3>
                    <span className="text-[11px] tabular-nums text-muted-foreground">{completeness}%</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        completeness === 100 ? "bg-emerald-500" : "bg-primary",
                      )}
                      style={{ width: `${completeness}%` }}
                    />
                  </div>
                  <ul className="mt-3 grid gap-2">
                    {checks.map((check) => (
                      <CheckItem key={check.label} ok={check.ok} soft={check.soft}>
                        {check.label}
                      </CheckItem>
                    ))}
                  </ul>
                </section>

                <section className="rounded-xl border border-primary/15 bg-primary/5 p-3.5">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Glyph name="bulb" className="size-3.5 text-primary" />
                    Подсказки
                  </h3>
                  <ul className="mt-2 space-y-2 text-[11px] leading-4 text-muted-foreground">
                    <li>Триггер в «Когда использовать» помогает роутеру выбрать навык среди остальных.</li>
                    <li>Пишите процедуру шагами: что проверить, какие команды запустить и как убедиться в результате.</li>
                    <li>Несохранённый черновик не попадёт к агентам до публикации в списке.</li>
                  </ul>
                </section>

                <section className="rounded-xl border border-border bg-background p-3.5">
                  <h3 className="text-xs font-semibold text-foreground">Горячие клавиши</h3>
                  <div className="mt-2 grid gap-1.5 text-[11px] text-muted-foreground">
                    <div className="flex items-center justify-between gap-2">
                      <span>Сохранить</span>
                      <kbd className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                        {shortcutModifier} + S
                      </kbd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>Закрыть</span>
                      <kbd className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                        Esc
                      </kbd>
                    </div>
                  </div>
                </section>
              </div>
            </aside>
          </div>

          <footer className="shrink-0 border-t border-border bg-background px-5 py-3 sm:px-6">
            {confirmDiscard ? (
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                <div>
                  <b className="block text-sm">Закрыть без сохранения?</b>
                  <span>Изменения в навыке ещё не сохранены.</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDiscard(false)}
                    className="cursor-pointer rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Остаться
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="cursor-pointer rounded-lg border border-amber-600/40 bg-amber-600/15 px-2.5 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-600/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-100"
                  >
                    Закрыть без сохранения
                  </button>
                </div>
              </div>
            ) : null}
            {saveError ? (
              <p
                role="alert"
                className="mb-2.5 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                <Glyph name="alert" className="mt-0.5 size-4" />
                <span>{saveError}</span>
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 text-[11px] text-muted-foreground">
                {dirty ? (
                  <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                    <span className="size-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                    Есть несохранённые изменения
                  </span>
                ) : (
                  <span>Изменений нет</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={requestClose}
                  className="cursor-pointer rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={submit}
                  title={`Сохранить (${shortcutModifier}+S)`}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
                >
                  <Glyph name="save" className="size-4" />
                  {saving ? "Сохранение…" : "Сохранить"}
                </button>
              </div>
            </div>
          </footer>
        </div>
      </div>
    </div>,
    document.body,
  );
}
