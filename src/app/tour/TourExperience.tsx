"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { dateLocales, type AppLocale } from "../../i18n/config";
import { ArrowLeft, ArrowRight, ArrowUp, CalendarDays, Check, CheckSquare, FileText, Files, House, LayoutGrid, Plus, Sparkles, StickyNote } from "lucide-react";
import { REGISTRATION_OPEN } from "../../lib/registration";
import { useApplication } from "../ApplicationShell";
import { SizedChart } from "../documents/ChartView";
import SlidesView from "../documents/SlidesView";
import { tourContent, type TourContent } from "./tour-content";
import { EVENTS, TASKS, dateKey, dayFrom, monthDays, type ExampleId, type TourEvent, type TourTask, type TourView } from "./tour-data";
import styles from "./tour.module.css";

const MENU = [
  { view: "home", label: "shell.home", icon: House }, { view: "calendar", label: "simple.calendarTitle", icon: CalendarDays }, { view: "todos", label: "simple.todosTitle", icon: CheckSquare },
  { view: "inbox", label: "simple.inboxTitle", icon: StickyNote }, { view: "documents", label: "simple.documentsTitle", icon: Files }, { view: "workspace", label: "simple.navWorkspace", icon: LayoutGrid },
] as const;

const everyMinute = (listener: () => void) => { const timer = window.setInterval(listener, 60_000); return () => window.clearInterval(timer); };
const today = () => dateKey(new Date());
const writer = (locale: AppLocale) => (key: string, options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  new Intl.DateTimeFormat(dateLocales[locale], options).format(new Date(`${key}T12:00:00`));

type Shared = {
  now: string; tasks: TourTask[]; setTasks: (tasks: TourTask[]) => void; open: (view: TourView) => void;
  content: TourContent; events: TourEvent[]; write: ReturnType<typeof writer>;
};

/** AIASK with example content. It never reads or saves anything. */
export default function TourExperience({ initial = "home", view: chosen, onView }: { initial?: TourView; view?: TourView; onView?: (view: TourView) => void }) {
  const { owner } = useApplication();
  const t = useTranslations();
  const locale = useLocale();
  const content = tourContent(locale);
  // The date of the visitor is only known in the browser.
  const now = useSyncExternalStore(everyMinute, today, () => "");
  const [own, setOwn] = useState<TourView>(initial);
  const [saved, setTasks] = useState<TourTask[]>(() => TASKS.map(item => ({ ...item, title: "" })));
  const view = chosen ?? own;
  const open = onView ?? setOwn;
  // The example tasks follow a change of language. Tasks added by the visitor keep their own words.
  const tasks = saved.map(item => ({ ...item, title: (content.tasks as Record<string, string>)[item.id] ?? item.title }));
  const events = EVENTS.map(item => ({ ...item, ...content.events[item.id] }));
  const shared: Shared = { now, tasks, setTasks, open, content, events, write: writer(locale) };
  return <div className={styles.tour}>
    <div className={styles.frame}>
      <div className={styles.bar}><strong><Sparkles size={15} aria-hidden="true"/>aiask<i>.</i></strong><span>{t("tour.badge")}</span></div>
      <nav className={styles.menu} aria-label={t("tour.parts")}>{MENU.map(({ view: item, label, icon: Icon }) =>
        <button type="button" key={item} aria-current={view === item ? "true" : undefined} onClick={() => open(item)}><Icon size={18} aria-hidden="true"/>{t(label)}</button>)}</nav>
      <section className={styles.stage} aria-label={t(MENU.find(item => item.view === view)!.label)}>
        {!now ? null : view === "home" ? <Chat {...shared}/> : view === "calendar" ? <Calendar {...shared}/> : view === "todos" ? <Todos {...shared}/>
          : view === "inbox" ? <Notes {...shared}/> : view === "documents" ? <Library {...shared}/> : <Workspace {...shared}/>}
      </section>
    </div>
    <div className={styles.join}><p>{t("tour.gone")}{!owner && !REGISTRATION_OPEN && " " + t("tour.closed")}</p>
      {owner ? <Link href="/home">{t("tour.openOwn")} <ArrowRight size={16} aria-hidden="true"/></Link>
        : <Link href="/login?next=%2Fhome">{t(REGISTRATION_OPEN ? "tour.signUp" : "tour.signIn")} <ArrowRight size={16} aria-hidden="true"/></Link>}</div>
  </div>;
}

function Chat({ now, tasks, open, content, events, write }: Shared) {
  const t = useTranslations();
  const locale = useLocale();
  const [shown, setShown] = useState<ExampleId[]>([]);
  const [text, setText] = useState("");
  const [refused, setRefused] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = feed.current;
    const last = list?.lastElementChild;
    if (list && last instanceof HTMLElement) list.scrollTop = last.offsetTop;
  }, [shown]);
  const left = content.examples.filter(item => !shown.includes(item.id));
  return <div className={styles.chat}>
    {shown.length === 0 ? <header className={styles.welcome}><h2>{t("home.welcome")}</h2><p>{t("home.today")}</p></header>
      : <div className={styles.feed} ref={feed} role="log" tabIndex={0} aria-label={t("tour.conversation")}>{shown.map(id => {
        const item = content.examples.find(entry => entry.id === id)!;
        return <article key={id}><p className={styles.question}>{item.question}</p><div className={styles.answer}><Sparkles size={18} aria-hidden="true"/><div><p>{item.answer}</p>
          {id === "plan" && <ol className={styles.plan}>{content.dayPlan.map(([time, title]) => <li key={time}><time>{time}</time>{title}</li>)}</ol>}
          {id === "chart" && <div className={styles.card}><strong>{t("tour.salesTitle")}</strong><SizedChart chart={content.sales} language={locale} label={t("tour.salesLabel")}/></div>}
          {id === "slides" && <div className={styles.card}><SlidesView deck={content.deck}/></div>}
          {id === "email" && <dl className={styles.card}><dt>{t("email.to")}</dt><dd>{content.email.to}</dd><dt>{t("email.subject")}</dt><dd>{content.email.subject}</dd><dt>{t("email.message")}</dt><dd className={styles.body}>{content.email.body}</dd></dl>}
        </div></div></article>;
      })}</div>}
    {left.length > 0 && <div className={styles.examples} role="group" aria-label={t("tour.questions")}>{left.map(item =>
      <button type="button" key={item.id} onClick={() => { setShown([...shown, item.id]); setRefused(false); }}>{item.label}</button>)}</div>}
    <form className={styles.box} onSubmit={event => { event.preventDefault(); if (text.trim()) setRefused(true); }}>
      <input aria-label={t("home.message")} placeholder={t("home.placeholder")} value={text} maxLength={500} onChange={event => { setText(event.target.value); setRefused(false); }}/>
      <button aria-label={t("home.send")} disabled={!text.trim()}><ArrowUp size={18} aria-hidden="true"/></button>
    </form>
    {refused && <p className={styles.refused} role="status">{t.rich("tour.refused", { link: text => <Link href="/login?next=%2Fhome">{text}</Link> })}</p>}
    {shown.length === 0 && <div className={styles.day}>
      <button type="button" onClick={() => open("calendar")}><strong>{events.filter(item => item.day === 0).length}</strong>{t("tour.eventsOn", { day: write(now, { weekday: "long" }) })}</button>
      <button type="button" onClick={() => open("todos")}><strong>{tasks.filter(item => !item.done).length}</strong>{t("overview.tasks")}</button>
      <button type="button" onClick={() => open("inbox")}><strong>{content.notes.length}</strong>{t("simple.inboxTitle")}</button>
    </div>}
  </div>;
}

