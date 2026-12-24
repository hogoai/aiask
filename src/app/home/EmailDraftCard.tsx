"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Download, ExternalLink, Mail, Share2 } from "lucide-react";
import { emailRecipients, isEmailAddress, mailboxOf, mailLink, MAX_EMAIL_BODY, MAX_EMAIL_RECIPIENTS, MAX_EMAIL_SUBJECT, textPlaceholders, type EmailContent, type EmailSnapshot, type Mailbox, type MailTarget } from "../../lib/email/email-contracts";
import { dropQueuedEmailEdit, queueEmailEdit, saveEmailEdit } from "../../lib/email/email-client";
import { buildEmailFile, emailFileName } from "../../lib/email/email-file";
import { saveToDevice } from "../../lib/documents/save-to-device";
import { chosenFileIds, rememberFileIds } from "../../lib/email/attachment-choices";
import { loadGeneratedFiles, openGeneratedFile } from "../../lib/documents/generated-files-client";
import EmailAttachments, { type AttachedFile } from "./EmailAttachments";

// Another sender stays selected until the page is reloaded. It is not stored.
const chosenSender = new Map<string, string>();
// Attached files that are already in this browser. After a reload they are fetched again.
const openedFiles = new Map<string, File>();
const alreadyOpen = (ids: string[]): AttachedFile[] => ids.flatMap(id => { const file = openedFiles.get(id); return file ? [{ id, file }] : []; });
/** Phones hand text and files to a mail app together. On a computer the choice of apps is too uncertain. */
function canShare(files: File[]) {
  try { return window.matchMedia("(pointer: coarse)").matches && Boolean(navigator.canShare?.({ files })); } catch { return false; }
}

