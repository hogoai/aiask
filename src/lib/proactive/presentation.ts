import type { ProactiveCase, WorkflowState } from "./contracts";
import type { TaskSourceView } from "./sources";
import { scoreWorkflowCase } from "./scoring";
import { zonedDateKey } from "./rules";

export type InsightCardModel = {
  caseId: string;
  title: string;
  category: "Needs attention" | "Coming up" | "Opportunity" | "Follow-up";
  detail: string;
  date: string | null;
  source: "Calendar" | "To-do" | "Notes & Ideas" | "AI Partner";
  href: string;
  status: ProactiveCase["workflowStatus"];
  trigger: ProactiveCase["triggerType"];
};

function category(item: ProactiveCase): InsightCardModel["category"] {
  if (["task_deadline_near", "task_needs_clarification", "calendar_conflict", "source_updated"].includes(item.triggerType)) return "Needs attention";
  if (item.triggerType === "calendar_prepare") return "Coming up";
  if (item.triggerType === "idea_opportunity") return "Opportunity";
  return "Follow-up";
}

function sourceLabel(item: ProactiveCase): InsightCardModel["source"] {
  return item.sourceType === "calendar" ? "Calendar" : item.sourceType === "task" ? "To-do"
    : item.sourceType === "idea" ? "Notes & Ideas" : "AI Partner";
}

function sourceHref(item: ProactiveCase) {
  return item.sourceType === "calendar" ? "/?view=calendar"
    : item.sourceType === "task" ? "/?view=todos"
      : item.sourceType === "idea" ? "/?view=inbox" : "/workspace?tab=conversations";
}

function detail(item: ProactiveCase, today: string) {
  if (item.triggerType === "calendar_prepare" && item.triggerReason.includes("time or time zone")) {
    return "The event is approaching, and its time or time zone still needs review.";
  }
  if (item.triggerType === "calendar_prepare" && item.triggerReason.includes("trip")) {
    return "This trip is coming up. Consider checking travel details and any preparation already in your To-do.";
  }
  if (item.triggerType === "task_deadline_near") {
    return item.sourceSnapshot.dueDate && item.sourceSnapshot.dueDate < today
      ? `This task is overdue (due ${item.sourceSnapshot.dueDate}). Review the next step.`
      : `This task is due ${item.sourceSnapshot.dueDate ?? "soon"}. Review the next step.`;
  }
  if (item.triggerType === "calendar_conflict") return item.triggerReason;
  if (item.triggerType === "idea_opportunity") return item.triggerReason;
  return item.triggerReason;
}

export function selectInsightCards(
  state: WorkflowState,
  sources: readonly TaskSourceView[],
  now: Date,
  limit = Number.POSITIVE_INFINITY,
): InsightCardModel[] {
  if (!state.settings.enabled || !Number.isFinite(now.getTime())) return [];
  const currentSources = new Map(sources.map(source => [`${source.type ?? "task"}:${source.sourceId}`, source]));
  const today = zonedDateKey(now, state.settings.timeZone);
  return state.cases.filter(item => !["resolved", "dismissed", "snoozed", "answered"].includes(item.workflowStatus))
    .filter(item => currentSources.get(`${item.sourceType}:${item.sourceId}`)?.status === "current")
    .map(item => ({ item, score: scoreWorkflowCase(item, today) }))
    .sort((a, b) => b.score.score - a.score.score || a.item.createdAt.localeCompare(b.item.createdAt) || a.item.id.localeCompare(b.item.id))
    .slice(0, Math.max(0, limit))
    .map(({ item }) => ({ caseId: item.id, title: item.sourceSnapshot.title, category: category(item), detail: detail(item, today),
      date: item.sourceSnapshot.dueDate, source: sourceLabel(item), href: sourceHref(item), status: item.workflowStatus, trigger: item.triggerType }));
}

export function selectInsightPreview(state: WorkflowState, sources: readonly TaskSourceView[], now: Date, limit = 3) {
  const all = selectInsightCards(state, sources, now);
  const cards = all.slice(0, Math.max(0, limit));
  return { cards, hasMore: all.length > cards.length };
}

export function selectSnoozedCases(state: WorkflowState, sources: readonly TaskSourceView[], now: Date) {
  const currentIds = new Set(sources.filter(source => source.status === "current").map(source => `${source.type ?? "task"}:${source.sourceId}`));
  return state.cases.filter(item => item.workflowStatus === "snoozed" && item.nextFollowUpAt && Date.parse(item.nextFollowUpAt) > now.getTime() &&
    currentIds.has(`${item.sourceType}:${item.sourceId}`));
}
