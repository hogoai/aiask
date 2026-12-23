import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "../../../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../../../lib/supabase/config";
import { isEmailContent, isEmailSnapshot } from "../../../../../../lib/email/email-contracts";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_REQUEST = 120_000;

function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Keep the user's own changes to one email draft. Nothing is sent. */
export async function PATCH(request: NextRequest, context: RouteContext) {
  if (!isSupabaseConfigured()) return error(503, "auth_not_configured", "Sign-in storage is not configured.");
  const { id: conversationId } = await context.params;
  const raw = await request.text().catch(() => "");
  if (raw.length > MAX_REQUEST) return error(413, "email_too_long", "This email is too long to save.");
  let body: { message?: unknown; draft?: unknown; content?: unknown } | null = null;
  try { body = JSON.parse(raw); } catch { /* Rejected below. */ }
  if (![conversationId, body?.message, body?.draft].every(id => typeof id === "string" && UUID.test(id)) || !isEmailContent(body?.content))
    return error(400, "invalid_email", "This email draft is invalid.");
  const { to, cc, subject, body: text } = body.content;
  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return error(401, "sign_in_required", "Sign in to change this draft.");
    const { data: reply, error: readError } = await supabase.from("ai_conversation_messages").select("id,metadata")
      .eq("conversation_id", conversationId).eq("user_id", auth.user.id)
      .eq("role", "assistant").eq("reply_to_message_id", body.message).maybeSingle();
    if (readError) throw readError;
    const snapshot: unknown = reply?.metadata?.emailDraft;
    if (!reply || !isEmailSnapshot(snapshot) || snapshot.draft.id !== body.draft || snapshot.draft.ownerId !== auth.user.id)
      return error(404, "email_not_found", "This draft is no longer available in the conversation.");
    const { data: saved, error: saveError } = await supabase.from("ai_conversation_messages")
      .update({ metadata: { ...reply.metadata, emailDraft: { ...snapshot, content: { ...snapshot.content, to, cc, subject, body: text } } } })
      .eq("id", reply.id).eq("user_id", auth.user.id).select("id").maybeSingle();
    if (saveError || !saved) throw saveError ?? new Error("Nothing was saved.");
    return NextResponse.json({ saved: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (reason) {
    console.error("ai.email.edit_save_failed", { conversationId, code: (reason as { code?: string })?.code ?? null });
    return error(503, "email_save_failed", "The changes could not be saved. Try again.");
  }
}
