"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { dateLocales } from "../../i18n/config";
import { phrase } from "../../i18n/phrases";
import { ArrowRight, Clock3, MessageCircle, Plus, X } from "lucide-react";
import type { InsightCardModel } from "../../lib/proactive/presentation";

export default function InsightCard({ insight, compact = false, onDiscuss, onAddTask, onLater, onDismiss }: {
  insight: InsightCardModel;
  compact?: boolean;
  onDiscuss: () => void;
  onAddTask?: () => void;
  onLater: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("insight");
  const locale = useLocale();
  const date = insight.date ? new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium" }).format(new Date(insight.date + "T12:00:00")) : null;
  return <article className={"proactive-insight-card" + (compact ? " is-compact" : "")}>
    <div className="proactive-insight-top"><span>{phrase(insight.category, locale)}</span><span>{phrase(insight.source, locale)}{date ? ` · ${date}` : ""}</span></div>
    <h3><Link href={insight.href}>{insight.title}</Link></h3>
    <p>{phrase(insight.detail, locale)}</p>
    <div className="proactive-insight-actions">
      <button type="button" className="proactive-insight-primary" onClick={onDiscuss}><MessageCircle size={15} /> {t("discuss")}</button>
      {onAddTask && <button type="button" onClick={onAddTask}><Plus size={15} /> {t("addTask")}</button>}
      <button type="button" aria-label={t("laterLabel", { title: insight.title })} onClick={onLater}><Clock3 size={15} /> {t("later")}</button>
      <button type="button" aria-label={t("dismissLabel", { title: insight.title })} onClick={onDismiss}><X size={15} /> {t("dismiss")}</button>
      {compact && <Link className="proactive-insight-view" href={insight.href}>{t("record")} <ArrowRight size={14} /></Link>}
    </div>
  </article>;
}
