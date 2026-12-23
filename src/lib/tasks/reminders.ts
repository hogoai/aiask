import type { ClientTask } from "./client";

type ReminderTask = Pick<ClientTask, "status" | "remindAt" | "remindedAt" | "reminderPending">;

export function nextReminder<T extends ReminderTask>(tasks: readonly T[], now: number) {
  return tasks.find(task => task.status === "open" && task.reminderPending)
    ?? tasks.find(task => task.status === "open" && task.remindAt && !task.remindedAt && Date.parse(task.remindAt) <= now);
}

export function toDateTimeLocalValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function reminderAfterMinutes(minutes: number) {
  return new Date(Date.now() + minutes * 60_000);
}

export function isFutureReminderTime(value: string) {
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) && timestamp > Date.now();
}
