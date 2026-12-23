import { NextResponse } from "next/server";
import { isTaskUuid } from "../../../../../lib/tasks/contracts";
import { hasOnlyKeys, isJsonRecord, readBoundedJson, taskApiError, taskRequestError } from "../../../../../lib/tasks/api-response";
import { TaskServiceError } from "../../../../../lib/tasks/server-service";
import { importConfirmedLocalTasks } from "../../../../../lib/tasks/import-service";
import { WorkspaceResolutionError } from "../../../../../lib/workspace/server";

export const runtime = "nodejs";

const BODY_KEYS = ["expectedUserId", "confirmed", "records"] as const;
const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export async function POST(request: Request) {
  const payload = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!isJsonRecord(payload) || !hasOnlyKeys(payload, BODY_KEYS)
    || !isTaskUuid(payload.expectedUserId) || payload.confirmed !== true
    || !Array.isArray(payload.records) || payload.records.length < 1 || payload.records.length > 100) {
    return taskRequestError("Confirm the reviewed local tasks and try again.");
  }
  try {
    const result = await importConfirmedLocalTasks(payload.records, payload.expectedUserId, payload.confirmed);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) {
      return NextResponse.json({ error: { code: error.code, message: error.code === "sign_in_required" ? "Sign in before importing tasks." : "The personal Workspace could not be verified." } }, {
        status: error.code === "sign_in_required" ? 401 : 503, headers: NO_STORE,
      });
    }
    if (error instanceof TaskServiceError) return taskApiError(error, "import");
    return taskApiError(error, "import");
  }
}
