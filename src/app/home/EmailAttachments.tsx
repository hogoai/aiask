"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { phrase } from "../../i18n/phrases";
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
  const t = useTranslations("files");
  const locale = useLocale();
  const [files, setFiles] = useState<GeneratedFile[]>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try { await action(); }
    catch (reason) { setProblem(reason instanceof Error ? phrase(reason.message, locale) : t("unavailable")); }
    finally { setBusy(false); }
  }
  const load = () => act(async () => {
    const found = groupGeneratedFiles((await loadGeneratedFiles(ownerId)).files).map(group => group.latest);
    setFiles(found);
    if (!found.length) setProblem(t("none"));
  });
  const add = (id: string) => act(async () => {
    const chosen = files?.find(file => file.id === id);
    if (!chosen) return;
    if (items.length >= MAX_ATTACHMENTS) throw new Error(t("tooMany", { count: MAX_ATTACHMENTS }));
    if (items.reduce((sum, item) => sum + item.file.size, chosen.byteSize) > MAX_ATTACHMENT_BYTES)
      throw new Error(t("tooLarge"));
    const file = await openGeneratedFile(chosen);
    change(current => current.some(item => item.id === id) ? current : [...current, { id, file }]);
  });

  const open = files?.filter(file => !items.some(item => item.id === file.id)) ?? [];
  const option = (file: GeneratedFile) => <option key={file.id} value={file.id}>{file.title} ({GENERATED_FILE_LABELS[file.kind]})</option>;
  const here = open.filter(file => file.conversationId === conversationId);
  const others = open.filter(file => file.conversationId !== conversationId);

  return <div className="ch-email-files">
    {items.length > 0 && <ul aria-label={t("attachments")}>{items.map(({ id, file }) => <li key={id}>
      <Paperclip size={14} aria-hidden="true"/><span>{file.name} <small>{size(file.size)}</small></span>
      <button type="button" aria-label={t("remove", { name: file.name })} onClick={() => change(current => current.filter(item => item.id !== id))}><X size={15}/></button>
    </li>)}</ul>}
    {!files ? <button type="button" className="ch-email-link" onClick={() => void load()} disabled={busy}><Paperclip size={14}/>{t(busy ? "loading" : "attach")}</button>
      : open.length > 0 && <select aria-label={t("attach")} value="" disabled={busy} onChange={event => void add(event.target.value)}>
        <option value="" disabled>{t(busy ? "adding" : "choose")}</option>
        {here.length > 0 && <optgroup label={t("here")}>{here.map(option)}</optgroup>}
        {others.length > 0 && <optgroup label={t("others")}>{others.map(option)}</optgroup>}
      </select>}
    {problem && <p className="ch-email-warn" role="alert">{problem}</p>}
  </div>;
}
