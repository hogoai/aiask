"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
  if (status === "ready") return "Ready";
  if (status === "retry") return "Retry";
  if (status === "already_imported") return "Already imported";
  if (status === "conflict") return "Conflict";
  return "Needs review";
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
  }, [local.invalidCount, local.records, loading, preview]);
  const candidates = useMemo(() => local.records.filter(record => record.status === "ready"
    && (preview?.statuses[record.sourceRecordId]?.status === "ready" || preview?.statuses[record.sourceRecordId]?.status === "retry")), [local.records, preview]);
  const recipient = preview?.accountEmail || preview?.userId || "your signed-in account";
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
    <aside className="notes-migration-banner" aria-label="Local Calendar import">
      <div className="notes-migration-icon"><ShieldCheck size={17}/></div>
      <div className="notes-migration-copy">
        <b>{local.unreadable ? "Browser Calendar storage is unavailable" : local.totalCount + " local Calendar event" + (local.totalCount === 1 ? "" : "s") + " found in this browser"}</b>
        <span>Calendar events stay here until you review and confirm an import. Task deadline projections are excluded.</span>
      </div>
      <button type="button" className="notes-migration-open" onClick={() => { setOpen(true); setError(""); }}>Review local events <ArrowRight size={14}/></button>
    </aside>
    {previewError && !open && <p className="notes-migration-error" role="alert">{previewError} <button type="button" onClick={() => setRetry(value => value + 1)}>Retry preview</button></p>}
    {open && <div className="modal-backdrop notes-migration-backdrop" onClick={() => !busy && setOpen(false)}>
      <section className="notes-migration-modal" role="dialog" aria-modal="true" aria-labelledby="calendar-migration-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="notes-migration-close" aria-label="Close" disabled={busy} onClick={() => setOpen(false)}><X size={17}/></button>
        <div className="section-kicker">LOCAL DATA REVIEW</div>
        <h2 id="calendar-migration-title">Review browser Calendar events.</h2>
        <p className="notes-migration-lead">These events are saved only in this browser. Review the destination and import status first. Nothing is sent until you confirm.</p>
        <dl className="notes-migration-counts">
          <div><dt>Local events</dt><dd>{local.totalCount}</dd></div>
          <div><dt>Ready to import</dt><dd>{loading ? "—" : counts.ready}</dd></div>
          <div><dt>Failed imports to retry</dt><dd>{loading ? "—" : counts.retry}</dd></div>
          <div><dt>Already imported</dt><dd>{loading ? "—" : counts.already}</dd></div>
          <div><dt>Invalid or conflicting</dt><dd>{counts.review + counts.conflicts}</dd></div>
        </dl>
        <p className="notes-migration-recipient">Destination account: <b>{recipient}</b></p>
        {unownedCount > 0 && <p className="notes-migration-privacy">{unownedCount} event(s) have no stored account owner. Confirming explicitly copies eligible events to {recipient}.</p>}
        {local.conflictCount > 0 && <p className="notes-migration-privacy">{local.conflictCount} event(s) have another account owner, duplicate IDs, or invalid ownership. They remain local for review.</p>}
        {local.unreadable && <p className="notes-migration-error" role="alert">The local planner data could not be read safely. It has not been changed or sent.</p>}
        {local.records.length > 0 && <div className="notes-migration-record-preview">
          <b>Local Calendar review</b>
          <ul>{local.records.slice(0, 5).map(record => {
            const state = record.status !== "ready" ? "Needs review" : loading ? "Checking…" : statusLabel(preview?.statuses[record.sourceRecordId]?.status ?? "needs_review");
            const reason = record.status !== "ready" ? issueLabel(record.reason) : loading ? null : issueLabel(preview?.statuses[record.sourceRecordId]?.issueCode ?? null);
            return <li key={record.sourceRecordId}><span><strong>{state}</strong><small>{record.title || "Untitled local event"}</small>{reason && <small className="notes-migration-review-reason">{reason}</small>}</span></li>;
          })}</ul>
          {local.records.length > 5 && <small>And {local.records.length - 5} more local event(s).</small>}
        </div>}
        <p className="notes-migration-privacy">Import creates a cloud copy. It does not delete or rewrite local Calendar events or linked tasks. Calendar deadlines are never imported as separate events.</p>
        {error && <p className="notes-migration-error" role="alert">{error}</p>}
        {previewError && <p className="notes-migration-error" role="alert">{previewError}</p>}
        {busy && <p className="notes-migration-result" role="status"><LoaderCircle className="notes-migration-spinner" size={15}/>Imported and verified {progress} of {candidates.length} event(s)…</p>}
        {result && <p className="notes-migration-result" role="status"><Check size={15}/>{result.importedCount} imported and verified; {result.alreadyImportedCount} already present; {result.needsReviewCount + result.failedCount} need review or retry.</p>}
        {loading && <p role="status">Checking this account’s Calendar import history…</p>}
        <div className="notes-migration-actions">
          <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setOpen(false)}>Later</button>
          {(previewError || local.unreadable) && <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setRetry(value => value + 1)}>Retry</button>}
          {!loading && !previewError && candidates.length > 0 && <button type="button" className="button button-dark" disabled={busy} onClick={() => void importEvents()}>
            {busy ? <><LoaderCircle className="notes-migration-spinner" size={14}/> Importing…</> : counts.retry > 0 && counts.ready === 0 ? "Retry " + counts.retry + " event" + (counts.retry === 1 ? "" : "s") : "Import " + candidates.length + " event" + (candidates.length === 1 ? "" : "s")} <ArrowRight size={14}/>
          </button>}
        </div>
        <small>Original browser records are retained. There is no ongoing sync.</small>
      </section>
    </div>}
  </>;
}
