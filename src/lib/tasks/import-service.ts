import "server-only";

import { createHash } from "node:crypto";
import {
  inspectLegacyPlannerTask,
  isTaskUuid,
  serializeCanonicalTaskImportPayload,
  TASK_IMPORT_SCHEMA_VERSION,
  type InspectedLegacyTask,
  type TaskImportManifestEntry,
} from "./contracts";
import { TaskServiceError } from "./server-service";
import { getCurrentPersonalWorkspace } from "../workspace/server";

const TASK_COLUMNS = [
  "id", "workspace_id", "title", "description", "due_at", "due_date", "status", "priority",
  "remind_at", "reminded_at", "reminder_pending", "completed_at", "idea_id",
  "source_document_id", "origin_conversation_id", "created_at", "updated_at", "version",
].join(",");
const SAFE_IMPORT_CODES = new Set([
  "canonical_payload_invalid", "completed_batch_missing_record", "import_target_changed", "import_target_deleted",
  "manifest_payload_mismatch", "manifest_record_unexpected", "source_payload_changed", "task_constraints_rejected",
  "task_import_payload_invalid", "task_reference_not_authorized", "verification_failed",
]);

type Context = Awaited<ReturnType<typeof getCurrentPersonalWorkspace>>;
type ImportLedgerRow = {
  source_record_id: string;
  status: string;
  target_id: string | null;
  target_version: number | null;
  payload_hash: string | null;
  last_error_code: string | null;
};
type ImportStatus = "ready" | "retry" | "already_imported" | "needs_review" | "conflict";
type PreviewEntry = TaskImportManifestEntry;
type ImportOutcome = { sourceRecordId: string; status: "imported" | "already_imported" | "needs_review" | "failed"; errorCode: string | null };

function safeCode(value: unknown): string | null {
  return typeof value === "string" && SAFE_IMPORT_CODES.has(value) ? value : null;
}

function reportFailure(stage: string, error: unknown) {
  const detail = error as { code?: unknown; status?: unknown; statusCode?: unknown } | null;
  console.error("tasks.import_request.failed", {
    stage,
    code: typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null,
    status: typeof detail?.status === "number" ? detail.status
      : typeof detail?.statusCode === "number" ? detail.statusCode : null,
  });
}

function unavailable(stage: string, error: unknown): TaskServiceError {
  reportFailure(stage, error);
  return new TaskServiceError("task_backend_unavailable", 503, "The task import could not be verified. Your browser records are unchanged and can be retried.");
}

async function getImportContext(expectedUserId: string): Promise<Context> {
  const context = await getCurrentPersonalWorkspace();
  if (context.userId !== expectedUserId) {
    throw new TaskServiceError("account_changed", 401, "The signed-in account changed. Review the local tasks again before continuing.");
  }
  return context;
}

function validateEntries(entries: PreviewEntry[]) {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry.sourceRecordId !== "string" || !entry.sourceRecordId.trim()
      || entry.sourceRecordId.includes("\u0000") || Array.from(entry.sourceRecordId).length > 200
      || !/^[0-9a-f]{64}$/.test(entry.payloadHash) || seen.has(entry.sourceRecordId)) {
      throw new TaskServiceError("task_invalid_input", 400, "Some local task records cannot be reviewed safely.");
    }
    seen.add(entry.sourceRecordId);
  }
}

async function loadLedgerRows(context: Context, sourceRecordIds: string[]): Promise<Map<string, ImportLedgerRow>> {
  const result = new Map<string, ImportLedgerRow>();
  for (let offset = 0; offset < sourceRecordIds.length; offset += 100) {
    const batch = sourceRecordIds.slice(offset, offset + 100);
    if (!batch.length) continue;
    const { data, error } = await context.supabase.from("workspace_import_items")
      .select("source_record_id,status,target_id,target_version,payload_hash,last_error_code")
      .eq("workspace_id", context.workspace.id)
      .eq("source_key", "aiask-planner")
      .eq("record_type", "task")
      .in("source_record_id", batch);
    if (error) throw unavailable("preview_ledger", error);
    for (const row of data ?? []) result.set(row.source_record_id, row as ImportLedgerRow);
  }
  return result;
}

