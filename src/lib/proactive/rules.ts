import { PARTNER_ROLE_IDS, PARTNER_ROLE_ID, type PartnerRole } from "../ai/contracts";
import { dailyQuestionRole } from "../workspace/daily-question";
import type { PlannerTodo } from "../workspace/browser-records";
import { type OwnedSourceObservation, type ProactiveCase, type ProactiveCategory, type SourceSnapshot, type TriggerDetection, type TriggerType, type WorkflowSettings, type WorkflowState } from "./contracts";

export const DEADLINE_HORIZON_DAYS = 3;
export const QUESTION_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const triggerRole = {
  task_needs_clarification: PARTNER_ROLE_ID.guide,
  task_deadline_near: dailyQuestionRole.dueSoon,
  blocker_followup: PARTNER_ROLE_ID.actionPartner,
  followup_due: PARTNER_ROLE_ID.actionPartner,
  source_updated: PARTNER_ROLE_ID.evaluator,
  source_linked: PARTNER_ROLE_ID.guide,
  calendar_prepare: PARTNER_ROLE_ID.planner,
  calendar_review: PARTNER_ROLE_ID.actionPartner,
  calendar_conflict: PARTNER_ROLE_ID.planner,
  idea_opportunity: PARTNER_ROLE_ID.guide,
} as const satisfies Record<TriggerType, PartnerRole>;

export function triggerCategory(type: TriggerType, sourceType: OwnedSourceObservation["source"]["type"]): ProactiveCategory {
  if (type === "blocker_followup" || type === "followup_due") return "followups";
  if (type === "calendar_prepare" || type === "calendar_review" || sourceType === "calendar") return "calendar";
  if (type === "calendar_conflict") return "calendar";
  if (sourceType === "task") return "deadlines";
  return "followups";
}

export function isWorkflowCategoryEnabled(settings: WorkflowSettings, category: ProactiveCategory) {
  return settings.notificationCategories === undefined || settings.notificationCategories.includes(category);
}

export function dailyQuestionLimit(settings: WorkflowSettings) {
  return settings.maxQuestionsPerDay ?? 1;
}

