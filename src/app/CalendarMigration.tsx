"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useInterfaceText } from "../i18n/client";
import { ArrowRight, Check, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { PLANNER_KEY } from "../lib/workspace/browser-records";
import { inspectLocalCalendarSnapshot, type InspectedLegacyCalendarEvent } from "../lib/calendar/import-contracts";
import { importCalendarEvents, previewLocalCalendar, type CalendarImportPreview, type CalendarImportResult } from "../lib/calendar/import-client";
import "./notes-migration.css";

const MISSING = "\u0000aiask-planner-missing";
const UNAVAILABLE = "\u0000aiask-planner-unavailable";
const CHANGE_EVENT = "aiask:planner-change";
function snapshot() {
  if (typeof window === "undefined") return MISSING;
  try { return window.localStorage.getItem(PLANNER_KEY) ?? MISSING; } catch { return UNAVAILABLE; }
}
function serverSnapshot() { return MISSING; }
function subscribe(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === PLANNER_KEY) listener(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(CHANGE_EVENT, listener); };
}
function statusLabel(status: string) {
  if (status === "ready") return "ready";
  if (status === "retry") return "retry";
  if (status === "already_imported") return "done";
  if (status === "conflict") return "conflict";
  return "review";
}
function issueLabel(code: string | null) {
  const labels: Record<string, string> = {
    source_payload_changed: "The browser event changed after an earlier import. The cloud copy was not overwritten.",
    import_target_changed: "The cloud event changed after import. Review both copies; no cloud change was made.",
    import_target_deleted: "The earlier cloud event was deleted. Review this browser copy before trying again.",
    calendar_task_reference_not_imported: "Import or link the associated To-do first; this event remains local.",
    calendar_idea_reference_not_imported: "The linked Idea is not available in this account. This event remains local.",
    calendar_reference_not_authorized: "A linked record is not available to this account.",
    manifest_payload_mismatch: "The event changed during review. Reopen the review before taking action.",
    verification_failed: "The server could not verify the saved event. Check Calendar before retrying.",
    completed_batch_missing_record: "An earlier import batch is incomplete. Reopen the review before retrying.",
  };
  return (code && labels[code]) || "This event needs review and was kept in the browser.";
}
function keyFor(userId: string, value: string, retry: number) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return userId + ":" + value.length + ":" + (hash >>> 0) + ":" + retry;
}
const EMPTY = { totalCount: 0, invalidCount: 0, conflictCount: 0, unreadable: false, records: [] as InspectedLegacyCalendarEvent[] };

