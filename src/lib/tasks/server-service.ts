import "server-only";

import {
  buildTaskRpcCreateArgs,
  buildTaskRpcDeleteArgs,
  buildTaskRpcUpdateArgs,
  isTaskUuid,
  mapTaskFromDatabase,
  type TaskCloudRecord,
  type TaskRpcCreateArgs,
  type TaskRpcDeleteArgs,
  type TaskRpcDeleteResponse,
  type TaskRpcRow,
  type TaskRpcUpdateArgs,
  type TaskServiceErrorCode,
  type TaskWriteInput,
} from "./contracts";
import { getCurrentPersonalWorkspace, WorkspaceResolutionError } from "../workspace/server";

const TASK_COLUMNS = [
  "id", "workspace_id", "title", "description", "due_at", "due_date", "status", "priority",
  "remind_at", "reminded_at", "reminder_pending", "completed_at", "idea_id",
  "source_document_id", "origin_conversation_id", "created_at", "updated_at", "version",
].join(",");

export class TaskServiceError extends Error {
  constructor(
    readonly code: TaskServiceErrorCode,
    readonly status: number,
    message: string,
    readonly issues?: string[],
  ) {
    super(message);
    this.name = "TaskServiceError";
  }
}

type SupabaseError = { code?: unknown; message?: unknown; status?: unknown; statusCode?: unknown };

function reportDatabaseFailure(stage: string, error: unknown) {
  const detail = error as SupabaseError;
  const code = typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null;
  console.error("tasks.supabase_request.failed", {
    stage,
    code,
    status: typeof detail?.status === "number" ? detail.status
      : typeof detail?.statusCode === "number" ? detail.statusCode : null,
  });
}

function databaseFailure(stage: string, error: unknown): TaskServiceError {
  reportDatabaseFailure(stage, error);
  const detail = error as SupabaseError;
  const code = typeof detail?.code === "string" ? detail.code : "";
  const message = typeof detail?.message === "string" ? detail.message : "";
  if (code === "28000") return new TaskServiceError("sign_in_required", 401, "Sign in to access your tasks.");
  if (message === "task_reference_not_authorized") {
    return new TaskServiceError("task_reference_not_authorized", 403, "That task reference is not available to this account.");
  }
  if (code === "40001" || message === "task_not_found_or_version_conflict") {
    return new TaskServiceError("task_not_found_or_version_conflict", 409, "This task changed or is no longer available. Reload and review it.");
  }
  if (message === "task_idempotency_conflict") {
    return new TaskServiceError("task_idempotency_conflict", 409, "This save request was already used with different task data.");
  }
  if (code === "22023") return new TaskServiceError("task_invalid_input", 400, "Review the task fields and try again.");
  if (code === "42501") return new TaskServiceError("task_access_denied", 403, "This task action is not available to the signed-in account.");
  return new TaskServiceError("task_backend_unavailable", 503, "Tasks could not be saved right now. Your changes have not been confirmed.");
}

async function getServiceContext(expectedUserId?: string) {
  try {
    const context = await getCurrentPersonalWorkspace();
    if (expectedUserId && context.userId !== expectedUserId) {
      throw new TaskServiceError("account_changed", 401, "The signed-in account changed. Reload your tasks before continuing.");
    }
    return context;
  } catch (error) {
    if (error instanceof TaskServiceError) throw error;
    if (error instanceof WorkspaceResolutionError && error.code === "sign_in_required") {
      throw new TaskServiceError("sign_in_required", 401, "Sign in to access your tasks.");
    }
    throw new TaskServiceError("task_backend_unavailable", 503, "The personal Workspace could not be verified.");
  }
}

function mapRpcTask(value: unknown): TaskCloudRecord {
  const rows = Array.isArray(value) ? value : [];
  if (rows.length !== 1) throw new TaskServiceError("task_backend_unavailable", 503, "The task service returned an unexpected result.");
  const mapped = mapTaskFromDatabase(rows[0] as TaskRpcRow);
  if (!mapped.ok) throw new TaskServiceError("task_backend_unavailable", 503, "The task service returned an invalid task record.");
  return mapped.value;
}

/** Reads use the signed-in cookie client and existing tasks RLS policy. */
export async function listPersonalTasks(expectedUserId?: string): Promise<TaskCloudRecord[]> {
  const context = await getServiceContext(expectedUserId);
  const { data, error } = await context.supabase.from("tasks").select(TASK_COLUMNS)
    .eq("workspace_id", context.workspace.id)
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (error) throw databaseFailure("list", error);
  if (!Array.isArray(data)) throw new TaskServiceError("task_backend_unavailable", 503, "Invalid task response.");
  const rows = data;
  return rows.map(row => {
    const mapped = mapTaskFromDatabase(row);
    if (!mapped.ok) throw new TaskServiceError("task_backend_unavailable", 503, "A task record did not match the supported contract.");
    return mapped.value;
  });
}

