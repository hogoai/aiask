"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Check, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { inspectLocalIdeas, IDEA_KEY, type IdeaRecord } from "../lib/workspace/browser-records";
import { importConfirmedLocalIdeas, previewLocalIdeaImport } from "../lib/workspace/notes-client";
import "./notes-migration.css";

type PreviewState = {
  records: IdeaRecord[];
  invalidCount: number;
  totalCount: number;
  statuses: Record<string, { status: string; targetId: string | null }>;
  accountLabel: string;
};

export default function NotesMigration({ userId, onImported }: { userId: string; onImported: () => Promise<void> }) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [previewReady, setPreviewReady] = useState(false);
  const [retryPreview, setRetryPreview] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      setLoading(true);
      setError("");
      setPreviewReady(false);
      try {
        const inspection = inspectLocalIdeas({ getItem: key => window.localStorage.getItem(key) });
        if (!active) return;
        setAvailable(inspection.storageAvailable);
        if (!inspection.storageAvailable) {
          setPreview(null);
          setLoading(false);
          return;
        }
        if (inspection.records.length === 0) {
          setPreview({ records: [], invalidCount: inspection.invalidCount, totalCount: inspection.totalRecords, statuses: {}, accountLabel: "your account" });
          setPreviewReady(true);
          setLoading(false);
          return;
        }
        setPreview({
          records: inspection.records,
          invalidCount: inspection.invalidCount,
          totalCount: inspection.totalRecords,
          statuses: {},
          accountLabel: userId,
        });
        const response = await previewLocalIdeaImport(inspection.records.map(record => record.id), userId);
        if (!active) return;
        setPreview({
          records: inspection.records,
          invalidCount: inspection.invalidCount,
          totalCount: inspection.totalRecords,
          statuses: response.statuses,
          accountLabel: response.accountEmail || response.userId,
        });
        setPreviewReady(true);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "The local note preview could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === IDEA_KEY) void refresh(); };
    window.addEventListener("storage", onStorage);
    return () => { active = false; window.removeEventListener("storage", onStorage); };
  }, [userId, retryPreview]);

  if (!userId) return null;
  if (!available) return <p className="notes-migration-error" role="alert">Browser storage is unavailable, so local notes cannot be reviewed for import.</p>;
  if (!preview || (preview.totalCount === 0 && !error)) return null;

  const alreadyImported = preview.records.filter(record => preview.statuses[record.id]?.status === "imported").length;
  const pending = preview.records.filter(record => preview.statuses[record.id]?.status !== "imported");
  const recipient = preview.accountLabel;

  async function importNotes() {
    if (busy || pending.length === 0) return;
    setBusy(true);
    setError("");
    setResult("");
    let importedCount = 0;
    let alreadyCount = 0;
    let failedCount = 0;
    try {
      for (let index = 0; index < pending.length; index += 500) {
        const chunk = pending.slice(index, index + 500);
        const response = await importConfirmedLocalIdeas(chunk, userId);
        if (response.userId !== userId) throw new Error("The signed-in account changed. Reload and review the local notes again.");
        importedCount += response.importedCount;
        alreadyCount += response.alreadyImportedCount;
        failedCount += response.failedCount;
      }
      await onImported();
      setResult(failedCount
        ? `${importedCount} note${importedCount === 1 ? "" : "s"} imported. ${failedCount} could not be verified and can be retried.`
        : importedCount
          ? `${importedCount} note${importedCount === 1 ? "" : "s"} imported and verified for ${recipient}.`
          : alreadyCount
            ? "These notes were already imported. No duplicates were created."
            : "No new notes needed importing.");
      const inspection = inspectLocalIdeas({ getItem: key => window.localStorage.getItem(key) });
      const statusResponse = await previewLocalIdeaImport(inspection.records.map(record => record.id), userId);
      setPreview({
        records: inspection.records,
        invalidCount: inspection.invalidCount,
        totalCount: inspection.totalRecords,
        statuses: statusResponse.statuses,
        accountLabel: statusResponse.accountEmail || statusResponse.userId,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The import could not be completed. Your browser notes are unchanged.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <aside className="notes-migration-banner" aria-label="Local note migration">
      <div className="notes-migration-icon"><ShieldCheck size={17}/></div>
      <div className="notes-migration-copy">
      <b>{!previewReady && loading ? "Checking local notes for previous imports…" : pending.length > 0 ? `${pending.length} local note${pending.length === 1 ? "" : "s"} found in this browser` : preview.invalidCount > 0 ? "Some browser records need review" : "Local browser notes already imported"}</b>
        <span>Browser notes stay separate from your cloud Notes &amp; Ideas until you review and confirm an import.</span>
      </div>
      <button type="button" className="notes-migration-open" onClick={() => { setOpen(true); setError(""); }}>
        Review local notes <ArrowRight size={14}/>
      </button>
    </aside>
    {error && !open && <p className="notes-migration-error" role="alert">{error} <button type="button" onClick={() => { setOpen(true); setRetryPreview(value => value + 1); }}>Retry preview</button></p>}
    {open && <div className="modal-backdrop notes-migration-backdrop" onClick={() => !busy && setOpen(false)}>
      <section className="notes-migration-modal" role="dialog" aria-modal="true" aria-labelledby="notes-migration-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="notes-migration-close" aria-label="Close" disabled={busy} onClick={() => setOpen(false)}><X size={17}/></button>
        <div className="section-kicker">LOCAL DATA REVIEW</div>
        <h2 id="notes-migration-title">Review browser notes.</h2>
        <p className="notes-migration-lead">These notes are currently stored only in this browser. Review the counts before sending anything to your account.</p>
        <dl className="notes-migration-counts">
          <div><dt>Valid notes</dt><dd>{preview.records.length}</dd></div>
          <div><dt>Previously imported</dt><dd>{previewReady ? alreadyImported : "—"}</dd></div>
          <div><dt>Will be imported</dt><dd>{previewReady ? pending.length : "—"}</dd></div>
          <div><dt>Invalid records kept here</dt><dd>{preview.invalidCount}</dd></div>
        </dl>
        <p className="notes-migration-recipient">Destination account: <b>{recipient}</b></p>
        {pending.length > 0 && <div className="notes-migration-record-preview">
          <b>Notes to import</b>
          <ul>{pending.slice(0, 5).map(record => <li key={record.id}>
            <span><strong>{record.type ?? "Idea"}</strong><small>{record.text.split(/\r?\n/)[0]?.trim().slice(0, 120) || "Untitled note"}</small></span>
            <time>{new Date(record.createdAt).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" })}</time>
          </li>)}</ul>
          {pending.length > 5 && <small>And {pending.length - 5} more note{pending.length - 5 === 1 ? "" : "s"}.</small>}
        </div>}
        <p className="notes-migration-privacy">Only note records are sent after you confirm. Original browser data remains in this browser, including if the import is partial or fails.</p>
        {error && <p className="notes-migration-error" role="alert">{error}</p>}
        {!previewReady && !loading && <button type="button" className="notes-migration-retry" onClick={() => setRetryPreview(value => value + 1)}>Retry preview</button>}
        {result && <p className="notes-migration-result" role="status"><Check size={15}/>{result}</p>}
        <div className="notes-migration-actions">
          <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setOpen(false)}>Close</button>
          <button type="button" className="button button-dark" disabled={busy || !previewReady || pending.length === 0} onClick={() => void importNotes()}>
            {busy ? <><LoaderCircle className="notes-migration-spinner" size={14}/> Importing…</> : pending.length === 0 ? "No notes to import" : <>Import {pending.length} note{pending.length === 1 ? "" : "s"} <ArrowRight size={14}/></>}
          </button>
        </div>
        <small>Import is a one-time copy. It does not delete browser data or enable ongoing offline sync.</small>
      </section>
    </div>}
  </>;
}
