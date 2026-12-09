/** Canonical task contracts shared by the client, API layer, and importer. */

export const TASK_TITLE_MAX_CHARS = 240;
export const TASK_DESCRIPTION_MAX_CHARS = 4000;
export const TASK_LEGACY_SOURCE_ID_MAX_CHARS = 200;
export const TASK_IMPORT_SOURCE_KEY = "aiask-planner" as const;
export const TASK_IMPORT_RECORD_TYPE = "task" as const;
export const TASK_IMPORT_SCHEMA_VERSION = 1 as const;
export const TASK_IMPORT_MANIFEST_PROTOCOL = "aiask-task-manifest-v1" as const;
export const TASK_VERSION_MAX = 2_147_483_647;
export type TaskVersion = number;

export type TaskRpcCreateRequest = { requestId: string; task: TaskWriteInput };
export type TaskRpcUpdateRequest = { taskId: string; expectedVersion: TaskVersion; changes: Partial<TaskWriteInput> };
export type TaskRpcDeleteRequest = { taskId: string; expectedVersion: TaskVersion };
export type TaskRpcCreateArgs = { p_request_id: string; p_task: TaskDatabaseWrite };
export type TaskRpcUpdateArgs = { p_task_id: string; p_expected_version: TaskVersion; p_changes: Partial<TaskDatabaseWrite> };
export type TaskRpcDeleteArgs = { p_task_id: string; p_expected_version: TaskVersion };
export type TaskRpcRow = {
  id: string; workspace_id: string; title: string; description: string;
  due_at: string | null; due_date: string | null; status: string; priority: string;
  remind_at: string | null; reminded_at: string | null; reminder_pending: boolean | null;
  completed_at: string | null; idea_id: string | null; source_document_id: string | null;
  origin_conversation_id: string | null; created_at: string; updated_at: string; version: number;
};
export type TaskRpcDeleteResponse = { task_id: string; deleted: true; deleted_version: TaskVersion };
export type TaskImportManifestEntry = { sourceRecordId: string; payloadHash: string };
export type StartTaskImportBatchArgs = {
  p_manifest_entries: TaskImportManifestEntry[];
  p_source_schema_version: typeof TASK_IMPORT_SCHEMA_VERSION;
  p_confirmed: true;
};
export type ImportLocalTaskArgs = {
  p_batch_id: string; p_source_record_id: string; p_payload_hash: string; p_canonical_payload: string;
};
export type TaskImportRpcResult = {
  target_id: string | null; already_imported: boolean; needs_review: boolean; error_code: string | null;
};
export type TaskServiceErrorCode =
  | "sign_in_required" | "task_backend_unavailable" | "account_changed"
  | "task_invalid_input" | "task_access_denied" | "task_not_found" | "task_not_found_or_version_conflict"
  | "task_reference_not_authorized" | "task_idempotency_conflict";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export type TaskStatus = "open" | "done";
export type LegacyTaskStatus = "Open" | "Done";
export type TaskPriority = "urgent" | "attention" | "onTrack";

/** Values accepted for a task write. Workspace/account identity is intentionally absent. */
export type TaskWriteInput = {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  remindAt: string | null;
  remindedAt: string | null;
  reminderPending: boolean | null;
  completedAt: string | null;
  ideaId: string | null;
  sourceDocumentId: string | null;
  originConversationId: string | null;
};

export type TaskCloudRecord = TaskWriteInput & {
  id: string;
  workspaceId: string;
  /** Legacy timestamptz is preserved for review; never converted to dueDate implicitly. */
  legacyDueAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: TaskVersion;
};

export type TaskDatabaseWrite = {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  remind_at: string | null;
  reminded_at: string | null;
  reminder_pending: boolean | null;
  completed_at: string | null;
  idea_id: string | null;
  source_document_id: string | null;
  origin_conversation_id: string | null;
};

export type VersionedTaskUpdate = {
  expectedVersion: TaskVersion;
  changes: Partial<TaskWriteInput>;
};

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: string[] };

export type InspectedLegacyTask = {
  sourceRecordId: string;
  task: TaskWriteInput;
  createdAt: string | null;
  updatedAt: string | null;
};

export type LegacyTaskInspection =
  | { status: "ready"; value: InspectedLegacyTask }
  | { status: "needs_review"; original: unknown; issues: string[] };

