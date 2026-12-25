"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { phrase } from "../../i18n/phrases";
import { Download, Presentation } from "lucide-react";
import type { SlideSnapshot } from "../../lib/documents/slides-contracts";
import SlidesView from "../documents/SlidesView";

export default function SlideDeckCard({ deck: snapshot }: { deck: SlideSnapshot }) {
  const t = useTranslations("cards");
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { content, artifact, fileName } = snapshot;

  async function download() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ message: artifact.requestMessageId, artifact: artifact.id });
      const response = await fetch(`/api/ai/conversations/${encodeURIComponent(artifact.conversationId)}/slides?${query}`, { cache: "no-store" });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.error?.message === "string" ? phrase(payload.error.message, locale) : t("slidesFailed"));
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
      setError(reason instanceof Error ? reason.message : t("slidesFailed"));
    } finally { setBusy(false); }
  }

  return <section className="ch-export ch-word" aria-label={`PowerPoint ${content.title}`}>
    <header><Presentation size={18}/><strong>{content.title}</strong><span>PowerPoint{artifact.version > 1 ? ` · ${t("version", { number: artifact.version })}` : ""}</span></header>
    <SlidesView deck={content}/>
    {error && <p role="alert">{error}</p>}
    <div className="ch-word-actions">
      <button type="button" onClick={() => void download()} disabled={busy}><Download size={16}/>{busy ? t("preparing") : t("download", { kind: "PowerPoint" })}</button>
      <Link href="/?view=documents&files=created">{t("saved")}</Link>
    </div>
  </section>;
}
