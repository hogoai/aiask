import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../../lib/workspace/server";
import { isMissingNotesSchemaError, NotesServiceError, previewLocalIdeaImport } from "../../../../../../lib/workspace/notes-service";

export const runtime = "nodejs";

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

function serviceError(error: unknown) {
  if (error instanceof WorkspaceResolutionError) return errorResponse(error.code === "sign_in_required" ? 401 : 503, error.code, error.message);
  if (error instanceof NotesServiceError) return errorResponse(error.status, error.code, error.message);
  const value = error as { code?: string };
  console.error("workspace.ideas.import.preview.failed", { code: value?.code ?? null });
  if (isMissingNotesSchemaError(error)) return errorResponse(503, "workspace_notes_unavailable", "The Notes & Ideas import ledger is not ready. Apply the reviewed Notes & Ideas migration, then retry.");
  return errorResponse(503, "workspace_notes_unavailable", "The migration preview could not be loaded. Your browser notes are unchanged.");
}

export async function POST(request: Request) {
  const payload: unknown = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return errorResponse(400, "invalid_preview", "The migration preview request was invalid.");
  const body = payload as Record<string, unknown>;
  const expectedUserId = typeof body.expectedUserId === "string" ? body.expectedUserId : "";
  const sourceRecordIds = Array.isArray(body.sourceRecordIds) ? body.sourceRecordIds : null;
  if (!expectedUserId || !sourceRecordIds || sourceRecordIds.length > 5000
    || sourceRecordIds.some(id => typeof id !== "string" || id.length < 1 || id.length > 200)) {
    return errorResponse(400, "invalid_preview", "The migration preview request was invalid.");
  }
  try {
    const result = await previewLocalIdeaImport(sourceRecordIds as string[], expectedUserId);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error);
  }
}