export type LocalPlannerTaskReview = {
  index: number;
  sourceRecordId: string | null;
  title: string | null;
  raw: unknown;
  task: InspectedLegacyTask | null;
  status: "ready" | "needs_review";
  ownership: "current_account" | "unowned" | "other_account" | "invalid_owner";
  issues: string[];
};

export type LocalPlannerTaskSnapshot = {
  totalCount: number;
  invalidCount: number;
  conflictCount: number;
  plannerUnreadable: boolean;
  records: LocalPlannerTaskReview[];
};

export type CanonicalTaskImportPayload = {
  sourceKey: typeof TASK_IMPORT_SOURCE_KEY;
  schemaVersion: typeof TASK_IMPORT_SCHEMA_VERSION;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  remindAt: string | null;
  remindedAt: string | null;
  reminderPending: boolean | null;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  ideaId: string | null;
  sourceDocumentId: string | null;
  originConversationId: string | null;
};

export type TaskCalendarProjection = {
  id: string;
  todoId: string;
  title: string;
  scheduledDate: string;
  scheduledTime: null;
  origin: "task-deadline";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function isTaskUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isTaskVersion(value: unknown): value is TaskVersion {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= TASK_VERSION_MAX;
}

/** Validates a calendar date without converting it through UTC or local time. */
export function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function isInstant(value: unknown): value is string {
  if (typeof value !== "string" || !INSTANT_PATTERN.test(value)) return false;
  if (!isDateOnly(value.slice(0, 10))) return false;
  return Number.isFinite(Date.parse(value));
}

function nullableText(value: unknown, field: string, issues: string[]): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !isTaskUuid(value)) {
    issues.push("invalid_" + field);
    return null;
  }
  return value;
}

function nullableDate(value: unknown, field: string, issues: string[]): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isDateOnly(value)) {
    issues.push("invalid_" + field);
    return null;
  }
  return value;
}

function nullableInstant(value: unknown, field: string, issues: string[]): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isInstant(value)) {
    issues.push("invalid_" + field);
    return null;
  }
  return value;
}

function nullableBoolean(value: unknown, field: string, issues: string[]): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") {
    issues.push("invalid_" + field);
    return null;
  }
  return value;
}

export function taskStatusFromDatabase(value: unknown): LegacyTaskStatus | null {
  if (value === "open") return "Open";
  if (value === "done") return "Done";
  return null;
}

export function taskStatusToDatabase(value: unknown): TaskStatus | null {
  if (value === "Open" || value === "open") return "open";
  if (value === "Done" || value === "done") return "done";
  return null;
}

export function validateTaskWriteInput(value: unknown): ValidationResult<TaskWriteInput> {
  if (!isRecord(value)) return { ok: false, issues: ["invalid_task_object"] };
  const issues: string[] = [];
  const title = typeof value.title === "string" ? value.title : "";
  const description = typeof value.description === "string" ? value.description : "";
  const status = value.status;
  const priority = value.priority;

  if (!title.trim() || codePointLength(title) > TASK_TITLE_MAX_CHARS) issues.push("invalid_title");
  if (typeof value.title !== "string") issues.push("invalid_title");
  if (typeof value.description !== "string" || codePointLength(description) > TASK_DESCRIPTION_MAX_CHARS) issues.push("invalid_description");
  if (title.includes("\u0000") || description.includes("\u0000")) issues.push("invalid_text_characters");
  if (status !== "open" && status !== "done") issues.push("invalid_status");
  if (priority !== "urgent" && priority !== "attention" && priority !== "onTrack") issues.push("invalid_priority");

  const dueDate = nullableDate(value.dueDate, "due_date", issues);
  const remindAt = nullableInstant(value.remindAt, "remind_at", issues);
  const remindedAt = nullableInstant(value.remindedAt, "reminded_at", issues);
  const completedAt = nullableInstant(value.completedAt, "completed_at", issues);
  const reminderPending = nullableBoolean(value.reminderPending, "reminder_pending", issues);
  const ideaId = nullableText(value.ideaId, "idea_id", issues);
  const sourceDocumentId = nullableText(value.sourceDocumentId, "source_document_id", issues);
  const originConversationId = nullableText(value.originConversationId, "origin_conversation_id", issues);

  if (issues.length) return { ok: false, issues: [...new Set(issues)] };
  return {
    ok: true,
    value: {
      title,
      description,
      status: status as TaskStatus,
      priority: priority as TaskPriority,
      dueDate,
      remindAt,
      remindedAt,
      reminderPending,
      completedAt,
      ideaId,
      sourceDocumentId,
      originConversationId,
    },
  };
}

