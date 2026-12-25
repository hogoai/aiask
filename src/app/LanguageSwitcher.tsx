"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { appLocales, isAppLocale, localeCookie, localeKey, localeNames, type AppLocale } from "../i18n/config";
import { createClient } from "../lib/supabase/client";
import { isSupabaseConfigured } from "../lib/supabase/config";
import "./language-switcher.css";

function remember(locale: AppLocale) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${localeCookie}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

/** Shows the language names in their own language. The choice also goes to the account of a signed-in user. */
export default function LanguageSwitcher({ owner = null }: { owner?: string | null }) {
  const t = useTranslations("language");
  const locale = useLocale();
  const router = useRouter();
  const [unsaved, setUnsaved] = useState(false);
  async function choose(next: AppLocale) {
    if (next === locale) return;
    remember(next);
    router.refresh();
    if (!owner || !isSupabaseConfigured()) return;
    const saved = await createClient().auth.updateUser({ data: { [localeKey]: next } }).then(result => !result.error, () => false);
    setUnsaved(!saved);
  }
  return <span className="language-switcher">
    <span role="group" aria-label={t("label")}>{appLocales.map(item =>
      <button type="button" key={item} lang={item} aria-pressed={item === locale} onClick={() => void choose(item)}>{localeNames[item]}</button>)}</span>
    {unsaved && <small role="status">{t("unsaved")}</small>}
  </span>;
}

/** After signing in on another device, the page changes to the language kept in the account. */
export function AccountLanguage({ owner }: { owner: string }) {
  const locale = useLocale();
  const router = useRouter();
  useEffect(() => {
    let active = true;
    void createClient().auth.getUser().then(({ data }) => {
      const saved: unknown = data.user?.user_metadata?.[localeKey];
      if (!active || data.user?.id !== owner || !isAppLocale(saved) || saved === locale) return;
      remember(saved);
      router.refresh();
    }).catch(() => { /* The page keeps the language of this browser. */ });
    return () => { active = false; };
    // Once per sign-in. Later changes come from the switcher.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner]);
  return null;
}
