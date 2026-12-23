import type { CalendarEventWrite, CalendarPriority } from "./contracts";
import { isCalendarDate, isCalendarUuid } from "./contracts";

export const CALENDAR_IMPORT_SOURCE_KEY = "aiask-planner" as const;
export const CALENDAR_IMPORT_SCHEMA_VERSION = 1 as const;
export type CalendarImportManifestEntry = { sourceRecordId: string; payloadHash: string };
export type CalendarImportPayload = {
  sourceKey: typeof CALENDAR_IMPORT_SOURCE_KEY;
  schemaVersion: typeof CALENDAR_IMPORT_SCHEMA_VERSION;
  title: string;
  description: string;
  scheduledDate: string;
  scheduledTime: string | null;
  priority: CalendarPriority;
  timezoneName: string | null;
  ideaSourceRecordId: string | null;
  taskSourceRecordId: string | null;
  sourceDocumentId: string | null;
};
export type InspectedLegacyCalendarEvent = {
  sourceRecordId: string;
  raw: Record<string, unknown>;
  title: string;
  owner: "current_account" | "unowned" | "other_account" | "invalid_owner";
  status: "ready" | "needs_review";
  reason: string | null;
  write: CalendarEventWrite | null;
  payload: CalendarImportPayload | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sourceId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 200 && !value.includes("\u0000")
    ? value : null;
}

function sourceReference(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return sourceId(value) ?? undefined;
}

function localTime(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value)
    ? value : undefined;
}

export function inspectLegacyCalendarEvent(value: unknown, userId: string): InspectedLegacyCalendarEvent | null {
  if (!isRecord(value) || value.origin === "task-deadline" || value.cloudBacked === true) return null;
  const id = sourceId(value.id);
  const title = typeof value.title === "string" ? value.title.trim() : "";
  let owner: InspectedLegacyCalendarEvent["owner"] = "unowned";
  if (value.ownerId === undefined || value.ownerId === null || value.ownerId === "") owner = "unowned";
  else if (typeof value.ownerId !== "string") owner = "invalid_owner";
  else owner = value.ownerId === userId ? "current_account" : "other_account";

  let reason: string | null = null;
  const date = isCalendarDate(value.scheduledDate) ? value.scheduledDate : null;
  const time = localTime(value.scheduledTime);
  const description = value.description === undefined || value.description === null ? "" : value.description;
  const rawPriority = value.priority;
  const hasPriority = rawPriority !== undefined && rawPriority !== null;
  const normalizedPriority: CalendarPriority | null = rawPriority === "urgent" ? "urgent"
    : rawPriority === "attention" ? "attention" : rawPriority === "onTrack" ? "onTrack" : null;
  const validPriority = normalizedPriority !== null;
  const priority: CalendarPriority = normalizedPriority ?? "onTrack";
  const timezoneName = value.timezoneName === undefined || value.timezoneName === null || value.timezoneName === ""
    ? null : typeof value.timezoneName === "string" && value.timezoneName.length <= 100 ? value.timezoneName : undefined;
  const ideaSourceRecordId = sourceReference(value.ideaId);
  const taskSourceRecordId = sourceReference(value.todoId);
  const sourceDocumentId = value.sourceDocumentId === undefined || value.sourceDocumentId === null || value.sourceDocumentId === ""
    ? null : isCalendarUuid(value.sourceDocumentId) ? value.sourceDocumentId : undefined;

  if (!id) reason = "invalid_source_record_id";
  else if (owner === "other_account" || owner === "invalid_owner") reason = "owner_mismatch";
  else if (!title || [...title].length > 300) reason = "invalid_title";
  else if (!date) reason = "invalid_date";
  else if (time === undefined) reason = "invalid_time";
  else if (typeof description !== "string" || [...description].length > 1000) reason = "invalid_description";
  else if (hasPriority && !validPriority) reason = "invalid_priority";
  else if (timezoneName === undefined) reason = "invalid_timezone";
  else if (ideaSourceRecordId === undefined || taskSourceRecordId === undefined) reason = "invalid_link_reference";
  else if (sourceDocumentId === undefined) reason = "invalid_source_document";
  else if (value.completed === true) reason = "unsupported_completed_state";

  const raw = value;
  if (reason || !id || !date || time === undefined || typeof description !== "string" || timezoneName === undefined
    || ideaSourceRecordId === undefined || taskSourceRecordId === undefined || sourceDocumentId === undefined) {
    return { sourceRecordId: id ?? "invalid:missing-source-record-id", raw, title, owner, status: "needs_review", reason: reason ?? "invalid_event", write: null, payload: null };
  }

  const write: CalendarEventWrite = {
    title,
    description,
    scheduledDate: date,
    scheduledTime: time,
    priority,
    timezoneName,
    ideaId: isCalendarUuid(value.ideaId) ? value.ideaId : null,
    taskId: null,
    sourceDocumentId,
  };
  return {
    sourceRecordId: id,
    raw,
    title,
    owner,
    status: "ready",
    reason: null,
    write,
    payload: {
      sourceKey: CALENDAR_IMPORT_SOURCE_KEY,
      schemaVersion: CALENDAR_IMPORT_SCHEMA_VERSION,
      title,
      description,
      scheduledDate: date,
      scheduledTime: time,
      priority,
      timezoneName,
      ideaSourceRecordId,
      taskSourceRecordId,
      sourceDocumentId,
    },
  };
}

