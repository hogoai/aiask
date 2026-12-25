"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useInterfaceText } from "../i18n/client";
import { ArrowRight, Check, LoaderCircle, ShieldCheck, X } from "lucide-react";
import {
  inspectLocalPlannerTasksSnapshot,
  type LocalPlannerTaskReview,
} from "../lib/tasks/contracts";
import { importConfirmedTasks, previewLocalTasks, type TaskImportPreview, type TaskImportResult, type TaskImportStatus } from "../lib/tasks/import-client";
import { PLANNER_KEY } from "../lib/workspace/browser-records";
import "./notes-migration.css";

const STORAGE_MISSING = "\u0000aiask-planner-missing";
const STORAGE_UNAVAILABLE = "\u0000aiask-planner-unavailable";
const PLANNER_EVENT = "aiask:planner-change";
const EMPTY_LOCAL = { totalCount: 0, invalidCount: 0, conflictCount: 0, plannerUnreadable: false, records: [] as LocalPlannerTaskReview[] };

function getPlannerSnapshot() {
  if (typeof window === "undefined") return STORAGE_MISSING;
  try { return window.localStorage.getItem(PLANNER_KEY) ?? STORAGE_MISSING; }
  catch { return STORAGE_UNAVAILABLE; }
}

function getServerSnapshot() { return STORAGE_MISSING; }

function subscribeToPlanner(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === PLANNER_KEY) listener(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PLANNER_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PLANNER_EVENT, listener);
  };
}

function reviewStamp(userId: string, snapshot: string, retry: number) {
  let hash = 2166136261;
  for (let index = 0; index < snapshot.length; index += 1) hash = Math.imul(hash ^ snapshot.charCodeAt(index), 16777619);
  return `${userId}:${snapshot.length}:${hash >>> 0}:${retry}`;
}

function statusLabel(status: string) {
  if (status === "ready") return "ready";
  if (status === "retry") return "retry";
  if (status === "already_imported") return "done";
  if (status === "conflict") return "conflict";
  return "review";
}

function reviewReason(status: TaskImportStatus, issueCode: string | null | undefined) {
  const reasons: Record<string, string> = {
    source_payload_changed: "This browser task differs from the earlier import. The existing cloud task was left unchanged.",
    import_target_changed: "The cloud task changed after the earlier import. Review both copies; no cloud changes were made.",
    import_target_deleted: "The cloud task from the earlier import was deleted. Review this browser copy before importing again.",
    task_reference_not_authorized: "A linked note, document, or conversation is not available to this account.",
    task_constraints_rejected: "The task does not meet the current cloud task rules. Keep it local and review its fields.",
    task_import_payload_invalid: "The task details did not pass server validation. Keep the browser copy and review it.",
    canonical_payload_invalid: "The reviewed task did not pass server validation. Keep the browser copy and review it.",
    verification_failed: "A cloud task was created or found, but its saved values did not match this browser copy. Check the cloud task before retrying.",
    manifest_payload_mismatch: "The task changed during review. Reopen this review before taking action.",
    manifest_record_unexpected: "The import list did not match the reviewed tasks. No cloud task was changed.",
    completed_batch_missing_record: "The earlier import batch is incomplete. Keep this browser copy and review it before retrying.",
  };

  if (status === "already_imported") return "This task is already present in the cloud account; no action is needed.";
  if (status === "retry") return "A previous attempt did not finish. Review the task before retrying.";
  if (status === "ready") return null;
  return (issueCode && reasons[issueCode])
    || (status === "conflict"
      ? "This task conflicts with an earlier import. Existing cloud data will not be overwritten."
      : "The server marked this task for review but did not provide a safe reason. Keep the browser copy unchanged.");
}

