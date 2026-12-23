"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowRight, Download, FileSpreadsheet, FileText, LoaderCircle, MessageCircle, Pencil, Presentation, Trash2, X } from "lucide-react";
import { openGeneratedFile } from "../../lib/documents/generated-files-client";
import { GENERATED_FILE_LABELS, GENERATED_FILE_MIME_TYPES, MAX_GENERATED_FILE_TITLE, type GeneratedFile, type GeneratedFileGroup } from "../../lib/documents/generated-file-types";
import type { SlideDeck } from "../../lib/documents/slides-contracts";
import OfficeDocumentPreview from "./OfficeDocumentPreview";
import SlidesView from "./SlidesView";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function size(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function saveToDevice(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function GeneratedFileItem({ group, onDelete, onRename }: {
  group: GeneratedFileGroup; onDelete: (ids: string[]) => Promise<void>; onRename: (ids: string[], title: string) => Promise<void>;
}) {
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
    const count = versions.length > 1 ? `all ${versions.length} versions of ` : "";
    if (!window.confirm(`Delete ${count}“${latest.title}” from Files? This cannot be undone. The preview in its conversation stays there.`)) return;
    void act("delete", () => onDelete(versions.map(file => file.id)));
  }

  return <article className="document-item">
    <button type="button" className="document-open" onClick={() => void open()} aria-label={`Preview ${latest.title}`} disabled={Boolean(busy)}>
      <span className="document-icon">{busy === "preview" ? <LoaderCircle className="documents-spinner" size={18}/> : latest.kind === "xlsx" ? <FileSpreadsheet size={18}/> : latest.kind === "pptx" ? <Presentation size={18}/> : <FileText size={18}/>}</span>
      <span className="document-copy"><strong>{latest.title}</strong>
        <span>{label} · Created by AIASK · {dateFormat.format(new Date(latest.createdAt))}{versions.length > 1 ? ` · Version ${latest.version}` : ""}</span>
        <small>{size(latest.byteSize)}{latest.sourceLabel ? ` · From ${latest.sourceLabel}` : ""}</small></span>
      <ArrowRight size={15} aria-hidden="true" />
    </button>
    {name !== undefined && <form className="generated-rename" onSubmit={rename} onKeyDown={event => { if (event.key === "Escape" && !busy) setName(undefined); }}>
      <input value={name} onChange={event => setName(event.target.value)} maxLength={MAX_GENERATED_FILE_TITLE} aria-label={`New name for ${latest.title}`} autoFocus onFocus={event => event.target.select()} disabled={Boolean(busy)}/>
      <button type="submit" disabled={Boolean(busy) || !name.trim()}>{busy === "rename" ? "Saving…" : "Save"}</button>
      <button type="button" onClick={() => setName(undefined)} disabled={Boolean(busy)}>Cancel</button>
    </form>}
    <div className="document-actions">
      <button type="button" onClick={() => void download(latest)} disabled={Boolean(busy)}><Download size={13}/><span>{busy === latest.id ? "Preparing…" : `Download ${label}`}</span></button>
      {latest.conversationId && <Link href={`/home?conversationId=${encodeURIComponent(latest.conversationId)}`}><MessageCircle size={13}/><span>Continue in chat</span></Link>}
      {name === undefined && <button type="button" onClick={() => { setError(""); setName(latest.title); }} disabled={Boolean(busy)}><Pencil size={13}/><span>Rename</span></button>}
      <button type="button" className="document-delete" onClick={remove} disabled={Boolean(busy)}><Trash2 size={13}/><span>{busy === "delete" ? "Deleting…" : "Delete"}</span></button>
    </div>
    {versions.length > 1 && <details className="generated-versions"><summary>{versions.length - 1} earlier {versions.length === 2 ? "version" : "versions"}</summary>
      <ul>{versions.slice(1).map(file => <li key={file.id}><span>Version {file.version} · {dateFormat.format(new Date(file.createdAt))} · {size(file.byteSize)}</span>
        <button type="button" onClick={() => void download(file)} disabled={Boolean(busy)} aria-label={`Download version ${file.version} of ${latest.title}`}>{busy === file.id ? "Preparing…" : "Download"}</button></li>)}</ul>
    </details>}
    {error && <p className="generated-error" role="alert">{error}</p>}
    {preview && <div className="modal-backdrop" onClick={closePreview}><section className="document-preview-modal" role="dialog" aria-modal="true" aria-label={`Preview ${latest.title}`} onClick={event => event.stopPropagation()}>
      <header><div><div className="section-kicker">CREATED BY AIASK</div><h2>{latest.title}</h2></div><div className="document-preview-header-actions">
        <button type="button" onClick={() => saveToDevice(preview.file)} aria-label={`Download ${label}`}><Download size={16}/></button>
        <button type="button" onClick={closePreview} aria-label="Close preview"><X size={18}/></button>
      </div></header>
      {preview.failure ? <p>{preview.failure} You can still download the file.</p>
        : preview.deck ? <SlidesView deck={preview.deck}/>
        : preview.url ? <><iframe title={`PDF preview: ${latest.title}`} src={preview.url}/>
          <p className="generated-pdf-help">If no pages appear here, <a href={preview.url} target="_blank" rel="noopener">open the PDF in a new tab</a> or download it.</p></>
        : <OfficeDocumentPreview file={preview.file} fileName={latest.fileName} mimeType={GENERATED_FILE_MIME_TYPES[latest.kind]}
          onFailure={failure => setPreview(current => current && { ...current, failure })} />}
    </section></div>}
  </article>;
}
