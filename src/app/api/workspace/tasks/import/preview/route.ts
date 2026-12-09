import { NextResponse } from "next/server";
import { isTaskUuid, TASK_LEGACY_SOURCE_ID_MAX_CHARS } from "../../../../../../lib/tasks/contracts";
import { hasOnlyKeys, isJsonRecord, readBoundedJson, taskApiError, taskRequestError } from "../../../../../../lib/tasks/api-response";
import { TaskServiceError } from "../../../../../../lib/tasks/server-service";
import { previewLocalTaskImport } from "../../../../../../lib/tasks/import-service";
import { WorkspaceResolutionError } from "../../../../../../lib/workspace/server";

export const runtime = "nodejs";

const BODY_KEYS = ["expectedUserId", "manifestEntries"] as const;
const ENTRY_KEYS = ["sourceRecordId", "payloadHash"] as const;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const payload = await readBoundedJson(request, 2 * 1024 * 1024);
  if (!isJsonRecord(payload) || !hasOnlyKeys(payload, BODY_KEYS)
    || !isTaskUuid(payload.expectedUserId) || !Array.isArray(payload.manifestEntries)
    || payload.manifestEntries.length > 5000) {
    return taskRequestError("The local task preview request was invalid.");
  }
  const entries = payload.manifestEntries;
  if (entries.some(entry => !isJsonRecord(entry) || !hasOnlyKeys(entry, ENTRY_KEYS)
    || typeof entry.sourceRecordId !== "string" || Array.from(entry.sourceRecordId).length > TASK_LEGACY_SOURCE_ID_MAX_CHARS
    || typeof entry.payloadHash !== "string" || !/^[0-9a-f]{64}$/.test(entry.payloadHash))) {
    return taskRequestError("Some local tasks could not be checked safely.");
  }
  try {
    const result = await previewLocalTaskImport(entries as { sourceRecordId: string; payloadHash: string }[], payload.expectedUserId);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) {
      return NextResponse.json({ error: { code: error.code, message: error.code === "sign_in_required" ? "Sign in to review local tasks." : "The personal Workspace could not be verified." } }, {
        status: error.code === "sign_in_required" ? 401 : 503, headers: NO_STORE,
      });
    }
    if (error instanceof TaskServiceError) return taskApiError(error, "import_preview");
    return taskApiError(error, "import_preview");
  }
}