export class WorkflowError extends Error {
  constructor(readonly code: string) { super(code); this.name = "WorkflowError"; }
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(0); return true; } catch { return false; }
}
export function isDateKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function isInstant(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
/** Require an explicit UTC/offset time. Browser-local, ambiguous DST times are never silently guessed. */
export function normalizeFollowUpTime(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !isDateKey(value.slice(0, 10)) || !Number.isFinite(Date.parse(value)) ||
    Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19) || 0) > 59) {
    throw new WorkflowError("invalid_followup_time");
  }
  return new Date(value).toISOString();
}
export function zonedDateKey(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function assertClock(now: Date) {
  if (!Number.isFinite(now.getTime())) throw new WorkflowError("invalid_clock");
}
export function assertOwner(ownerId: string) {
  if (typeof ownerId !== "string" || !ownerId.trim() || ownerId.length > 200) throw new WorkflowError("invalid_owner");
}
export function assertObservations(ownerId: string, observations: readonly OwnedSourceObservation[]) {
  assertOwner(ownerId);
  const seen = new Set<string>();
  for (const observation of observations) {
    if (observation.ownerId !== ownerId || observation.ownership !== "verified_owner") throw new WorkflowError("source_owner_unverified");
    const source = observation.source;
    const record = source.record;
    if (!record.id || typeof record.id !== "string" || !["task", "calendar", "idea", "conversation"].includes(source.type)) throw new WorkflowError("invalid_source");
    if (source.type === "task" && (typeof source.record.title !== "string" ||
      !["Open", "Done"].includes(source.record.status) || (source.record.dueDate !== "" && !isDateKey(source.record.dueDate)))) throw new WorkflowError("invalid_task");
    if (source.type === "calendar" && (typeof source.record.title !== "string" || !isDateKey(source.record.scheduledDate) ||
      (source.record.completed !== undefined && typeof source.record.completed !== "boolean") ||
      (source.record.scheduledTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(source.record.scheduledTime)))) throw new WorkflowError("invalid_calendar");
    if (source.type === "idea" && (typeof source.record.text !== "string" || ![undefined, "Saved", "In progress", "Done"].includes(source.record.status))) throw new WorkflowError("invalid_idea");
    if (source.type === "conversation" && (typeof source.record.title !== "string" || !PARTNER_ROLE_IDS.includes(source.record.partnerRole) || typeof source.record.nextStep !== "string" || typeof source.record.perspective !== "string")) throw new WorkflowError("invalid_conversation");
    const key = JSON.stringify([source.type, record.id]);
    if (seen.has(key)) throw new WorkflowError("duplicate_source_observation");
    seen.add(key);
  }
}
export function sourceSnapshot({ source }: OwnedSourceObservation): SourceSnapshot {
  if (source.type === "task") {
    return taskSnapshot(source.record);
  }
  if (source.type === "idea") {
  const { text, nextStep, status, updatedAt, progressUpdatedAt } = source.record;
    return { title: text, dueDate: null, completed: status === "Done", revision: JSON.stringify([text, nextStep ?? null, status ?? "Saved", updatedAt ?? null, progressUpdatedAt ?? null]) };
  }
  if (source.type === "conversation") {
    const { title, partnerRole, nextStep, perspective } = source.record;
    return { title, dueDate: null, completed: false, revision: JSON.stringify([title, partnerRole, nextStep, perspective]) };
  }
  const { title, scheduledDate, scheduledTime, scheduleResolutionStatus, timezoneName, todoId, sourceDocumentId, priority, updatedAt, version } = source.record;
  return { title, dueDate: scheduledDate, completed: source.record.completed ?? false,
    revision: JSON.stringify([title, scheduledDate, scheduledTime, source.record.completed ?? false, scheduleResolutionStatus ?? null, timezoneName ?? null, todoId ?? null, sourceDocumentId ?? null, priority ?? null, updatedAt ?? null, version ?? null]),
    priority: source.record.priority };
}
/** A projection, not an ownership assertion. Safe to use when comparing an unapproved browser record. */
export function taskSnapshot({ title, dueDate, status, priority, updatedAt, remindAt, reminderPending, version }: PlannerTodo): SourceSnapshot {
  return { title, dueDate: dueDate || null, completed: status === "Done",
    revision: JSON.stringify([title, dueDate, status, priority ?? null, updatedAt ?? null, remindAt ?? null, reminderPending ?? null, version ?? null]), priority };
}
export function isQuotation(title: string) { return /\b(?:quote|quotation)\b/i.test(title); }
export function isTerminal(item: ProactiveCase) { return item.workflowStatus === "resolved" || item.workflowStatus === "dismissed"; }

/** Pure, deterministic detector: no storage, model, wall clock, or business-data writes. */
export function detectTriggers(state: WorkflowState, observations: readonly OwnedSourceObservation[], now: Date): TriggerDetection {
  assertClock(now);
  assertObservations(state.ownerId, observations);
  const triggers: TriggerDetection["triggers"] = [];
  const completedCaseIds: string[] = [];
  const todayKey = zonedDateKey(now, state.settings.timeZone);
  const today = Date.parse(todayKey);
  for (const observation of observations) {
    const { source } = observation;
    const snapshot = sourceSnapshot(observation);
    const existing = state.cases.find(item => item.sourceId === source.record.id && item.sourceType === source.type);
    if (snapshot.completed) {
      if (existing && !isTerminal(existing)) completedCaseIds.push(existing.id);
      continue;
    }
    const add = (type: TriggerType, identity: unknown, reason: string) => {
      // Source updates still invalidate stale questions even when that category is muted.
      if (type !== "source_updated" && !isWorkflowCategoryEnabled(state.settings, triggerCategory(type, source.type))) return;
      const key = JSON.stringify([source.type, source.record.id, type, identity]);
      if (!existing?.handledTriggers.includes(key)) triggers.push({ sourceType: source.type, sourceId: source.record.id, type, key, reason, snapshot });
    };
    // Reconcile source changes even when proactive prompts are disabled. Do not wake a future snooze.
    if (existing && snapshot.revision !== existing.sourceSnapshot.revision) {
      // Manually connected follow-ups retain the existing explicit restart boundary.
      if (isTerminal(existing) && existing.memory.history.some(entry => entry.event === "source_linked")) continue;
      add("source_updated", existing.sourceVersion + 1, "The linked source changed; the previous question may no longer apply.");
      continue;
    }
    if (existing && isTerminal(existing)) continue;
    if (!state.settings.enabled) continue;
    if (existing) {
      if (existing.workflowStatus === "snoozed" || existing.workflowStatus === "waiting_for_followup") {
        if (existing.nextFollowUpAt && existing.nextFollowUpAt <= now.toISOString()) {
          add(existing.followUpKind === "blocker" ? "blocker_followup" : "followup_due", existing.nextFollowUpAt,
            existing.followUpKind === "blocker" ? "The agreed follow-up time for a confirmed blocker has arrived." : "The user's selected follow-up or snooze time has arrived.");
        }
        continue;
      }
      if (existing.workflowStatus !== "answered" || !existing.lastAskedAt || now.getTime() - Date.parse(existing.lastAskedAt) < QUESTION_COOLDOWN_MS) continue;
    }
    if (!existing && observation.trackingRequested) {
      add("source_linked", "connected", "You connected this item for proactive follow-up.");
      continue;
    }
    if (source.type === "calendar") {
      const conflicting = observations
        .filter(entry => entry.source.type === "calendar" && entry.source.record.id !== source.record.id)
        .map(entry => entry.source.type === "calendar" ? entry.source.record : null)
        .find(other => other && other.scheduledDate === source.record.scheduledDate && other.scheduledTime !== null &&
          other.scheduledTime === source.record.scheduledTime && source.record.id < other.id && other.completed !== true);
      if (conflicting && source.record.completed !== true && source.record.scheduledDate >= todayKey) {
        add("calendar_conflict", [conflicting.id, conflicting.title, conflicting.scheduledDate, conflicting.scheduledTime],
          `This event shares a start time with “${conflicting.title}”. Review whether both events can fit.`);
      }
      const days = (Date.parse(source.record.scheduledDate) - today) / 86_400_000;
      const travelPlan = /\b(trip|travel|journey|flight|reise|flug|urlaub)\b|出行|旅行|旅程/i.test(source.record.title);
      if (days >= 0 && days <= 3 && source.record.completed !== true &&
        (source.record.scheduleResolutionStatus === "needs_review" || travelPlan)) {
        const reason = source.record.scheduleResolutionStatus === "needs_review"
          ? "The event is approaching, and its time or time zone still needs review."
          : "This trip is coming up. Consider checking travel details and any preparation already in your To-do.";
        add("calendar_prepare", [source.record.scheduledDate, source.record.scheduledTime, source.record.scheduleResolutionStatus], reason);
      }
      continue;
    }
    if (source.type === "idea") {
      if (source.record.status !== "In progress") continue;
      const nextStep = source.record.nextStep?.trim() ?? "";
      const lastActivity = source.record.progressUpdatedAt ?? source.record.updatedAt ?? source.record.createdAt;
      const activityDate = lastActivity.slice(0, 10);
      const quietDays = isDateKey(activityDate) ? (Date.parse(todayKey) - Date.parse(activityDate)) / 86_400_000 : 0;
      if (!nextStep || quietDays >= 14) {
        add("idea_opportunity", !nextStep ? "next-step-missing" : activityDate,
          !nextStep ? "This idea is marked In progress but has no next step saved."
            : "There has been no recorded progress for at least two weeks. Consider revisiting the next step.");
      }
      continue;
    }
    if (source.type !== "task") continue;
    if (!existing && observation.taskCreated && (!source.record.dueDate || isQuotation(source.record.title))) {
      add("task_needs_clarification", "created", isQuotation(source.record.title)
        ? "A newly created quotation task may need its drawings and technical requirements clarified."
        : "A newly created task has no recorded deadline; clarify the next step and timing.");
      continue;
    }
    if (snapshot.dueDate && Date.parse(snapshot.dueDate) - today <= DEADLINE_HORIZON_DAYS * 86_400_000) {
      add("task_deadline_near", snapshot.dueDate, "The task is overdue or due within three calendar days in the user's time zone.");
    }
  }
  return { triggers, completedCaseIds };
}
