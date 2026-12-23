import { describe, expect, it } from "vitest";
import {
  LOCALES,
  catalogs,
  normalizeLocale,
  overlays,
  translate,
} from "@/lib/i18n";

describe("i18n: English base, ru/es/de/fr/zh/ja dictionaries, fallback", () => {
  it("ships a dictionary for every supported locale", () => {
    expect([...LOCALES]).toEqual(["en", "ru", "es", "de", "fr", "zh", "ja"]);
    for (const locale of LOCALES) {
      expect(catalogs[locale]).toBeTypeOf("object");
    }
  });

  it("uses English as the base language", () => {
    expect(translate("en", "nav.overview")).toBe("Overview");
    expect(translate("en", "settings.title")).toBe("Settings");
  });

  it("translates core navigation in every non-English locale", () => {
    expect(translate("ru", "nav.overview")).toBe("Обзор");
    expect(translate("es", "nav.overview")).toBe("Resumen");
    expect(translate("de", "nav.overview")).toBe("Übersicht");
    expect(translate("fr", "nav.overview")).toBe("Vue d'ensemble");
    expect(translate("zh", "nav.overview")).toBe("概览");
    expect(translate("ja", "nav.overview")).toBe("概要");
  });

  it("falls back to English for keys missing from a locale", () => {
    const key = "nav.overview";
    const saved = overlays.de[key];
    delete overlays.de[key];
    try {
      expect(translate("de", key)).toBe(catalogs.en[key]);
    } finally {
      overlays.de[key] = saved;
    }
  });

  it("only overrides keys that exist in English", () => {
    for (const locale of LOCALES) {
      for (const key of Object.keys(overlays[locale])) {
        const baseKey = key.replace(/\.(zero|one|two|few|many|other)$/u, "");
        expect(catalogs.en).toHaveProperty(baseKey);
      }
    }
  });

  it("translates every English key in every non-English overlay", () => {
    const englishKeys = Object.keys(catalogs.en);
    for (const locale of LOCALES) {
      if (locale === "en") continue;
      const missing = englishKeys.filter((key) => !(key in overlays[locale]));
      expect(missing, `${locale} is missing translations`).toEqual([]);
    }
  });

  it("resolves every locale to the complete English key set", () => {
    const englishKeys = Object.keys(catalogs.en);
    for (const locale of LOCALES) {
      for (const key of englishKeys) expect(catalogs[locale]).toHaveProperty(key);
    }
  });

  it("normalizes unknown locales to English", () => {
    expect(normalizeLocale("de")).toBe("de");
    expect(normalizeLocale("de-DE")).toBe("de");
    expect(normalizeLocale("pt-BR")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
  });

  it("interpolates named parameters and keeps unknown placeholders", () => {
    expect(translate("en", "common.found", { count: 3 })).toBe("Found: 3");
    expect(translate("ru", "common.found", { count: 3 })).toBe("Найдено: 3");
    expect(translate("en", "common.found")).toBe("Found: {count}");
  });
});
