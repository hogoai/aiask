export const appLocales = ["en", "de", "zh"] as const;
export type AppLocale = (typeof appLocales)[number];
export const defaultLocale: AppLocale = "en";
export const localeNames: Record<AppLocale, string> = { en: "English", de: "Deutsch", zh: "中文" };
/** The names used in instructions for the AI. */
export const languageInstructions: Record<AppLocale, string> = { en: "English", de: "German, addressing the user with Sie", zh: "Simplified Chinese" };
/** Written dates. English keeps the day first, as used in Europe. */
export const dateLocales: Record<AppLocale, string> = { en: "en-GB", de: "de-DE", zh: "zh-CN" };
/** A saved YYYY-MM-DD date as it is written in the language; anything else stays as it is. */
export function writtenDate(date: string, locale: AppLocale): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date + "T12:00:00Z"))
    ? new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium", timeZone: "UTC" }).format(new Date(date + "T12:00:00Z")) : date;
}
export const localeCookie = "aiask_locale";
/** Name of the choice in the user's own account data. */
export const localeKey = "ui_locale";
// Translation-layer default only; existing Calendar/Reminder date logic is unchanged.
export const translationTimeZone = "UTC";

export function isAppLocale(value: unknown): value is AppLocale {
  return appLocales.includes(value as AppLocale);
}

/** The visitor's own choice, otherwise the first browser language AIASK has. */
export function pickLocale(chosen: string | undefined, accepted: string | null): AppLocale {
  if (isAppLocale(chosen)) return chosen;
  const wanted = (accepted ?? "").slice(0, 500).split(",").map((entry, index) => {
    const [tag, ...options] = entry.trim().toLowerCase().split(";");
    const quality = options.map(option => /^\s*q=([\d.]+)\s*$/.exec(option)?.[1]).find(Boolean);
    return { language: tag.split("-")[0], quality: quality === undefined ? 1 : Number(quality) || 0, index };
  }).filter(entry => entry.quality > 0).sort((a, b) => b.quality - a.quality || a.index - b.index);
  return wanted.map(entry => entry.language).find(isAppLocale) ?? defaultLocale;
}
