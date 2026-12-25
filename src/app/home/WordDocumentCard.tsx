"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { phrase } from "../../i18n/phrases";
import { Download, FileText } from "lucide-react";
import { SizedChart } from "../documents/ChartView";
import { wordFormat, wordRuns, type WordBlock, type WordSnapshot } from "../../lib/documents/word-contracts";

function Runs({ text }: { text: string }): ReactNode {
  return wordRuns(text).map((run, index) => run.bold ? <strong key={index}>{run.text}</strong> : <span key={index}>{run.text}</span>);
}

function Block({ block, language }: { block: WordBlock; language: string }) {
  const t = useTranslations("cards");
  if (block.type === "pagebreak") return <hr aria-label={t("pageBreak")}/>;
  if (block.type === "heading") return <p className={"ch-word-h" + block.level} style={block.align ? { textAlign: block.align } : undefined}>{block.text}</p>;
  if (block.type === "chart") return <div className="ch-word-chart"><p className="ch-word-h3">{block.title}</p><SizedChart chart={block.chart} language={language} label={block.title}/></div>;
  if (block.type === "paragraph") return <p style={block.align ? { textAlign: block.align } : undefined}><Runs text={block.text}/></p>;
  if (block.type === "list") {
    const items = block.items.map((item, index) => <li key={index}><Runs text={item}/></li>);
    return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
  }
  return <div className="ch-word-table"><table>
    {block.columns.some(column => column.trim()) && <thead><tr>{block.columns.map((column, index) => <th key={index}><Runs text={column}/></th>)}</tr></thead>}
    <tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}><Runs text={cell}/></td>)}</tr>)}</tbody>
  </table></div>;
}

export default function WordDocumentCard({ document: snapshot }: { document: WordSnapshot }) {
  const t = useTranslations("cards");
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { content, artifact, fileName } = snapshot;
  const label = wordFormat(snapshot) === "pdf" ? "PDF" : "Word";

  async function download() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ message: artifact.requestMessageId, artifact: artifact.id });
      const response = await fetch(`/api/ai/conversations/${encodeURIComponent(artifact.conversationId)}/word?${query}`, { cache: "no-store" });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.error?.message === "string" ? phrase(payload.error.message, locale) : t("documentFailed"));
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("documentFailed"));
    } finally { setBusy(false); }
  }

  return <section className="ch-export ch-word" aria-label={t("document", { kind: label, title: content.title })}>
    <header><FileText size={18}/><strong>{content.title}</strong><span>{label}{artifact.version > 1 ? ` · ${t("version", { number: artifact.version })}` : ""}</span></header>
    <div className="ch-word-page" lang={content.language} tabIndex={0} role="region" aria-label={t("preview")}>
      {content.showTitle && <p className="ch-word-title">{content.title}</p>}
      {content.blocks.map((block, index) => <Block key={index} block={block} language={content.language}/>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="ch-word-actions">
      <button type="button" onClick={() => void download()} disabled={busy}><Download size={16}/>{busy ? t("preparing") : t("download", { kind: label })}</button>
      <Link href="/?view=documents&files=created">{t("saved")}</Link>
    </div>
  </section>;
}