/** Map safe mutable fields only; workspace, account, row ID, and version are server-owned. */
export function toTaskDatabaseWrite(input: TaskWriteInput): TaskDatabaseWrite {
  return {
    title: input.title,
    description: input.description,
    status: input.status,
    priority: input.priority,
    due_date: input.dueDate,
    remind_at: input.remindAt,
    reminded_at: input.remindedAt,
    reminder_pending: input.reminderPending,
    completed_at: input.completedAt,
    idea_id: input.ideaId,
    source_document_id: input.sourceDocumentId,
    origin_conversation_id: input.originConversationId,
  };
}

export function buildTaskRpcCreateArgs(requestId: unknown, task: unknown): ValidationResult<TaskRpcCreateArgs> {
  if (!isTaskUuid(requestId)) return { ok: false, issues: ["invalid_request_id"] };
  const validated = validateTaskWriteInput(task);
  if (!validated.ok) return validated;
  return { ok: true, value: { p_request_id: requestId, p_task: toTaskDatabaseWrite(validated.value) } };
}

export function buildTaskRpcUpdateArgs(taskId: unknown, expectedVersion: unknown, changes: unknown): ValidationResult<TaskRpcUpdateArgs> {
  if (!isTaskUuid(taskId)) return { ok: false, issues: ["invalid_task_id"] };
  const validated = validateVersionedTaskUpdate({ expectedVersion, changes });
  if (!validated.ok) return validated;
  return {
    ok: true,
    value: {
      p_task_id: taskId,
      p_expected_version: validated.value.expectedVersion,
      p_changes: toTaskDatabasePatch(validated.value.changes),
    },
  };
}

export function buildTaskRpcDeleteArgs(taskId: unknown, expectedVersion: unknown): ValidationResult<TaskRpcDeleteArgs> {
  if (!isTaskUuid(taskId)) return { ok: false, issues: ["invalid_task_id"] };
  if (!isTaskVersion(expectedVersion)) return { ok: false, issues: ["invalid_expected_version"] };
  return { ok: true, value: { p_task_id: taskId, p_expected_version: expectedVersion } };
}
export function mapTaskFromDatabase(value: unknown): ValidationResult<TaskCloudRecord> {
  if (!isRecord(value)) return { ok: false, issues: ["invalid_task_row"] };
  const task = validateTaskWriteInput({
    title: value.title,
    description: value.description,
    status: value.status,
    priority: value.priority,
    dueDate: value.due_date,
    remindAt: value.remind_at,
    remindedAt: value.reminded_at,
    reminderPending: value.reminder_pending,
    completedAt: value.completed_at,
    ideaId: value.idea_id,
    sourceDocumentId: value.source_document_id,
    originConversationId: value.origin_conversation_id,
  });
  const issues = task.ok ? [] : task.issues.slice();
  const legacyDueAt = nullableInstant(value.due_at, "legacy_due_at", issues);
  if (!isTaskUuid(value.id)) issues.push("invalid_task_id");
  if (!isTaskUuid(value.workspace_id)) issues.push("invalid_workspace_id");
  if (!isTaskVersion(value.version)) issues.push("invalid_version");
  if (!isInstant(value.created_at) || !isInstant(value.updated_at)) issues.push("invalid_task_timestamps");
  if (issues.length || !task.ok) return { ok: false, issues: [...new Set(issues)] };
  return {
    ok: true,
    value: {
      ...task.value,
      id: value.id as string,
      workspaceId: value.workspace_id as string,
      legacyDueAt,
      version: value.version as number,
      createdAt: value.created_at as string,
      updatedAt: value.updated_at as string,
    },
  };
}

