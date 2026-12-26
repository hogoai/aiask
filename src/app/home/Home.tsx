"use client";

import AIDataAccess from "../AIDataAccess";
import AIPoints from "../AIPoints";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PlanCard from "./PlanCard";
import SpreadsheetExportCard from "./SpreadsheetExportCard";
import WordDocumentCard from "./WordDocumentCard";
import SlideDeckCard from "./SlideDeckCard";
import AnalysisCard from "./AnalysisCard";
import EmailDraftCard from "./EmailDraftCard";
import LetterCard from "./LetterCard";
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
import { addAttachments, MAX_ATTACHED_FILES, pastedFiles } from "../../lib/documents/attachments";
import type { Source } from "./useConversation";
import Overview from "./Overview";

const panels = { context: "panelContext", plan: "panelPlan", capture: "panelCapture", confirm: "panelConfirm" } as const;
const prompts = [["planToday", "planPrompt"], ["nextAction", "actionPrompt"], ["checkIn", "checkPrompt"]] as const;

const sourceName = (source: Source) => source instanceof File ? source.name : source.title;

export default function Home() {
  const { owner, account, tasks } = useApplication();
  const router = useRouter();
  const t = useTranslations("home");
  const ui = useTranslations("simple");
  const shell = useTranslations("shell");
  const tooMany = t("tooMany", { count: MAX_ATTACHED_FILES });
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
  const notesHandoff = useRef(false);
  const failedDraft = useRef<{ text: string; sources: Source[]; messageCount: number } | undefined>(undefined);
  const talking = chat.messages.length > 0;
  const letterAt = chat.messages.findLastIndex(message => message.letter);
  const draftsItself = Boolean(chat.messages[letterAt + 1]?.automatic);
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
        setNotice(t("fileGone"));
      } else {
        const { list, left } = addAttachments(sources, [selected]);
        setSources(list);
        if (left) setNotice(tooMany);
        setText(current => current.trim() ? current : t("explainDocument"));
      }
      router.replace("/home");
    }).catch(() => {
      if (active) {
        setNotice(t("fileFailed"));
        router.replace("/home");
      }
    });
    return () => { active = false; };
  }, [owner, router, sources, setSources, setText, t, tooMany]);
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
      if (!note) setNotice(t("noteFailed"));
      else {
        // A note starts its own conversation, unless a reply still waits to be saved. Nothing is sent before the user presses Send.
        if (!chat.failure) chat.reset();
        const limit = chat.failure ? chat.limit : 4000;
        const next = text.includes(note.text) ? text : [text.trim(), note.text].filter(Boolean).join("\n\n");
        setText(next.slice(0, limit));
        if (next.length > limit) setNotice(t("noteLong"));
        input.current?.focus();
      }
      router.replace("/home");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [owner, router, chat, notes, text, setText, t]);
  useEffect(() => {
    if (!owner || chat.busy) return;
    if (new URLSearchParams(window.location.search).get("ask") !== "notes") { notesHandoff.current = false; return; }
    if (notesHandoff.current) return;
    const timer = window.setTimeout(() => {
      notesHandoff.current = true;
      // Its own conversation, and only a suggestion: the user presses Send.
      if (!chat.failure) chat.reset();
      setText(current => current.trim() ? current : t("askNotes"));
      input.current?.focus();
      router.replace("/home");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [owner, router, chat, setText, t]);
  useEffect(() => {
    const list = feed.current;
    if (!list) return;
    // The explanation of a letter comes first. The draft that follows by itself does not move the page.
    const after = chat.messages.length - letterAt - 1;
    if (letterAt >= 0 && (after === 0 || (draftsItself && after <= 2))) {
      if (after < 2) list.querySelectorAll(":scope > article")[letterAt]?.scrollIntoView({ block: "start" });
      return;
    }
    list.scrollTop = list.scrollHeight;
  }, [chat.messages.length, chat.failure, chat.busy, letterAt, draftsItself]);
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
    setNotice([problem, left ? tooMany : ""].filter(Boolean).join(" "));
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
      ? [picked.length > 1 ? t("notAdded", { names: refused.join(", ") }) : "", t("fileTypes")].filter(Boolean).join(" ") : "");
  }
  function send(confirmed = false) {
    if (loading || chat.busy || (!text.trim() && !sources.length)) return;
    if (!owner) { setNotice(t("signInToSend")); return; }
    if (sources.length && !confirmed) { open("confirm"); return; }
    modal.current?.close();
    failedDraft.current = undefined;
    chat.send(text.trim() || t(sources.length > 1 ? "explainFiles" : "explainFile"), sources);
    setText("");
    setSources([]);
    setPhotographing(false);
    setNotice("");
  }
  /** One tap instead of finding the words. The user still confirms what is shared. */
  function ask(value: string) {
    if (!owner) { setNotice(t("signInToSend")); return; }
    setText(value);
    open("confirm");
  }
  function draft(value: string) {
    const next = [text, value].filter(Boolean).join("\n\n");
    if (next.length > chat.limit) { setNotice(t("noteTooLong")); modal.current?.close(); return; }
    setText(next);
    modal.current?.close();
    input.current?.focus();
  }
  const hour = now?.getHours() ?? 0;
  const greeting = t(hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");
  return <div className={"ch" + (talking ? " ch-chat" : "")}>
    <AIDataAccess/>
    <main>
      {!talking ? <div className="ch-welcome">
        <h1>{now ? greeting : t("welcome")}</h1><p>{t("today")}</p>
        <svg viewBox="0 0 160 80" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="87" cy="37" r="22" fill="currentColor" opacity=".14" stroke="none"/>
          <path d="M66 44a22 22 0 1 1 42 0M87 3v5M54 19l6 4m60-4-6 4M50 36h7m60 0h7M66 8l3 5m39-5-3 5"/>
          <path d="M8 62Q43 30 88 53T155 55M71 68q47-40 81-13M26 69q18-15 38-9" />
          <path d="M22 30h12m-6-6v12m108-23h8m-4-4v8"/>
        </svg>
      </div> : <div className="ch-feed" role="log" ref={feed}>
        {chat.messages.map((m, i) => m.role === "user" ? <article key={i} className="ch-user">{m.detail && <small>{m.detail}</small>}{m.content}</article>
          : <article key={i} className="ch-answer"><Sparkles size={19}/><div><MarkdownContent content={m.content}/>
            {m.sourceDocuments && <small className="ch-source">{t("sources")} {m.sourceDocuments.map((source, index) => <span key={source.id}>
              {index > 0 ? " · " : ""}<Link href={`/?view=documents&documentId=${encodeURIComponent(source.id)}`}>{source.title}</Link>
            </span>)}</small>}
            {m.plan && <PlanCard plan={m.plan} update={plan => chat.updatePlan(m.plan!.id, plan)}
              save={() => void chat.savePlan(m.plan!, tasks)}/>}
            {spreadsheetUIEnabled() && m.spreadsheetPreview && m.spreadsheetConversationId && <SpreadsheetExportCard preview={m.spreadsheetPreview} conversationId={m.spreadsheetConversationId}/>}
            {m.letter && owner && <LetterCard key={m.letter.id} letter={m.letter} conversation={m.letterConversationId!} owner={owner} tasks={tasks} busy={chat.busy || Boolean(chat.failure)}
              answered={chat.messages.slice(i + 1).some(later => later.emailDraft || later.wordDocument)} answer={option => chat.answerLetter(m.letter!, option)}/>}
            {m.wordDocument && <WordDocumentCard document={m.wordDocument}/>}
            {m.dataAnalysis && <AnalysisCard key={m.dataAnalysis.artifact.id} analysis={m.dataAnalysis}/>}
            {m.slideDeck && <SlideDeckCard key={m.slideDeck.artifact.id} deck={m.slideDeck}/>}
            {m.emailDraft && <EmailDraftCard key={m.emailDraft.draft.id} draft={m.emailDraft} replaced={chat.messages.slice(i + 1).some(later => (later.emailDraft?.draft.version ?? 0) > m.emailDraft!.draft.version)} account={account.status === "ready" ? account.email : undefined} update={chat.updateEmail}/>}
            {m.receipt && <small>{m.receipt}</small>}
            {m.detail && <details><summary>{t("moreDetails")}</summary><MarkdownContent content={m.detail}/></details>}</div></article>)}
        {chat.busy && <p role="status">{chat.progress ?? t("thinking")}</p>}
      </div>}
      {chat.failure && <div className="ch-alert" role="alert">{chat.failure.message}
        {chat.failure.retry && <button onClick={chat.failure.retry}>{t(chat.failure.saveOnly ? "retrySave" : "retry")}</button>}
        <button onClick={chat.dismissFailure}>{t("dismiss")}</button></div>}
      {!loading && !owner && <Link href="/login?next=%2Fhome">{t("signIn")}</Link>}
      {notice && <div role="alert" className="ch-alert">{notice}<button onClick={() => setNotice("")}>{t("dismiss")}</button></div>}
      {owner && !chat.busy && <AIPoints key={chat.messages.length} low/>}
      <div className="ch-box">
        {sources.length > 0 && <div className="ch-files" role="group" aria-label={t("attached", { count: sources.length, max: MAX_ATTACHED_FILES })}>
          {sources.map(source => <button key={source instanceof File ? source.name : source.id} className="ch-file" aria-label={t("remove", { name: sourceName(source) })} title={t("remove", { name: sourceName(source) })}
            onClick={() => { setSources(sources.filter(item => item !== source)); setNotice(""); }}><Paperclip size={15}/><span>{sourceName(source)}</span><X size={15}/></button>)}
          {photographing && sources.length < MAX_ATTACHED_FILES && <button className="ch-file ch-file-more" onClick={() => camera.current?.click()}><Camera size={15}/><span>{t("anotherPhoto")}</span></button>}
        </div>}
        {sources.length > 0 && !text.trim() && !blocked && <div className="ch-quick" role="group" aria-label={t("quick")}>
          <button onClick={() => ask(t(sources.length > 1 ? "explainFiles" : "explainFile"))}>{t("quickExplain")}</button>
          <button onClick={() => ask(t("quickReplyText"))}>{t("quickReply")}</button>
          {spreadsheetUIEnabled() && <button onClick={() => ask(t(sources.length > 1 ? "quickTableTexts" : "quickTableText"))}>{t("quickTable")}</button>}
        </div>}
        <textarea aria-label={t("message")} ref={input} rows={talking ? 1 : 2} maxLength={chat.limit} value={text}
          placeholder={t("placeholder")} disabled={loading || chat.busy}
          onChange={event => setText(event.target.value)}
          onPaste={event => {
            const pasted = pastedFiles(event.clipboardData, t("screenshot"), new Date());
            if (pasted.length) { event.preventDefault(); void choose(pasted); }
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
          }}/>
        <div className="ch-tools">
          <input hidden ref={camera} type="file" capture="environment" accept="image/*" onChange={e => { void choose([...e.target.files ?? []], true); e.target.value = ""; }}/>
          <input hidden ref={upload} type="file" multiple accept={DOCUMENT_MIME_TYPES.join(",") + ",.docx,.xls,.xlsx"} onChange={e => { void choose([...e.target.files ?? []]); e.target.value = ""; }}/>
          <button aria-label={t("camera")} title={t("camera")} onClick={() => camera.current?.click()}><Camera/></button>
          <button aria-label={t("attach")} title={t("attach")} onClick={() => upload.current?.click()}><Paperclip/></button>
          <button aria-label={t("panelContext")} title={t("panelContext")} onClick={() => open("context")}><SlidersHorizontal/></button>
          <button className="ch-send" aria-label={t("send")} disabled={loading || chat.busy || (!text.trim() && !sources.length)} onClick={() => send()}><ArrowUp/></button>
        </div>
      </div>
      {!talking && <>
        <div className="ch-actions">
          <button onClick={() => open("capture")}><Camera/>{t("actionCapture")}</button>
          <button onClick={() => input.current?.focus()}><MessageCircle/>{t("actionAsk")}</button>
          <button onClick={() => open("plan")}><CalendarDays/>{t("actionPlan")}</button>
        </div>
        {now && !loading && <Overview owner={owner} now={now} notes={notes} busy={blocked || Boolean(text.trim() || sources.length)} resume={id => {
          setSources([]); setText(""); void chat.resume(id);
        }} discuss={prompt => { if (blocked || !owner) return; setSources([]); setText(""); setNotice(""); chat.send(prompt); }} />}
      </>}
    </main>
    <dialog ref={modal} aria-labelledby="ch-panel-title">
      <h2 id="ch-panel-title">{t(panels[panel])}<button aria-label={shell("close")} onClick={() => modal.current?.close()}><X/></button></h2>
      {panel === "capture" && <>
        <Link href="/?capture=1"><StickyNote/>{ui("capture")}<ChevronRight/></Link>
        <Link href="/?view=documents&captureDocument=1"><Camera/>{t("photo")}<ChevronRight/></Link>
      </>}
      {panel === "plan" && <>
        <Link href="/?view=calendar"><CalendarDays/>{ui("calendarTitle")}</Link><Link href="/?view=todos"><CheckSquare/>{ui("todosTitle")}</Link>
        <small>{t("prompt")}</small>
        {prompts.map(([label, value]) => <button key={label} onClick={() => draft(ui(value))}>{ui(label)}<ChevronRight/></button>)}
      </>}
      {panel === "context" && <>
        <label>{ui("inboxTitle")}<select value="" onChange={e => { if (e.target.value) draft(e.target.value); }}>
          <option value="">{t(!owner || notes === null ? "unavailable" : !notes ? "loading" : notes.length ? "insertNote" : "noNotes")}</option>
          {notes?.map(n => <option key={n.id} value={n.text}>{n.text.slice(0, 65)}</option>)}
        </select></label>
        <label>{t("documents")}<select value="" onChange={e => { const doc = files?.find(f => f.id === e.target.value); if (doc) attach([doc]); }}>
          <option value="">{t(!owner || files === null ? "unavailable" : !files ? "loading" : files.length ? "attachPrivate" : "noFiles")}</option>
          {files?.filter(f => !sources.some(source => !(source instanceof File) && source.id === f.id)).map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select></label>
        {sources.length > 0 && <small>{t("attachedList", { names: sources.map(sourceName).join(", ") })}</small>}
        <button className="ch-primary" onClick={() => modal.current?.close()}>{t("done")}</button>
      </>}
      {panel === "confirm" && <>
        {sources.length > 0 && <p>{sources.some(source => source instanceof File) && t(sources.length > 1 ? "newFiles" : "newFile") + " "}{t.rich("share", { b: names => <strong>{names}</strong>, names: sources.map(sourceName).join(", ") })}</p>}
        <button className="ch-primary" onClick={() => send(true)}>{t("shareSend")}</button>
        <button onClick={() => modal.current?.close()}>{t("cancel")}</button>
      </>}
    </dialog>
  </div>;
}
