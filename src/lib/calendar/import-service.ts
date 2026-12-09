import "server-only";

import { createHash } from "node:crypto";
import { getCurrentPersonalWorkspace } from "../workspace/server";
import { CalendarServiceError } from "./server-service";
import { isCalendarUuid, mapCalendarEventRow, type CalendarEventRow } from "./contracts";
import {
  inspectLegacyCalendarEvent,
  serializeCanonicalCalendarImportPayload,
  type CalendarImportManifestEntry,
  type InspectedLegacyCalendarEvent,
} from "./import-contracts";

type Context = Awaited<ReturnType<typeof getCurrentPersonalWorkspace>>;
type LedgerRow = { source_record_id: string; status: string; target_id: string | null; target_version: number | null; payload_hash: string | null; last_error_code: string | null };
type ImportStatus = "ready" | "retry" | "already_imported" | "needs_review" | "conflict";
type Outcome = { sourceRecordId: string; status: "imported" | "already_imported" | "needs_review" | "failed"; errorCode: string | null };
const SAFE_CODES = new Set([
  "canonical_payload_invalid", "calendar_constraints_rejected", "calendar_idea_reference_not_imported",
  "calendar_import_payload_invalid", "calendar_reference_not_authorized", "calendar_task_reference_not_imported",
  "completed_batch_missing_record", "import_target_changed", "import_target_deleted", "manifest_payload_mismatch",
  "manifest_record_unexpected", "source_payload_changed", "verification_failed",
]);

function safeCode(value: unknown) {
  return typeof value === "string" && SAFE_CODES.has(value) ? value : null;
}

function fail(stage: string, error: unknown): CalendarServiceError {
  const d = error as { code?: unknown; status?: unknown; statusCode?: unknown } | null;
  console.error("calendar.import_request.failed", {
    stage,
    code: typeof d?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(d.code) ? d.code : null,
    status: typeof d?.status === "number" ? d.status : typeof d?.statusCode === "number" ? d.statusCode : null,
  });
  return new CalendarServiceError("calendar_import_unavailable", 503, "Calendar import could not be verified. Browser events remain unchanged; review and retry.");
}

async function contextFor(expectedUserId: string): Promise<Context> {
  const context = await getCurrentPersonalWorkspace();
  if (context.userId !== expectedUserId) {
    throw new CalendarServiceError("account_changed", 401, "The signed-in account changed. Review local Calendar events again before continuing.");
  }
  return context;
}

function validateManifest(entries: CalendarImportManifestEntry[]) {
  if (!Array.isArray(entries) || entries.length > 5000) throw new CalendarServiceError("calendar_invalid_input", 400, "The Calendar preview is too large to check safely.");
  const seen = new Set<string>();
  for (const item of entries) {
    if (!item || typeof item.sourceRecordId !== "string" || !item.sourceRecordId.trim()
      || item.sourceRecordId.includes("\u0000") || new TextEncoder().encode(item.sourceRecordId).length > 200
      || !/^[0-9a-f]{64}$/.test(item.payloadHash) || seen.has(item.sourceRecordId)) {
      throw new CalendarServiceError("calendar_invalid_input", 400, "Some local Calendar events could not be checked safely.");
    }
    seen.add(item.sourceRecordId);
  }
}

async function invoke(context: Context, name: string, args: Record<string, unknown>) {
  const client = context.supabase as unknown as {
    rpc: (functionName: string, parameters: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  };
  const result = await client.rpc(name, args);
  if (result.error) throw fail(name, result.error);
  return result.data;
}

async function loadLedger(context: Context, ids: string[]) {
  const result = new Map<string, LedgerRow>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await context.supabase.from("workspace_import_items")
      .select("source_record_id,status,target_id,target_version,payload_hash,last_error_code")
      .eq("workspace_id", context.workspace.id).eq("source_key", "aiask-planner")
      .eq("record_type", "calendar_event").in("source_record_id", ids.slice(offset, offset + 100));
    if (error) throw fail("preview_ledger", error);
    for (const row of data ?? []) result.set(row.source_record_id, row as LedgerRow);
  }
  return result;
}

async function loadTargets(context: Context, ids: string[]) {
  const result = new Map<string, { version: number }>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    if (!batch.length) continue;
    const { data, error } = await context.supabase.from("calendar_events").select("id,version")
      .eq("workspace_id", context.workspace.id).in("id", batch);
    if (error) throw fail("preview_targets", error);
    for (const row of data ?? []) if (typeof row.id === "string" && Number.isSafeInteger(row.version)) result.set(row.id, { version: row.version });
  }
  return result;
}

