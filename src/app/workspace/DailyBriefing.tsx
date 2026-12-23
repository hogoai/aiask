"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { formatClockTime } from "../../lib/calendar/clock-time";
import type { UnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { buildWorkspaceBriefing, recordedDailyAnswers, type BriefingItem } from "../../lib/workspace/daily-check-in";
import { useDailyCheckInStore } from "./useDailyCheckInStore";
import "./daily-check-in.css";

export default function DailyBriefing({ data }: { data: UnifiedWorkspaceData }) {
  const t = useTranslations("dailyCheckIn");
  if (data.mode === "signed_out") return <p role="alert">{t("scopeUnavailable")}</p>;
  return <ScopedBriefing key={data.ownerId ?? "demo"} data={data}/>;
}

function ScopedBriefing({ data }: { data: UnifiedWorkspaceData }) {
  const { ownerId: userId, collections, mode } = data;
  const { tasks, calendarEvents, ideas } = collections;
  const cloud = mode === "cloud";
  const t = useTranslations("dailyCheckIn");
  const locale = useLocale();
  const { state, storageError, mutate } = useDailyCheckInStore(userId);
  const [now, setNow] = useState(() => new Date());
  const briefing = useMemo(() => buildWorkspaceBriefing(data, now), [data, now]);
  const answers = useMemo(() => recordedDailyAnswers(state), [state]);
  const allowed = cloud || (state?.localDataAllowed ?? (userId === null));
  const calendar = { label: "Calendar", status: calendarEvents.status };
  const todos = { label: "To-do", status: tasks.status };
  const sources = [calendar, todos, { label: "Notes", status: ideas.status }];
  const failed = sources.filter(item => item.status !== "ready" && item.status !== "loading");
  const loading = sources.filter(item => item.status === "loading");
  function empty(relevant: Readonly<typeof sources>) {
    if (relevant.some(source => failed.includes(source))) return "Records may be missing.";
    return relevant.some(source => loading.includes(source)) ? t("loading") : t("emptyGroup");
  }
  const onlyOverdueFollowUps = briefing.followUps.length > 0 && briefing.followUps.every(item => item.kind === "overdue");
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setNow(new Date()); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); window.clearInterval(timer); };
  }, []);
  const formatDate = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(value + "T12:00:00"));
  function list(items: BriefingItem[]) {
    return <ul>{items.map(item => {
      const title = item.relatedTitles?.length ? new Intl.ListFormat(locale).format([item.title, ...item.relatedTitles]) : item.title;
      const date = item.date && formatDate(item.date);
      const time = item.time && formatClockTime(item.time, new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }));
      return <li key={item.key}><Link href={`/?view=${item.source}`}><strong>{title}</strong></Link>
        <small>{[item.kind && t(`types.${item.kind}`), t(`sources.${item.source}`), date && (item.dateMeaning === "lastUpdate" ? t("lastUpdate", { date }) : date), time].filter(Boolean).join(" · ")}</small>
        {item.sourceDocumentId && <small><Link href={`/?view=documents&documentId=${encodeURIComponent(item.sourceDocumentId)}`}>Open source document</Link></small>}</li>;
    })}</ul>;
  }
  const groups = [
    { id: "dueToday", items: briefing.dueToday, sources: [todos] },
    { id: "important", items: briefing.scheduled, sources: [calendar] },
    { id: "dueSoon", items: briefing.dueSoon, sources: [calendar, todos] },
    { id: "followUps", items: briefing.followUps, sources },
  ] as const;
  return <section className="workspace-panel daily-check-in" aria-labelledby="daily-briefing-title">
    <div className="daily-check-in-heading"><div className="daily-check-in-icon"><CalendarDays size={19} aria-hidden="true" /></div><div><h2 id="daily-briefing-title">{t("title")}</h2><p><time dateTime={briefing.today}>{formatDate(briefing.today)}</time> · {cloud ? "Cloud workspace" : t("localBadge")}</p></div></div>
    {!allowed ? <div className="daily-check-in-access"><p>{t(!state && !storageError ? "loading" : "localAccess")}</p>
      {state && <button className="daily-action primary" type="button" onClick={() => void mutate(current => current.localDataAllowed ? current : { ...current, localDataAllowed: true })}>{t("allowLocal")}</button>}</div>
      : <>
        {loading.length > 0 && <p className="daily-check-in-note" role="status">Loading {loading.map(item => item.label).join(" and ")}…</p>}
        {failed.length > 0 && <p className="daily-check-in-note" role="alert">Could not load {failed.map(item => item.label).join(" and ")}. This briefing is incomplete.</p>}
        <div className="daily-check-in-groups">{groups.map(group => <div className="daily-check-in-group" key={group.id}><h3>{group.id === "followUps" && onlyOverdueFollowUps ? t("groups.overdueTasks") : t(`groups.${group.id}`)}</h3>
          {group.items.length ? list(group.items) : <p>{empty(group.sources)}</p>}
        </div>)}</div>
        {answers.length > 0 && <LegacyCheckInReplies answers={answers} locale={locale} />}
      </>}
    {storageError && <p className="daily-check-in-note" role="alert">{t("storageError")}</p>}
  </section>;
}

/** Read-only history: no migration, model call, old reminder activation, or original-record mutation. */
export function LegacyCheckInReplies({ answers, locale = "en" }: { answers: ReturnType<typeof recordedDailyAnswers>; locale?: string }) {
  const [limit, setLimit] = useState(5);
  return <details className="daily-question-history"><summary>Earlier check-in replies ({answers.length})</summary>
    <p>These replies are kept as read-only history. New questions and follow-up are managed in Proactive Insights.</p>
    <ol>{answers.slice(0, limit).map(answer => <li key={answer.key}><small><time dateTime={new Date(answer.at).toISOString()}>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(answer.at)}</time></small><p>{answer.text}</p></li>)}</ol>
    {answers.length > limit && <button type="button" className="daily-action" onClick={() => setLimit(value => value + 5)}>Show older replies</button>}
  </details>;
}
