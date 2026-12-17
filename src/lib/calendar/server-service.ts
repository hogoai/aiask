import "server-only";

import { getCurrentPersonalWorkspace, WorkspaceResolutionError } from "../workspace/server";
import {
  isCalendarUuid,
  mapCalendarEventRow,
  parseCalendarEventWrite,
  type CalendarEventChanges,
  type CalendarEventRecord,
  type CalendarEventRow,
  type CalendarEventWrite,
} from "./contracts";

const CALENDAR_COLUMNS = [
  "id", "workspace_id", "task_id", "idea_id", "source_document_id", "title", "starts_at", "notes",
  "created_at", "updated_at", "version", "priority", "source_local_date", "source_local_time",
  "timezone_name", "schedule_resolution_status",
].join(",");
const PAGE_SIZE = 500;
const MAX_EVENTS = 5000;

export class CalendarServiceError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "CalendarServiceError";
  }
}

function reportFailure(stage: string, error: unknown) {
  const detail = error as { code?: unknown; status?: unknown; statusCode?: unknown };
  console.error("calendar.supabase_request.failed", {
    stage,
    code: typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null,
    status: typeof detail?.status === "number" ? detail.status : typeof detail?.statusCode === "number" ? detail.statusCode : null,
  });
}

function databaseFailure(stage: string, error: unknown): CalendarServiceError {
  reportFailure(stage, error);
  const detail = error as { code?: unknown; message?: unknown };
  const code = typeof detail?.code === "string" ? detail.code : "";
  if (code === "40001") return new CalendarServiceError("calendar_conflict", 409, "This Calendar event changed or is no longer available. Reload and review it.");
  if (code === "23505" || detail?.message === "calendar_idempotency_conflict") {
    return new CalendarServiceError("calendar_idempotency_conflict", 409, "This Calendar request ID was already used for different event details.");
  }
  if (code === "22023") return new CalendarServiceError("calendar_invalid_input", 400, "Review the Calendar event fields and try again.");
  if (["42P01", "42703", "PGRST202", "PGRST205"].includes(code)) {
    return new CalendarServiceError("calendar_schema_unavailable", 503, "Cloud Calendar is not ready in this Supabase environment.");
  }
  if (code === "42501") return new CalendarServiceError("calendar_access_denied", 403, "This Calendar action or linked record is not available to the signed-in account.");
  if (code === "23503") return new CalendarServiceError("calendar_reference_not_authorized", 403, "A linked record is not available to this account.");
  return new CalendarServiceError("calendar_backend_unavailable", 503, "Calendar changes could not be confirmed. Your browser records remain unchanged.");
}

async function serviceContext(expectedUserId?: string) {
  let context;
  try {
    context = await getCurrentPersonalWorkspace();
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) throw error;
    throw new CalendarServiceError("calendar_backend_unavailable", 503, "The personal Workspace could not be verified.");
  }
  if (expectedUserId && context.userId !== expectedUserId) {
    throw new CalendarServiceError("account_changed", 401, "The signed-in account changed. Reload Calendar before continuing.");
  }
  return context;
}

function mapRow(row: CalendarEventRow): CalendarEventRecord {
  const mapped = mapCalendarEventRow(row);
  if (!mapped) throw new CalendarServiceError("calendar_backend_unavailable", 503, "A Calendar record did not match the supported contract.");
  return mapped;
}

function requireId(id: string) {
  if (!isCalendarUuid(id)) throw new CalendarServiceError("calendar_invalid_input", 400, "Choose a valid Calendar event.");
}

function normalizeWrite(value: unknown): CalendarEventWrite {
  const parsed = parseCalendarEventWrite(value);
  if (!parsed.ok) throw new CalendarServiceError("calendar_invalid_input", 400, "Review the Calendar event fields and try again.");
  return parsed.value as CalendarEventWrite;
}

function rpcWrite(value: CalendarEventWrite) {
  return {
    title: value.title,
    notes: value.description,
    priority: value.priority,
    source_local_date: value.scheduledDate,
    source_local_time: value.scheduledTime,
    timezone_name: value.timezoneName,
    idea_id: value.ideaId,
    task_id: value.taskId,
    source_document_id: value.sourceDocumentId ?? null,
  };
}

