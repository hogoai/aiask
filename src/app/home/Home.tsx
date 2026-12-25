"use client";

import AIDataAccess from "../AIDataAccess";
import AIPoints from "../AIPoints";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PlanCard from "./PlanCard";
import SpreadsheetExportCard from "./SpreadsheetExportCard";
import WordDocumentCard from "./WordDocumentCard";
import SlideDeckCard from "./SlideDeckCard";
import AnalysisCard from "./AnalysisCard";
import EmailDraftCard from "./EmailDraftCard";
import { spreadsheetUIEnabled } from "../../lib/ai/experimental-features";
import Link from "next/link";
import { ArrowUp, CalendarDays, Camera, CheckSquare, ChevronRight, MessageCircle, Paperclip, SlidersHorizontal, Sparkles, StickyNote, X } from "lucide-react";
import { useApplication, useHomeDraft } from "../ApplicationShell";
import MarkdownContent from "../partners/MarkdownContent";
import { loadCloudIdeas } from "../../lib/workspace/notes-client";
import type { IdeaRecord } from "../../lib/workspace/browser-records";
import { listPrivateDocuments } from "../../lib/documents/client";
import { DOCUMENT_MIME_TYPES, MAX_DOCUMENT_BYTES, supportsDocumentTextExtraction, type DocumentRecord } from "../../lib/documents/types";
import { hasValidSignature } from "../../lib/documents/signature";
import { documentMimeType } from "../../lib/documents/capture";
import { addAttachments, MAX_ATTACHED_FILES } from "../../lib/documents/attachments";
import type { Source } from "./useConversation";
import Overview from "./Overview";

const panels = { context: "Context", plan: "Planner", capture: "Capture", confirm: "Share with DeepSeek?" };
const prompts = [
  ["Plan today", "Help me plan today around my priorities and available time."],
  ["Choose a next step", "Help me turn my goal into one small next step."],
  ["Review follow-ups", "What needs a follow-up this week?"],
];

const sourceName = (source: Source) => source instanceof File ? source.name : source.title;
const TOO_MANY = `You can add up to ${MAX_ATTACHED_FILES} files to one message. Send these first, then add the rest.`;

