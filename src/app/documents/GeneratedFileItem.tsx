"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useInterfaceText } from "../../i18n/client";
import { dateLocales } from "../../i18n/config";
import { Download, FileSpreadsheet, FileText, LoaderCircle, MessageCircle, Pencil, Presentation, Trash2, X } from "lucide-react";
import { openGeneratedFile } from "../../lib/documents/generated-files-client";
import { saveToDevice } from "../../lib/documents/save-to-device";
import { GENERATED_FILE_LABELS, GENERATED_FILE_MIME_TYPES, MAX_GENERATED_FILE_TITLE, type GeneratedFile, type GeneratedFileGroup } from "../../lib/documents/generated-file-types";
import type { SlideDeck } from "../../lib/documents/slides-contracts";
import FileMenu from "./FileMenu";
import OfficeDocumentPreview from "./OfficeDocumentPreview";
import SlidesView from "./SlidesView";

function size(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function GeneratedFileItem({ group, onDelete, onRename }: {
  group: GeneratedFileGroup; onDelete: (ids: string[]) => Promise<void>; onRename: (ids: string[], title: string) => Promise<void>;
}) {
  const { tx, say, locale } = useInterfaceText();
  const dateFormat = new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium", timeStyle: "short" });
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [name, setName] = useState<string>();
  const [preview, setPreview] = useState<{ file: File; url?: string; deck?: SlideDeck; failure?: string }>();
  const { latest, versions } = group;
  const label = GENERATED_FILE_LABELS[latest.kind];

  async function act(key: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "This file is unavailable right now."); }
    finally { setBusy(undefined); }
  }
  const download = (file: GeneratedFile) => act(file.id, async () => saveToDevice(await openGeneratedFile(file)));
  const open = () => act("preview", async () => {
    const file = await openGeneratedFile(latest);
    if (latest.kind === "pptx") {
      const { readSlidesFile } = await import("../../lib/documents/slides-file");
      const deck = await readSlidesFile(await file.arrayBuffer()).catch(() => undefined);
      setPreview({ file, ...(deck ? { deck } : { failure: "These slides could not be shown here." }) });
      return;
    }
    setPreview({ file, ...(latest.kind === "pdf" ? { url: URL.createObjectURL(file) } : {}) });
  });
  function closePreview() {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(undefined);
  }
  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = name?.trim();
    if (!title) return;
    if (title === latest.title) { setName(undefined); return; }
    void act("rename", async () => {
      await onRename(versions.map(file => file.id), title);
      setName(undefined);
    });
  }
  function remove() {
    if (!window.confirm(tx("created.confirmDelete", { count: versions.length, title: latest.title }))) return;
    void act("delete", () => onDelete(versions.map(file => file.id)));
  }

  return <article className="document-item">
    <div className="document-row">
      <button type="button" className="document-open" onClick={() => void open()} aria-label={tx("created.preview", { title: latest.title })} disabled={Boolean(busy)}>
        <span className="document-icon">{busy === "preview" ? <LoaderCircle className="documents-spinner" size={18}/> : latest.kind === "xlsx" ? <FileSpreadsheet size={18}/> : latest.kind === "pptx" ? <Presentation size={18}/> : <FileText size={18}/>}</span>
        <span className="document-copy"><strong>{latest.title}</strong>
          <span>{tx("created.meta", { type: label, date: dateFormat.format(new Date(latest.createdAt)), version: versions.length > 1 ? tx("created.version", { number: latest.version }) : "" })} · {size(latest.byteSize)}{latest.sourceLabel ? tx("created.from", { source: latest.sourceLabel }) : ""}</span></span>
      </button>
      <div className="document-actions">
        <button type="button" onClick={() => void download(latest)} disabled={Boolean(busy)} aria-label={tx("created.downloadAs", { type: label }) + ": " + latest.title}><Download size={15}/><span>{busy === latest.id ? tx("created.preparing") : tx("created.download")}</span></button>
        <FileMenu label={tx("files.moreFor", { title: latest.title })}>
          {latest.conversationId && <Link href={`/home?conversationId=${encodeURIComponent(latest.conversationId)}`}><MessageCircle size={15}/>{tx("created.continueChat")}</Link>}
          <button type="button" onClick={() => { setError(""); setName(latest.title); }} disabled={Boolean(busy)}><Pencil size={15}/>{tx("created.rename")}</button>
          <button type="button" className="document-delete" onClick={remove} disabled={Boolean(busy)}><Trash2 size={15}/>{busy === "delete" ? tx("created.deleting") : tx("common.delete")}</button>
        </FileMenu>
      </div>
    </div>
    {name !== undefined && <form className="generated-rename" onSubmit={rename} onKeyDown={event => { if (event.key === "Escape" && !busy) setName(undefined); }}>
      <input value={name} onChange={event => setName(event.target.value)} maxLength={MAX_GENERATED_FILE_TITLE} aria-label={tx("created.newName", { title: latest.title })} autoFocus onFocus={event => event.target.select()} disabled={Boolean(busy)}/>
      <button type="submit" disabled={Boolean(busy) || !name.trim()}>{busy === "rename" ? tx("common.saving") : tx("common.save")}</button>
      <button type="button" onClick={() => setName(undefined)} disabled={Boolean(busy)}>{tx("common.cancel")}</button>
    </form>}
    {versions.length > 1 && <details className="generated-versions"><summary>{tx("created.earlier", { count: versions.length - 1 })}</summary>
      <ul>{versions.slice(1).map(file => <li key={file.id}><span>{tx("created.versionLine", { number: file.version, date: dateFormat.format(new Date(file.createdAt)), size: size(file.byteSize) })}</span>
        <button type="button" onClick={() => void download(file)} disabled={Boolean(busy)} aria-label={tx("created.downloadVersion", { number: file.version, title: latest.title })}>{busy === file.id ? tx("created.preparing") : tx("created.download")}</button></li>)}</ul>
    </details>}
    {error && <p className="generated-error" role="alert">{say(error)}</p>}
    {preview && <div className="modal-backdrop" onClick={closePreview}><section className="document-preview-modal" role="dialog" aria-modal="true" aria-label={tx("created.preview", { title: latest.title })} onClick={event => event.stopPropagation()}>
      <header><div><div className="section-kicker">{tx("created.kicker")}</div><h2>{latest.title}</h2></div><div className="document-preview-header-actions">
        <button type="button" onClick={() => saveToDevice(preview.file)} aria-label={tx("created.downloadAs", { type: label })}><Download size={16}/></button>
        <button type="button" onClick={closePreview} aria-label={tx("created.closePreview")}><X size={18}/></button>
      </div></header>
      {preview.failure ? <p>{tx("created.stillDownload", { reason: say(preview.failure) })}</p>
        : preview.deck ? <SlidesView deck={preview.deck}/>
        : preview.url ? <><iframe title={tx("created.pdfPreview", { title: latest.title })} src={preview.url}/>
          <p className="generated-pdf-help">{tx("created.noPages")} <a href={preview.url} target="_blank" rel="noopener">{tx("created.openTab")}</a> {tx("created.orDownload")}</p></>
        : <OfficeDocumentPreview file={preview.file} fileName={latest.fileName} mimeType={GENERATED_FILE_MIME_TYPES[latest.kind]}
          onFailure={failure => setPreview(current => current && { ...current, failure })} />}
    </section></div>}
  </article>;
}