export default function CalendarMigration({ userId, onImported }: { userId: string; onImported: () => Promise<void> }) {
  const { tx, say } = useInterfaceText();
  const rawSnapshot = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const local = useMemo(() => rawSnapshot === UNAVAILABLE ? { ...EMPTY, unreadable: true } : inspectLocalCalendarSnapshot(rawSnapshot, userId), [rawSnapshot, userId]);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [remote, setRemote] = useState<{ key: string; preview?: CalendarImportPreview; error?: string }>({ key: "" });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CalendarImportResult | null>(null);
  const active = useRef(true);
  const reviewKey = useMemo(() => keyFor(userId, rawSnapshot, retry), [rawSnapshot, retry, userId]);
  const eligible = useMemo(() => local.records.filter(item => item.status === "ready"), [local.records]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void previewLocalCalendar(eligible, userId, controller.signal).then(preview => {
      if (!controller.signal.aborted) setRemote({ key: reviewKey, preview });
    }).catch(caught => {
      if (!controller.signal.aborted) setRemote({ key: reviewKey, error: caught instanceof Error ? caught.message : "Local Calendar events could not be checked." });
    });
    return () => controller.abort();
  }, [eligible, reviewKey, userId]);

  const preview = remote.key === reviewKey ? remote.preview : undefined;
  const previewError = remote.key === reviewKey ? remote.error : undefined;
  const loading = !preview && !previewError;
  const counts = useMemo(() => {
    let ready = 0, retryCount = 0, already = 0, conflicts = 0, review = 0;
    for (const record of local.records) {
      if (record.status !== "ready") { review += 1; continue; }
      const state = preview?.statuses[record.sourceRecordId]?.status ?? (loading ? "ready" : "needs_review");
      if (state === "ready") ready += 1;
      else if (state === "retry") retryCount += 1;
      else if (state === "already_imported") already += 1;
      else if (state === "conflict") conflicts += 1;
      else review += 1;
    }
    return { ready, retry: retryCount, already, conflicts, review };
  }, [local.records, loading, preview]);
  const candidates = useMemo(() => local.records.filter(record => record.status === "ready"
    && (preview?.statuses[record.sourceRecordId]?.status === "ready" || preview?.statuses[record.sourceRecordId]?.status === "retry")), [local.records, preview]);
  const recipient = preview?.accountEmail || preview?.userId || tx("migration.signedInAccount");
  const unownedCount = local.records.filter(record => record.owner === "unowned").length;

  if (!userId || (local.totalCount === 0 && !local.unreadable)) return null;

  async function importEvents() {
    if (busy || !preview || candidates.length === 0) return;
    setBusy(true); setError(""); setResult(null); setProgress(0);
    const aggregate: CalendarImportResult = { userId, importedCount: 0, alreadyImportedCount: 0, needsReviewCount: 0, failedCount: 0, results: [] };
    try {
      for (let offset = 0; offset < candidates.length; offset += 100) {
        if (!active.current || snapshot() !== rawSnapshot) throw new Error("Browser Calendar data changed during review. No further events were sent; review the refreshed list.");
        const part = candidates.slice(offset, offset + 100);
        const response = await importCalendarEvents(part, userId);
        if (response.userId !== userId) throw new Error("The signed-in account changed during Calendar import. Review the local events again.");
        aggregate.importedCount += response.importedCount;
        aggregate.alreadyImportedCount += response.alreadyImportedCount;
        aggregate.needsReviewCount += response.needsReviewCount;
        aggregate.failedCount += response.failedCount;
        aggregate.results.push(...response.results);
        setProgress(Math.min(offset + part.length, candidates.length));
      }
      if (!active.current) return;
      setResult(aggregate);
      if (aggregate.importedCount > 0) await onImported();
      setRetry(value => value + 1);
    } catch (caught) {
      if (active.current) setError(caught instanceof Error ? caught.message : "Calendar import could not be verified. Browser events remain unchanged.");
    } finally {
      if (active.current) setBusy(false);
    }
  }

  return <>
    <aside className="notes-migration-banner" aria-label={tx("migration.eventsLabel")}>
      <div className="notes-migration-icon"><ShieldCheck size={17}/></div>
      <div className="notes-migration-copy">
        <b>{local.unreadable ? tx("migration.eventsNoStorage") : tx("migration.eventsFound", { count: local.totalCount })}</b>
        <span>{tx("migration.eventsSeparate")}</span>
      </div>
      <button type="button" className="notes-migration-open" onClick={() => { setOpen(true); setError(""); }}>{tx("migration.eventsOpen")} <ArrowRight size={14}/></button>
    </aside>
    {previewError && !open && <p className="notes-migration-error" role="alert">{say(previewError)} <button type="button" onClick={() => setRetry(value => value + 1)}>{tx("migration.retryPreview")}</button></p>}
    {open && <div className="modal-backdrop notes-migration-backdrop" onClick={() => !busy && setOpen(false)}>
      <section className="notes-migration-modal" role="dialog" aria-modal="true" aria-labelledby="calendar-migration-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="notes-migration-close" aria-label={tx("common.close")} disabled={busy} onClick={() => setOpen(false)}><X size={17}/></button>
        <div className="section-kicker">{tx("migration.kicker")}</div>
        <h2 id="calendar-migration-title">{tx("migration.eventsTitle")}</h2>
        <p className="notes-migration-lead">{tx("migration.eventsLead")}</p>
        <dl className="notes-migration-counts">
          <div><dt>{tx("migration.eventsLocal")}</dt><dd>{local.totalCount}</dd></div>
          <div><dt>{tx("migration.ready")}</dt><dd>{loading ? "—" : counts.ready}</dd></div>
          <div><dt>{tx("migration.failed")}</dt><dd>{loading ? "—" : counts.retry}</dd></div>
          <div><dt>{tx("migration.already")}</dt><dd>{loading ? "—" : counts.already}</dd></div>
          <div><dt>{tx("migration.conflicting")}</dt><dd>{counts.review + counts.conflicts}</dd></div>
        </dl>
        <p className="notes-migration-recipient">{tx("migration.destination")} <b>{recipient}</b></p>
        {unownedCount > 0 && <p className="notes-migration-privacy">{tx("migration.eventsUnowned", { count: unownedCount, account: recipient })}</p>}
        {local.conflictCount > 0 && <p className="notes-migration-privacy">{tx("migration.eventsOther", { count: local.conflictCount })}</p>}
        {local.unreadable && <p className="notes-migration-error" role="alert">{tx("migration.unsafe")}</p>}
        {local.records.length > 0 && <div className="notes-migration-record-preview">
          <b>{tx("migration.eventsReview")}</b>
          <ul>{local.records.slice(0, 5).map(record => {
            const state = record.status === "ready" && loading ? tx("migration.checking")
              : tx(`migration.status.${statusLabel(record.status === "ready" ? preview?.statuses[record.sourceRecordId]?.status ?? "needs_review" : "needs_review")}`);
            const reason = record.status !== "ready" ? issueLabel(record.reason) : loading ? null : issueLabel(preview?.statuses[record.sourceRecordId]?.issueCode ?? null);
            return <li key={record.sourceRecordId}><span><strong>{state}</strong><small>{record.title || tx("migration.untitledEvent")}</small>{reason && <small className="notes-migration-review-reason">{say(reason)}</small>}</span></li>;
          })}</ul>
          {local.records.length > 5 && <small>{tx("migration.eventsMore", { count: local.records.length - 5 })}</small>}
        </div>}
        <p className="notes-migration-privacy">{tx("migration.eventsCopy")}</p>
        {error && <p className="notes-migration-error" role="alert">{say(error)}</p>}
        {previewError && <p className="notes-migration-error" role="alert">{say(previewError)}</p>}
        {busy && <p className="notes-migration-result" role="status"><LoaderCircle className="notes-migration-spinner" size={15}/>{tx("migration.eventsProgress", { done: progress, total: candidates.length })}</p>}
        {result && <p className="notes-migration-result" role="status"><Check size={15}/>{tx("migration.result", { imported: result.importedCount, present: result.alreadyImportedCount, review: result.needsReviewCount + result.failedCount })}</p>}
        {loading && <p role="status">{tx("migration.history")}</p>}
        <div className="notes-migration-actions">
          <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setOpen(false)}>{tx("migration.later")}</button>
          {(previewError || local.unreadable) && <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setRetry(value => value + 1)}>{tx("common.retry")}</button>}
          {!loading && !previewError && candidates.length > 0 && <button type="button" className="button button-dark" disabled={busy} onClick={() => void importEvents()}>
            {busy ? <><LoaderCircle className="notes-migration-spinner" size={14}/> {tx("migration.importing")}</> : counts.retry > 0 && counts.ready === 0 ? tx("migration.eventsRetry", { count: counts.retry }) : tx("migration.eventsImport", { count: candidates.length })} <ArrowRight size={14}/>
          </button>}
        </div>
        <small>{tx("migration.retained")}</small>
      </section>
    </div>}
  </>;
}