export default function Home() {
  const { owner, account, tasks } = useApplication();
  const router = useRouter();
  const loading = account.status === "loading";
  const { chat, text, setText, sources, setSources } = useHomeDraft();
  const [now, setNow] = useState<Date>();
  const [panel, setPanel] = useState<keyof typeof panels>("context");
  const [notes, setNotes] = useState<IdeaRecord[] | null>();
  const [files, setFiles] = useState<DocumentRecord[] | null>();
  const [notice, setNotice] = useState("");
  const [photographing, setPhotographing] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const documentHandoff = useRef("");
  const conversationHandoff = useRef("");
  const noteHandoff = useRef("");
  const failedDraft = useRef<{ text: string; sources: Source[]; messageCount: number } | undefined>(undefined);
  const talking = chat.messages.length > 0;
  const blocked = chat.busy || Boolean(chat.failure) || loading;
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
    if (!owner) return;
    const documentId = new URLSearchParams(window.location.search).get("documentId");
    if (!documentId || documentHandoff.current === documentId) return;
    documentHandoff.current = documentId;
    let active = true;
    void listPrivateDocuments(owner).then(documents => {
      if (!active) return;
      const selected = documents.find(document => document.id === documentId && document.storage_path);
      if (!selected) {
        setNotice("That file is no longer available in your private library.");
      } else {
        const { list, left } = addAttachments(sources, [selected]);
        setSources(list);
        if (left) setNotice(TOO_MANY);
        setText(current => current.trim() ? current : "Explain this document and help me identify practical next steps.");
      }
      router.replace("/home");
    }).catch(() => {
      if (active) {
        setNotice("Your private file could not be loaded. Reopen it from Files and try again.");
        router.replace("/home");
      }
    });
    return () => { active = false; };
  }, [owner, router, sources, setSources, setText]);
  useEffect(() => {
    if (!owner || chat.busy) return;
    const conversationId = new URLSearchParams(window.location.search).get("conversationId");
    if (!conversationId || conversationHandoff.current === conversationId) return;
    conversationHandoff.current = conversationId;
    void chat.resume(conversationId);
    router.replace("/home");
  }, [owner, router, chat]);
  useEffect(() => {
    if (!owner || notes === undefined || chat.busy) return;
    const noteId = new URLSearchParams(window.location.search).get("ideaId");
    if (!noteId) { noteHandoff.current = ""; return; }
    if (noteHandoff.current === noteId) return;
    const timer = window.setTimeout(() => {
      noteHandoff.current = noteId;
      const note = notes?.find(item => item.id === noteId);
      if (!note) setNotice("That note could not be loaded. Reopen it from Notes and try again.");
      else {
        // A note starts its own conversation, unless a reply still waits to be saved. Nothing is sent before the user presses Send.
        if (!chat.failure) chat.reset();
        const limit = chat.failure ? chat.limit : 4000;
        const next = text.includes(note.text) ? text : [text.trim(), note.text].filter(Boolean).join("\n\n");
        setText(next.slice(0, limit));
        if (next.length > limit) setNotice("This note is long, so only the first part was added. Check your message before you send it.");
        input.current?.focus();
      }
      router.replace("/home");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [owner, router, chat, notes, text, setText]);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [chat.messages.length, chat.failure, chat.busy]);
  useEffect(() => {
    const draft = chat.failure?.draft;
    if (draft) {
      failedDraft.current = { text: draft.text, sources: draft.sources, messageCount: chat.messages.length };
      setText(current => current || draft.text);
      setSources(current => current.length ? current : draft.sources);
      return;
    }
    const restored = failedDraft.current;
    if (!restored || chat.busy || chat.messages.length <= restored.messageCount) return;
    setText(current => current === restored.text ? "" : current);
    setSources(current => current === restored.sources ? [] : current);
    failedDraft.current = undefined;
  }, [chat.failure, chat.busy, chat.messages.length, setSources, setText]);

  useLayoutEffect(() => {
    const field = input.current;
    const list = feed.current;
    if (!field) return;
    const resize = () => {
      const pinned = list && list.scrollHeight - list.scrollTop - list.clientHeight < 48;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
      if (pinned) list.scrollTop = list.scrollHeight;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [text, talking, sources]);

  function open(next: keyof typeof panels) {
    setPanel(next);
    if (next === "context" && owner) {
      void listPrivateDocuments(owner).then(rows => setFiles(rows.filter(row =>
        row.storage_path && supportsDocumentTextExtraction(row.mime_type, row.file_name)))).catch(() => setFiles(null));
    }
    modal.current?.showModal();
  }
  function attach(added: Source[], problem = "") {
    const { list, left } = addAttachments(sources, added);
    setSources(list);
    setNotice([problem, left ? TOO_MANY : ""].filter(Boolean).join(" "));
  }
  async function choose(picked: File[], fromCamera = false) {
    if (!picked.length) return;
    const checked = await Promise.all(picked.map(async file => {
      const type = documentMimeType(file);
      return Boolean(type && file.size && file.size <= MAX_DOCUMENT_BYTES && supportsDocumentTextExtraction(type, file.name)
        && await hasValidSignature(file, type).catch(() => false));
    }));
    const refused = picked.filter((_, index) => !checked[index]).map(file => file.name);
    setPhotographing(fromCamera);
    attach(picked.filter((_, index) => checked[index]), refused.length
      ? `${picked.length > 1 ? `Not added: ${refused.join(", ")}. ` : ""}Choose a JPEG, PNG, WebP, PDF, DOCX or Excel file up to 10 MB.` : "");
  }
  function send(confirmed = false) {
    if (loading || chat.busy || (!text.trim() && !sources.length)) return;
    if (!owner) { setNotice("Sign in to send a message."); return; }
    if (sources.length && !confirmed) { open("confirm"); return; }
    modal.current?.close();
    failedDraft.current = undefined;
    chat.send(text.trim() || (sources.length > 1 ? "Explain these files and highlight what needs my attention." : "Explain this file and highlight what needs my attention."), sources);
    setText("");
    setSources([]);
    setPhotographing(false);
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
  return <div className={"ch" + (talking ? " ch-chat" : "")}>
    <AIDataAccess/>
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
            {m.sourceDocuments && <small className="ch-source">Sources: {m.sourceDocuments.map((source, index) => <span key={source.id}>
              {index > 0 ? " · " : ""}<Link href={`/?view=documents&documentId=${encodeURIComponent(source.id)}`}>{source.title}</Link>
            </span>)}</small>}
            {m.plan && <PlanCard plan={m.plan} update={plan => chat.updatePlan(m.plan!.id, plan)}
              save={() => void chat.savePlan(m.plan!, tasks)}/>}
            {spreadsheetUIEnabled() && m.spreadsheetPreview && m.spreadsheetConversationId && <SpreadsheetExportCard preview={m.spreadsheetPreview} conversationId={m.spreadsheetConversationId}/>}
            {m.wordDocument && <WordDocumentCard document={m.wordDocument}/>}
            {m.dataAnalysis && <AnalysisCard key={m.dataAnalysis.artifact.id} analysis={m.dataAnalysis}/>}
            {m.slideDeck && <SlideDeckCard key={m.slideDeck.artifact.id} deck={m.slideDeck}/>}
            {m.emailDraft && <EmailDraftCard key={m.emailDraft.draft.id} draft={m.emailDraft} replaced={chat.messages.slice(i + 1).some(later => (later.emailDraft?.draft.version ?? 0) > m.emailDraft!.draft.version)} account={account.status === "ready" ? account.email : undefined} update={chat.updateEmail}/>}
            {m.receipt && <small>{m.receipt}</small>}
            {m.detail && <details><summary>More details</summary><MarkdownContent content={m.detail}/></details>}</div></article>)}
        {chat.busy && <p role="status">{chat.progress ?? "Thinking…"}</p>}
      </div>}
      {chat.failure && <div className="ch-alert" role="alert">{chat.failure.message}
        {chat.failure.retry && <button onClick={chat.failure.retry}>{chat.failure.saveOnly ? "Retry save" : "Retry"}</button>}
        <button onClick={chat.dismissFailure}>Dismiss</button></div>}
      {!loading && !owner && <Link href="/login?next=%2Fhome">Sign in to use your workspace</Link>}
      {notice && <div role="alert" className="ch-alert">{notice}<button onClick={() => setNotice("")}>Dismiss</button></div>}
      {owner && !chat.busy && <AIPoints key={chat.messages.length} low/>}
      <div className="ch-box">
        {sources.length > 0 && <div className="ch-files" role="group" aria-label={`Attached files, ${sources.length} of ${MAX_ATTACHED_FILES}`}>
          {sources.map(source => <button key={source instanceof File ? source.name : source.id} className="ch-file" aria-label={`Remove ${sourceName(source)}`} title={`Remove ${sourceName(source)}`}
            onClick={() => { setSources(sources.filter(item => item !== source)); setNotice(""); }}><Paperclip size={15}/><span>{sourceName(source)}</span><X size={15}/></button>)}
          {photographing && sources.length < MAX_ATTACHED_FILES && <button className="ch-file ch-file-more" onClick={() => camera.current?.click()}><Camera size={15}/><span>Take another photo</span></button>}
        </div>}
        <textarea aria-label="Message" ref={input} rows={talking ? 1 : 2} maxLength={chat.limit} value={text}
          placeholder="Ask, capture, or share something…" disabled={loading || chat.busy}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
          }}/>
        <div className="ch-tools">
          <input hidden ref={camera} type="file" capture="environment" accept="image/*" onChange={e => { void choose([...e.target.files ?? []], true); e.target.value = ""; }}/>
          <input hidden ref={upload} type="file" multiple accept={DOCUMENT_MIME_TYPES.join(",") + ",.docx,.xls,.xlsx"} onChange={e => { void choose([...e.target.files ?? []]); e.target.value = ""; }}/>
          <button aria-label="Camera" title="Camera" onClick={() => camera.current?.click()}><Camera/></button>
          <button aria-label="Attach files" title="Attach files" onClick={() => upload.current?.click()}><Paperclip/></button>
          <button aria-label="Context" title="Context" onClick={() => open("context")}><SlidersHorizontal/></button>
          <button className="ch-send" aria-label="Send" disabled={loading || chat.busy || (!text.trim() && !sources.length)} onClick={() => send()}><ArrowUp/></button>
        </div>
      </div>
      {!talking && <>
        <div className="ch-actions">
          <button onClick={() => open("capture")}><Camera/>Capture</button>
          <button onClick={() => input.current?.focus()}><MessageCircle/>Ask</button>
          <button onClick={() => open("plan")}><CalendarDays/>Plan</button>
        </div>
        {now && !loading && <Overview owner={owner} now={now} notes={notes} busy={blocked || Boolean(text.trim() || sources.length)} resume={id => {
          setSources([]); setText(""); void chat.resume(id);
        }} discuss={prompt => { if (blocked || !owner) return; setSources([]); setText(""); setNotice(""); chat.send(prompt); }} />}
      </>}
    </main>
    <dialog ref={modal} aria-labelledby="ch-panel-title">
      <h2 id="ch-panel-title">{panels[panel]}<button aria-label="Close" onClick={() => modal.current?.close()}><X/></button></h2>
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
        <label>Documents<select value="" onChange={e => { const doc = files?.find(f => f.id === e.target.value); if (doc) attach([doc]); }}>
          <option value="">{!owner || files === null ? "Unavailable" : !files ? "Loading…" : files.length ? "Attach a private file" : "No files yet"}</option>
          {files?.filter(f => !sources.some(source => !(source instanceof File) && source.id === f.id)).map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select></label>
        {sources.length > 0 && <small>Attached: {sources.map(sourceName).join(", ")}</small>}
        <button className="ch-primary" onClick={() => modal.current?.close()}>Done</button>
      </>}
      {panel === "confirm" && <>
        {sources.length > 0 && <p>{sources.some(source => source instanceof File) && (sources.length > 1 ? "New files will be saved in your private library. " : "This file will be saved in your private library. ")}The images or contents of <strong>{sources.map(sourceName).join(", ")}</strong> will be shared with DeepSeek. Check for sensitive information first.</p>}
        <button className="ch-primary" onClick={() => send(true)}>Share and send</button>
        <button onClick={() => modal.current?.close()}>Cancel</button>
      </>}
    </dialog>
  </div>;
}
