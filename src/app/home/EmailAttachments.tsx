"use client";

import { useState } from "react";
import { Paperclip, X } from "lucide-react";
import { loadGeneratedFiles, openGeneratedFile } from "../../lib/documents/generated-files-client";
import { GENERATED_FILE_LABELS, groupGeneratedFiles, type GeneratedFile } from "../../lib/documents/generated-file-types";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "../../lib/email/email-file";

export type AttachedFile = { id: string; file: File };

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Files that AIASK created, chosen by the user for one email. */
export default function EmailAttachments({ ownerId, conversationId, items, change }: {
  ownerId: string; conversationId: string; items: AttachedFile[]; change: (update: (current: AttachedFile[]) => AttachedFile[]) => void;
}) {
  const [files, setFiles] = useState<GeneratedFile[]>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try { await action(); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "Your files are unavailable right now."); }
    finally { setBusy(false); }
  }
  const load = () => act(async () => {
    const found = groupGeneratedFiles((await loadGeneratedFiles(ownerId)).files).map(group => group.latest);
    setFiles(found);
    if (!found.length) setProblem("Files has no Word, PDF, PowerPoint or Excel file created by AIASK yet.");
  });
  const add = (id: string) => act(async () => {
    const chosen = files?.find(file => file.id === id);
    if (!chosen) return;
    if (items.length >= MAX_ATTACHMENTS) throw new Error(`An email can have up to ${MAX_ATTACHMENTS} files here.`);
    if (items.reduce((sum, item) => sum + item.file.size, chosen.byteSize) > MAX_ATTACHMENT_BYTES)
      throw new Error("Together these files are too large for an email (more than 15 MB).");
    const file = await openGeneratedFile(chosen);
    change(current => current.some(item => item.id === id) ? current : [...current, { id, file }]);
  });

  const open = files?.filter(file => !items.some(item => item.id === file.id)) ?? [];
  const option = (file: GeneratedFile) => <option key={file.id} value={file.id}>{file.title} ({GENERATED_FILE_LABELS[file.kind]})</option>;
  const here = open.filter(file => file.conversationId === conversationId);
  const others = open.filter(file => file.conversationId !== conversationId);

  return <div className="ch-email-files">
    {items.length > 0 && <ul aria-label="Attachments">{items.map(({ id, file }) => <li key={id}>
      <Paperclip size={14} aria-hidden="true"/><span>{file.name} <small>{size(file.size)}</small></span>
      <button type="button" aria-label={`Remove ${file.name}`} onClick={() => change(current => current.filter(item => item.id !== id))}><X size={15}/></button>
    </li>)}</ul>}
    {!files ? <button type="button" className="ch-email-link" onClick={() => void load()} disabled={busy}><Paperclip size={14}/>{busy ? "Loading files…" : "Attach a file"}</button>
      : open.length > 0 && <select aria-label="Attach a file" value="" disabled={busy} onChange={event => void add(event.target.value)}>
        <option value="" disabled>{busy ? "Adding…" : "Choose a file to attach…"}</option>
        {here.length > 0 && <optgroup label="From this conversation">{here.map(option)}</optgroup>}
        {others.length > 0 && <optgroup label="From Files">{others.map(option)}</optgroup>}
      </select>}
    {problem && <p className="ch-email-warn" role="alert">{problem}</p>}
  </div>;
}
