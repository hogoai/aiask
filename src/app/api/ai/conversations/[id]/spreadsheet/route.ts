import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "../../../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../../../lib/supabase/config";
import { accessPreference } from "../../../../../../lib/ai/access";
import { isSpreadsheetExportSnapshot } from "../../../../../../lib/documents/spreadsheet-contracts";
import { generateSpreadsheetFile, validateSpreadsheetBytes } from "../../../../../../lib/documents/invoice-export";
import { spreadsheetServerEnabled } from "../../../../../../lib/ai/experimental-features";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(request: NextRequest, context: RouteContext) {
  if (!spreadsheetServerEnabled()) return error(403, "feature_unavailable", "Spreadsheet downloads are unavailable in this version.");
  if (!isSupabaseConfigured()) return error(503, "auth_not_configured", "Sign-in storage is not configured.");
  const { id: conversationId } = await context.params;
  const requestMessageId = request.nextUrl.searchParams.get("message");
  if (!UUID.test(conversationId) || !requestMessageId || !UUID.test(requestMessageId))
    return error(400, "invalid_reference", "This spreadsheet request is invalid.");

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return error(401, "sign_in_required", "Sign in to download this spreadsheet.");

    const { data: reply, error: replyError } = await supabase.from("ai_conversation_messages")
      .select("metadata")
      .eq("conversation_id", conversationId).eq("user_id", auth.user.id)
      .eq("role", "assistant").eq("reply_to_message_id", requestMessageId).maybeSingle();
    if (replyError) throw replyError;
    const snapshot = reply?.metadata?.spreadsheetExport;
    if (!isSpreadsheetExportSnapshot(snapshot)) return error(404, "spreadsheet_not_found", "This spreadsheet is no longer available in the conversation.");
    const expectedArtifact = request.nextUrl.searchParams.get("artifact");
    const expectedVersion = request.nextUrl.searchParams.get("version");
    if (expectedArtifact !== null || expectedVersion !== null) {
      if (snapshot.artifact?.id !== expectedArtifact || String(snapshot.artifact?.version) !== expectedVersion)
        return error(409, "spreadsheet_version_mismatch", "The saved file does not match this preview. Refresh the conversation and try again.");
    }
    if (snapshot.artifact && (snapshot.artifact.ownerId !== auth.user.id || snapshot.artifact.conversationId !== conversationId))
      return error(403, "artifact_access_denied", "This spreadsheet is not available in the current account or conversation.");
    if (snapshot.artifact?.storageRef && (snapshot.artifact.storageRef.conversationId !== conversationId ||
        snapshot.artifact.storageRef.requestMessageId !== requestMessageId))
      return error(404, "spreadsheet_not_found", "This spreadsheet version is no longer available at the requested location.");

    if (snapshot.sourceDocumentIds.length) {
      if (accessPreference(auth.user) !== true)
        return error(403, "access_revoked", "Enable AI Data Access to download a spreadsheet made from private document analysis.");
      const { data: documents, error: documentsError } = await supabase.from("documents")
        .select("id,user_id").eq("user_id", auth.user.id).in("id", snapshot.sourceDocumentIds);
      if (documentsError) throw documentsError;
      if (!documents || documents.length !== snapshot.sourceDocumentIds.length ||
        documents.some(document => document.user_id !== auth.user!.id || !snapshot.sourceDocumentIds.includes(document.id)))
        return error(404, "source_unavailable", "A source document is no longer available to this account.");
    }

    const bytes = await generateSpreadsheetFile(snapshot);
    validateSpreadsheetBytes(snapshot, bytes);
    console.info("ai.spreadsheet.lifecycle", { requestId: request.headers.get("X-Request-Id") ?? crypto.randomUUID(), stage: "download_validation",
      resolvedIntent: "download", artifactId: snapshot.artifact?.id ?? null, artifactVersion: snapshot.artifact?.version ?? null,
      worksheetCount: snapshot.artifact?.worksheetNames.length ?? null, operation: "download", validation: "passed", persistence: "verified" });
    return new NextResponse(new Uint8Array(bytes), { status: 200, headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${snapshot.fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return error(503, "spreadsheet_unavailable", "The private spreadsheet could not be generated. Try again.");
  }
}
