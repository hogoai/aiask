import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { writtenDate } from "../../i18n/config";
import { phrase } from "../../i18n/phrases";
import { checkPlan, type DraftPlan } from "../../lib/ai/plan";
import Link from "next/link";

export default function PlanCard({ plan, update, save }: {
  plan: DraftPlan; update: (value?: DraftPlan) => void; save: () => void;
}) {
  const t = useTranslations("plan");
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const { past, overdue, error } = checkPlan(plan, zone);
  const label = t(plan.kind);
  const saving = plan.status === "saving";
  if (plan.status === "saved") return <p className="ch-plan" role="status">{t("saved", { label, title: plan.title })}</p>;
  const change = (patch: Partial<DraftPlan>) => update({ ...plan, error: undefined, historical: false, ...patch });
  return <section className="ch-plan" aria-label={t("region")}>
    <strong>{t("suggested", { label })}</strong>
    {editing ? <fieldset disabled={saving || plan.status === "failed"}>
      <label>{t("titleField")}<input maxLength={200} value={plan.title} onChange={e => change({ title: e.target.value })}/></label>
      <label>{t("description")}<input maxLength={1000} value={plan.description} onChange={e => change({ description: e.target.value })}/></label>
      <label>{t("date")}<input type="date" value={plan.date} onChange={e => change({ date: e.target.value })}/></label>
      {plan.kind !== "task" && <label>{t(plan.kind === "reminder" ? "reminderTime" : "time")}<input type="time" value={plan.time} onChange={e => change({ time: e.target.value })}/></label>}
    </fieldset> : <><b>{plan.title}</b>{plan.description && <span>{plan.description}</span>}</>}
    <span>{plan.kind === "reminder" && t("reminderWord") + " · "}{plan.date ? writtenDate(plan.date, locale) : t("dateNeeded")} {plan.time} · {zone}</span>
    <small>{t(plan.basis === "source" ? "fromSource" : plan.basis === "user" ? "fromUser" : plan.basis === "uncertain" ? "uncertain" : "proposed")}</small>
    {plan.documentId && <small>{t("source")} · <Link href={`/?view=documents&documentId=${encodeURIComponent(plan.documentId)}`}>{plan.documentName || t("viewSource")}</Link></small>}
    {plan.issue && <small>{t("issued")} · {plan.issue}</small>}
    {plan.receipt && <small>{t("receipt")} · {plan.receipt}</small>}
    {plan.relative && <small>{t("relative")} · {plan.relative}</small>}
    {plan.deadline && <small>{t("deadline")} · {writtenDate(plan.deadline, locale)} {overdue && "· " + t("overdue")}</small>}
    {plan.kind === "reminder" && <small>{t("reminderNote")}</small>}
    {past && plan.kind === "event" && <label><input type="checkbox" disabled={saving} checked={!!plan.historical}
      onChange={e => change({ historical: e.target.checked })}/> {t("historical")}</label>}
    {(error || plan.error) && <span role="alert">{phrase(error || plan.error || "", locale)}</span>}
    <div>
      <button disabled={saving || plan.status === "failed"} onClick={() => setEditing(!editing)}>{t(editing ? "review" : "edit")}</button>
      <button disabled={saving} onClick={() => update()}>{t("dismiss")}</button>
      <button disabled={saving || !!error} onClick={save}>{t(saving ? "saving" : "confirm")}</button>
    </div>
  </section>;
}
