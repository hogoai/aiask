"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarPlus, Mail, TriangleAlert } from "lucide-react";
import { writtenDate } from "../../i18n/config";
import { phrase } from "../../i18n/phrases";
import { saveConfirmedPlan } from "../../lib/ai/confirmed-plan";
import { checkPlan, type DraftPlan } from "../../lib/ai/plan";
import { localClock } from "../../lib/ai/temporal";
import { saveToDevice } from "../../lib/documents/save-to-device";
import { addPeriod, calendarFile, deadlineDate, draftsAlone, isDay, isWeekend, lateness, suggestReminder, type LetterSnapshot } from "../../lib/letters/letter-contracts";
import { claimsPersonalRight } from "../../lib/letters/legal-terms";
import type { useCloudTasks } from "../../lib/tasks/client";

type Entries = { receipt?: string; deadline?: string; title?: string; remind?: string; time?: string; sent?: boolean; saved?: boolean; followed?: boolean };
// What the user entered stays when they leave Home and come back. It is not stored.
const entered = new Map<string, Entries>();

export default function LetterCard({ letter, conversation, owner, tasks, busy, answered, answer }: {
  letter: LetterSnapshot; conversation: string; owner: string; tasks: ReturnType<typeof useCloudTasks>; busy: boolean; answered: boolean; answer: (option: string) => void;
}) {
  const t = useTranslations("letter");
  const locale = useLocale();
  const [entries, setEntries] = useState<Entries>(() => entered.get(letter.id) ?? {});
  const [saving, setSaving] = useState<"task" | "follow">();
  const [problem, setProblem] = useState<"task" | "follow">();
  const change = (patch: Entries) => {
    const next = { ...entered.get(letter.id), ...patch };
    entered.set(letter.id, next);
    setEntries(next);
    setProblem(undefined);
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const today = localClock(zone).date;
  const [first, ...others] = letter.deadlines;
  const asksReceipt = Boolean(first?.period?.from === "receipt" && !first.period.start);
  const receipt = entries.receipt && entries.receipt <= today ? entries.receipt : "";
  const calculated = deadlineDate(first, receipt);
  const deadline = entries.deadline ?? calculated;
  const late = lateness(letter, deadline, today);
  const remind = entries.remind ?? suggestReminder(deadline, today);
  const time = entries.time ?? "09:00";
  const title = entries.title ?? [first?.what || letter.actions[0] || t("handle"), letter.sender].filter(Boolean).join(" · ").slice(0, 200);
  const followTitle = t("followTitle", { sender: letter.sender || letter.documentTitle }).slice(0, 200);
  const followDate = addPeriod(today, 14, "days");
  const description = [first?.quote && `„${first.quote}“`, letter.reference, letter.amount].filter(Boolean).join("\n").slice(0, 1000);
  // After a reload the tasks themselves show what was already confirmed.
  const made = tasks.tasks.filter(task => task.originConversationId === conversation && task.sourceDocumentId === letter.documentId);
  const saved = entries.saved || made.some(task => task.title !== followTitle);
  const followed = entries.followed || made.some(task => task.title === followTitle);

  const base = { basis: "source" as const, issue: "", receipt: "", relative: "", conversation, documentId: letter.documentId, documentName: letter.documentTitle };
  const plan: DraftPlan = { ...base, id: letter.taskId, kind: remind ? "reminder" : "task", title, description, date: remind || deadline, time: remind ? time : "", deadline };
  const follow: DraftPlan = { ...base, id: letter.followUpId, kind: "reminder", title: followTitle, description: letter.reference, date: followDate, time: "09:00", deadline: followDate };
  const { error } = checkPlan(plan, zone);
  async function save(which: "task" | "follow") {
    if (saving) return;
    setSaving(which);
    setProblem(undefined);
    try {
      await saveConfirmedPlan(which === "task" ? plan : follow, owner, tasks, zone);
      change(which === "task" ? { saved: true } : { followed: true });
    } catch { setProblem(which); }
    finally { setSaving(undefined); }
  }
  function toCalendar() {
    const content = calendarFile({ id: letter.taskId, title, description, date: deadline, ...(remind ? { reminder: { date: remind, time } } : {}), now: new Date() });
    saveToDevice(new File([content], `AIASK-${deadline}.ics`, { type: "text/calendar" }));
  }
  const facts = ([["sender", letter.sender], ["date", letter.date && writtenDate(letter.date, locale)], ["reference", letter.reference], ["amount", letter.amount]] as const).filter(([, value]) => value);

  return <section className="ch-export ch-letter" aria-label={t("region")}>
    <header><Mail size={17}/><strong>{t("title")}</strong><span>{t("confirmEach")}</span></header>
    {late && <p className="ch-letter-warn ch-letter-late" role="status"><TriangleAlert size={16}/>{t(late === "passed" ? "latePassed" : "lateLikely", { date: writtenDate(late === "passed" ? deadline : letter.date, locale) })}</p>}
    {letter.legal && <p className="ch-letter-warn"><TriangleAlert size={16}/>{t("legal")}</p>}

    <h3>{t("understand")}</h3>
    {facts.length > 0 && <dl>{facts.map(([key, value]) => <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl>}
    <p className="ch-export-note">{t("compare")}</p>

    <h3>{t("deadline")}</h3>
    {first ? <>
      {first.what && <p>{first.what}</p>}
      <blockquote><small>{t("quote")}</small>{first.quote}</blockquote>
      {asksReceipt && <label>{t("receipt")}<input type="date" max={today} value={entries.receipt ?? ""} onChange={event => change({ receipt: event.target.value, deadline: undefined, remind: undefined })}/></label>}
    </> : <p>{t("noDeadline")}</p>}
    <label>{t("deadlineDate")}<input type="date" value={deadline} onChange={event => change({ deadline: event.target.value, remind: undefined })}/></label>
    {deadline ? <p className="ch-letter-day">{writtenDate(deadline, locale)}{deadline < today && ` · ${t("past")}`}</p> : first && <p className="ch-letter-warn">{t(asksReceipt ? "receiptNeeded" : "unclear")}</p>}
    {first?.period && calculated && entries.deadline === undefined && <p className="ch-letter-warn">{t("calculated", { start: writtenDate(first.period.start || receipt, locale) })}</p>}
    {isWeekend(deadline) && <p className="ch-export-note">{t("weekend")}</p>}
    {others.length > 0 && <ul>{others.map((item, index) => <li key={index}>{[item.what, item.date && writtenDate(item.date, locale)].filter(Boolean).join(" · ")} <q>{item.quote}</q></li>)}</ul>}

    <h3>{t("reply")}</h3>
    {letter.reply.reason && <p>{letter.reply.reason}</p>}
    {letter.reply.options.length > 0 ? <>
      <p className="ch-export-note">{t(answered ? "otherReply" : !letter.reply.needed ? "replyOptional" : busy && draftsAlone(letter) ? "replyComes" : "chooseReply")}</p>
      <div className="ch-letter-options">{letter.reply.options.map(option => <button key={option} disabled={busy} onClick={() => answer(asksReceipt && receipt ? t("received", { option, date: writtenDate(receipt, locale) }) : option)}>{option}</button>)}</div>
      {letter.reply.options.some(claimsPersonalRight) && <p className="ch-letter-warn"><TriangleAlert size={16}/>{t("personalRight")}</p>}
    </> : !letter.reply.reason && <p>{t("noReply")}</p>}
    {followed ? <p role="status">{t("followSaved")}</p> : entries.sent ? <div className="ch-letter-options">
      <p>{t("followAsk", { date: writtenDate(followDate, locale) })}</p>
      <button disabled={saving !== undefined} onClick={() => void save("follow")}>{t(saving === "follow" ? "saving" : "followSave")}</button>
      <button onClick={() => change({ sent: false })}>{t("cancel")}</button>
    </div> : answered && <div className="ch-letter-options"><button onClick={() => change({ sent: true })}>{t("sent")}</button></div>}
    {problem === "follow" && <p role="alert">{t("failed")}</p>}

    <h3>{t("follow")}</h3>
    {saved ? <p role="status">{t("saved")}</p> : <fieldset disabled={saving !== undefined}>
      <label>{t("task")}<input maxLength={200} value={title} onChange={event => change({ title: event.target.value })}/></label>
      <label>{t("remind")}<span><input type="date" aria-label={t("remind")} min={today} value={remind} onChange={event => change({ remind: event.target.value })}/>
        <input type="time" aria-label={t("time")} disabled={!remind} value={time} onChange={event => change({ time: event.target.value })}/></span></label>
    </fieldset>}
    {!saved && error && (remind || deadline) && <p role="alert">{phrase(error, locale)}</p>}
    {problem === "task" && <p role="alert">{t("failed")}</p>}
    <div className="ch-letter-options">
      {!saved && <button className="ch-primary" disabled={saving !== undefined || Boolean(error)} onClick={() => void save("task")}>{t(saving === "task" ? "saving" : "save")}</button>}
      <button disabled={!isDay(deadline) || deadline < today} onClick={toCalendar}><CalendarPlus size={16}/>{t("calendar")}</button>
    </div>
    <p className="ch-export-note">{t("calendarNote")}</p>
  </section>;
}
