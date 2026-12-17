"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, CalendarDays, Camera, CheckSquare, ChevronRight, CircleUserRound, Files, House, LayoutGrid, Menu, MessageCircle, Paperclip, Plus, SlidersHorizontal, Sparkles, StickyNote, X } from "lucide-react";
import AccountControl from "../AccountControl";
import MarkdownContent from "../partners/MarkdownContent";
import { useWorkspaceAccount } from "../workspace/useWorkspaceAccount";
import { loadCloudIdeas } from "../../lib/workspace/notes-client";
import type { IdeaRecord } from "../../lib/workspace/browser-records";
import { listPrivateDocuments } from "../../lib/documents/client";
import { DOCUMENT_MIME_TYPES, MAX_DOCUMENT_BYTES, supportsDocumentTextExtraction, type DocumentRecord } from "../../lib/documents/types";
import { hasValidSignature } from "../../lib/documents/signature";
import { documentMimeType } from "../../lib/documents/capture";
import { useConversation, type Source } from "./useConversation";
import Overview from "./Overview";

const sources = { notes: "Notes", tasks: "Tasks", calendar: "Calendar", proactive: "Follow-ups" };
const panels = { context: "Context", plan: "Planner", capture: "Capture", account: "Account", menu: "Menu", confirm: "Share with DeepSeek?" };
const prompts = [
  ["Plan today", "Help me plan today around my priorities and available time."],
  ["Choose a next step", "Help me turn my goal into one small next step."],
  ["Review follow-ups", "What needs a follow-up this week?"],
];
const noContext = { notes: false, calendar: false, tasks: false, proactive: false };

export default function Home() {
  const account = useWorkspaceAccount();
  const owner = account.status === "ready" ? account.userId : null;
  const [reset, setReset] = useState(0);
  return <Workspace key={(owner ?? account.status) + reset} owner={owner} loading={account.status === "loading"} reset={() => setReset(n => n + 1)}/>;
}