function Calendar({ now, tasks, events: all, write }: Shared) {
  const t = useTranslations();
  // 1 January 2024 was a Monday.
  const weekdays = monthDays(2024, 0).slice(0, 7).map(({ key }) => write(key, { weekday: "short" }));
  const [selected, setSelected] = useState(now);
  const [month, setMonth] = useState(() => now.slice(0, 7));
  const [year, index] = [Number(month.slice(0, 4)), Number(month.slice(5)) - 1];
  const turn = (step: number) => setMonth(dateKey(new Date(year, index + step, 1)).slice(0, 7));
  const on = (key: string) => ({ events: all.filter(item => dayFrom(now, item.day) === key), due: tasks.filter(item => !item.done && dayFrom(now, item.day) === key) });
  const day = on(selected);
  return <>
    <header className={styles.head}><h2>{t("simple.calendarTitle")}</h2><div className={styles.turn}><button type="button" aria-label={t("tour.previousMonth")} onClick={() => turn(-1)}><ArrowLeft size={16}/></button>
      <strong aria-live="polite">{write(`${month}-01`, { month: "long", year: "numeric" })}</strong><button type="button" aria-label={t("tour.nextMonth")} onClick={() => turn(1)}><ArrowRight size={16}/></button></div></header>
    <div className={styles.calendar}>
      <div><div className={styles.week} aria-hidden="true">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
        <div className={styles.month}>{monthDays(year, index).map(({ key, day: number, inside }) => {
          const { events, due } = on(key);
          const items = [...events, ...due];
          return <button type="button" key={key} aria-pressed={selected === key} aria-current={key === now ? "date" : undefined} data-outside={!inside || undefined}
            aria-label={t("tour.dayLabel", { date: write(key), events: events.length, tasks: due.length })} onClick={() => setSelected(key)}>
            <b>{number}</b>{items.slice(0, 2).map((item, at) => <span key={at} data-priority={item.priority}><i/><em>{item.title}</em></span>)}{items.length > 2 && <small>+{items.length - 2}</small>}</button>;
        })}</div></div>
      <aside aria-live="polite"><h3>{write(selected, { weekday: "long", month: "long", day: "numeric" })}</h3>
        {day.events.map(item => <article key={item.title}><time>{item.time}</time><strong>{item.title}</strong><p>{item.detail}</p></article>)}
        {day.due.map(item => <article key={item.id}><time>{t("tour.taskDue")}</time><strong>{item.title}</strong></article>)}
        {day.events.length + day.due.length === 0 && <p>{t("tour.nothing")}</p>}</aside>
    </div>
  </>;
}

