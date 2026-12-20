import { createClientCalendarEvent } from "../calendar/client";
import type { useCloudTasks } from "../tasks/client";
import { checkPlan, type DraftPlan } from "./plan";

type Tasks = ReturnType<typeof useCloudTasks>;

/** Save a user-confirmed suggestion through the same authenticated Planner services as the Home card. */
export async function saveConfirmedPlan(plan: DraftPlan, owner: string, tasks: Tasks, zone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC") {
  const { error, instant } = checkPlan(plan, zone);
  if (error) throw new Error(error);
  const base = {
    title: plan.title.trim(), description: plan.description.trim(), priority: "onTrack" as const,
    ideaId: null, sourceDocumentId: plan.documentId ?? null,
  };
  const saved = plan.kind === "event"
    ? await createClientCalendarEvent(plan.id, owner, { ...base, taskId: null, scheduledDate: plan.date,
      scheduledTime: plan.time || null, timezoneName: zone })
    : await tasks.create(plan.id, { ...base, status: "open", dueDate: plan.kind === "reminder" ? plan.deadline || null : plan.date,
      remindAt: plan.kind === "reminder" ? instant : null, remindedAt: null, reminderPending: false,
      completedAt: null, originConversationId: plan.conversation });
  if (!saved.id) throw new Error("The Planner service did not confirm the save.");
  return saved;
}
