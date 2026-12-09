export type CalendarPriority = "urgent" | "attention" | "onTrack";
export type CalendarResolutionStatus = "resolved" | "needs_review";

export type CalendarEventWrite = {
  title: string;
  description: string;
  scheduledDate: string;
  scheduledTime: string | null;
  priority: CalendarPriority;
  timezoneName: string | null;
  ideaId: string | null;
  taskId: string | null;
  sourceDocumentId?: string | null;
};

export type CalendarEventChanges = Partial<CalendarEventWrite>;

export type CalendarEventRecord = CalendarEventWrite & {
  id: string;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
  startsAt: string | null;
  sourceLocalDate: string | null;
  sourceLocalTime: string | null;
  scheduleResolutionStatus: CalendarResolutionStatus;
  version: number;
};

export type CalendarEventRow = {
  id: string;
  workspace_id: string;
  task_id: string | null;
  source_document_id: string | null;
  idea_id: string | null;
  title: string;
  starts_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  priority: string | null;
  source_local_date: string | null;
  source_local_time: string | null;
  timezone_name: string | null;
  schedule_resolution_status: string;
};

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: string[] };

export const CALENDAR_EVENT_WRITE_FIELDS = [
  "title", "description", "scheduledDate", "scheduledTime", "priority",
  "timezoneName", "ideaId", "taskId", "sourceDocumentId",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_KEY = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCalendarUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function parseCalendarEventWrite(value: unknown, partial = false): ValidationResult<CalendarEventWrite | CalendarEventChanges> {
  if (!isRecord(value)) return { ok: false, issues: ["invalid_event"] };
  const issues: string[] = [];
  const allowed = new Set<string>(CALENDAR_EVENT_WRITE_FIELDS);
  if (Object.keys(value).some(key => !allowed.has(key))) issues.push("unsupported_fields");
  if (!partial && ["title", "description", "scheduledDate", "scheduledTime", "priority", "timezoneName", "ideaId", "taskId"].some(key => !Object.prototype.hasOwnProperty.call(value, key))) {
    issues.push("missing_fields");
  }
  if (partial && Object.keys(value).length === 0) issues.push("empty_changes");

  if (Object.prototype.hasOwnProperty.call(value, "title")
    && (typeof value.title !== "string" || value.title.trim().length === 0 || [...value.title.trim()].length > 300)) {
    issues.push("invalid_title");
  }
  if (Object.prototype.hasOwnProperty.call(value, "description")
    && (typeof value.description !== "string" || [...value.description].length > 1000)) {
    issues.push("invalid_description");
  }
  if (Object.prototype.hasOwnProperty.call(value, "scheduledDate") && !isCalendarDate(value.scheduledDate)) {
    issues.push("invalid_date");
  }
  if (Object.prototype.hasOwnProperty.call(value, "scheduledTime")
    && value.scheduledTime !== null && (typeof value.scheduledTime !== "string" || !TIME_KEY.test(value.scheduledTime))) {
    issues.push("invalid_time");
  }
  if (Object.prototype.hasOwnProperty.call(value, "priority")
    && value.priority !== "urgent" && value.priority !== "attention" && value.priority !== "onTrack") {
    issues.push("invalid_priority");
  }
  if (Object.prototype.hasOwnProperty.call(value, "timezoneName")
    && value.timezoneName !== null
    && (typeof value.timezoneName !== "string" || value.timezoneName.length > 100)) {
    issues.push("invalid_timezone");
  }
  if (Object.prototype.hasOwnProperty.call(value, "ideaId") && value.ideaId !== null && !isCalendarUuid(value.ideaId)) {
    issues.push("invalid_idea_id");
  }
  if (Object.prototype.hasOwnProperty.call(value, "taskId") && value.taskId !== null && !isCalendarUuid(value.taskId)) {
    issues.push("invalid_task_id");
  }
  if (Object.prototype.hasOwnProperty.call(value, "sourceDocumentId") && value.sourceDocumentId !== null && !isCalendarUuid(value.sourceDocumentId)) {
    issues.push("invalid_source_document_id");
  }

  if (issues.length) return { ok: false, issues };

  const parsed = {
    ...(Object.prototype.hasOwnProperty.call(value, "title") ? { title: (value.title as string).trim() } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "description") ? { description: value.description as string } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "scheduledDate") ? { scheduledDate: value.scheduledDate as string } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "scheduledTime") ? { scheduledTime: value.scheduledTime as string | null } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "priority") ? { priority: value.priority as CalendarPriority } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "timezoneName") ? { timezoneName: value.timezoneName as string | null } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "ideaId") ? { ideaId: value.ideaId as string | null } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "taskId") ? { taskId: value.taskId as string | null } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "sourceDocumentId") ? { sourceDocumentId: value.sourceDocumentId as string | null } : {}),
  };
  return { ok: true, value: parsed };
}

