"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { dateLocales } from "../i18n/config";
import { createClient } from "../lib/supabase/client";
import { isSupabaseConfigured } from "../lib/supabase/config";
import { phrase } from "../i18n/phrases";

type Usage = { enabled: boolean; unlimited: boolean; plan: string; paused: boolean; limit: number; used: number; resetsAt: string };

/** This month's AI points. With `low` it appears only when few points are left. Without the usage tables it stays hidden. */
export default function AIPoints({ low = false }: { low?: boolean }) {
  const t = useTranslations("points");
  const locale = useLocale();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    let active = true;
    const client = createClient();
    void Promise.all([client.rpc("my_ai_usage"), low ? null : client.rpc("admin_status")]).then(([mine, status]) => {
      if (!active) return;
      if (!mine.error && mine.data) setUsage(mine.data as Usage);
      setAdmin(status?.data?.admin === true);
    }).catch(() => { /* Points are extra information. The page works without them. */ });
    return () => { active = false; };
  }, [low]);

  const left = usage ? Math.max(0, usage.limit - usage.used) : 0;
  const reset = usage ? new Date(usage.resetsAt).toLocaleDateString(dateLocales[locale], { day: "numeric", month: "long", timeZone: "UTC" }) : "";
  if (low) {
    if (!usage?.enabled || usage.unlimited || usage.paused || left > usage.limit * 0.2) return null;
    return <p className="app-points-low" role="status">{t("low", { count: left })} {t("reset", { date: reset })} <Link href="/settings">{t("details")}</Link></p>;
  }
  return <>
    {usage?.enabled && <section aria-labelledby="ai-points">
      <h2 id="ai-points">{t("title")}</h2>
      {usage.paused ? <p>{t("paused")}</p>
        : usage.unlimited ? <p>{t("unlimited", { used: usage.used.toLocaleString(locale) })}</p>
          : <><p>{t.rich("left", { b: text => <strong>{text}</strong>, left: left.toLocaleString(locale), limit: usage.limit.toLocaleString(locale), plan: phrase(usage.plan, locale) })}</p>
            <meter min={0} max={usage.limit || 1} value={left} aria-label={t("meter")}/>
            <p>{t("reset", { date: reset })} {t("cost")}</p></>}
    </section>}
    {admin && <p><Link href="/admin">{t("admin")}</Link></p>}
  </>;
}