export function validateVersionedTaskUpdate(value: unknown): ValidationResult<VersionedTaskUpdate> {
  if (!isRecord(value) || !isRecord(value.changes)) return { ok: false, issues: ["invalid_task_update"] };
  if (!isTaskVersion(value.expectedVersion)) {
    return { ok: false, issues: ["invalid_expected_version"] };
  }

  const allowedFields = new Set([
    "title", "description", "status", "priority", "dueDate", "remindAt", "remindedAt",
    "reminderPending", "completedAt", "ideaId", "sourceDocumentId", "originConversationId",
  ]);
  const keys = Object.keys(value.changes);
  if (!keys.length || keys.some(key => !allowedFields.has(key))) return { ok: false, issues: ["invalid_task_update_fields"] };

  const parsed = validateTaskWriteInput({
    title: "Task",
    description: "",
    status: "open",
    priority: "onTrack",
    dueDate: null,
    remindAt: null,
    remindedAt: null,
    reminderPending: null,
    completedAt: null,
    ideaId: null,
    sourceDocumentId: null,
    originConversationId: null,
    ...value.changes,
  });
  if (!parsed.ok) return parsed;
  const changes: Partial<TaskWriteInput> = {};
  for (const key of keys as (keyof TaskWriteInput)[]) changes[key] = parsed.value[key] as never;
  return { ok: true, value: { expectedVersion: value.expectedVersion, changes } };
}

export function toTaskDatabasePatch(changes: Partial<TaskWriteInput>): Partial<TaskDatabaseWrite> {
  const fieldMap: Record<keyof TaskWriteInput, keyof TaskDatabaseWrite> = {
    title: "title",
    description: "description",
    status: "status",
    priority: "priority",
    dueDate: "due_date",
    remindAt: "remind_at",
    remindedAt: "reminded_at",
    reminderPending: "reminder_pending",
    completedAt: "completed_at",
    ideaId: "idea_id",
    sourceDocumentId: "source_document_id",
    originConversationId: "origin_conversation_id",
  };
  const defaults: TaskWriteInput = {
    title: "Task", description: "", status: "open", priority: "onTrack", dueDate: null,
    remindAt: null, remindedAt: null, reminderPending: null, completedAt: null,
    ideaId: null, sourceDocumentId: null, originConversationId: null,
  };
  const full = toTaskDatabaseWrite({ ...defaults, ...changes });
  const patch: Partial<TaskDatabaseWrite> = {};
  for (const key of Object.keys(changes) as (keyof TaskWriteInput)[]) {
    const databaseKey = fieldMap[key];
    (patch as Record<string, unknown>)[databaseKey] = full[databaseKey];
  }
  return patch;
}

const LEGACY_FIELDS = new Set([
  "id", "ideaId", "eventId", "title", "description", "dueDate", "status", "priority",
  "createdAt", "updatedAt", "completedAt", "remindAt", "remindedAt", "reminderPending",
  "sourceDocumentId", "sourceDocumentTitle", "originConversationId", "ownerId",
]);

function legacyInstant(value: unknown, field: string, issues: string[]): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isInstant(value)) {
    issues.push("invalid_" + field);
    return null;
  }
  return value;
}

