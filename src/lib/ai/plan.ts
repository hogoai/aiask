import { isCalendarDate, resolveCalendarSchedule } from "../calendar/contracts";
import { localClock, type Proposal } from "./temporal";

export type DraftPlan = Proposal & {
  id: string; conversation: string; documentId?: string; documentName?: string;
  historical?: boolean; status?: "saving" | "saved" | "failed"; error?: string;
};

export function checkPlan(plan: DraftPlan, zone: string, now = new Date()) {
  const today = localClock(zone, now).date;
  const instant = resolveCalendarSchedule(plan.date, plan.time || null, zone).startsAt;
  const past = isCalendarDate(plan.date) && (plan.date < today || (!!instant && Date.parse(instant) <= now.getTime()));
  let error = "";
  if (!plan.title.trim() || plan.title.length > 200 || plan.description.length > 1000) error = "Enter a short title and description.";
  else if (plan.relative && !isCalendarDate(plan.receipt)) error = "When did you receive it? Confirm the receipt date in chat before scheduling.";
  else if (plan.receipt && plan.receipt > today) error = "A receipt date cannot be in the future.";
  else if (!isCalendarDate(plan.date) || plan.date.startsWith("0000")) error = "Confirm the complete date, including the year.";
  else if (plan.time && !instant) error = "Choose an unambiguous local time, including daylight saving changes.";
  else if (plan.kind === "reminder" && (!instant || past)) error = "Choose a future reminder date and time.";
  else if (past && !(plan.kind === "event" && plan.historical)) error = "This date has passed. Check the original year.";
  return { error, instant, past, overdue: !!plan.deadline && plan.deadline < today };
}
