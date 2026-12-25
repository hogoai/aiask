"use client";

import { useEffect, useState } from "react";
import { useInterfaceText } from "../i18n/client";
import { dateLocales } from "../i18n/config";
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
  const { tx, say, locale } = useInterfaceText();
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
          setPreview({ records: [], invalidCount: inspection.invalidCount, totalCount: inspection.totalRecords, statuses: {}, accountLabel: "" });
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
  if (!available) return <p className="notes-migration-error" role="alert">{tx("migration.notesNoStorage")}</p>;
  if (!preview || (preview.totalCount === 0 && !error)) return null;

  const alreadyImported = preview.records.filter(record => preview.statuses[record.id]?.status === "imported").length;
  const pending = preview.records.filter(record => preview.statuses[record.id]?.status !== "imported");
  const recipient = preview.accountLabel || tx("migration.yourAccount");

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
        ? tx("migration.notesPartly", { count: importedCount, failed: failedCount })
        : importedCount
          ? tx("migration.notesDone", { count: importedCount, account: recipient })
          : alreadyCount
            ? tx("migration.notesAlready")
            : tx("migration.notesNone"));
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
    <aside className="notes-migration-banner" aria-label={tx("migration.notesLabel")}>
      <div className="notes-migration-icon"><ShieldCheck size={17}/></div>
      <div className="notes-migration-copy">
      <b>{!previewReady && loading ? tx("migration.notesChecking") : pending.length > 0 ? tx("migration.notesFound", { count: pending.length }) : preview.invalidCount > 0 ? tx("migration.notesReview") : tx("migration.notesImported")}</b>
        <span>{tx("migration.notesSeparate")}</span>
      </div>
      <button type="button" className="notes-migration-open" onClick={() => { setOpen(true); setError(""); }}>{tx("migration.notesOpen")} <ArrowRight size={14}/>
      </button>
    </aside>
    {error && !open && <p className="notes-migration-error" role="alert">{say(error)} <button type="button" onClick={() => { setOpen(true); setRetryPreview(value => value + 1); }}>{tx("migration.retryPreview")}</button></p>}
    {open && <div className="modal-backdrop notes-migration-backdrop" onClick={() => !busy && setOpen(false)}>
      <section className="notes-migration-modal" role="dialog" aria-modal="true" aria-labelledby="notes-migration-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="notes-migration-close" aria-label={tx("common.close")} disabled={busy} onClick={() => setOpen(false)}><X size={17}/></button>
        <div className="section-kicker">{tx("migration.kicker")}</div>
        <h2 id="notes-migration-title">{tx("migration.notesTitle")}</h2>
        <p className="notes-migration-lead">{tx("migration.notesLead")}</p>
        <dl className="notes-migration-counts">
          <div><dt>{tx("migration.valid")}</dt><dd>{preview.records.length}</dd></div>
          <div><dt>{tx("migration.previously")}</dt><dd>{previewReady ? alreadyImported : "—"}</dd></div>
          <div><dt>{tx("migration.willImport")}</dt><dd>{previewReady ? pending.length : "—"}</dd></div>
          <div><dt>{tx("migration.invalidKept")}</dt><dd>{preview.invalidCount}</dd></div>
        </dl>
        <p className="notes-migration-recipient">{tx("migration.destination")} <b>{recipient}</b></p>
        {pending.length > 0 && <div className="notes-migration-record-preview">
          <b>{tx("migration.notesList")}</b>
          <ul>{pending.slice(0, 5).map(record => <li key={record.id}>
            <span><strong>{say(record.type ?? "Idea")}</strong><small>{record.text.split(/\r?\n/)[0]?.trim().slice(0, 120) || tx("migration.untitledNote")}</small></span>
            <time>{new Date(record.createdAt).toLocaleDateString(dateLocales[locale], { year: "numeric", month: "short", day: "numeric" })}</time>
          </li>)}</ul>
          {pending.length > 5 && <small>{tx("migration.notesMore", { count: pending.length - 5 })}</small>}
        </div>}
        <p className="notes-migration-privacy">{tx("migration.notesSent")}</p>
        {error && <p className="notes-migration-error" role="alert">{say(error)}</p>}
        {!previewReady && !loading && <button type="button" className="notes-migration-retry" onClick={() => setRetryPreview(value => value + 1)}>{tx("migration.retryPreview")}</button>}
        {result && <p className="notes-migration-result" role="status"><Check size={15}/>{result}</p>}
        <div className="notes-migration-actions">
          <button type="button" className="button button-outline-light" disabled={busy} onClick={() => setOpen(false)}>{tx("common.close")}</button>
          <button type="button" className="button button-dark" disabled={busy || !previewReady || pending.length === 0} onClick={() => void importNotes()}>
            {busy ? <><LoaderCircle className="notes-migration-spinner" size={14}/> {tx("migration.importing")}</> : pending.length === 0 ? tx("migration.notesNothing") : <>{tx("migration.notesImport", { count: pending.length })} <ArrowRight size={14}/></>}
          </button>
        </div>
        <small>{tx("migration.notesOnce")}</small>
      </section>
    </div>}
  </>;
}
