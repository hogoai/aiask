import type { DailyQuestionKind } from "../workspace/daily-question";
import type { Candidate } from "../workspace/daily-check-in";
import type { ProactiveCase, TriggerType } from "./contracts";

export type SignalKind = DailyQuestionKind | TriggerType;
export type SignalFeedback = "none" | "snoozed_due" | "acknowledged" | "answered" | "dismissed" | "completed";
export type SignalScoreInput = {
  kind: SignalKind;
  priority?: "urgent" | "attention" | "onTrack";
  today?: string;
  dueDate?: string | null;
  lastActivityAt?: string | null;
  previousReminders?: number;
  feedback?: SignalFeedback;
};

const base: Record<SignalKind, number> = {
  overdue: 120, calendarConflict: 118, calendar_review: 110, blocker_followup: 105, followup_due: 100,
  dueToday: 98, task_deadline_near: 90, importantEvent: 88, calendar_conflict: 115, calendar_prepare: 82,
  idea_opportunity: 45,
  task_needs_clarification: 75, source_updated: 70, source_linked: 65, dueSoon: 62,
  calendarFollowUp: 60, staleTodo: 48, ideaPlanNoProgress: 44, staleIdea: 36, missingNextStep: 34,
};

const label: Record<SignalKind, string> = {
  overdue: "Task is overdue", calendarConflict: "Calendar events share a start time", calendar_review: "Event follow-up is due",
  calendar_conflict: "Calendar events share a start time", idea_opportunity: "In-progress idea may need a next step",
  blocker_followup: "Agreed blocker follow-up is due", followup_due: "User-selected follow-up time is due",
  dueToday: "Task is due today", task_deadline_near: "Task deadline is near", importantEvent: "Important event is upcoming",
  calendar_prepare: "Event preparation is due", task_needs_clarification: "New task needs a next step",
  source_updated: "Linked source changed and needs review", source_linked: "User requested follow-up",
  dueSoon: "Task is due soon", calendarFollowUp: "Recent event may need follow-up", staleTodo: "Important task has no recent progress",
  ideaPlanNoProgress: "Idea has a plan but no recorded progress", staleIdea: "Idea has no recent progress",
  missingNextStep: "In-progress idea has no next step",
};

function dayDistance(date: string, today: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const dateMs = Date.parse(date + "T00:00:00.000Z");
  const todayMs = Date.parse(today + "T00:00:00.000Z");
  if (!Number.isFinite(dateMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((dateMs - todayMs) / 86_400_000);
}

/** Deterministic score: facts and explicit user choices outrank uncertain or stale signals. */
export function scoreProactiveSignal(input: SignalScoreInput) {
  let score = base[input.kind];
  const reasons = [label[input.kind]];
  if (input.priority === "urgent") { score += 24; reasons.push("User marked it urgent"); }
  else if (input.priority === "attention") { score += 12; reasons.push("User marked it for attention"); }

  if (input.dueDate && input.today) {
    const days = dayDistance(input.dueDate, input.today);
    const deadlineSignal = input.kind === "overdue" || input.kind === "dueToday" || input.kind === "dueSoon" || input.kind === "task_deadline_near";
    const upcomingCalendarSignal = input.kind === "importantEvent" || input.kind === "calendar_prepare" || input.kind === "calendarConflict";
    if (deadlineSignal && days !== null && days < 0) {
      score += Math.min(24, 12 + Math.abs(days));
      reasons.push("Deadline passed" + (days < -1 ? " (" + Math.abs(days) + " days ago)" : ""));
    } else if (deadlineSignal && days === 0) { score += 20; reasons.push("Due today"); }
    else if (deadlineSignal && days !== null && days > 0 && days <= 3) { score += Math.max(6, 16 - days * 4); reasons.push("Due within three days"); }
    else if (deadlineSignal && days !== null && days > 3 && days <= 7) { score += 4; reasons.push("Due this week"); }
    else if (upcomingCalendarSignal && days !== null && days >= 0 && days <= 3) {
      score += Math.max(4, 12 - days * 3);
      reasons.push(days === 0 ? "Event is today" : "Event is within three days");
    }
    if ((input.kind === "calendarFollowUp" || input.kind === "calendar_review") && days !== null && days < 0 && days >= -7) {
      score += Math.max(0, 7 - Math.abs(days));
      reasons.push("Recent event may need follow-up");
    }
  }

  if (input.lastActivityAt && input.today) {
    const updatedDay = input.lastActivityAt.slice(0, 10);
    const quietDays = dayDistance(updatedDay, input.today);
    if (quietDays !== null && quietDays <= -14) {
      score += Math.min(15, 1 + Math.floor((Math.abs(quietDays) - 14) / 7));
      reasons.push("No recorded update for at least 14 days");
    }
  }

  const reminders = Number.isFinite(input.previousReminders) ? Math.max(0, Math.floor(input.previousReminders ?? 0)) : 0;
  if (reminders > 0 && input.feedback !== "snoozed_due" && input.feedback !== "dismissed" && input.feedback !== "completed") {
    score -= Math.min(30, reminders * 8);
    reasons.push("Reduced after " + reminders + " previous reminder" + (reminders === 1 ? "" : "s"));
  }
  if (input.feedback === "snoozed_due") { score += 8; reasons.push("User asked to revisit it now"); }
  if (input.feedback === "acknowledged") { score -= 8; reasons.push("Recently acknowledged"); }
  if (input.feedback === "answered") { score -= 60; reasons.push("Already answered"); }
  if (input.feedback === "dismissed" || input.feedback === "completed") { score -= 1000; reasons.push("Dismissed or completed"); }
  return { score, reasons };
}

export function scoreDailyCandidate(candidate: Candidate, today: string, feedback: SignalFeedback = "none", previousReminders = 0) {
  const isActivityDate = candidate.dateMeaning === "lastUpdate";
  return scoreProactiveSignal({
    kind: candidate.kind,
    priority: candidate.priority,
    today,
    dueDate: isActivityDate ? null : candidate.date ?? null,
    lastActivityAt: isActivityDate && candidate.date ? candidate.date + "T12:00:00.000Z" : null,
    feedback,
    previousReminders,
  });
}

export function scoreWorkflowCase(item: ProactiveCase, today: string) {
  const feedback: SignalFeedback = item.triggerType === "blocker_followup" || item.triggerType === "followup_due"
    ? "snoozed_due"
    : item.memory.answers.length > 0 ? "answered" : "none";
  return scoreProactiveSignal({
    kind: item.triggerType,
    priority: item.sourceSnapshot.priority,
    today,
    dueDate: item.sourceSnapshot.dueDate,
    previousReminders: item.memory.questions.length,
    feedback,
  });
}
