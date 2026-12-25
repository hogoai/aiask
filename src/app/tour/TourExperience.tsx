"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUp, CalendarDays, Check, CheckSquare, FileText, Files, House, LayoutGrid, Plus, Sparkles, StickyNote } from "lucide-react";
import { REGISTRATION_OPEN } from "../../lib/registration";
import { useApplication } from "../ApplicationShell";
import { SizedChart } from "../documents/ChartView";
import SlidesView from "../documents/SlidesView";
import { DAY_PLAN, DECK, EMAIL, EVENTS, EXAMPLES, FILES, NOTES, SALES, TASKS, dateKey, dayFrom, monthDays, type ExampleId, type Priority, type TourTask, type TourView } from "./tour-data";
import styles from "./tour.module.css";

const MENU = [
  { view: "home", label: "Home", icon: House }, { view: "calendar", label: "Calendar", icon: CalendarDays }, { view: "todos", label: "To-do", icon: CheckSquare },
  { view: "inbox", label: "Notes", icon: StickyNote }, { view: "documents", label: "Files", icon: Files }, { view: "workspace", label: "Workspace", icon: LayoutGrid },
] as const;
const PRIORITIES: Record<Priority, string> = { urgent: "Urgent", attention: "Attention", onTrack: "On track" };

const everyMinute = (listener: () => void) => { const timer = window.setInterval(listener, 60_000); return () => window.clearInterval(timer); };
const today = () => dateKey(new Date());
const write = (key: string, options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  new Intl.DateTimeFormat("en", options).format(new Date(`${key}T12:00:00`));

type Shared = { now: string; tasks: TourTask[]; setTasks: (tasks: TourTask[]) => void; open: (view: TourView) => void };

/** AIASK with example content. It never reads or saves anything. */
export default function TourExperience({ initial = "home", view: chosen, onView }: { initial?: TourView; view?: TourView; onView?: (view: TourView) => void }) {
  const { owner } = useApplication();
  // The date of the visitor is only known in the browser.
  const now = useSyncExternalStore(everyMinute, today, () => "");
  const [own, setOwn] = useState<TourView>(initial);
  const [tasks, setTasks] = useState(TASKS);
  const view = chosen ?? own;
  const open = onView ?? setOwn;
  const shared: Shared = { now, tasks, setTasks, open };
  return <div className={styles.tour}>
    <div className={styles.frame}>
      <div className={styles.bar}><strong><Sparkles size={15} aria-hidden="true"/>aiask<i>.</i></strong><span>Example content</span></div>
      <nav className={styles.menu} aria-label="Parts of AIASK">{MENU.map(({ view: item, label, icon: Icon }) =>
        <button type="button" key={item} aria-current={view === item ? "true" : undefined} onClick={() => open(item)}><Icon size={18} aria-hidden="true"/>{label}</button>)}</nav>
      <section className={styles.stage} aria-label={MENU.find(item => item.view === view)?.label}>
        {!now ? null : view === "home" ? <Chat {...shared}/> : view === "calendar" ? <Calendar {...shared}/> : view === "todos" ? <Todos {...shared}/>
          : view === "inbox" ? <Notes {...shared}/> : view === "documents" ? <Library {...shared}/> : <Workspace {...shared}/>}
      </section>
    </div>
    <div className={styles.join}><p>Changes stay on this page and are gone when you reload it.{!owner && !REGISTRATION_OPEN && " New accounts are not open yet."}</p>
      {owner ? <Link href="/home">Open your AIASK <ArrowRight size={16} aria-hidden="true"/></Link>
        : <Link href="/login?next=%2Fhome">{REGISTRATION_OPEN ? "Sign in or create an account" : "Sign in"} <ArrowRight size={16} aria-hidden="true"/></Link>}</div>
  </div>;
}

function Chat({ now, tasks, open }: Shared) {
  const [shown, setShown] = useState<ExampleId[]>([]);
  const [text, setText] = useState("");
  const [refused, setRefused] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = feed.current;
    const last = list?.lastElementChild;
    if (list && last instanceof HTMLElement) list.scrollTop = last.offsetTop;
  }, [shown]);
  const left = EXAMPLES.filter(item => !shown.includes(item.id));
  return <div className={styles.chat}>
    {shown.length === 0 ? <header className={styles.welcome}><h2>Welcome.</h2><p>What would you like to do today?</p></header>
      : <div className={styles.feed} ref={feed} role="log" tabIndex={0} aria-label="Example conversation">{shown.map(id => {
        const item = EXAMPLES.find(entry => entry.id === id)!;
        return <article key={id}><p className={styles.question}>{item.question}</p><div className={styles.answer}><Sparkles size={18} aria-hidden="true"/><div><p>{item.answer}</p>
          {id === "plan" && <ol className={styles.plan}>{DAY_PLAN.map(([time, title]) => <li key={time}><time>{time}</time>{title}</li>)}</ol>}
          {id === "chart" && <div className={styles.card}><strong>Sales by month</strong><SizedChart chart={SALES} language="en" label="Column chart of the example sales from January to April"/></div>}
          {id === "slides" && <div className={styles.card}><SlidesView deck={DECK}/></div>}
          {id === "email" && <dl className={styles.card}><dt>To</dt><dd>{EMAIL.to}</dd><dt>Subject</dt><dd>{EMAIL.subject}</dd><dt>Message</dt><dd className={styles.body}>{EMAIL.body}</dd></dl>}
        </div></div></article>;
      })}</div>}
    {left.length > 0 && <div className={styles.examples} role="group" aria-label="Example questions">{left.map(item =>
      <button type="button" key={item.id} onClick={() => { setShown([...shown, item.id]); setRefused(false); }}>{item.label}</button>)}</div>}
    <form className={styles.box} onSubmit={event => { event.preventDefault(); if (text.trim()) setRefused(true); }}>
      <input aria-label="Message" placeholder="Ask, capture, or share something…" value={text} maxLength={500} onChange={event => { setText(event.target.value); setRefused(false); }}/>
      <button aria-label="Send" disabled={!text.trim()}><ArrowUp size={18} aria-hidden="true"/></button>
    </form>
    {refused && <p className={styles.refused} role="status">Your own questions need an account. This one was not sent. <Link href="/login?next=%2Fhome">Sign in</Link> or try an example.</p>}
    {shown.length === 0 && <div className={styles.day}>
      <button type="button" onClick={() => open("calendar")}><strong>{EVENTS.filter(item => item.day === 0).length}</strong>Events on {write(now, { weekday: "long" })}</button>
      <button type="button" onClick={() => open("todos")}><strong>{tasks.filter(item => !item.done).length}</strong>Open tasks</button>
      <button type="button" onClick={() => open("inbox")}><strong>{NOTES.length}</strong>Notes</button>
    </div>}
  </div>;
}