export async function previewLocalCalendarImport(entries: CalendarImportManifestEntry[], expectedUserId: string) {
  validateManifest(entries);
  const context = await contextFor(expectedUserId);
  if (!entries.length) return { userId: context.userId, accountEmail: context.userEmail, workspaceName: context.workspace.name, statuses: {} };
  const ledger = await loadLedger(context, entries.map(item => item.sourceRecordId));
  const targets = await loadTargets(context, [...ledger.values()].filter(item => item.status === "imported" && item.target_id).map(item => item.target_id!));
  const statuses: Record<string, { status: ImportStatus; issueCode: string | null }> = {};
  for (const entry of entries) {
    const item = ledger.get(entry.sourceRecordId);
    if (!item) statuses[entry.sourceRecordId] = { status: "ready", issueCode: null };
    else if (item.status === "imported") {
      const current = item.target_id ? targets.get(item.target_id) : undefined;
      const intact = item.payload_hash === entry.payloadHash && item.target_id !== null
        && item.target_version !== null && current?.version === item.target_version;
      statuses[entry.sourceRecordId] = intact
        ? { status: "already_imported", issueCode: null }
        : { status: "conflict", issueCode: safeCode(item.payload_hash !== entry.payloadHash ? "source_payload_changed" : current ? "import_target_changed" : "import_target_deleted") };
    } else if (item.status === "failed" || item.status === "pending") {
      statuses[entry.sourceRecordId] = item.payload_hash === null || item.payload_hash === entry.payloadHash
        ? { status: "retry", issueCode: safeCode(item.last_error_code) }
        : { status: "conflict", issueCode: "source_payload_changed" };
    } else {
      statuses[entry.sourceRecordId] = { status: "needs_review", issueCode: safeCode(item.last_error_code) };
    }
  }
  return { userId: context.userId, accountEmail: context.userEmail, workspaceName: context.workspace.name, statuses };
}

function inspectConfirmed(rawRecords: unknown[], userId: string) {
  const records: InspectedLegacyCalendarEvent[] = [];
  const seen = new Set<string>();
  for (const value of rawRecords) {
    const record = inspectLegacyCalendarEvent(value, userId);
    if (!record || record.status !== "ready" || !record.payload) {
      throw new CalendarServiceError("calendar_invalid_input", 400, "One or more local Calendar events need review. No import was started.");
    }
    if (record.owner === "other_account" || record.owner === "invalid_owner") {
      throw new CalendarServiceError("calendar_invalid_input", 400, "A local event belongs to another account. It was not sent.");
    }
    if (seen.has(record.sourceRecordId)) throw new CalendarServiceError("calendar_invalid_input", 400, "Duplicate local Calendar event IDs need review.");
    seen.add(record.sourceRecordId);
    records.push(record);
  }
  return records;
}

function hashPayload(record: InspectedLegacyCalendarEvent) {
  return createHash("sha256").update(serializeCanonicalCalendarImportPayload(record), "utf8").digest("hex");
}

function rpcRow(data: unknown): Record<string, unknown> {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") throw new Error("No import result");
  return row as Record<string, unknown>;
}

async function markFailure(context: Context, batchId: string, id: string, hash: string, code: "import_failed" | "verification_failed") {
  await invoke(context, "mark_local_calendar_import_failed", {
    p_batch_id: batchId, p_source_record_id: id, p_payload_hash: hash, p_error_code: code,
  });
}

async function resolveLegacyReference(
  context: Context,
  table: "tasks" | "ideas",
  sourceKey: "aiask-planner" | "aiask-idea-box",
  recordType: "task" | "idea",
  sourceRecordId: string | null,
): Promise<string | null | undefined> {
  if (sourceRecordId === null) return null;
  const ledger = await context.supabase.from("workspace_import_items")
    .select("status,target_id")
    .eq("workspace_id", context.workspace.id).eq("source_key", sourceKey)
    .eq("record_type", recordType).eq("source_record_id", sourceRecordId).maybeSingle();
  if (ledger.error) return undefined;
  const targetId = ledger.data?.status === "imported" && typeof ledger.data.target_id === "string"
    ? ledger.data.target_id
    : isCalendarUuid(sourceRecordId) ? sourceRecordId : null;
  if (!targetId) return undefined;
  const target = await context.supabase.from(table).select("id")
    .eq("workspace_id", context.workspace.id).eq("id", targetId).maybeSingle();
  if (target.error || typeof target.data?.id !== "string") return undefined;
  return target.data.id;
}