function rpcChanges(value: CalendarEventChanges) {
  const result: Record<string, unknown> = {};
  if ("title" in value) result.title = value.title;
  if ("description" in value) result.notes = value.description;
  if ("scheduledDate" in value) result.source_local_date = value.scheduledDate;
  if ("scheduledTime" in value) result.source_local_time = value.scheduledTime;
  if ("priority" in value) result.priority = value.priority;
  if ("timezoneName" in value) result.timezone_name = value.timezoneName;
  if ("ideaId" in value) result.idea_id = value.ideaId;
  if ("taskId" in value) result.task_id = value.taskId;
  if ("sourceDocumentId" in value) result.source_document_id = value.sourceDocumentId;
  return result;
}

async function invokeRpc(context: Awaited<ReturnType<typeof serviceContext>>, name: string, args: Record<string, unknown>) {
  const client = context.supabase as unknown as {
    rpc: (functionName: string, parameters: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  };
  const response = await client.rpc(name, args);
  if (response.error) throw databaseFailure(name, response.error);
  return response.data;
}

function firstRpcRow(data: unknown): CalendarEventRow {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") throw new CalendarServiceError("calendar_backend_unavailable", 503, "Calendar did not confirm the requested change.");
  return row as CalendarEventRow;
}

function validateVersion(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new CalendarServiceError("calendar_invalid_version", 400, "Reload this Calendar event before saving changes.");
  }
}

export async function listPersonalCalendarEvents(expectedUserId?: string) {
  const context = await serviceContext(expectedUserId);
  const allRows: CalendarEventRow[] = [];
  for (let offset = 0; offset < MAX_EVENTS; offset += PAGE_SIZE) {
    const { data, error } = await context.supabase.from("calendar_events").select(CALENDAR_COLUMNS)
      .eq("workspace_id", context.workspace.id)
      .order("source_local_date", { ascending: true, nullsFirst: false })
      .order("starts_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw databaseFailure("list", error);
    if (!Array.isArray(data)) throw new CalendarServiceError("calendar_backend_unavailable", 503, "Invalid Calendar response.");
    const rows = data as unknown as CalendarEventRow[];
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) return allRows.map(mapRow);
  }
  throw new CalendarServiceError("calendar_limit_exceeded", 503, "This Workspace has too many Calendar events to load in one request.");
}

export async function getPersonalCalendarEvent(id: string, expectedUserId?: string) {
  requireId(id);
  const context = await serviceContext(expectedUserId);
  const { data, error } = await context.supabase.from("calendar_events").select(CALENDAR_COLUMNS)
    .eq("workspace_id", context.workspace.id).eq("id", id).maybeSingle();
  if (error) throw databaseFailure("get", error);
  if (!data) throw new CalendarServiceError("calendar_not_found", 404, "The Calendar event is not available.");
  return mapRow(data as unknown as CalendarEventRow);
}

/** All writes go through the database RPCs; authenticated table mutation grants are removed by migration. */
export async function createPersonalCalendarEvent(requestId: string, value: unknown, expectedUserId: string) {
  requireId(requestId);
  const write = normalizeWrite(value);
  const context = await serviceContext(expectedUserId);
  const data = await invokeRpc(context, "create_personal_calendar_event", {
    p_request_id: requestId,
    p_event: rpcWrite(write),
  });
  return mapRow(firstRpcRow(data));
}

export async function updatePersonalCalendarEvent(id: string, expectedVersion: unknown, changes: unknown, expectedUserId: string) {
  requireId(id);
  validateVersion(expectedVersion);
  const parsed = parseCalendarEventWrite(changes, true);
  if (!parsed.ok) throw new CalendarServiceError("calendar_invalid_input", 400, "Review the Calendar changes and try again.");
  const context = await serviceContext(expectedUserId);
  const data = await invokeRpc(context, "update_personal_calendar_event", {
    p_event_id: id,
    p_expected_version: expectedVersion,
    p_changes: rpcChanges(parsed.value as CalendarEventChanges),
  });
  return mapRow(firstRpcRow(data));
}

export async function deletePersonalCalendarEvent(id: string, expectedVersion: unknown, expectedUserId: string) {
  requireId(id);
  validateVersion(expectedVersion);
  const context = await serviceContext(expectedUserId);
  await invokeRpc(context, "delete_personal_calendar_event", {
    p_event_id: id,
    p_expected_version: expectedVersion,
  });
}