/** Invalid records retain their original value for a later manual review screen. */
export function inspectLegacyPlannerTask(value: unknown): LegacyTaskInspection {
  if (!isRecord(value)) return { status: "needs_review", original: value, issues: ["invalid_task_object"] };
  const issues: string[] = [];
  if (Object.keys(value).some(key => !LEGACY_FIELDS.has(key))) issues.push("unsupported_legacy_fields");

  const sourceRecordId = typeof value.id === "string" ? value.id : "";
  if (!sourceRecordId.trim() || sourceRecordId.includes("\u0000") || codePointLength(sourceRecordId) > TASK_LEGACY_SOURCE_ID_MAX_CHARS) issues.push("invalid_source_record_id");

  const title = typeof value.title === "string" ? value.title : "";
  if (!title.trim() || codePointLength(title) > TASK_TITLE_MAX_CHARS) issues.push("invalid_title");
  if (typeof value.title !== "string") issues.push("invalid_title");

  let description = "";
  if (value.description !== undefined && value.description !== null) {
    if (typeof value.description !== "string") issues.push("invalid_description");
    else description = value.description;
  }
  if (codePointLength(description) > TASK_DESCRIPTION_MAX_CHARS) issues.push("description_exceeds_limit");
  if (title.includes("\u0000") || description.includes("\u0000")) issues.push("invalid_text_characters");

  const status = value.status === "Open" ? "open" : value.status === "Done" ? "done" : null;
  if (!status) issues.push("unsupported_status");

  const priority = value.priority === undefined ? "onTrack" : value.priority;
  if (priority !== "urgent" && priority !== "attention" && priority !== "onTrack") issues.push("unsupported_priority");

  const dueDate = nullableDate(value.dueDate, "due_date", issues);
  const remindAt = legacyInstant(value.remindAt, "remind_at", issues);
  const remindedAt = legacyInstant(value.remindedAt, "reminded_at", issues);
  const completedAt = legacyInstant(value.completedAt, "completed_at", issues);
  const createdAt = legacyInstant(value.createdAt, "created_at", issues);
  const updatedAt = legacyInstant(value.updatedAt, "updated_at", issues);
  const reminderPending = nullableBoolean(value.reminderPending, "reminder_pending", issues);
  const ideaId = nullableText(value.ideaId, "idea_id", issues);
  const sourceDocumentId = nullableText(value.sourceDocumentId, "source_document_id", issues);
  const originConversationId = nullableText(value.originConversationId, "origin_conversation_id", issues);

  if (value.sourceDocumentTitle != null && typeof value.sourceDocumentTitle !== "string") issues.push("invalid_source_document_title");
  if (typeof value.sourceDocumentTitle === "string" && value.sourceDocumentTitle.trim() && !sourceDocumentId) {
    issues.push("unresolved_source_document_reference");
  }

  if (issues.length || !status || (priority !== "urgent" && priority !== "attention" && priority !== "onTrack")) {
    return { status: "needs_review", original: value, issues: [...new Set(issues)] };
  }
  return {
    status: "ready",
    value: {
      sourceRecordId,
      task: {
        title,
        description,
        status,
        priority,
        dueDate,
        remindAt,
        remindedAt,
        reminderPending,
        completedAt,
        ideaId,
        sourceDocumentId,
        originConversationId,
      },
      createdAt,
      updatedAt,
    },
  };
}

/** Read-only inspection for the import review UI. It never writes to the planner store. */
export function inspectLocalPlannerTasksSnapshot(raw: string | null, userId: string): LocalPlannerTaskSnapshot {
  if (raw === null) return { totalCount: 0, invalidCount: 0, conflictCount: 0, plannerUnreadable: false, records: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      totalCount: 1,
      invalidCount: 1,
      conflictCount: 0,
      plannerUnreadable: true,
      records: [{ index: 0, sourceRecordId: null, title: "Local To-do data", raw: undefined, task: null, status: "needs_review", ownership: "invalid_owner", issues: ["planner_data_unreadable"] }],
    };
  }

  if (!isRecord(parsed) || ("todos" in parsed && !Array.isArray(parsed.todos))) {
    return {
      totalCount: 1,
      invalidCount: 1,
      conflictCount: 0,
      plannerUnreadable: true,
      records: [{ index: 0, sourceRecordId: null, title: "Local To-do data", raw: undefined, task: null, status: "needs_review", ownership: "invalid_owner", issues: ["planner_data_unreadable"] }],
    };
  }

  const rawTodos = "todos" in parsed ? parsed.todos as unknown[] : [];
  const records: LocalPlannerTaskReview[] = rawTodos.map((rawTask, index) => {
    const inspection = inspectLegacyPlannerTask(rawTask);
    const original = isRecord(rawTask) ? rawTask : null;
    const owner = original && "ownerId" in original ? original.ownerId : undefined;
    const ownership: LocalPlannerTaskReview["ownership"] = owner === undefined || owner === null
      ? "unowned"
      : typeof owner !== "string" || !owner.trim()
        ? "invalid_owner"
        : owner === userId ? "current_account" : "other_account";
    const issues = inspection.status === "ready" ? [] : inspection.issues.slice();
    if (ownership === "other_account") issues.push("belongs_to_another_account");
    if (ownership === "invalid_owner") issues.push("invalid_owner_reference");
    return {
      index,
      sourceRecordId: inspection.status === "ready"
        ? inspection.value.sourceRecordId
        : typeof original?.id === "string" ? original.id : null,
      title: typeof original?.title === "string" ? original.title.slice(0, 120) : null,
      raw: rawTask,
      task: inspection.status === "ready" ? inspection.value : null,
      status: inspection.status,
      ownership,
      issues,
    };
  });

  const sourceIdIndexes = new Map<string, number[]>();
  for (const record of records) {
    if (!record.sourceRecordId) continue;
    const indexes = sourceIdIndexes.get(record.sourceRecordId) ?? [];
    indexes.push(record.index);
    sourceIdIndexes.set(record.sourceRecordId, indexes);
  }
  for (const indexes of sourceIdIndexes.values()) {
    if (indexes.length < 2) continue;
    for (const index of indexes) {
      records[index].issues.push("duplicate_source_record_id");
      records[index].status = "needs_review";
      records[index].task = null;
    }
  }

  for (const record of records) {
    if (record.ownership === "other_account" || record.ownership === "invalid_owner") {
      record.status = "needs_review";
      record.task = null;
    }
  }

  const invalidCount = records.filter(record => record.status === "needs_review").length;
  const conflictCount = records.filter(record => record.ownership === "other_account"
    || record.ownership === "invalid_owner" || record.issues.includes("duplicate_source_record_id")).length;
  return {
    totalCount: rawTodos.length,
    invalidCount,
    conflictCount,
    plannerUnreadable: false,
    records,
  };
}