async function verifyTarget(context: Context, targetId: string, targetVersion: number, record: InspectedLegacyCalendarEvent) {
  const { data, error } = await context.supabase.from("calendar_events").select([
    "id", "workspace_id", "task_id", "idea_id", "source_document_id", "title", "starts_at", "notes",
    "created_at", "updated_at", "version", "priority", "source_local_date", "source_local_time",
    "timezone_name", "schedule_resolution_status",
  ].join(",")).eq("workspace_id", context.workspace.id).eq("id", targetId).maybeSingle();
  if (error || !data) return false;
  const event = mapCalendarEventRow(data as unknown as CalendarEventRow);
  const source = record.payload!;
  const expectedTaskId = await resolveLegacyReference(context, "tasks", "aiask-planner", "task", source.taskSourceRecordId);
  const expectedIdeaId = await resolveLegacyReference(context, "ideas", "aiask-idea-box", "idea", source.ideaSourceRecordId);
  return Boolean(expectedTaskId !== undefined && expectedIdeaId !== undefined && event && event.version === targetVersion && event.title === source.title
    && event.description === source.description && event.scheduledDate === source.scheduledDate
    && event.scheduledTime === source.scheduledTime && event.priority === source.priority
    && event.timezoneName === source.timezoneName && event.sourceDocumentId === source.sourceDocumentId
    && event.sourceLocalDate === source.scheduledDate && event.sourceLocalTime === source.scheduledTime
    && event.taskId === expectedTaskId && event.ideaId === expectedIdeaId);
}

/** Explicit-confirmation Calendar import using the shared ledger and secured Calendar RPCs. */
export async function importConfirmedLocalCalendarEvents(rawRecords: unknown[], expectedUserId: string, confirmed: boolean) {
  if (confirmed !== true) throw new CalendarServiceError("calendar_access_denied", 403, "Confirm the Calendar import before continuing.");
  if (!Array.isArray(rawRecords) || rawRecords.length < 1 || rawRecords.length > 100) {
    throw new CalendarServiceError("calendar_invalid_input", 400, "Import up to 100 reviewed Calendar events at a time.");
  }
  const context = await contextFor(expectedUserId);
  const records = inspectConfirmed(rawRecords, context.userId);
  const entries = records.map(record => ({ sourceRecordId: record.sourceRecordId, payloadHash: hashPayload(record) }));
  validateManifest(entries);
  const batchResult = await invoke(context, "start_calendar_import_batch", {
    p_manifest_entries: entries, p_source_schema_version: 1, p_confirmed: true,
  });
  const batchId = typeof batchResult === "string" ? batchResult : "";
  if (!isCalendarUuid(batchId)) throw new CalendarServiceError("calendar_import_unavailable", 503, "The Calendar import could not be started.");
  const outcomes: Outcome[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const entry = entries[index];
    try {
      const result = rpcRow(await invoke(context, "import_local_calendar_event", {
        p_batch_id: batchId,
        p_source_record_id: entry.sourceRecordId,
        p_payload_hash: entry.payloadHash,
        p_canonical_payload: serializeCanonicalCalendarImportPayload(record),
      }));
      const status = result.status;
      if (status === "needs_review") {
        outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "needs_review", errorCode: safeCode(result.error_code) });
        continue;
      }
      if ((status !== "imported" && status !== "already_imported") || !isCalendarUuid(result.target_id)
        || !Number.isSafeInteger(result.target_version) || !await verifyTarget(context, result.target_id, result.target_version as number, record)) {
        await markFailure(context, batchId, entry.sourceRecordId, entry.payloadHash, "verification_failed").catch(() => undefined);
        outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "failed", errorCode: "verification_failed" });
        continue;
      }
      outcomes.push({ sourceRecordId: entry.sourceRecordId, status, errorCode: null });
    } catch {
      await markFailure(context, batchId, entry.sourceRecordId, entry.payloadHash, "import_failed").catch(() => undefined);
      outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "failed", errorCode: "import_failed" });
    }
  }
  try { await invoke(context, "finish_calendar_import_batch", { p_batch_id: batchId }); }
  catch { /* Per-record outcomes remain authoritative; next preview permits a safe retry. */ }
  return {
    userId: context.userId,
    importedCount: outcomes.filter(item => item.status === "imported").length,
    alreadyImportedCount: outcomes.filter(item => item.status === "already_imported").length,
    needsReviewCount: outcomes.filter(item => item.status === "needs_review").length,
    failedCount: outcomes.filter(item => item.status === "failed").length,
    results: outcomes,
  };
}
