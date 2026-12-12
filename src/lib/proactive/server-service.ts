import "server-only";

import { getCurrentPersonalWorkspace, WorkspaceResolutionError } from "../workspace/server";
import type { WorkflowState } from "./contracts";
import { isCloudWorkflowState, isWorkflowState } from "./validation";

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ProactiveServiceErrorCode =
  | "sign_in_required" | "account_changed" | "invalid_input" | "version_conflict"
  | "access_denied" | "backend_unavailable" | "size_limit";

export class ProactiveServiceError extends Error {
  constructor(readonly code: ProactiveServiceErrorCode, readonly status: number, message: string) {
    super(message);
    this.name = "ProactiveServiceError";
  }
}

type DatabaseError = { code?: unknown; message?: unknown; status?: unknown; statusCode?: unknown };

function reportDatabaseFailure(stage: string, error: unknown) {
  const detail = error as DatabaseError;
  const code = typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null;
  console.error("proactive.supabase_request.failed", {
    stage,
    code,
    status: typeof detail?.status === "number" ? detail.status
      : typeof detail?.statusCode === "number" ? detail.statusCode : null,
  });
}

function databaseFailure(stage: string, error: unknown): ProactiveServiceError {
  reportDatabaseFailure(stage, error);
  const detail = error as DatabaseError;
  const code = typeof detail?.code === "string" ? detail.code : "";
  const message = typeof detail?.message === "string" ? detail.message : "";
  if (message === "proactive_state_capacity_reached") return new ProactiveServiceError("size_limit", 413, "Cloud workflow storage is full for now. Nothing already saved was removed; the latest change was not confirmed.");
  if (code === "28000") return new ProactiveServiceError("sign_in_required", 401, "Sign in to access your workflow.");
  if (code === "40001" || message === "proactive_version_conflict") return new ProactiveServiceError("version_conflict", 409, "This workflow changed on another device. Reload and review it.");
  if (message === "proactive_idempotency_conflict") return new ProactiveServiceError("version_conflict", 409, "This save request was already used with different workflow data.");
  if (code === "22023") return new ProactiveServiceError("invalid_input", 400, "The workflow update was invalid.");
  if (code === "42501") return new ProactiveServiceError("access_denied", 403, "This workflow is not available to the signed-in account.");
  return new ProactiveServiceError("backend_unavailable", 503, "Your workflow could not be loaded or saved right now.");
}

async function getContext(expectedUserId?: string) {
  try {
    const context = await getCurrentPersonalWorkspace();
    if (expectedUserId && context.userId !== expectedUserId) {
      throw new ProactiveServiceError("account_changed", 409, "The signed-in account changed. Reload the Workspace.");
    }
    return context;
  } catch (error) {
    if (error instanceof ProactiveServiceError) throw error;
    if (error instanceof WorkspaceResolutionError && error.code === "sign_in_required") {
      throw new ProactiveServiceError("sign_in_required", 401, "Sign in to access your workflow.");
    }
    throw new ProactiveServiceError("backend_unavailable", 503, "The personal Workspace could not be verified.");
  }
}

function mapStoredState(value: unknown, ownerId: string): WorkflowState {
  if (!isCloudWorkflowState(value, ownerId)) {
    throw new ProactiveServiceError("backend_unavailable", 503, "The saved workflow did not match the supported contract.");
  }
  return value;
}

/** Reads only the authenticated user's resolved personal Workspace row under RLS. */
export async function readPersonalProactiveState(expectedUserId?: string) {
  const context = await getContext(expectedUserId);
  const { data, error } = await context.supabase.from("proactive_workspace_state")
    .select("state,version")
    .eq("workspace_id", context.workspace.id)
    .maybeSingle();
  if (error) throw databaseFailure("read", error);
  if (!data) return { version: 0, state: null };
  const version = Number(data.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new ProactiveServiceError("backend_unavailable", 503, "The saved workflow version is invalid.");
  }
  return { version, state: mapStoredState(data.state, context.userId) };
}

/** Writes only through the authenticated compare-and-swap RPC. */
export async function savePersonalProactiveState(
  expectedVersion: unknown,
  requestId: unknown,
  value: unknown,
  expectedUserId?: string,
  preserveLegacyQuestionHistory = false,
) {
  if (!Number.isSafeInteger(expectedVersion) || (expectedVersion as number) < 0 ||
    typeof requestId !== "string" || !REQUEST_ID.test(requestId) ||
    typeof preserveLegacyQuestionHistory !== "boolean" ||
    (preserveLegacyQuestionHistory && expectedVersion !== 0)) {
    throw new ProactiveServiceError("invalid_input", 400, "Provide a valid workflow version and request ID.");
  }
  const context = await getContext(expectedUserId);
  if (!isWorkflowState(value, context.userId)) {
    throw new ProactiveServiceError("access_denied", 403, "The workflow does not belong to the signed-in account or is invalid.");
  }
  if (!isCloudWorkflowState(value, context.userId)) {
    throw new ProactiveServiceError("size_limit", 413, "Cloud workflow storage is full for now. Nothing already saved was removed; the latest change was not confirmed.");
  }
  const { data, error } = await context.supabase.rpc("save_personal_proactive_state", {
    p_expected_version: expectedVersion,
    p_request_id: requestId,
    p_state: value,
    p_preserve_legacy_question_history: preserveLegacyQuestionHistory,
  });
  if (error) throw databaseFailure("save", error);
  const rows = Array.isArray(data) ? data : [];
  const row = rows[0] as Record<string, unknown> | undefined;
  const version = Number(row?.saved_version);
  if (rows.length !== 1 || !Number.isSafeInteger(version) || version < 1) {
    throw new ProactiveServiceError("backend_unavailable", 503, "The workflow save could not be verified.");
  }
  return { version, state: mapStoredState(row?.saved_state, context.userId), idempotent: row?.idempotent === true };
}
