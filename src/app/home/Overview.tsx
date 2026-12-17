import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, CheckSquare, ChevronRight, MessageSquare, Sparkles, StickyNote, X } from "lucide-react";
import { useCloudTasks } from "../../lib/tasks/client";
import { useCloudCalendarEvents } from "../../lib/calendar/client";
import { emptyIdeas, emptyPlanner, localDateKey, type IdeaRecord } from "../../lib/workspace/browser-records";
import { composeUnifiedWorkspaceData, type UnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { buildDailyCheckIn } from "../../lib/workspace/daily-check-in";
import { useProactiveController } from "../workspace/useProactiveController";
import type { ConversationListItem } from "../../lib/ai/conversations";

function Insights({ owner, data, now }: { owner: string; data: UnifiedWorkspaceData; now: Date }) {
  const { view } = useProactiveController(owner, data);
  const [ignored, setIgnored] = useState<string[]>([]);
  const briefing = buildDailyCheckIn(data.records, now);
  const prompts = view?.status === "ready" ? view.insights.map(item => ({
    key: item.caseId, title: item.sourceTitle, detail: item.question.text, href: "/workspace",
  })) : [];
  const daily = briefing.candidates.map(item => ({
    key: item.key, title: item.title, href: "/?view=" + item.source,
    detail: item.family === "calendar" ? "Upcoming event" + (item.time ? " · " + item.time : "")
      : item.kind === "overdue" ? "Past due" : item.kind === "dueToday" ? "Due today"
      : item.kind === "dueSoon" ? "Due " + item.date : "Follow-up needed",
  }));
  const items = [...prompts, ...daily].filter((item, index, all) =>
    all.findIndex(other => other.title === item.title) === index && !ignored.includes(item.key)).slice(0, 3);
  if (!items.length) return null;
  return <section><h2>Proactive insights</h2>
    {items.map(item => <div key={item.key} className="ch-insight">
      <Sparkles size={19}/><Link href={item.href}><strong>{item.title}</strong><small>{item.detail}</small></Link>
      <button aria-label={"Dismiss for now: " + item.title} onClick={() => setIgnored(old => [...old, item.key])}><X size={16}/></button>
    </div>)}
  </section>;
}

export default function Overview({ owner, now, notes, resume, busy }: {
  owner: string | null; now: Date; notes: IdeaRecord[] | null | undefined;
  resume: (id: string) => void; busy: boolean;
}) {
  const tasks = useCloudTasks(owner, Boolean(owner));
  const calendar = useCloudCalendarEvents(owner, Boolean(owner));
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
    { icon: CalendarDays, label: "Today’s events", view: "calendar", status: collections.calendarEvents.status,
      count: collections.calendarEvents.records.filter(e => e.scheduledDate === today).length },
    { icon: CheckSquare, label: "Open tasks", view: "todos", status: collections.tasks.status,
      count: collections.tasks.records.filter(t => t.status === "Open").length },
    { icon: StickyNote, label: "Recent notes", view: "inbox", status: collections.ideas.status,
      count: collections.ideas.records.filter(n => new Date(n.updatedAt || n.createdAt) >= since).length },
  ];
  return <>
    <section><h2>Your day <time>{now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</time></h2>
      <div className="ch-day">{day.map(({ icon: Icon, label, view, status, count }) =>
        <Link key={view} href={"/?view=" + view} title={view === "inbox" ? "Updated in the last 7 days" : label}>
          <div><Icon size={18}/>{status === "ready" ? <strong>{count}</strong> : <small>{status === "loading" ? "Loading…" : "Unavailable"}</small>}</div>
          {label}
        </Link>)}</div>
    </section>
    {owner && <Insights owner={owner} data={data} now={now}/>}
    <section><h2>Continue working</h2>
      {!owner || recent === null ? <p>Conversation history unavailable.</p> : !recent ? <p>Loading conversations…</p>
        : !recent.length ? <p>Your recent conversations will appear here.</p>
        : recent.map(item => <button key={item.id} className="ch-recent" disabled={busy} onClick={() => resume(item.id)}>
          <MessageSquare size={17}/><span>{item.title}</span>
          <time>{new Date(item.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</time><ChevronRight size={15}/>
        </button>)}
    </section>
  </>;
}