/** A missing row and a row hidden by RLS both produce the same 404 response. */
export async function getPersonalTask(taskId: string, expectedUserId?: string): Promise<TaskCloudRecord> {
  if (!isTaskUuid(taskId)) {
    throw new TaskServiceError("task_invalid_input", 400, "Choose a valid task.");
  }
  const context = await getServiceContext(expectedUserId);
  const { data, error } = await context.supabase.from("tasks").select(TASK_COLUMNS)
    .eq("workspace_id", context.workspace.id)
    .eq("id", taskId)
    .maybeSingle();
  if (error) throw databaseFailure("get", error);
  if (!data) throw new TaskServiceError("task_not_found", 404, "The task is not available.");
  const mapped = mapTaskFromDatabase(data);
  if (!mapped.ok) throw new TaskServiceError("task_backend_unavailable", 503, "The task service returned an invalid task record.");
  return mapped.value;
}

function invalidCompletionInput(): TaskServiceError {
  return new TaskServiceError(
    "task_invalid_input",
    400,
    "Set a task's completion status and completion time consistently.",
    ["invalid_completion_state"],
  );
}

function normalizeTaskCreateCompletion(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const task = value as Record<string, unknown>;
  if (task.status === "open" && task.completedAt != null) throw invalidCompletionInput();
  // A completed create must carry its timestamp in the idempotent request payload.
  if (task.status === "done" && task.completedAt == null) throw invalidCompletionInput();
  return task;
}

function normalizeTaskUpdateCompletion(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const changes = value as Record<string, unknown>;
  const hasStatus = Object.prototype.hasOwnProperty.call(changes, "status");
  const hasCompletedAt = Object.prototype.hasOwnProperty.call(changes, "completedAt");
  if (hasCompletedAt && !hasStatus) throw invalidCompletionInput();
  if (!hasStatus) return changes;
  if (changes.status === "open") return { ...changes, completedAt: null };
  if (changes.status === "done" && changes.completedAt == null) {
    return { ...changes, completedAt: new Date().toISOString() };
  }
  return changes;
}

/** Writes go only through the authenticated compare-and-swap RPCs. */
export async function createPersonalTask(requestId: string, value: unknown, expectedUserId?: string): Promise<TaskCloudRecord> {
  const rpcArgs = buildTaskRpcCreateArgs(requestId, normalizeTaskCreateCompletion(value));
  if (!rpcArgs.ok) throw new TaskServiceError("task_invalid_input", 400, "Review the save request and task fields.", rpcArgs.issues);
  const context = await getServiceContext(expectedUserId);
  const args: TaskRpcCreateArgs = rpcArgs.value;
  const { data, error } = await context.supabase.rpc("create_personal_task", args);
  if (error) throw databaseFailure("create", error);
  return mapRpcTask(data);
}

export async function updatePersonalTask(taskId: string, expectedVersion: unknown, changes: unknown, expectedUserId?: string): Promise<TaskCloudRecord> {
  const rpcArgs = buildTaskRpcUpdateArgs(taskId, expectedVersion, normalizeTaskUpdateCompletion(changes));
  if (!rpcArgs.ok) throw new TaskServiceError("task_invalid_input", 400, "Review the task changes and try again.", rpcArgs.issues);
  const context = await getServiceContext(expectedUserId);
  const args: TaskRpcUpdateArgs = rpcArgs.value;
  const { data, error } = await context.supabase.rpc("update_personal_task", args);
  if (error) throw databaseFailure("update", error);
  return mapRpcTask(data);
}

export async function deletePersonalTask(taskId: string, expectedVersion: unknown, expectedUserId?: string): Promise<TaskRpcDeleteResponse> {
  const rpcArgs = buildTaskRpcDeleteArgs(taskId, expectedVersion);
  if (!rpcArgs.ok) throw new TaskServiceError("task_invalid_input", 400, "Reload the task before deleting it.", rpcArgs.issues);
  const context = await getServiceContext(expectedUserId);
  const args: TaskRpcDeleteArgs = rpcArgs.value;
  const { data, error } = await context.supabase.rpc("delete_personal_task", args);
  if (error) throw databaseFailure("delete", error);
  const rows = Array.isArray(data) ? data : [];
  const row = rows[0] as Partial<TaskRpcDeleteResponse> | undefined;
  const returnedTaskId = typeof row?.task_id === "string" ? row.task_id.toLowerCase() : "";
  if (rows.length !== 1 || row?.deleted !== true || returnedTaskId !== taskId.toLowerCase() || row.deleted_version !== expectedVersion) {
    throw new TaskServiceError("task_backend_unavailable", 503, "The delete result could not be verified.");
  }
  return row as TaskRpcDeleteResponse;
}

export interface TaskServerService {
  list(expectedUserId?: string): Promise<TaskCloudRecord[]>;
  get(taskId: string, expectedUserId?: string): Promise<TaskCloudRecord>;
  create(requestId: string, task: TaskWriteInput, expectedUserId?: string): Promise<TaskCloudRecord>;
  update(taskId: string, expectedVersion: number, changes: Partial<TaskWriteInput>, expectedUserId?: string): Promise<TaskCloudRecord>;
  delete(taskId: string, expectedVersion: number, expectedUserId?: string): Promise<TaskRpcDeleteResponse>;
}

export const taskServerService: TaskServerService = {
  list: listPersonalTasks,
  get: getPersonalTask,
  create: createPersonalTask,
  update: updatePersonalTask,
  delete: deletePersonalTask,
};
