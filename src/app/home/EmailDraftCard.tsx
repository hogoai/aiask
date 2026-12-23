"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Mail } from "lucide-react";
import { emailRecipients, isEmailAddress, isGmailAddress, mailLink, MAX_EMAIL_BODY, MAX_EMAIL_RECIPIENTS, MAX_EMAIL_SUBJECT, textPlaceholders, type EmailContent, type EmailSnapshot, type MailTarget } from "../../lib/email/email-contracts";
import { dropQueuedEmailEdit, queueEmailEdit, saveEmailEdit } from "../../lib/email/email-client";

// Another sender stays selected until the page is reloaded. It is not stored.
const chosenSender = new Map<string, string>();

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

export default function EmailDraftCard({ draft: snapshot, account, update }: {
  draft: EmailSnapshot; account?: string; update: (id: string, content: EmailContent) => void;
}) {
  const { content, draft } = snapshot;
  const [sender, setSender] = useState(() => chosenSender.get(draft.ownerId) ?? account ?? "");
  const [showCc, setShowCc] = useState(Boolean(content.cc));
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
  const gmailFirst = isGmailAddress(from);
  const { invalid } = emailRecipients([content.to, content.cc].filter(Boolean).join(","));
  const missing = textPlaceholders(content.subject + "\n" + content.body);
  const open = (target: MailTarget) => {
    const { url, bodyIncluded } = mailLink(target, content, from);
    const name = target === "gmail" ? "Gmail" : "mail app";
    return <a key={target} className={(target === "gmail") === gmailFirst ? "ch-email-primary" : undefined} href={url}
      {...(target === "gmail" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      onClick={() => { if (!bodyIncluded) void copy(content.body, `This email is too long to hand over, so its text was copied. Paste it into the message in your ${name}.`); if (target === "app") checkMailApp(); }}>
      <ExternalLink size={15}/>Open in {name}</a>;
  };

  return <section className="ch-export ch-email" aria-label={`Email draft ${content.subject}`}>
    <header><Mail size={18}/><strong>Email draft</strong><span>{draft.version > 1 ? `Version ${draft.version} · ` : ""}Not sent</span></header>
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
    {from && !isEmailAddress(from) && <p className="ch-email-warn">The sender address looks incomplete.</p>}
    {invalid.length > 0 && <p className="ch-email-warn">Not a complete email address: {invalid.join(", ")}</p>}
    {missing.length > 0 && <p className="ch-email-warn">Fill in before sending: {missing.join(", ")}</p>}
    <div className="ch-word-actions">
      {(gmailFirst ? ["gmail", "app"] as const : ["app", "gmail"] as const).map(open)}
      <button type="button" onClick={() => void copy(content.body, "Message copied.")}><Copy size={15}/>Copy message</button>
      <button type="button" onClick={() => void copy(content.subject, "Subject copied.")}><Copy size={15}/>Copy subject</button>
    </div>
    {noApp && <p className="ch-email-warn" role="status">No mail app seems to have opened. Press “Copy message”, open your mailbox in the browser, start a new email and paste the text. Copy the recipient and subject from here too.</p>}
    <p className="ch-export-note">Your mail program sends this email, not AIASK. Before you press Send there, check that the sender is {from || "the address you want"}. Add attachments there.</p>
    <p className="ch-export-note" role="status">{notice || (state === "waiting" ? "Saving changes…" : state === "saved" ? "Changes saved." : state === "failed" ? "Changes are not saved yet. Check your connection." : "")}</p>
  </section>;
}