function localDateTimeAt(epochMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return part("year") + "-" + part("month") + "-" + part("day") + "T" + part("hour") + ":" + part("minute");
}

function naiveUtcMs(date: string, time: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const value = new Date(0);
  value.setUTCHours(hour, minute, 0, 0);
  value.setUTCFullYear(year, month - 1, day);
  return value.getTime();
}

/** Resolve only an unambiguous wall-clock time; retain gaps and overlaps as local values. */
export function resolveCalendarSchedule(date: string, time: string | null, timeZone: string | null) {
  if (!time || !timeZone) return { startsAt: null, status: "needs_review" as const };
  if (!isCalendarDate(date) || !TIME_KEY.test(time) || !isTimeZone(timeZone)) {
    return { startsAt: null, status: "needs_review" as const };
  }
  const secondsPart = time.slice(5);
  const seconds = secondsPart ? Number(secondsPart.slice(1)) : 0;
  if (!Number.isFinite(seconds) || seconds !== 0) return { startsAt: null, status: "needs_review" as const };
  const minuteTime = time.slice(0, 5);
  const localKey = date + "T" + minuteTime;
  const desiredMs = naiveUtcMs(date, minuteTime);
  const offsets = new Set<number>();
  for (let hour = -36; hour <= 36; hour += 3) {
    const sample = desiredMs + hour * 60 * 60 * 1000;
    const rendered = localDateTimeAt(sample, timeZone);
    const renderedMs = naiveUtcMs(rendered.slice(0, 10), rendered.slice(11));
    offsets.add((renderedMs - sample) / 60_000);
  }
  const candidates = [...offsets]
    .map(offset => desiredMs - offset * 60_000)
    .filter(candidate => localDateTimeAt(candidate, timeZone) === localKey);
  if (candidates.length !== 1) return { startsAt: null, status: "needs_review" as const };
  return { startsAt: new Date(candidates[0]).toISOString(), status: "resolved" as const };
}

export function mapCalendarEventRow(row: CalendarEventRow): CalendarEventRecord | null {
  if (!isCalendarUuid(row.id) || !isCalendarUuid(row.workspace_id)
    || typeof row.title !== "string" || typeof row.created_at !== "string" || typeof row.updated_at !== "string"
    || !Number.isSafeInteger(row.version) || row.version < 1
    || (row.task_id !== null && !isCalendarUuid(row.task_id))
    || (row.source_document_id !== null && !isCalendarUuid(row.source_document_id))
    || (row.idea_id !== null && !isCalendarUuid(row.idea_id))
    || (row.starts_at !== null && (typeof row.starts_at !== "string" || !Number.isFinite(Date.parse(row.starts_at))))
    || (row.priority !== null && row.priority !== "urgent" && row.priority !== "attention" && row.priority !== "onTrack")
    || (row.source_local_date !== null && !isCalendarDate(row.source_local_date))
    || (row.source_local_time !== null && (typeof row.source_local_time !== "string" || !TIME_KEY.test(row.source_local_time)))
    || (row.timezone_name !== null && typeof row.timezone_name !== "string")
    || (row.schedule_resolution_status !== "resolved" && row.schedule_resolution_status !== "needs_review")
    || (row.schedule_resolution_status === "resolved") !== (row.starts_at !== null)) return null;

  const fallback = row.starts_at ? new Date(row.starts_at) : null;
  const fallbackDate = fallback ? fallback.toISOString().slice(0, 10) : "";
  const fallbackTime = fallback ? fallback.toISOString().slice(11, 16) : null;
  const description = row.notes ?? "";
  if ([...row.title].length > 300 || [...description].length > 1000) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    taskId: row.task_id,
    sourceDocumentId: row.source_document_id,
    ideaId: row.idea_id,
    title: row.title,
    description,
    scheduledDate: row.source_local_date ?? fallbackDate,
    scheduledTime: row.source_local_date ? row.source_local_time : fallbackTime,
    priority: (row.priority ?? "onTrack") as CalendarPriority,
    timezoneName: row.timezone_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startsAt: row.starts_at,
    sourceLocalDate: row.source_local_date,
    sourceLocalTime: row.source_local_time,
    scheduleResolutionStatus: row.schedule_resolution_status,
    version: row.version,
  };
}

export function calendarEventDbValues(value: CalendarEventWrite) {
  const schedule = resolveCalendarSchedule(value.scheduledDate, value.scheduledTime, value.timezoneName);
  return {
    title: value.title,
    notes: value.description === "" ? null : value.description,
    task_id: value.taskId,
    source_document_id: value.sourceDocumentId ?? null,
    idea_id: value.ideaId,
    priority: value.priority,
    starts_at: schedule.startsAt,
    source_local_date: value.scheduledDate,
    source_local_time: value.scheduledTime,
    timezone_name: value.timezoneName,
    schedule_resolution_status: schedule.status,
  };
}