function Calendar({ now, tasks }: Shared) {
  const [selected, setSelected] = useState(now);
  const [month, setMonth] = useState(() => now.slice(0, 7));
  const [year, index] = [Number(month.slice(0, 4)), Number(month.slice(5)) - 1];
  const turn = (step: number) => setMonth(dateKey(new Date(year, index + step, 1)).slice(0, 7));
  const on = (key: string) => ({ events: EVENTS.filter(item => dayFrom(now, item.day) === key), due: tasks.filter(item => !item.done && dayFrom(now, item.day) === key) });
  const day = on(selected);
  return <>
    <header className={styles.head}><h2>Calendar</h2><div className={styles.turn}><button type="button" aria-label="Previous month" onClick={() => turn(-1)}><ArrowLeft size={16}/></button>
      <strong aria-live="polite">{write(`${month}-01`, { month: "long", year: "numeric" })}</strong><button type="button" aria-label="Next month" onClick={() => turn(1)}><ArrowRight size={16}/></button></div></header>
    <div className={styles.calendar}>
      <div><div className={styles.week} aria-hidden="true">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(name => <span key={name}>{name}</span>)}</div>
        <div className={styles.month}>{monthDays(year, index).map(({ key, day: number, inside }) => {
          const { events, due } = on(key);
          const items = [...events, ...due];
          return <button type="button" key={key} aria-pressed={selected === key} aria-current={key === now ? "date" : undefined} data-outside={!inside || undefined}
            aria-label={`${write(key)}, ${events.length} events, ${due.length} tasks due`} onClick={() => setSelected(key)}>
            <b>{number}</b>{items.slice(0, 2).map((item, at) => <span key={at} data-priority={item.priority}><i/><em>{item.title}</em></span>)}{items.length > 2 && <small>+{items.length - 2}</small>}</button>;
        })}</div></div>
      <aside aria-live="polite"><h3>{write(selected, { weekday: "long", month: "long", day: "numeric" })}</h3>
        {day.events.map(item => <article key={item.title}><time>{item.time}</time><strong>{item.title}</strong><p>{item.detail}</p></article>)}
        {day.due.map(item => <article key={item.id}><time>Task due</time><strong>{item.title}</strong></article>)}
        {day.events.length + day.due.length === 0 && <p>Nothing planned on this day.</p>}</aside>
    </div>
  </>;
}