/** Some embedded browsers refuse the clipboard API but still copy a selection. */
function copySelection(text: string) {
  const focused = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(field);
  field.select();
  try { return document.execCommand("copy"); } catch { return false; } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

export default function EmailDraftCard({ draft: snapshot, account, replaced = false, update }: {
  draft: EmailSnapshot; account?: string; replaced?: boolean; update: (id: string, content: EmailContent) => void;
}) {
  const { content, draft } = snapshot;
  const [sender, setSender] = useState(() => chosenSender.get(draft.ownerId) ?? account ?? "");
  const [showCc, setShowCc] = useState(Boolean(content.cc));
  const [files, setFiles] = useState(() => alreadyOpen(chosenFileIds(draft)));
  const [restore, setRestore] = useState<"" | "busy" | "failed">(() => chosenFileIds(draft).some(id => !openedFiles.has(id)) ? "busy" : "");
  const [notice, setNotice] = useState("");
  const [noApp, setNoApp] = useState(false);
  const [state, setState] = useState<"" | "waiting" | "saved" | "failed">("");
  const latest = useRef(content);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const handover = useRef<number | undefined>(undefined);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const sent = latest.current;
    void saveEmailEdit(snapshot, sent).then(() => {
      if (mounted.current && latest.current === sent) setState("saved");
    }, () => {
      // Try again with the next edit, or before the next message is sent.
      if (latest.current === sent) queueEmailEdit(draft.id, () => void saveEmailEdit(snapshot, sent).catch(() => {}));
      if (mounted.current) setState("failed");
    });
  }, [snapshot, draft.id]);
  const flushRef = useRef(flush);
  useEffect(() => { flushRef.current = flush; }, [flush]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(handover.current);
      if (timer.current !== undefined) flushRef.current();
    };
  }, []);

  useEffect(() => {
    if (restore !== "busy") return;
    let current = true;
    void (async () => {
      try {
        const ids = chosenFileIds(draft), missing = ids.filter(id => !openedFiles.has(id));
        const known = (await loadGeneratedFiles(draft.ownerId)).files;
        const found = await Promise.all(missing.flatMap(id => known.filter(file => file.id === id)).map(async file => ({ id: file.id, file: await openGeneratedFile(file) })));
        found.forEach(item => openedFiles.set(item.id, item.file));
        if (!current) return;
        setFiles(alreadyOpen(ids));
        setRestore(found.length === missing.length ? "" : "failed");
      } catch { if (current) setRestore("failed"); }
    })();
    return () => { current = false; };
  }, [restore, draft]);

  function change(part: Partial<EmailContent>) {
    const next = { ...latest.current, ...part };
    latest.current = next;
    update(draft.id, next);
    setState("waiting");
    setNotice("");
    window.clearTimeout(timer.current);
    dropQueuedEmailEdit(draft.id);
    const save = () => { timer.current = undefined; flushRef.current(); };
    queueEmailEdit(draft.id, () => { window.clearTimeout(timer.current); save(); });
    timer.current = window.setTimeout(save, 900);
  }
  function changeFiles(change: (current: AttachedFile[]) => AttachedFile[]) {
    setNotice("");
    setRestore("");
    const next = change(files);
    next.forEach(item => openedFiles.set(item.id, item.file));
    rememberFileIds(draft, next.map(item => item.id));
    setFiles(next);
  }
  async function share() {
    try {
      await navigator.share({ title: content.subject, text: content.body, files: files.map(item => item.file) });
      setNotice("Check the recipient, subject and attachments in your mail app before you press Send.");
    } catch (error) {
      if ((error as { name?: string })?.name !== "AbortError") setNotice("This device cannot hand these files to another app. Use the other buttons and add the files yourself.");
    }
  }
  async function saveDraftFile() {
    try {
      const attachments = await Promise.all(files.map(async ({ file }) => ({ name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })));
      saveToDevice(new File([buildEmailFile(content, from, attachments)], emailFileName(content.subject), { type: "message/rfc822" }));
      setNotice("Draft file downloaded with its attachments. Open it with your mail program, check sender and recipient, and press Send there. If it opens without a Send button, use the other buttons instead.");
    } catch { setNotice("The draft file could not be made. Remove the attachments and add them again."); }
  }
  async function copy(text: string, done: string) {
    let copied = true;
    try { await navigator.clipboard.writeText(text); } catch { copied = copySelection(text); }
    setNotice(copied ? done : "Copying is blocked in this browser. Select the text and copy it yourself.");
  }

  // A browser does not report that no mail program started. When the page keeps
  // the focus, nothing opened: say how to go on.
  function checkMailApp() {
    let left = false;
    setNoApp(false);
    const leave = () => { left = true; };
    window.addEventListener("blur", leave, { once: true });
    window.clearTimeout(handover.current);
    handover.current = window.setTimeout(() => {
      window.removeEventListener("blur", leave);
      if (left || !document.hasFocus() || !mounted.current) return;
      setNoApp(true);
    }, 2500);
  }

  const from = sender.trim();
  const mailbox = mailboxOf(from);
  const sharing = files.length > 0 && canShare(files.map(item => item.file));
  const { invalid } = emailRecipients([content.to, content.cc].filter(Boolean).join(","));
  const missing = textPlaceholders(content.subject + "\n" + content.body);
  // No link can carry files: they are saved to the device for the user to add.
  const saveFiles = () => {
    files.forEach(item => saveToDevice(item.file));
    return files.length ? ` The ${files.length === 1 ? "attachment was" : "attachments were"} saved to your downloads. Add ${files.length === 1 ? "it" : "them"} to the email there.` : "";
  };
  const targets: MailTarget[] = mailbox?.url ? ["app"] : mailbox ? [mailbox.kind === "outlook" ? "outlook" : "gmail", "app"] : ["app", "gmail"];
  const open = (target: MailTarget, index: number) => {
    const { url, bodyIncluded } = mailLink(target, content, from);
    const name = target === "gmail" ? "Gmail" : target === "outlook" ? "Outlook.com" : "mail app";
    return <a key={target} className={!index && !mailbox?.url && !sharing ? "ch-email-primary" : undefined} href={url}
      {...(target === "app" ? {} : { target: "_blank", rel: "noopener noreferrer" })}
      onClick={() => {
        const saved = saveFiles();
        if (!bodyIncluded) void copy(content.body, `This email is too long to hand over, so its text was copied. Paste it into the message in your ${name}.${saved}`);
        else if (saved) setNotice(saved.trim());
        if (target === "app") checkMailApp();
      }}>
      <ExternalLink size={15}/>Open in {name}</a>;
  };
  const openMailbox = ({ name, url }: Mailbox) => <a key={name} className={sharing ? undefined : "ch-email-primary"} href={url} target="_blank" rel="noopener noreferrer"
    onClick={() => void copy(content.body, `Message copied. In ${name}, start a new email and paste it. Copy the recipient and subject from here too.${saveFiles()}`)}>
    <ExternalLink size={15}/>Copy and open {name}</a>;

  return <section className="ch-export ch-email" aria-label={`Email draft ${content.subject}`}>
    <header><Mail size={18}/><strong>Email draft</strong><span>{draft.version > 1 ? `Version ${draft.version} · ` : ""}Not sent</span></header>
    {replaced && <p className="ch-email-warn">A newer version of this email is further down. Changes and attachments made here are not added to it.</p>}
    <label><span>To</span><input type="text" inputMode="email" autoComplete="off" value={content.to} maxLength={MAX_EMAIL_RECIPIENTS} placeholder="name@example.com"
      onChange={event => change({ to: event.target.value })}/></label>
    {showCc ? <label><span>Cc</span><input type="text" inputMode="email" autoComplete="off" value={content.cc} maxLength={MAX_EMAIL_RECIPIENTS}
      onChange={event => change({ cc: event.target.value })}/></label>
      : <button type="button" className="ch-email-link" onClick={() => setShowCc(true)}>Add Cc</button>}
    <label><span>Subject</span><input type="text" value={content.subject} maxLength={MAX_EMAIL_SUBJECT} lang={content.language}
      onChange={event => change({ subject: event.target.value })}/></label>
    <label className="ch-email-body"><span>Message</span><textarea rows={12} value={content.body} maxLength={MAX_EMAIL_BODY} lang={content.language}
      onChange={event => change({ body: event.target.value })}/></label>
    <label><span>Send from</span><input type="text" inputMode="email" autoComplete="email" value={sender} placeholder="Your email address"
      onChange={event => { setSender(event.target.value); chosenSender.set(draft.ownerId, event.target.value); }}/></label>
    {account && from !== account && <button type="button" className="ch-email-link"
      onClick={() => { setSender(account); chosenSender.delete(draft.ownerId); }}>Use {account}</button>}
    {restore === "busy" ? <p className="ch-export-note" role="status">Loading your attachments…</p>
      : <EmailAttachments ownerId={draft.ownerId} conversationId={draft.conversationId} items={files} change={changeFiles}/>}
    {restore === "failed" && <p className="ch-email-warn" role="alert">An attachment chosen earlier could not be loaded. Attach it again.</p>}
    {from && !isEmailAddress(from) && <p className="ch-email-warn">The sender address looks incomplete.</p>}
    {invalid.length > 0 && <p className="ch-email-warn">Not a complete email address: {invalid.join(", ")}</p>}
    {missing.length > 0 && <p className="ch-email-warn">Fill in before sending: {missing.join(", ")}</p>}
    <div className="ch-word-actions">
      {sharing && <button type="button" className="ch-email-primary" onClick={() => void share()}><Share2 size={15}/>Share with a mail app</button>}
      {(mailbox?.url ? [mailbox] : []).map(openMailbox)}
      {targets.map(open)}
      {files.length > 0 && !sharing && <button type="button" onClick={() => void saveDraftFile()}><Download size={15}/>Download draft with attachments</button>}
      <button type="button" onClick={() => void copy(content.body, "Message copied.")}><Copy size={15}/>Copy message</button>
      <button type="button" onClick={() => void copy(content.subject, "Subject copied.")}><Copy size={15}/>Copy subject</button>
      {mailbox?.url && content.to && <button type="button" onClick={() => void copy(content.to, "Recipient copied.")}><Copy size={15}/>Copy recipient</button>}
    </div>
    {noApp && <p className="ch-email-warn" role="status">No mail app seems to have opened. Press “Copy message”, open your mailbox in the browser, start a new email and paste the text. Copy the recipient and subject from here too.</p>}
    <p className="ch-export-note">Your mail program sends this email, not AIASK. Before you press Send there, check that the sender is {from || "the address you want"}{files.length ? " and that the attachments are there" : ""}.</p>
    <p className="ch-export-note" role="status">{notice || (state === "waiting" ? "Saving changes…" : state === "saved" ? "Changes saved." : state === "failed" ? "Changes are not saved yet. Check your connection." : "")}</p>
  </section>;
}
