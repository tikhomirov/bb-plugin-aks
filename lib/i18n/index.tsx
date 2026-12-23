import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { en, type CatalogKey, type MessageKey } from "./messages/en";
import { ru } from "./messages/ru";
import { es } from "./messages/es";
import { de } from "./messages/de";
import { fr } from "./messages/fr";
import { zh } from "./messages/zh";
import { ja } from "./messages/ja";

export const LOCALES = ["en", "ru", "es", "de", "fr", "zh", "ja"] as const;
export type Locale = (typeof LOCALES)[number];

/** Native names of the supported interface languages. */
export const LOCALE_LABELS: Record<Locale, string> = {
  en: "English",
  ru: "Русский",
  es: "Español",
  de: "Deutsch",
  fr: "Français",
  zh: "中文",
  ja: "日本語",
};

/**
 * English is the base catalog. Every other locale is an overlay on top of it:
 * missing keys fall back to English.
 */
export const overlays: Record<Locale, Partial<Record<CatalogKey, string>>> = {
  en,
  ru,
  es,
  de,
  fr,
  zh,
  ja,
};

function resolveOverlay(locale: Locale): Record<string, string> {
  return { ...en, ...overlays[locale] };
}

/** Fully resolved dictionaries: every locale exposes the complete English key set. */
export const catalogs: Record<Locale, Record<string, string>> = Object.fromEntries(
  LOCALES.map((locale) => [locale, resolveOverlay(locale)]),
) as Record<Locale, Record<string, string>>;

export type TranslateParams = Record<string, string | number>;

export function normalizeLocale(value: unknown): Locale {
  if (typeof value !== "string") return "en";
  const base = value.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return (LOCALES as readonly string[]).includes(base) ? (base as Locale) : "en";
}

let currentLocale: Locale = "en";
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return currentLocale;
}

/** Set the active locale without notifying subscribers (used during render). */
export function applyLocale(locale: unknown): Locale {
  currentLocale = normalizeLocale(locale);
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  if (currentLocale === locale) return;
  currentLocale = locale;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function interpolate(message: string, params?: TranslateParams): string {
  if (!params) return message;
  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

function lookup(locale: Locale, key: string): string | undefined {
  return overlays[locale]?.[key as CatalogKey] ?? en[key as MessageKey];
}

/**
 * Resolve a message for a locale with English fallback.
 * When `params.count` is a number, a plural variant `key.<category>`
 * (Intl.PluralRules) is preferred over the plain key.
 */
export function translate(locale: Locale, key: MessageKey, params?: TranslateParams): string {
  const target = normalizeLocale(locale);
  let message: string | undefined;
  if (params && typeof params.count === "number") {
    try {
      const category = new Intl.PluralRules(target).select(params.count);
      message = lookup(target, `${key}.${category}`) ?? lookup(target, `${key}.other`);
    } catch {
      // Intl.PluralRules can be unavailable in exotic runtimes: use the plain key.
    }
  }
  message ??= lookup(target, key) ?? key;
  return interpolate(message, params);
}

/** Translate with the currently active locale (see I18nProvider). */
export function t(key: MessageKey, params?: TranslateParams): string {
  return translate(currentLocale, key, params);
}

export function useI18n(): {
  locale: Locale;
  t: (key: MessageKey, params?: TranslateParams) => string;
} {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale);
  const translateFn = useCallback(
    (key: MessageKey, params?: TranslateParams) => translate(locale, key, params),
    [locale],
  );
  return { locale, t: translateFn };
}

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  // Set synchronously so children of this render already see the locale;
  // the effect notifies other subscribers (app shell, native settings).
  currentLocale = normalizeLocale(locale);
  useEffect(() => {
    setLocale(normalizeLocale(locale));
  }, [locale]);
  return <>{children}</>;
}

export type { CatalogKey, MessageKey };