function Todos({ now, tasks, setTasks }: Shared) {
  const [title, setTitle] = useState("");
  function add(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setTasks([{ id: `own-${tasks.length}`, title: title.trim(), day: 0, priority: "onTrack", done: false }, ...tasks]);
    setTitle("");
  }
  return <>
    <header className={styles.head}><h2>To-do</h2><span role="status">{tasks.filter(item => !item.done).length} open</span></header>
    <form className={styles.box} onSubmit={add}><input aria-label="New task" placeholder="Add a task for today…" value={title} maxLength={120} onChange={event => setTitle(event.target.value)}/>
      <button aria-label="Add task" disabled={!title.trim()}><Plus size={18} aria-hidden="true"/></button></form>
    <ul className={styles.tasks}>{[...tasks].sort((a, b) => Number(a.done) - Number(b.done)).map(item => <li key={item.id} data-done={item.done || undefined}>
      <button type="button" role="checkbox" aria-checked={item.done} aria-label={item.title} onClick={() => setTasks(tasks.map(entry => entry.id === item.id ? { ...entry, done: !entry.done } : entry))}>{item.done && <Check size={15}/>}</button>
      <div><strong>{item.title}</strong><small>{item.done ? "Completed" : item.day === 0 ? "Due today" : `Due ${write(dayFrom(now, item.day))}`}</small></div>
      <span className={styles.tag} data-priority={item.priority}><i/>{PRIORITIES[item.priority]}</span></li>)}</ul>
  </>;
}

function Notes({ now }: Shared) {
  return <><header className={styles.head}><h2>Notes</h2></header>
    <div className={styles.notes}>{NOTES.map(item => <article key={item.title}><small>{item.type} · {write(dayFrom(now, item.day), { month: "short", day: "numeric" })}</small><h3>{item.title}</h3><p>{item.text}</p></article>)}</div>
    <p className={styles.hint}>In your account you can add photos, turn a note into a task, or talk it through with your AI Partner.</p></>;
}

function Library({ now }: Shared) {
  const [selected, setSelected] = useState(0);
  const file = FILES[selected];
  return <><header className={styles.head}><h2>Files</h2></header>
    <div className={styles.library}><ul>{FILES.map((item, index) => <li key={item.title}><button type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>
      <FileText size={19} aria-hidden="true"/><span><strong>{item.title}</strong><small>{item.kind} · {write(dayFrom(now, item.day), { month: "short", day: "numeric" })}</small></span></button></li>)}</ul>
      <aside aria-live="polite"><small><Sparkles size={14} aria-hidden="true"/>{file.made ? "Made in the chat" : "Explained by AIASK"}</small><h3>{file.title}</h3><p>{file.explained}</p></aside></div></>;
}

function Workspace({ now, tasks, open }: Shared) {
  const next = EVENTS.filter(item => item.day >= 0).sort((a, b) => a.day - b.day || a.time.localeCompare(b.time)).slice(0, 3);
  const todo = tasks.filter(item => !item.done).slice(0, 3);
  return <><header className={styles.head}><h2>My Workspace</h2><span>{write(now)}</span></header>
    <div className={styles.workspace}>
      <article><h3>Coming up</h3><ul>{next.map(item => <li key={item.title}><time>{item.day === 0 ? item.time : write(dayFrom(now, item.day), { weekday: "short", day: "numeric" })}</time>{item.title}</li>)}</ul><button type="button" onClick={() => open("calendar")}>Open Calendar</button></article>
      <article><h3>Open tasks</h3>{todo.length ? <ul>{todo.map(item => <li key={item.id}>{item.title}</li>)}</ul> : <p>All done.</p>}<button type="button" onClick={() => open("todos")}>Open To-do</button></article>
      <article><h3>Recent files</h3><ul>{FILES.slice(0, 3).map(item => <li key={item.title}>{item.title}</li>)}</ul><button type="button" onClick={() => open("documents")}>Open Files</button></article>
      <article className={styles.insight}><h3><Sparkles size={16} aria-hidden="true"/>For you</h3><p>The call with the coffee supplier is today. Do you already know which delivery day you want?</p><button type="button" onClick={() => open("home")}>Open the chat</button></article>
    </div></>;
}
