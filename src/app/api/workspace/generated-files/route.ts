import { NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../lib/supabase/config";
import { cleanGeneratedFileTitle } from "../../../../lib/documents/generated-file-types";
import { deleteGeneratedFiles, listGeneratedFiles, renameGeneratedFiles, syncGeneratedFiles } from "../../../../lib/documents/generated-files";

export const runtime = "nodejs";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "private, no-store" };

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}

function validIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.every(id => typeof id === "string" && UUID.test(id));
}

async function handle(operation: string, expectedUserId: unknown,
  action: (supabase: Awaited<ReturnType<typeof createClient>>, userId: string) => Promise<Record<string, unknown>>) {
  if (!isSupabaseConfigured()) return errorResponse(503, "auth_not_configured", "Sign-in storage is not configured.");
  if (typeof expectedUserId !== "string" || !UUID.test(expectedUserId)) return errorResponse(400, "invalid_request", "The file request was invalid.");
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return errorResponse(401, "sign_in_required", "Sign in to open your files.");
    if (data.user.id !== expectedUserId) return errorResponse(409, "account_changed", "The signed-in account changed. Reload and try again.");
    return NextResponse.json({ userId: data.user.id, ...await action(supabase, data.user.id) }, { headers });
  } catch (error) {
    const code = (error as { code?: string })?.code ?? null;
    console.error(`generated_files.${operation}.failed`, { code });
    if (code === "42P01" || code === "PGRST205")
      return errorResponse(503, "generated_files_not_ready", "Storage for files created by AIASK is not set up yet.");
    return errorResponse(503, "generated_files_unavailable", "Files created by AIASK are unavailable right now. Try again.");
  }
}

export async function GET(request: Request) {
  return handle("list", new URL(request.url).searchParams.get("expectedUserId"), listGeneratedFiles);
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  return handle("sync", body?.expectedUserId, (supabase, userId) => syncGeneratedFiles(supabase, userId));
}

export async function PATCH(request: Request) {
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (!validIds(ids)) return errorResponse(400, "invalid_request", "Choose a valid file.");
  const title = cleanGeneratedFileTitle(body?.title);
  if (!title) return errorResponse(400, "invalid_title", "Enter a name with up to 180 characters.");
  return handle("rename", body?.expectedUserId, async (supabase, userId) => {
    if (!await renameGeneratedFiles(supabase, userId, ids, title)) throw new Error("No file was renamed.");
    return { title };
  });
}

export async function DELETE(request: Request) {
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (!validIds(ids))
    return errorResponse(400, "invalid_request", "Choose a valid file.");
  return handle("delete", body?.expectedUserId, async (supabase, userId) => {
    await deleteGeneratedFiles(supabase, userId, ids);
    return { deleted: true };
  });
}
