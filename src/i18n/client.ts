"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { AppLocale } from "./config";
import { phrase } from "./phrases";

/** The texts of the interface: `tx` for a key, `say` for an English sentence from the server or shared code. */
export function useInterfaceText() {
  const tx = useTranslations();
  const locale = useLocale() as AppLocale;
  const say = useCallback((text: string) => phrase(text, locale), [locale]);
  return { tx, say, locale };
}
export type InterfaceText = ReturnType<typeof useInterfaceText>;
