import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { dateLocales } from "../../i18n/config";
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, CheckSquare, ChevronRight, MessageSquare, StickyNote } from "lucide-react";
import { useApplication } from "../ApplicationShell";
import { useCloudCalendarEvents } from "../../lib/calendar/client";
import { emptyIdeas, emptyPlanner, localDateKey, type IdeaRecord } from "../../lib/workspace/browser-records";
import { composeUnifiedWorkspaceData, type UnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { useProactiveController } from "../workspace/useProactiveController";
import { selectInsightPreview } from "../../lib/proactive/presentation";
import InsightCard from "../workspace/InsightCard";
import "../workspace/proactive-insights.css";
import type { ConversationListItem } from "../../lib/ai/conversations";

function Insights({ owner, data, now, discuss }: { owner: string; data: UnifiedWorkspaceData; now: Date; discuss: (prompt: string) => void }) {
  const t = useTranslations("overview");
  const { controller, view, busy, run } = useProactiveController(owner, data);
  if (view?.status !== "ready") return null;
  const { cards, hasMore } = selectInsightPreview(view.state, view.sourceViews, now, 3);
  if (!cards.length) return null;
  return <section className="ch-for-you" aria-labelledby="ch-for-you-title">
    <div className="ch-for-you-heading"><h2 id="ch-for-you-title">{t("forYou")}</h2>{hasMore && <Link href="/workspace">{t("allInsights")}</Link>}</div>
    <div className="proactive-insight-list">{cards.map(card => {
      const item = view.state.cases.find(entry => entry.id === card.caseId)!;
      const about = { title: card.title, on: card.date ? t("on", { date: card.date }) : "" };
      const addTask = () => discuss(t("askTask", about));
      const prompt = card.trigger === "calendar_prepare"
        ? t("askPrepare", about)
        : card.trigger === "calendar_conflict" ? t("askConflict", about)
          : card.trigger === "idea_opportunity" ? t("askIdea", about)
            : t("askReview", about);
      return <InsightCard key={card.caseId} insight={card} compact onDiscuss={() => discuss(prompt)}
        onAddTask={card.trigger === "calendar_prepare" ? addTask : undefined}
        onLater={() => void run(token => controller.dispatch(token, { type: "snooze", caseId: item.id,
          until: new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString() }), t("laterToday"))}
        onDismiss={() => void run(token => controller.dispatch(token, { type: "dismiss", caseId: item.id }), t("dismissed"))} />;
    })}</div>
    {busy && <small role="status">{t("savingInsight")}</small>}
  </section>;
}

export default function Overview({ owner, now, notes, resume, busy, discuss }: {
  owner: string | null; now: Date; notes: IdeaRecord[] | null | undefined;
  resume: (id: string) => void; busy: boolean; discuss: (prompt: string) => void;
}) {
  const t = useTranslations("overview");
  const home = useTranslations("home");
  const locale = useLocale();
  const { tasks } = useApplication();
  const calendar = useCloudCalendarEvents(owner, Boolean(owner));
  const reloadTasks = tasks.reload;
  const reloadCalendar = calendar.reload;
  useEffect(() => {
    if (!owner) return;
    const refresh = () => {
      if (document.hidden) return;
      void reloadTasks();
      void reloadCalendar();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); window.clearInterval(timer); };
  }, [owner, reloadCalendar, reloadTasks]);
  const [recent, setRecent] = useState<ConversationListItem[] | null>();
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    void fetch("/api/ai/conversations", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error();
        const { conversations } = await response.json();
        if (!Array.isArray(conversations)) throw new Error();
        if (!controller.signal.aborted) setRecent(conversations.slice(0, 3));
      }).catch(() => { if (!controller.signal.aborted) setRecent(null); });
    return () => controller.abort();
  }, [owner]);
  const data = useMemo(() => composeUnifiedWorkspaceData({
    ownerId: owner, cloudEnabled: true,
    localRecords: { ideas: { data: emptyIdeas, incomplete: true }, planner: { data: emptyPlanner, incomplete: true } },
    tasks: { ownerId: tasks.ownerId, loading: tasks.loading, error: tasks.error, records: tasks.tasks },
    calendarEvents: { ownerId: calendar.ownerId, loading: calendar.loading, error: calendar.error, records: calendar.events },
    ideas: { ownerId: owner, records: notes ?? [], loading: notes === undefined, error: notes === null ? "Unavailable" : undefined },
  }), [owner, tasks.tasks, tasks.ownerId, tasks.loading, tasks.error, calendar.events, calendar.ownerId, calendar.loading, calendar.error, notes]);
  const collections = data.collections;
  const today = localDateKey(now);
  const since = new Date(now);
  since.setDate(since.getDate() - 7);
  const day = [
    { icon: CalendarDays, label: t("events"), view: "calendar", status: collections.calendarEvents.status,
      count: collections.calendarEvents.records.filter(e => e.scheduledDate === today).length },
    { icon: CheckSquare, label: t("tasks"), view: "todos", status: collections.tasks.status,
      count: collections.tasks.records.filter(t => t.status === "Open").length },
    { icon: StickyNote, label: t("notes"), view: "inbox", status: collections.ideas.status,
      count: collections.ideas.records.filter(n => new Date(n.updatedAt || n.createdAt) >= since).length },
  ];
  return <>
    <section><h2>{t("day")} <time>{now.toLocaleDateString(dateLocales[locale], { weekday: "short", month: "short", day: "numeric" })}</time></h2>
      <div className="ch-day">{day.map(({ icon: Icon, label, view, status, count }) =>
        <Link key={view} href={"/?view=" + view} title={view === "inbox" ? t("week") : label}>
          <div><Icon size={18}/>{status === "ready" ? <strong>{count}</strong> : <small>{home(status === "loading" ? "loading" : "unavailable")}</small>}</div>
          {label}
        </Link>)}</div>
    </section>
    {owner && <Insights owner={owner} data={data} now={now} discuss={discuss}/>}
    <section><h2>{t("continue")}{Boolean(recent?.length) && <Link className="ch-manage" href="/workspace?tab=conversations">{t("all")}</Link>}</h2>
      {!owner || recent === null ? <p>{t("historyUnavailable")}</p> : !recent ? <p>{t("historyLoading")}</p>
        : !recent.length ? <p>{t("historyEmpty")}</p>
        : recent.map(item => <button key={item.id} className="ch-recent" disabled={busy} onClick={() => resume(item.id)}>
          <MessageSquare size={17}/><span>{item.title}</span>
          <time>{new Date(item.updatedAt).toLocaleDateString(dateLocales[locale], { month: "short", day: "numeric" })}</time><ChevronRight size={15}/>
        </button>)}
    </section>
  </>;
}
