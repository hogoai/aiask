import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "../../../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../../../lib/supabase/config";
import { isSlideSnapshot } from "../../../../../../lib/documents/slides-contracts";
import { generateSlidesFile, validateSlidesBytes } from "../../../../../../lib/documents/slides-file";
import { GENERATED_FILE_MIME_TYPES } from "../../../../../../lib/documents/generated-file-types";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Download the exact PowerPoint version saved with one reply. */
export async function GET(request: NextRequest, context: RouteContext) {
  if (!isSupabaseConfigured()) return error(503, "auth_not_configured", "Sign-in storage is not configured.");
  const { id: conversationId } = await context.params;
  const requestMessageId = request.nextUrl.searchParams.get("message");
  const artifactId = request.nextUrl.searchParams.get("artifact");
  if (![conversationId, requestMessageId, artifactId].every(id => id && UUID.test(id)))
    return error(400, "invalid_reference", "This presentation request is invalid.");
  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return error(401, "sign_in_required", "Sign in to download this presentation.");
    const { data: reply, error: replyError } = await supabase.from("ai_conversation_messages").select("metadata")
      .eq("conversation_id", conversationId).eq("user_id", auth.user.id)
      .eq("role", "assistant").eq("reply_to_message_id", requestMessageId).maybeSingle();
    if (replyError) throw replyError;
    const snapshot: unknown = reply?.metadata?.slideDeck;
    if (!isSlideSnapshot(snapshot) || snapshot.artifact.id !== artifactId || snapshot.artifact.ownerId !== auth.user.id)
      return error(404, "presentation_not_found", "This presentation is no longer available in the conversation.");
    const bytes = await generateSlidesFile(snapshot.content, snapshot.artifact.createdAt);
    await validateSlidesBytes(snapshot.content, bytes);
    return new NextResponse(new Uint8Array(bytes), { status: 200, headers: {
      "Content-Type": GENERATED_FILE_MIME_TYPES.pptx,
      "Content-Disposition": `attachment; filename="AIASK-presentation.pptx"; filename*=UTF-8''${encodeURIComponent(snapshot.fileName).replace(/['()*]/g, character => "%" + character.charCodeAt(0).toString(16).toUpperCase())}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return error(503, "presentation_unavailable", "The presentation could not be prepared. Try again.");
  }
}