function Workspace({ owner, loading, reset }: { owner: string | null; loading: boolean; reset: () => void }) {
  const [now, setNow] = useState<Date>();
  const [panel, setPanel] = useState<keyof typeof panels>("menu");
  const [notes, setNotes] = useState<IdeaRecord[] | null>();
  const [files, setFiles] = useState<DocumentRecord[] | null>();
  const [source, setSource] = useState<Source>();
  const [options, setOptions] = useState(noContext);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const chat = useConversation(owner);
  const talking = chat.messages.length > 0;
  const blocked = chat.busy || Boolean(chat.failure) || loading;
  const count = Object.values(options).filter(Boolean).length;
  const name = source instanceof File ? source.name : source?.title;
  useEffect(() => {
    const refresh = () => setNow(new Date());
    const first = window.setTimeout(refresh, 0);
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => {
    if (!owner) return;
    let active = true;
    void loadCloudIdeas(owner).then(data => { if (active) setNotes(data.notes); }).catch(() => { if (active) setNotes(null); });
    return () => { active = false; };
  }, [owner]);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [chat.messages, chat.failure, chat.busy]);

  function open(next: keyof typeof panels) {
    setPanel(next);
    if (next === "context" && owner) {
      void listPrivateDocuments(owner).then(rows => setFiles(rows.filter(row =>
        row.storage_path && supportsDocumentTextExtraction(row.mime_type, row.file_name)))).catch(() => setFiles(null));
    }
    modal.current?.showModal();
  }
  async function choose(file?: File) {
    if (!file) return;
    const type = documentMimeType(file);
    if (!type || !file.size || file.size > MAX_DOCUMENT_BYTES || !supportsDocumentTextExtraction(type, file.name)
      || !await hasValidSignature(file, type).catch(() => false)) {
      setNotice("Choose a JPEG, PNG, WebP, PDF, DOCX or Excel file up to 10 MB.");
      return;
    }
    setSource(file);
    setNotice("");
  }
  function send(confirmed = false) {
    if (blocked || (!text.trim() && !source)) return;
    if (!owner) { open("account"); return; }
    if ((source || count) && !confirmed) { open("confirm"); return; }
    modal.current?.close();
    chat.send(text.trim() || "Explain this file and highlight what needs my attention.", options, source);
    setText("");
    setSource(undefined);
    setOptions(noContext);
    setNotice("");
  }
  function draft(value: string) {
    const next = [text, value].filter(Boolean).join("\n\n");
    if (next.length > chat.limit) { setNotice("This note is too long. Paste a shorter excerpt."); modal.current?.close(); return; }
    setText(next);
    modal.current?.close();
    input.current?.focus();
  }
  const hour = now?.getHours() ?? 0;
  const greeting = hour < 12 ? "Good morning." : hour < 18 ? "Good afternoon." : "Good evening.";
  const navigation = <>
    <button disabled={chat.busy} onClick={reset} aria-current="page"><House/>Home</button>
    <Link href="/?view=inbox"><StickyNote/>Notes</Link>
    <Link href="/?view=documents"><Files/>Files</Link>
    <button onClick={() => open("plan")}><CalendarDays/>Planner</button>
    <Link href="/workspace"><LayoutGrid/>Workspace</Link>
  </>;
  return <div className={"ch" + (talking ? " ch-chat" : "")}>
    <header>
      <Link href="/" className="brand" aria-label="AIASK"><span className="brand-mark"><Sparkles size={17}/></span>aiask<span className="brand-dot">.</span></Link>
      {talking && <button className="ch-new" disabled={chat.busy} onClick={reset}><Plus size={17}/>New conversation</button>}
      <button aria-label="Account" onClick={() => open("account")}><CircleUserRound/></button>
      <button aria-label="Menu" onClick={() => open("menu")}><Menu/></button>
    </header>
    <main>
      {!talking ? <div className="ch-welcome">
        <h1>{now ? greeting : "Welcome."}</h1><p>What would you like to do today?</p>
        <svg viewBox="0 0 160 80" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="87" cy="37" r="22" fill="currentColor" opacity=".14" stroke="none"/>
          <path d="M66 44a22 22 0 1 1 42 0M87 3v5M54 19l6 4m60-4-6 4M50 36h7m60 0h7M66 8l3 5m39-5-3 5"/>
          <path d="M8 62Q43 30 88 53T155 55M71 68q47-40 81-13M26 69q18-15 38-9" />
          <path d="M22 30h12m-6-6v12m108-23h8m-4-4v8"/>
        </svg>
      </div> : <div className="ch-feed" role="log" ref={feed}>
        {chat.messages.map((m, i) => m.role === "user" ? <article key={i} className="ch-user">{m.detail && <small>{m.detail}</small>}{m.content}</article>
          : <article key={i} className="ch-answer"><Sparkles size={19}/><div><MarkdownContent content={m.content}/>
            {m.receipt && <small>{m.receipt}</small>}
            {m.detail && <details><summary>Full response</summary><MarkdownContent content={m.detail}/></details>}</div></article>)}
        {chat.busy && <p role="status">Thinking…</p>}
      </div>}
      {chat.failure && <div className="ch-alert" role="alert">{chat.failure.message}
        <button onClick={chat.failure.retry}>{chat.failure.saveOnly ? "Retry save" : "Retry"}</button>
        {!talking && <button onClick={reset}>Cancel</button>}</div>}
      {!loading && !owner && <Link href="/login?next=%2Fhome">Sign in to use your workspace</Link>}
      {notice && <div role="alert" className="ch-alert">{notice}<button onClick={() => setNotice("")}>Dismiss</button></div>}
      <div className="ch-box">
        {source && <button className="ch-file" onClick={() => setSource(undefined)}><Paperclip size={15}/><span>{name}</span><X size={15}/></button>}
        <textarea aria-label="Message" ref={input} rows={talking ? 2 : 3} maxLength={chat.limit} value={text}
          placeholder="Ask, capture, or share something…" disabled={loading || chat.busy}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
          }}/>
        <div className="ch-tools">
          <input hidden ref={camera} type="file" capture="environment" accept="image/*" onChange={e => { choose(e.target.files?.[0]); e.target.value = ""; }}/>
          <input hidden ref={upload} type="file" accept={DOCUMENT_MIME_TYPES.join(",") + ",.docx,.xls,.xlsx"} onChange={e => { choose(e.target.files?.[0]); e.target.value = ""; }}/>
          <button aria-label="Camera" title="Camera" onClick={() => camera.current?.click()}><Camera/></button>
          <button aria-label="Attach file" title="Attach file" onClick={() => upload.current?.click()}><Paperclip/></button>
          <button aria-label="Context" title="Context" onClick={() => open("context")}><SlidersHorizontal/>{count || null}</button>
          <button className="ch-send" aria-label="Send" disabled={blocked || (!text.trim() && !source)} onClick={() => send()}><ArrowUp/></button>
        </div>
      </div>
      {!talking && <>
        <div className="ch-actions">
          <button onClick={() => open("capture")}><Camera/>Capture</button>
          <button onClick={() => input.current?.focus()}><MessageCircle/>Ask</button>
          <button onClick={() => open("plan")}><CalendarDays/>Plan</button>
        </div>
        {now && !loading && <Overview owner={owner} now={now} notes={notes} busy={blocked || Boolean(text.trim() || source || count)} resume={id => {
          setOptions(noContext); setSource(undefined); setText(""); void chat.resume(id);
        }}/>}
      </>}
    </main>
    <nav aria-label="Primary">{navigation}</nav>
    <dialog ref={modal} aria-labelledby="ch-panel-title">
      <h2 id="ch-panel-title">{panels[panel]}<button aria-label="Close" onClick={() => modal.current?.close()}><X/></button></h2>
      {panel === "account" && <AccountControl/>}
      {panel === "menu" && <><Link href="/partners">AI Partner</Link><Link href="/workspace">My Workspace</Link><Link href="/about">About AIASK</Link></>}
      {panel === "capture" && <>
        <Link href="/?capture=1"><StickyNote/>Quick Capture<ChevronRight/></Link>
        <Link href="/?view=documents&captureDocument=1"><Camera/>Photo, album or file<ChevronRight/></Link>
      </>}
      {panel === "plan" && <>
        <Link href="/?view=calendar"><CalendarDays/>Calendar</Link><Link href="/?view=todos"><CheckSquare/>To-do</Link>
        <small>Start with a prompt</small>
        {prompts.map(([label, value]) => <button key={label} onClick={() => draft(value)}>{label}<ChevronRight/></button>)}
      </>}
      {panel === "context" && <>
        <label>Notes<select value="" onChange={e => { if (e.target.value) draft(e.target.value); }}>
          <option value="">{!owner || notes === null ? "Unavailable" : !notes ? "Loading…" : notes.length ? "Insert note text into message" : "No notes yet"}</option>
          {notes?.map(n => <option key={n.id} value={n.text}>{n.text.slice(0, 65)}</option>)}
        </select></label>
        <label>Documents<select value="" onChange={e => { const doc = files?.find(f => f.id === e.target.value); if (doc) setSource(doc); }}>
          <option value="">{!owner || files === null ? "Unavailable" : !files ? "Loading…" : files.length ? "Attach a private file" : "No files yet"}</option>
          {files?.map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select></label>
        <small>Share summaries with DeepSeek for this message only</small>
        {(Object.keys(sources) as (keyof typeof sources)[]).map(key => <label key={key}>
          <input type="checkbox" disabled={!owner} checked={options[key]} onChange={() => setOptions(old => ({ ...old, [key]: !old[key] }))}/>{sources[key]}
        </label>)}
        <button className="ch-primary" onClick={() => modal.current?.close()}>Done</button>
      </>}
      {panel === "confirm" && <>
        {source && <p>{source instanceof File && "This file will be saved in your private library. "}The image or contents of <strong>{name}</strong> will be shared with DeepSeek. Check for sensitive information first.</p>}
        {!!count && <p>Workspace summaries: {Object.entries(sources).filter(([key]) => options[key as keyof typeof options]).map(([,label]) => label).join(", ")}.</p>}
        <button className="ch-primary" onClick={() => send(true)}>Share and send</button>
        <button onClick={() => modal.current?.close()}>Cancel</button>
      </>}
    </dialog>
  </div>;
}
