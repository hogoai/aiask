"use client";

import Link from "next/link";
import { ArrowRight, Clock3, MessageCircle, Plus, X } from "lucide-react";
import type { InsightCardModel } from "../../lib/proactive/presentation";

export default function InsightCard({ insight, compact = false, onDiscuss, onAddTask, onLater, onDismiss }: {
  insight: InsightCardModel;
  compact?: boolean;
  onDiscuss: () => void;
  onAddTask?: () => void;
  onLater: () => void;
  onDismiss: () => void;
}) {
  const date = insight.date ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date(insight.date + "T12:00:00")) : null;
  return <article className={"proactive-insight-card" + (compact ? " is-compact" : "")}>
    <div className="proactive-insight-top"><span>{insight.category}</span><span>{insight.source}{date ? ` · ${date}` : ""}</span></div>
    <h3><Link href={insight.href}>{insight.title}</Link></h3>
    <p>{insight.detail}</p>
    <div className="proactive-insight-actions">
      <button type="button" className="proactive-insight-primary" onClick={onDiscuss}><MessageCircle size={15} /> Discuss</button>
      {onAddTask && <button type="button" onClick={onAddTask}><Plus size={15} /> Add preparation task</button>}
      <button type="button" aria-label={`Snooze insight: ${insight.title}`} onClick={onLater}><Clock3 size={15} /> Later</button>
      <button type="button" aria-label={`Dismiss insight: ${insight.title}`} onClick={onDismiss}><X size={15} /> Dismiss</button>
      {compact && <Link className="proactive-insight-view" href={insight.href}>View record <ArrowRight size={14} /></Link>}
    </div>
  </article>;
}
