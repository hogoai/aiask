import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../lib/workspace/server";
import { importConfirmedLocalIdeas, isMissingNotesSchemaError, NotesServiceError } from "../../../../../lib/workspace/notes-service";
import { validateIdeaRecord, type IdeaRecord } from "../../../../../lib/workspace/browser-records";

export const runtime = "nodejs";

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

function serviceError(error: unknown) {
  if (error instanceof WorkspaceResolutionError) return errorResponse(error.code === "sign_in_required" ? 401 : 503, error.code, error.message);
  if (error instanceof NotesServiceError) return errorResponse(error.status, error.code, error.message);
  const value = error as { code?: string };
  console.error("workspace.ideas.import.failed", { code: value?.code ?? null });
  if (isMissingNotesSchemaError(error)) return errorResponse(503, "workspace_notes_unavailable", "The Notes & Ideas import service is not ready. Apply the reviewed Notes & Ideas migration, then retry.");
  return errorResponse(503, "workspace_notes_unavailable", "The import could not be completed. Your browser notes are unchanged and can be retried.");
}

export async function POST(request: Request) {
  const payload: unknown = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return errorResponse(400, "invalid_import", "The import request was invalid.");
  const body = payload as Record<string, unknown>;
  const expectedUserId = typeof body.expectedUserId === "string" ? body.expectedUserId : "";
  const rawRecords = Array.isArray(body.records) ? body.records : null;
  if (!expectedUserId || !rawRecords || rawRecords.length === 0 || rawRecords.length > 500) {
    return errorResponse(400, "invalid_import", "The import request was invalid.");
  }
  const validatedRecords = rawRecords.map(validateIdeaRecord);
  if (validatedRecords.some(record => record === null)) return errorResponse(400, "invalid_import", "One or more local notes could not be verified. No records were imported.");
  const records = validatedRecords as IdeaRecord[];
  try {
    const result = await importConfirmedLocalIdeas(records, expectedUserId);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error);
  }
}
