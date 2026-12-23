import { useState } from "react";
import { checkPlan, type DraftPlan } from "../../lib/ai/plan";
import Link from "next/link";

export default function PlanCard({ plan, update, save }: {
  plan: DraftPlan; update: (value?: DraftPlan) => void; save: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const { past, overdue, error } = checkPlan(plan, zone);
  const label = { event: "Calendar event", task: "To-do", reminder: "Reminder · To-do" }[plan.kind];
  const saving = plan.status === "saving";
  if (plan.status === "saved") return <p className="ch-plan" role="status">{label} saved · {plan.title}</p>;
  const change = (patch: Partial<DraftPlan>) => update({ ...plan, error: undefined, historical: false, ...patch });
  return <section className="ch-plan" aria-label="Suggested action">
    <strong>Suggested {label}</strong>
    {editing ? <fieldset disabled={saving || plan.status === "failed"}>
      <label>Title<input maxLength={200} value={plan.title} onChange={e => change({ title: e.target.value })}/></label>
      <label>Description<input maxLength={1000} value={plan.description} onChange={e => change({ description: e.target.value })}/></label>
      <label>Date<input type="date" value={plan.date} onChange={e => change({ date: e.target.value })}/></label>
      {plan.kind !== "task" && <label>{plan.kind === "reminder" ? "Reminder time" : "Time"}<input type="time" value={plan.time} onChange={e => change({ time: e.target.value })}/></label>}
    </fieldset> : <><b>{plan.title}</b>{plan.description && <span>{plan.description}</span>}</>}
    <span>{plan.kind === "reminder" && "Reminder · "}{plan.date || "Date needed"} {plan.time} · {zone}</span>
    <small>{plan.basis === "source" ? "From source · verify against original" : plan.basis === "user" ? "From your request" : plan.basis === "uncertain" ? "Needs clarification" : "AI recommendation"}</small>
    {plan.documentId && <small>Source · <Link href={`/?view=documents&documentId=${encodeURIComponent(plan.documentId)}`}>{plan.documentName || "View original document"}</Link></small>}
    {plan.issue && <small>Issued · {plan.issue}</small>}
    {plan.receipt && <small>Receipt · {plan.receipt}</small>}
    {plan.relative && <small>Relative deadline · {plan.relative}</small>}
    {plan.deadline && <small>Deadline · {plan.deadline} {overdue && "· Overdue"}</small>}
    {plan.kind === "reminder" && <small>In-app while running. Browser alerts require permission. No closed-app push.</small>}
    {past && plan.kind === "event" && <label><input type="checkbox" disabled={saving} checked={!!plan.historical}
      onChange={e => change({ historical: e.target.checked })}/> Save as a historical event</label>}
    {(error || plan.error) && <span role="alert">{error || plan.error}</span>}
    <div>
      <button disabled={saving || plan.status === "failed"} onClick={() => setEditing(!editing)}>{editing ? "Review" : "Edit"}</button>
      <button disabled={saving} onClick={() => update()}>Dismiss</button>
      <button disabled={saving || !!error} onClick={save}>{saving ? "Saving…" : "Confirm & Save"}</button>
    </div>
  </section>;
}