export type CalendarLocalSnapshot = {
  totalCount: number;
  invalidCount: number;
  conflictCount: number;
  unreadable: boolean;
  records: InspectedLegacyCalendarEvent[];
};

export function inspectLocalCalendarSnapshot(rawSnapshot: string, userId: string): CalendarLocalSnapshot {
  if (!rawSnapshot || rawSnapshot.startsWith("\u0000")) {
    return { totalCount: 0, invalidCount: 0, conflictCount: 0, unreadable: rawSnapshot.includes("unavailable"), records: [] };
  }
  try {
    const value: unknown = JSON.parse(rawSnapshot);
    if (!isRecord(value) || !Array.isArray(value.events)) {
      return { totalCount: 0, invalidCount: 1, conflictCount: 0, unreadable: true, records: [] };
    }
    const records: InspectedLegacyCalendarEvent[] = [];
    for (const entry of value.events) {
      const record = inspectLegacyCalendarEvent(entry, userId);
      if (record) records.push(record);
    }
    const identityCounts = new Map<string, number>();
    for (const record of records) {
      identityCounts.set(record.sourceRecordId, (identityCounts.get(record.sourceRecordId) ?? 0) + 1);
    }
    for (const record of records) {
      if ((identityCounts.get(record.sourceRecordId) ?? 0) > 1) {
        record.status = "needs_review";
        record.reason = "duplicate_source_record_id";
        record.write = null;
        record.payload = null;
      }
    }
    const invalidCount = records.filter(record => record.status === "needs_review").length;
    const conflictCount = records.filter(record => record.owner === "other_account" || record.owner === "invalid_owner"
      || record.reason === "duplicate_source_record_id").length;
    return { totalCount: records.length, invalidCount, conflictCount, unreadable: false, records };
  } catch {
    return { totalCount: 0, invalidCount: 1, conflictCount: 0, unreadable: true, records: [] };
  }
}

export function canonicalCalendarImportPayload(record: InspectedLegacyCalendarEvent): CalendarImportPayload {
  if (!record.payload) throw new Error("This local Calendar event needs review before it can be imported.");
  return record.payload;
}

export function serializeCanonicalCalendarImportPayload(record: InspectedLegacyCalendarEvent): string {
  return JSON.stringify(canonicalCalendarImportPayload(record));
}

export async function sha256Hex(value: string) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Secure local hashing is unavailable.");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function calendarImportPayloadHash(record: InspectedLegacyCalendarEvent) {
  return sha256Hex(serializeCanonicalCalendarImportPayload(record));
}

function compareUtf8(a: string, b: string) {
  const encoder = new TextEncoder();
  const aa = encoder.encode(a);
  const bb = encoder.encode(b);
  for (let i = 0; i < Math.min(aa.length, bb.length); i += 1) if (aa[i] !== bb[i]) return aa[i] - bb[i];
  return aa.length - bb.length;
}

export function serializeCalendarImportManifest(entries: CalendarImportManifestEntry[]) {
  const seen = new Set<string>();
  const encoder = new TextEncoder();
  const ordered = entries.map(entry => {
    if (!entry.sourceRecordId || entry.sourceRecordId.includes("\u0000") || encoder.encode(entry.sourceRecordId).length > 200
      || !/^[0-9a-f]{64}$/.test(entry.payloadHash) || seen.has(entry.sourceRecordId)) {
      throw new Error("The Calendar import manifest is invalid or contains duplicate event IDs.");
    }
    seen.add(entry.sourceRecordId);
    return entry;
  }).sort((a, b) => compareUtf8(a.sourceRecordId, b.sourceRecordId));
  return "aiask-calendar\n" + CALENDAR_IMPORT_SCHEMA_VERSION + "\n"
    + ordered.map(entry => encoder.encode(entry.sourceRecordId).length + ":" + entry.sourceRecordId + ":" + entry.payloadHash + "\n").join("");
}

export async function calendarImportManifestHash(entries: CalendarImportManifestEntry[]) {
  return sha256Hex(serializeCalendarImportManifest(entries));
}
