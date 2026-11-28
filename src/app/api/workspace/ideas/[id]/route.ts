import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../lib/workspace/server";
import { deleteCloudIdea, isMissingNotesSchemaError, NotesServiceError, updateCloudIdea } from "../../../../../lib/workspace/notes-service";
import { validateIdeaRecord } from "../../../../../lib/workspace/browser-records";

export const runtime = "nodejs";

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

function serviceError(error: unknown, operation: string) {
  if (error instanceof WorkspaceResolutionError) {
    return errorResponse(error.code === "sign_in_required" ? 401 : 503, error.code, error.message);
  }
  if (error instanceof NotesServiceError) return errorResponse(error.status, error.code, error.message);
  const dbError = error as { code?: string };
  console.error(`workspace.ideas.${operation}.failed`, { code: dbError?.code ?? null });
  if (isMissingNotesSchemaError(error)) return errorResponse(503, "workspace_notes_unavailable", "Cloud Notes & Ideas are not ready in this Supabase environment yet. Apply the reviewed Notes & Ideas migration, then retry.");
  return errorResponse(503, "workspace_notes_unavailable", "Notes & Ideas could not be saved right now. Your unsaved changes are still available to retry.");
}

export async function PATCH(request: Request, context: RouteContext<"/api/workspace/ideas/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return errorResponse(400, "invalid_note", "The note request was invalid.");
    const body = payload as Record<string, unknown>;
    const userId = typeof body.expectedUserId === "string" ? body.expectedUserId : "";
    const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    const note = validateIdeaRecord(body.note);
    if (!userId || !expectedUpdatedAt || !note) return errorResponse(400, "invalid_note", "The note request was invalid.");
    const saved = await updateCloudIdea(id, note, userId, expectedUpdatedAt);
    return NextResponse.json({ note: saved }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error, "update");
  }
}

export async function DELETE(request: Request, context: RouteContext<"/api/workspace/ideas/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    const userId = payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).expectedUserId
      : null;
    if (typeof userId !== "string" || !userId) return errorResponse(400, "invalid_note", "The note request was invalid.");
    await deleteCloudIdea(id, userId);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serviceError(error, "delete");
  }
}