async function loadTaskRows(context: Context, ids: string[]) {
  const result = new Map<string, Record<string, unknown>>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    if (!batch.length) continue;
    const { data, error } = await context.supabase.from("tasks").select(TASK_COLUMNS)
      .eq("workspace_id", context.workspace.id).in("id", batch);
    if (error) throw unavailable("verify_targets", error);
    for (const value of Array.isArray(data) ? data as unknown[] : []) {
      const row = value as Record<string, unknown>;
      if (typeof row.id === "string") result.set(row.id, row);
    }
  }
  return result;
}

function sameInstant(actual: unknown, expected: string | null) {
  if (typeof actual !== "string") return false;
  return expected === null ? Number.isFinite(Date.parse(actual))
    : Number.isFinite(Date.parse(actual)) && Date.parse(actual) === Date.parse(expected);
}

function sameNullableInstant(actual: unknown, expected: string | null) {
  return expected === null ? actual === null : sameInstant(actual, expected);
}

function taskMatches(row: Record<string, unknown> | undefined, source: InspectedLegacyTask) {
  if (!row) return false;
  const task = source.task;
  const createdMatches = sameInstant(row.created_at, source.createdAt);
  const updatedExpected = source.updatedAt ?? source.createdAt;
  const updatedMatches = updatedExpected === null
    ? typeof row.updated_at === "string" && Date.parse(row.updated_at) === Date.parse(String(row.created_at))
    : sameInstant(row.updated_at, updatedExpected);
  return row.due_at === null && row.title === task.title && row.description === task.description
    && row.status === task.status && row.priority === task.priority && row.due_date === task.dueDate
    && sameNullableInstant(row.remind_at, task.remindAt) && sameNullableInstant(row.reminded_at, task.remindedAt)
    && row.reminder_pending === task.reminderPending && sameNullableInstant(row.completed_at, task.completedAt)
    && row.idea_id === task.ideaId && row.source_document_id === task.sourceDocumentId
    && row.origin_conversation_id === task.originConversationId && createdMatches && updatedMatches;
}

/** Read-only account-scoped preview. It returns statuses only, never task content or target IDs. */
export async function previewLocalTaskImport(entries: PreviewEntry[], expectedUserId: string) {
  validateEntries(entries);
  const context = await getImportContext(expectedUserId);
  const ledger = await loadLedgerRows(context, entries.map(entry => entry.sourceRecordId));
  const importedRows = [...ledger.values()].filter(row => row.status === "imported");
  const targetIds = importedRows.flatMap(row => row.target_id ? [row.target_id] : []);
  const targets = await loadTaskRows(context, targetIds);
  const statuses: Record<string, { status: ImportStatus; issueCode: string | null }> = {};
  for (const entry of entries) {
    const row = ledger.get(entry.sourceRecordId);
    if (!row) {
      statuses[entry.sourceRecordId] = { status: "ready", issueCode: null };
    } else if (row.status === "imported") {
      const target = row.target_id ? targets.get(row.target_id) : undefined;
      const intact = row.payload_hash === entry.payloadHash && row.target_id !== null
        && row.target_version !== null && target?.version === row.target_version;
      statuses[entry.sourceRecordId] = intact
        ? { status: "already_imported", issueCode: null }
        : { status: "conflict", issueCode: safeCode(row.payload_hash !== entry.payloadHash
          ? "source_payload_changed"
          : target ? "import_target_changed" : "import_target_deleted") };
    } else if (row.status === "failed" || row.status === "pending") {
      statuses[entry.sourceRecordId] = row.payload_hash === null || row.payload_hash === entry.payloadHash
        ? { status: "retry", issueCode: safeCode(row.last_error_code) }
        : { status: "conflict", issueCode: "source_payload_changed" };
    } else if (row.status === "needs_review" || row.status === "skipped") {
      statuses[entry.sourceRecordId] = { status: "needs_review", issueCode: safeCode(row.last_error_code) };
    } else {
      statuses[entry.sourceRecordId] = { status: "conflict", issueCode: null };
    }
  }
  return {
    userId: context.userId,
    accountEmail: context.userEmail,
    workspaceName: context.workspace.name,
    statuses,
  };
}

