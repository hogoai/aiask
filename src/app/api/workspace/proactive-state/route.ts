import { NextResponse } from "next/server";
import { hasOnlyKeys, isJsonRecord, readBoundedJson } from "../../../../lib/tasks/api-response";
import { ProactiveServiceError, readPersonalProactiveState, savePersonalProactiveState } from "../../../../lib/proactive/server-service";

export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
const REQUEST_KEYS = ["expectedUserId", "expectedVersion", "requestId", "preserveLegacyQuestionHistory", "state"] as const;
const MAX_REQUEST_BYTES = 280 * 1024;

function requestError(message: string, status = 400) {
  return NextResponse.json({ error: { code: "workflow_invalid_input", message } }, { status, headers: NO_STORE });
}

function apiError(error: unknown) {
  if (error instanceof ProactiveServiceError) {
    const code = error.code === "account_changed" ? "workflow_account_changed"
      : error.code === "version_conflict" ? "workflow_version_conflict"
        : error.code === "size_limit" ? "workflow_size_limit"
          : `workflow_${error.code}`;
    return NextResponse.json({ error: { code, message: error.message } }, { status: error.status, headers: NO_STORE });
  }
  return NextResponse.json({ error: { code: "workflow_backend_unavailable", message: "Your workflow is temporarily unavailable." } }, { status: 503, headers: NO_STORE });
}

function expectedUserId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 200;
}

export async function GET(request: Request) {
  try {
    const ownerId = new URL(request.url).searchParams.get("expectedUserId");
    if (!expectedUserId(ownerId)) return requestError("Reload the signed-in account before loading its workflow.");
    const result = await readPersonalProactiveState(ownerId);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

export async function PUT(request: Request) {
  try {
    const payload: unknown = await readBoundedJson(request, MAX_REQUEST_BYTES);
    if (!isJsonRecord(payload) || !hasOnlyKeys(payload, REQUEST_KEYS) || !expectedUserId(payload.expectedUserId) ||
      !Number.isSafeInteger(payload.expectedVersion) || (payload.expectedVersion as number) < 0 ||
      typeof payload.requestId !== "string" ||
      (payload.preserveLegacyQuestionHistory !== undefined && typeof payload.preserveLegacyQuestionHistory !== "boolean") ||
      (payload.preserveLegacyQuestionHistory === true && payload.expectedVersion !== 0) ||
      !isJsonRecord(payload.state)) {
      return requestError("Provide a valid workflow version, request ID, and workflow state.");
    }
    const result = await savePersonalProactiveState(payload.expectedVersion, payload.requestId, payload.state, payload.expectedUserId, payload.preserveLegacyQuestionHistory === true);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}
