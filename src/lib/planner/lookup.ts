import { eventIntent, reminderIntent, requestsChange, taskIntent } from "../ai/capabilities";
import type { AIASKContext } from "../ai/contracts";
import { calendarRange, localParts } from "../calendar/query";
import type { CalendarEventRecord } from "../calendar/contracts";
import type { TaskCloudRecord } from "../tasks/contracts";

export function followUpScope(message: string, previous: string | undefined, scope: "todos" | "calendar") {
  if (!previous || !/^(?:and |what about |how about |那|那么|还有)?(?:今天|明天|本周|下周|本月|这个月|下个月|today|tomorrow|(?:this|next) (?:week|month))(?:呢|的呢)?[?？!！。 ]*$/i.test(message.trim())) return scope;
  if (taskIntent.test(previous)) return eventIntent.test(previous) ? "both" : "todos";
  return eventIntent.test(previous) ? "calendar" : scope;
}

export function lookupKind(message: string, today: string, scope: "todos" | "calendar" | "both") {
  if (reminderIntent.test(message)) return "reminder";
  if (requestsChange(message) || !calendarRange(message, today)) return null;
  if (taskIntent.test(message)) return eventIntent.test(message) ? "both" : "tasks";
  if (scope === "both") return "both";
  return scope === "todos" && !eventIntent.test(message) ? "tasks" : "calendar";
}

type Event = Pick<CalendarEventRecord, "id" | "title" | "scheduledDate" | "scheduledTime" | "taskId" | "timezoneName" | "scheduleResolutionStatus">;
type Task = Pick<TaskCloudRecord, "id" | "title" | "dueDate" | "status" | "remindAt" | "remindedAt" | "reminderPending">;

export function plannerSnapshot(message: string, zone: string, now: Date, events: Event[], tasks: Task[], previous = ""): AIASKContext {
  const local = localParts(now.toISOString(), zone);
  const range = calendarRange(message, local.date);
  const reminder = reminderIntent.test(message);
  const inRange = (date: string | null) => !!range && !!date && date >= range.start && (!range.end || date < range.end);
  const mentions = (text: string, title: string) => !!title.trim() && text.toLowerCase().includes(title.trim().toLowerCase());
  // A prior answer can identify a subject, never supply its current date, status or reminder.
  const reference = reminder && !range && ![...events, ...tasks].some(row => mentions(message, row.title)) &&
    /\b(it|that|this|then|me)\b|它|那个|这个|提前|该|刚才|提醒我/i.test(message) ? previous : "";
  const matches = (title: string) => mentions(message, title) || mentions(reference, title);
  const selected = events.filter(e => (inRange(e.scheduledDate)
    && !(range?.remaining && e.scheduledDate === local.date && e.scheduledTime && e.scheduledTime < local.time))
    || (reminder && matches(e.title)));
  const linked = new Set(selected.map(e => e.taskId));
  const relevant = tasks.filter(t => linked.has(t.id) || (reminder && matches(t.title))
    || (inRange(t.dueDate) && (!range?.remaining || t.status === "open")));
  const taskMap = new Map(relevant.map(t => [t.id, t]));
  const taskData = (t: Task) => ({
    title: t.title, status: t.status, dueDate: t.dueDate,
    ...(reminder ? { reminder: t.remindAt ? localParts(t.remindAt, zone) : null, pending: t.reminderPending, previouslyShown: !!t.remindedAt } : {}),
  });
  const unlinked = relevant.filter(t => !linked.has(t.id));
  const prioritize = (a: { title: string }, b: { title: string }) => Number(matches(b.title)) - Number(matches(a.title));
  const calendar = selected.sort(prioritize).slice(0, 60).map(e => {
    const task = e.taskId && taskMap.get(e.taskId);
    return JSON.stringify({ title: e.title, date: e.scheduledDate, time: e.scheduledTime, zone: e.timezoneName,
      needsReview: e.scheduleResolutionStatus === "needs_review", linkedTask: task ? taskData(task) : e.taskId ? "unavailable" : null });
  });
  const todos = unlinked.sort(prioritize).slice(0, 60).map(t => JSON.stringify(taskData(t)));
  return { currentDate: local.date, relevantCalendarItems: calendar, relevantTasks: todos,
    goal: JSON.stringify({ timeZone: zone, localTime: local.time, range, scope: reminder ? "mentioned or date-matched records only" : "requested date range",
      omitted: selected.length - calendar.length + unlinked.length - todos.length }) };
}