export default function TaskMigration({ userId, onImported }: { userId: string; onImported: () => Promise<void> }) {
  const { tx, say } = useInterfaceText();
  const rawSnapshot = useSyncExternalStore(subscribeToPlanner, getPlannerSnapshot, getServerSnapshot);
  const snapshot = useMemo(() => rawSnapshot === STORAGE_MISSING
    ? EMPTY_LOCAL
    : inspectLocalPlannerTasksSnapshot(rawSnapshot, userId), [rawSnapshot, userId]);
  const [retryPreview, setRetryPreview] = useState(0);
  const [remoteState, setRemoteState] = useState<{ key: string; preview?: TaskImportPreview; error?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState<TaskImportResult | null>(null);
  const activeRef = useRef(true);
  const key = useMemo(() => reviewStamp(userId, rawSnapshot, retryPreview), [userId, rawSnapshot, retryPreview]);
  const loading = rawSnapshot !== STORAGE_UNAVAILABLE && !snapshot.plannerUnreadable && remoteState?.key !== key;
  const currentPreview = remoteState?.key === key ? remoteState.preview : undefined;
  const previewError = remoteState?.key === key ? remoteState.error : undefined;
  const eligibleLocal = useMemo(() => snapshot.records.filter(record => record.status === "ready" && record.task && record.issues.length === 0), [snapshot.records]);
  const safeRecords = useMemo(() => snapshot.records.filter(record => record.task && record.issues.length === 0), [snapshot.records]);
  const unownedCount = useMemo(() => snapshot.records.filter(record => record.ownership === "unowned" && record.status === "ready").length, [snapshot.records]);
  const hasLocalCalendarLinks = useMemo(() => eligibleLocal.some(record => Boolean(record.raw && typeof record.raw === "object" && "eventId" in record.raw && record.raw.eventId)), [eligibleLocal]);

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; };
  }, []);

  useEffect(() => {
    if (rawSnapshot === STORAGE_UNAVAILABLE || snapshot.plannerUnreadable || snapshot.totalCount === 0) return;
    let active = true;
    void (async () => {
      try {
        const preview = await previewLocalTasks(safeRecords.map(record => record.task!), userId);
        if (active && activeRef.current) setRemoteState({ key, preview });
      } catch (caught) {
        if (active && activeRef.current) setRemoteState({ key, error: caught instanceof Error ? caught.message : "Local tasks could not be checked." });
      }
    })();
    return () => { active = false; };
  }, [key, rawSnapshot, safeRecords, snapshot.plannerUnreadable, snapshot.totalCount, userId]);

  const counts = useMemo(() => {
    const statuses = currentPreview?.statuses ?? {};
    let ready = 0;
    let retry = 0;
    let alreadyImported = 0;
    let conflicts = 0;
    let needsReview = 0;
    for (const record of eligibleLocal) {
      const state = record.sourceRecordId ? statuses[record.sourceRecordId]?.status : undefined;
      if (!state || state === "ready") ready += 1;
      else if (state === "retry") retry += 1;
      else if (state === "already_imported") alreadyImported += 1;
      else if (state === "conflict") conflicts += 1;
      else needsReview += 1;
    }
    return { ready, retry, alreadyImported, conflicts, needsReview };
  }, [currentPreview, eligibleLocal]);

  if (!userId || snapshot.totalCount === 0) return null;

  const storageUnavailable = rawSnapshot === STORAGE_UNAVAILABLE;
  const recipient = currentPreview?.accountEmail || currentPreview?.userId || tx("migration.signedInAccount");
  const importCandidates = eligibleLocal.filter(record => {
    const status = record.sourceRecordId ? currentPreview?.statuses[record.sourceRecordId]?.status : undefined;
    return !status || status === "ready" || status === "retry" || status === "conflict";
  });

  async function importTasks() {
    if (busy || !currentPreview || importCandidates.length === 0) return;
    setBusy(true);
    setError("");
    setResult(null);
    setProgress(0);
    let verifiedNew = 0;
    const aggregate: TaskImportResult = { userId, importedCount: 0, alreadyImportedCount: 0, needsReviewCount: 0, failedCount: 0, results: [] };
    try {
      for (let offset = 0; offset < importCandidates.length; offset += 100) {
        if (!activeRef.current || getPlannerSnapshot() !== rawSnapshot) {
          throw new Error("Browser To-do data changed during review. No further tasks were sent; review the refreshed list and try again.");
        }
        const chunk = importCandidates.slice(offset, offset + 100);
        const response = await importConfirmedTasks(chunk.map(record => record.raw), userId);
        if (response.userId !== userId) throw new Error("The signed-in account changed. Reload and review the local tasks again.");
        aggregate.importedCount += response.importedCount;
        aggregate.alreadyImportedCount += response.alreadyImportedCount;
        aggregate.needsReviewCount += response.needsReviewCount;
        aggregate.failedCount += response.failedCount;
        aggregate.results.push(...response.results);
        verifiedNew += response.importedCount;
        setProgress(Math.min(offset + chunk.length, importCandidates.length));
      }
      if (!activeRef.current) return;
      setResult(aggregate);
      if (verifiedNew > 0) await onImported();
      setRetryPreview(value => value + 1);
    } catch (caught) {
      if (activeRef.current) setError(caught instanceof Error ? caught.message : "The import could not be completed. Original browser tasks remain unchanged.");
    } finally {
      if (activeRef.current) setBusy(false);
    }
  }

  return <>
    <aside className="notes-migration-banner" aria-label={tx("migration.tasksLabel")}>
      <div className="notes-migration-icon"><ShieldCheck size={17}/></div>
      <div className="notes-migration-copy">
        <b>{storageUnavailable ? tx("migration.tasksNoStorage") : snapshot.plannerUnreadable ? tx("migration.tasksAttention") : tx("migration.tasksFound", { count: snapshot.totalCount })}</b>
        <span>{tx("migration.tasksSeparate")}</span>
      </div>
      <button type="button" className="notes-migration-open" onClick={() => { setOpen(true); setError(""); }}>{tx("migration.tasksOpen")} <ArrowRight size={14}/>
      </button>
    </aside>
    {previewError && !open && <p className="notes-migration-error" role="alert">{say(previewError)} <button type="button" onClick={() => setRetryPreview(value => value + 1)}>{tx("migration.retryPreview")}</button></p>}
    {open && <div className="modal-backdrop notes-migration-backdrop" onClick={() => !busy && setOpen(false)}>
      <section className="notes-migration-modal" role="dialog" aria-modal="true" aria-labelledby="task-migration-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="notes-migration-close" aria-label={tx("common.close")} disabled={busy} onClick={() => setOpen(false)}><X size={17}/></button>
        <div className="section-kicker">{tx("migration.kicker")}</div>
        <h2 id="task-migration-title">{tx("migration.tasksTitle")}</h2>
        <p className="notes-migration-lead">{tx("migration.tasksLead")}</p>
        <dl className="notes-migration-counts">
          <div><dt>{tx("migration.tasksLocal")}</dt><dd>{snapshot.totalCount}</dd></div>
          <div><dt>{tx("migration.ready")}</dt><dd>{loading ? "—" : counts.ready}</dd></div>
          <div><dt>{tx("migration.failed")}</dt><dd>{loading ? "—" : counts.retry}</dd></div>
          <div><dt>{tx("migration.already")}</dt><dd>{loading ? "—" : counts.alreadyImported}</dd></div>
          <div><dt>{tx("migration.conflicting")}</dt><dd>{snapshot.invalidCount + (loading ? 0 : counts.conflicts + counts.needsReview)}</dd></div>
        </dl>
        <p className="notes-migration-recipient">{tx("migration.destination")} <b>{recipient}</b></p>
        {snapshot.conflictCount > 0 && <p className="notes-migration-privacy">{tx("migration.tasksOther", { count: snapshot.conflictCount })}</p>}
        {unownedCount > 0 && <p className="notes-migration-privacy">{tx("migration.tasksUnowned", { count: unownedCount, account: recipient })}</p>}
        {hasLocalCalendarLinks && <p className="notes-migration-privacy">{tx("migration.tasksEvents")}</p>}
        {storageUnavailable && <p className="notes-migration-error" role="alert">{tx("migration.tasksNoReview")}</p>}
        {snapshot.plannerUnreadable && <p className="notes-migration-error" role="alert">{tx("migration.unsafe")}</p>}
        {!storageUnavailable && !snapshot.plannerUnreadable && eligibleLocal.length > 0 && <div className="notes-migration-record-preview">
          <b>{tx("migration.tasksReview")}</b>
          <ul>{eligibleLocal.slice(0, 5).map(record => {
            const previewStatus = currentPreview?.statuses[record.sourceRecordId ?? ""];
            const status = previewStatus?.status ?? "ready";
            const state = loading ? tx("migration.checking") : tx(`migration.status.${statusLabel(status)}`);
            const reason = loading ? null : reviewReason(status, previewStatus?.issueCode);
            return <li key={`${record.index}:${record.sourceRecordId}`}><span><strong>{state}</strong><small>{record.title || tx("migration.taskNumber", { number: record.index + 1 })}</small>{reason && <small className="notes-migration-review-reason">{say(reason)}</small>}</span></li>;
          })}</ul>
          {eligibleLocal.length > 5 && <small>{tx("migration.tasksMore", { count: eligibleLocal.length - 5 })}</small>}
        </div>}
        {snapshot.invalidCount > 0 && <p className="notes-migration-privacy">{tx("migration.tasksKept")}</p>}
        <p className="notes-migration-privacy">{tx("migration.tasksCopy")}</p>
        {error && <p className="notes-migration-error" role="alert">{say(error)}</p>}
        {previewError && <p className="notes-migration-error" role="alert">{say(previewError)}</p>}
        {busy && <p className="notes-migration-result" role="status"><LoaderCircle className="notes-migration-spinner" size={15}/>{tx("migration.tasksProgress", { done: progress, total: importCandidates.length })}</p>}
        {result && <p className="notes-migration-result" role="status"><Check size={15}/>{tx("migration.result", { imported: result.importedCount, present: result.alreadyImportedCount, review: result.needsReviewCount + result.failedCount })}</p>}
        {loading && <p role="status">{tx("migration.history")}</p>}
        {!loading && !previewError && currentPreview && importCandidates.length > 0 && <p className="notes-migration-recipient">{counts.conflicts > 0 ? tx("migration.tasksConflicts", { count: counts.conflicts }) : tx("migration.tasksOnlyValid")}</p>}
        <div className="notes-migration-actions">
          <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setOpen(false)}>{tx("migration.later")}</button>
          {(previewError || snapshot.plannerUnreadable || storageUnavailable) && <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setRetryPreview(value => value + 1)}>{tx("common.retry")}</button>}
          {!previewError && !snapshot.plannerUnreadable && !storageUnavailable && currentPreview && importCandidates.length > 0 && <button type="button" className="button button-dark" disabled={busy || loading || !currentPreview} onClick={() => void importTasks()}>
            {busy ? <><LoaderCircle className="notes-migration-spinner" size={14}/> {tx("migration.importing")}</> : counts.conflicts > 0 && counts.ready + counts.retry === 0 ? <>{tx("migration.tasksReviewConflicts", { count: counts.conflicts })} <ArrowRight size={14}/></> : counts.ready === 0 && counts.retry > 0 ? <>{tx("migration.tasksRetry", { count: counts.retry, more: counts.conflicts ? tx("migration.andReview", { count: counts.conflicts }) : "" })} <ArrowRight size={14}/></> : <>{counts.ready ? tx("migration.tasksImport", { count: counts.ready }) : tx("migration.tasksImportAll")}{counts.retry ? tx("migration.andRetry", { count: counts.retry }) : ""}{counts.conflicts ? " " + tx("migration.andReview", { count: counts.conflicts }) : ""} <ArrowRight size={14}/></>}
          </button>}
        </div>
        <small>{tx("migration.retained")}</small>
      </section>
    </div>}
  </>;
}