/** Returns account-scoped source-to-target links while the imported target still exists.
 * This is only for projecting legacy Calendar events onto their cloud task. Import
 * verification separately compares task versions and must continue to flag edits.
 */
export async function loadLocalTaskImportTargets(sourceRecordIds: string[], expectedUserId: string) {
  if (!Array.isArray(sourceRecordIds) || sourceRecordIds.length > 5000
    || sourceRecordIds.some(id => typeof id !== "string" || !id.trim() || id.includes("\u0000") || Array.from(id).length > 200)) {
    throw new TaskServiceError("task_invalid_input", 400, "Local task links could not be checked safely.");
  }
  const context = await getImportContext(expectedUserId);
  const ids = [...new Set(sourceRecordIds)];
  const ledger = await loadLedgerRows(context, ids);
  const eligible = ids.flatMap(sourceRecordId => {
    const row = ledger.get(sourceRecordId);
    const hasImportedTarget = row?.status === "imported"
      || (row?.status === "needs_review" && row.last_error_code === "verification_failed");
    return hasImportedTarget && row?.target_id && isTaskUuid(row.target_id) && row.target_version !== null
      ? [{ sourceRecordId, targetId: row.target_id }]
      : [];
  });
  const tasks = await loadTaskRows(context, eligible.map(item => item.targetId));
  const targets: Record<string, string> = {};
  for (const item of eligible) {
    if (tasks.has(item.targetId)) targets[item.sourceRecordId] = item.targetId;
  }
  return { userId: context.userId, targets };
}

function inspectConfirmedRecords(rawRecords: unknown[], userId: string): InspectedLegacyTask[] {
  const records: InspectedLegacyTask[] = [];
  const ids = new Set<string>();
  for (const raw of rawRecords) {
    const inspected = inspectLegacyPlannerTask(raw);
    if (inspected.status !== "ready" || !raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TaskServiceError("task_invalid_input", 400, "One or more local tasks need review. No import was started.");
    }
    const value = raw as Record<string, unknown>;
    if (value.ownerId !== undefined && value.ownerId !== null
      && (typeof value.ownerId !== "string" || value.ownerId !== userId)) {
      throw new TaskServiceError("task_invalid_input", 400, "A local task is associated with a different account and was not imported.");
    }
    if (ids.has(inspected.value.sourceRecordId)) {
      throw new TaskServiceError("task_invalid_input", 400, "Duplicate local task IDs need review. No import was started.");
    }
    ids.add(inspected.value.sourceRecordId);
    records.push(inspected.value);
  }
  return records;
}

function hashPayload(source: InspectedLegacyTask) {
  return createHash("sha256").update(serializeCanonicalTaskImportPayload(source), "utf8").digest("hex");
}

async function markFailure(context: Context, batchId: string, sourceRecordId: string, payloadHash: string, code: "import_failed" | "verification_failed") {
  const { error } = await context.supabase.rpc("mark_local_task_import_failed", {
    p_batch_id: batchId,
    p_source_record_id: sourceRecordId,
    p_payload_hash: payloadHash,
    p_error_code: code,
  });
  if (error) throw unavailable("mark_failed", error);
}

