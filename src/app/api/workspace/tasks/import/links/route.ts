import { NextResponse } from "next/server";
import { isTaskUuid, TASK_LEGACY_SOURCE_ID_MAX_CHARS } from "../../../../../../lib/tasks/contracts";
import { hasOnlyKeys, isJsonRecord, readBoundedJson, taskApiError, taskRequestError } from "../../../../../../lib/tasks/api-response";
import { TaskServiceError } from "../../../../../../lib/tasks/server-service";
import { loadLocalTaskImportTargets } from "../../../../../../lib/tasks/import-service";
import { WorkspaceResolutionError } from "../../../../../../lib/workspace/server";

export const runtime = "nodejs";

const BODY_KEYS = ["expectedUserId", "sourceRecordIds"] as const;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const payload = await readBoundedJson(request, 1024 * 1024);
  if (!isJsonRecord(payload) || !hasOnlyKeys(payload, BODY_KEYS)
    || !isTaskUuid(payload.expectedUserId) || !Array.isArray(payload.sourceRecordIds)
    || payload.sourceRecordIds.length > 5000) {
    return taskRequestError("The local task link request was invalid.");
  }
  if (payload.sourceRecordIds.some(id => typeof id !== "string" || Array.from(id).length > TASK_LEGACY_SOURCE_ID_MAX_CHARS
    || !id.trim() || id.includes("\u0000"))) {
    return taskRequestError("Some local task links could not be checked safely.");
  }
  try {
    const result = await loadLocalTaskImportTargets(payload.sourceRecordIds as string[], payload.expectedUserId);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) {
      return NextResponse.json({ error: { code: error.code, message: error.code === "sign_in_required" ? "Sign in to check local task links." : "The personal Workspace could not be verified." } }, {
        status: error.code === "sign_in_required" ? 401 : 503, headers: NO_STORE,
      });
    }
    if (error instanceof TaskServiceError) return taskApiError(error, "import_links");
    return taskApiError(error, "import_links");
  }
}