function Todos({ now, tasks, setTasks, write }: Shared) {
  const t = useTranslations();
  const [title, setTitle] = useState("");
  function add(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setTasks([{ id: `own-${tasks.length}`, title: title.trim(), day: 0, priority: "onTrack", done: false }, ...tasks]);
    setTitle("");
  }
  return <>
    <header className={styles.head}><h2>{t("simple.todosTitle")}</h2><span role="status">{t("tour.open", { count: tasks.filter(item => !item.done).length })}</span></header>
    <form className={styles.box} onSubmit={add}><input aria-label={t("tour.newTask")} placeholder={t("tour.taskPlaceholder")} value={title} maxLength={120} onChange={event => setTitle(event.target.value)}/>
      <button aria-label={t("tour.addTask")} disabled={!title.trim()}><Plus size={18} aria-hidden="true"/></button></form>
    <ul className={styles.tasks}>{[...tasks].sort((a, b) => Number(a.done) - Number(b.done)).map(item => <li key={item.id} data-done={item.done || undefined}>
      <button type="button" role="checkbox" aria-checked={item.done} aria-label={item.title} onClick={() => setTasks(tasks.map(entry => entry.id === item.id ? { ...entry, done: !entry.done } : entry))}>{item.done && <Check size={15}/>}</button>
      <div><strong>{item.title}</strong><small>{item.done ? t("tour.completed") : item.day === 0 ? t("tour.dueToday") : t("tour.dueOn", { date: write(dayFrom(now, item.day)) })}</small></div>
      <span className={styles.tag} data-priority={item.priority}><i/>{t(`tour.${item.priority}`)}</span></li>)}</ul>
  </>;
}

function Notes({ now, content, write }: Shared) {
  const t = useTranslations();
  return <><header className={styles.head}><h2>{t("simple.inboxTitle")}</h2></header>
    <div className={styles.notes}>{content.notes.map(item => <article key={item.title}><small>{item.type} · {write(dayFrom(now, item.day), { month: "short", day: "numeric" })}</small><h3>{item.title}</h3><p>{item.text}</p></article>)}</div>
    <p className={styles.hint}>{t("tour.notesHint")}</p></>;
}

function Library({ now, content, write }: Shared) {
  const t = useTranslations();
  const [selected, setSelected] = useState(0);
  const file = content.files[selected];
  return <><header className={styles.head}><h2>{t("simple.documentsTitle")}</h2></header>
    <div className={styles.library}><ul>{content.files.map((item, index) => <li key={item.title}><button type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>
      <FileText size={19} aria-hidden="true"/><span><strong>{item.title}</strong><small>{item.kind} · {write(dayFrom(now, item.day), { month: "short", day: "numeric" })}</small></span></button></li>)}</ul>
      <aside aria-live="polite"><small><Sparkles size={14} aria-hidden="true"/>{t(file.made ? "tour.made" : "tour.explained")}</small><h3>{file.title}</h3><p>{file.explained}</p></aside></div></>;
}

function Workspace({ now, tasks, open, content, events, write }: Shared) {
  const t = useTranslations();
  const next = events.filter(item => item.day >= 0).sort((a, b) => a.day - b.day || a.time.localeCompare(b.time)).slice(0, 3);
  const todo = tasks.filter(item => !item.done).slice(0, 3);
  return <><header className={styles.head}><h2>{t("simple.workspace")}</h2><span>{write(now)}</span></header>
    <div className={styles.workspace}>
      <article><h3>{t("tour.comingUp")}</h3><ul>{next.map(item => <li key={item.title}><time>{item.day === 0 ? item.time : write(dayFrom(now, item.day), { weekday: "short", day: "numeric" })}</time>{item.title}</li>)}</ul><button type="button" onClick={() => open("calendar")}>{t("tour.openCalendar")}</button></article>
      <article><h3>{t("tour.openTasks")}</h3>{todo.length ? <ul>{todo.map(item => <li key={item.id}>{item.title}</li>)}</ul> : <p>{t("tour.allDone")}</p>}<button type="button" onClick={() => open("todos")}>{t("tour.openTodos")}</button></article>
      <article><h3>{t("tour.recentFiles")}</h3><ul>{content.files.slice(0, 3).map(item => <li key={item.title}>{item.title}</li>)}</ul><button type="button" onClick={() => open("documents")}>{t("tour.openFiles")}</button></article>
      <article className={styles.insight}><h3><Sparkles size={16} aria-hidden="true"/>{t("tour.forYou")}</h3><p>{t("tour.insight")}</p><button type="button" onClick={() => open("home")}>{t("tour.openChat")}</button></article>
    </div></>;
}