/** Writes only through the existing authenticated Task import RPCs. */
export async function importConfirmedLocalTasks(rawRecords: unknown[], expectedUserId: string, confirmed: boolean) {
  if (confirmed !== true) throw new TaskServiceError("task_access_denied", 403, "Confirm the task import before continuing.");
  if (!Array.isArray(rawRecords) || rawRecords.length < 1 || rawRecords.length > 100) {
    throw new TaskServiceError("task_invalid_input", 400, "Import up to 100 reviewed local tasks at a time.");
  }
  const context = await getImportContext(expectedUserId);
  const records = inspectConfirmedRecords(rawRecords, context.userId);
  const entries = records.map(source => ({ sourceRecordId: source.sourceRecordId, payloadHash: hashPayload(source) }));
  validateEntries(entries);

  let batchId: string;
  try {
    const { data, error } = await context.supabase.rpc("start_task_import_batch", {
      p_manifest_entries: entries,
      p_source_schema_version: TASK_IMPORT_SCHEMA_VERSION,
      p_confirmed: true,
    });
    if (error || typeof data !== "string" || !isTaskUuid(data)) throw error ?? new Error("Unexpected import batch result.");
    batchId = data;
  } catch (error) {
    if (error instanceof TaskServiceError) throw error;
    throw unavailable("start_batch", error);
  }

  const outcomes: ImportOutcome[] = [];
  const targets: { source: InspectedLegacyTask; sourceRecordId: string; hash: string; targetId: string; alreadyImported: boolean }[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const source = records[index];
    const entry = entries[index];
    let data: unknown;
    try {
      const response = await context.supabase.rpc("import_local_task", {
        p_batch_id: batchId,
        p_source_record_id: entry.sourceRecordId,
        p_payload_hash: entry.payloadHash,
        p_canonical_payload: serializeCanonicalTaskImportPayload(source),
      });
      if (response.error) throw response.error;
      data = response.data;
    } catch (error) {
      await markFailure(context, batchId, entry.sourceRecordId, entry.payloadHash, "import_failed");
      reportFailure("import_record", error);
      outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "failed", errorCode: "import_failed" });
      continue;
    }
    const row = Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined;
    const issue = safeCode(row?.error_code);
    if (!row || row.needs_review === true || typeof row.error_code === "string") {
      outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "needs_review", errorCode: issue ?? "needs_review" });
    } else if (typeof row.target_id !== "string" || !isTaskUuid(row.target_id)) {
      await markFailure(context, batchId, entry.sourceRecordId, entry.payloadHash, "verification_failed");
      outcomes.push({ sourceRecordId: entry.sourceRecordId, status: "failed", errorCode: "verification_failed" });
    } else {
      targets.push({ source, sourceRecordId: entry.sourceRecordId, hash: entry.payloadHash, targetId: row.target_id, alreadyImported: row.already_imported === true });
    }
  }

  const targetRows = await loadTaskRows(context, targets.map(target => target.targetId));
  for (const target of targets) {
    if (taskMatches(targetRows.get(target.targetId), target.source)) {
      outcomes.push({ sourceRecordId: target.sourceRecordId, status: target.alreadyImported ? "already_imported" : "imported", errorCode: null });
    } else {
      await markFailure(context, batchId, target.sourceRecordId, target.hash, "verification_failed");
      outcomes.push({ sourceRecordId: target.sourceRecordId, status: "needs_review", errorCode: "verification_failed" });
    }
  }

  try {
    const { data, error } = await context.supabase.rpc("finish_task_import_batch", { p_batch_id: batchId });
    if (error || (data !== "completed" && data !== "partial")) throw error ?? new Error("Unexpected import completion result.");
  } catch (error) {
    throw unavailable("finish_batch", error);
  }

  return {
    userId: context.userId,
    importedCount: outcomes.filter(item => item.status === "imported").length,
    alreadyImportedCount: outcomes.filter(item => item.status === "already_imported").length,
    needsReviewCount: outcomes.filter(item => item.status === "needs_review").length,
    failedCount: outcomes.filter(item => item.status === "failed").length,
    results: outcomes.map(({ sourceRecordId, status, errorCode }) => ({ sourceRecordId, status, errorCode })),
  };
}