export function canonicalTaskImportPayload(task: InspectedLegacyTask): CanonicalTaskImportPayload {
  return {
    sourceKey: TASK_IMPORT_SOURCE_KEY,
    schemaVersion: TASK_IMPORT_SCHEMA_VERSION,
    title: task.task.title,
    description: task.task.description,
    status: task.task.status,
    priority: task.task.priority,
    dueDate: task.task.dueDate,
    remindAt: task.task.remindAt,
    remindedAt: task.task.remindedAt,
    reminderPending: task.task.reminderPending,
    completedAt: task.task.completedAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ideaId: task.task.ideaId,
    sourceDocumentId: task.task.sourceDocumentId,
    originConversationId: task.task.originConversationId,
  };
}

/** The exact UTF-8 JSON text is also hashed by the SQL import RPC. */
export function serializeCanonicalTaskImportPayload(task: InspectedLegacyTask): string {
  return JSON.stringify(canonicalTaskImportPayload(task));
}

export async function sha256Hex(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto SHA-256 is unavailable.");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function taskImportPayloadHash(task: InspectedLegacyTask): Promise<string> {
  return sha256Hex(serializeCanonicalTaskImportPayload(task));
}

function compareUtf8(left: string, right: string): number {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const limit = Math.min(a.length, b.length);
  for (let index = 0; index < limit; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

/** Byte-identical to PostgreSQL manifest v1: UTF-8 byte sorting, then byteLength:id:hash<LF>. */
export function serializeTaskImportManifest(entries: TaskImportManifestEntry[]): string {
  const seen = new Set<string>();
  const ordered = entries.map(entry => {
    if (!entry.sourceRecordId.trim() || entry.sourceRecordId.includes("\u0000")
      || codePointLength(entry.sourceRecordId) > TASK_LEGACY_SOURCE_ID_MAX_CHARS
      || !/^[0-9a-f]{64}$/.test(entry.payloadHash)) {
      throw new Error("The task import manifest contains an invalid entry.");
    }
    if (seen.has(entry.sourceRecordId)) throw new Error("The task import manifest contains duplicate source IDs.");
    seen.add(entry.sourceRecordId);
    return entry;
  }).sort((left, right) => compareUtf8(left.sourceRecordId, right.sourceRecordId));

  const encoder = new TextEncoder();
  const body = ordered.map(entry =>
    encoder.encode(entry.sourceRecordId).length + ":" + entry.sourceRecordId + ":" + entry.payloadHash + "\n"
  ).join("");
  return TASK_IMPORT_SOURCE_KEY + "\n" + TASK_IMPORT_SCHEMA_VERSION + "\n" + body;
}

export async function taskImportManifestHash(entries: TaskImportManifestEntry[]): Promise<string> {
  return sha256Hex(serializeTaskImportManifest(entries));
}
/** A due date remains a date-only value; do not parse it as a UTC timestamp. */
export function projectTaskToLocalCalendar(task: Pick<TaskCloudRecord, "id" | "title" | "dueDate">): TaskCalendarProjection | null {
  if (!task.dueDate || !isDateOnly(task.dueDate)) return null;
  return {
    id: "task-deadline:" + task.id,
    todoId: task.id,
    title: task.title,
    scheduledDate: task.dueDate,
    scheduledTime: null,
    origin: "task-deadline",
  };
}
