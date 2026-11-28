import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../lib/workspace/server";
import { createCloudIdea, isMissingNotesSchemaError, listCloudIdeas, NotesServiceError } from "../../../../lib/workspace/notes-service";
import { validateIdeaRecord } from "../../../../lib/workspace/browser-records";

export const runtime = "nodejs";

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  try {
    const result = await listCloudIdeas();
    const contextCharacters = result.complete ? JSON.stringify({
      scope: "Authorized Workspace Notes",
      source: `Server-verified notes from the current personal Workspace: ${result.workspace.name}`,
      recordCount: result.notes.length,
      records: result.notes,
    }).length : null;
    return NextResponse.json({ ...result, contextCharacters }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error, "list");
  }
}

function serviceError(error: unknown, operation: string) {
  if (error instanceof WorkspaceResolutionError) {
    const status = error.code === "sign_in_required" ? 401 : 503;
    return errorResponse(status, error.code, error.message);
  }
  if (error instanceof NotesServiceError) return errorResponse(error.status, error.code, error.message);
  const dbError = error as { code?: string };
  console.error(`workspace.ideas.${operation}.failed`, { code: dbError?.code ?? null });
  if (isMissingNotesSchemaError(error)) {
    return errorResponse(503, "workspace_notes_unavailable", "Cloud Notes & Ideas are not ready in this Supabase environment yet. Apply the reviewed Notes & Ideas migration, then retry.");
  }
  return errorResponse(503, "workspace_notes_unavailable", "Notes & Ideas could not be saved right now. Your unsaved changes are still available to retry.");
}

export async function POST(request: Request) {
  try {
    const payload: unknown = await request.json().catch(() => null);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return errorResponse(400, "invalid_note", "The note request was invalid.");
    const body = payload as Record<string, unknown>;
    const userId = typeof body.expectedUserId === "string" ? body.expectedUserId : "";
    const note = validateIdeaRecord(body.note);
    if (!userId || !note) return errorResponse(400, "invalid_note", "The note request was invalid.");
    const saved = await createCloudIdea(note, userId);
    return NextResponse.json({ note: saved }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error, "create");
  }
}
