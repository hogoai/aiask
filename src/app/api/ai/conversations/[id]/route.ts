import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../../lib/supabase/config";
import { formatPartnerResponse, isPartnerResponse, type ConversationMessageKind } from "../../../../../lib/ai/conversations";
import { partnerRoleFromStoredId, validatePlannerChange } from "../../../../../lib/ai/contracts";
import { isProposal } from "../../../../../lib/ai/plan";
import { accessPreference } from "../../../../../lib/ai/access";
import { keepConversationFiles } from "../../../../../lib/documents/generated-files";
import { isSpreadsheetArtifactReference, isSpreadsheetExportSnapshot, isSpreadsheetPreview } from "../../../../../lib/documents/spreadsheet-contracts";

export const runtime = "nodejs";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RouteContext = { params: Promise<{ id: string }> };

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingConversationSchema(error: { code?: string; message?: string } | null) {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || error.message?.includes("ai_conversation")));
}

async function getUserClient() {
  if (!isSupabaseConfigured()) return { error: jsonError(503, "auth_not_configured", "Sign-in storage is not configured.") };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return { error: jsonError(401, "sign_in_required", "Sign in to view AI conversations.") };
    return { supabase, userId: data.user.id, user: data.user };
  } catch {
    return { error: jsonError(503, "auth_unavailable", "Account sign-in could not be verified right now.") };
  }
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await getUserClient();
  if ("error" in auth) return auth.error;
  const { id } = await context.params;

  try {
    const { data: conversation, error: conversationError } = await auth.supabase
      .from("ai_conversations")
      .select("id,title,idea_id,project_id,partner_role,is_favorite,created_at,updated_at")
      .eq("id", id)
      .eq("user_id", auth.userId)
      .maybeSingle();
    if (conversationError) throw conversationError;
    if (!conversation) return jsonError(404, "conversation_not_found", "This conversation could not be found.");
    const partnerRole = partnerRoleFromStoredId(conversation.partner_role);
    if (!partnerRole) return jsonError(500, "conversation_role_invalid", "This conversation uses an unsupported AI Partner role.");

    const { data: messages, error: messagesError } = await auth.supabase
      .from("ai_conversation_messages")
      .select("id,role,content,kind,status,metadata,created_at")
      .eq("conversation_id", id)
      .eq("user_id", auth.userId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    if (messagesError) throw messagesError;

    return NextResponse.json({ conversation: {
      id: conversation.id,
      title: conversation.title,
      ideaId: conversation.idea_id,
      projectId: conversation.project_id,
      partnerRole,
      isFavorite: conversation.is_favorite,
      createdAt: conversation.created_at,
      updatedAt: conversation.updated_at,
      messages: (messages ?? []).map(message => ({
        id: message.id,
        role: message.role,
        content: message.role === "assistant" && isPartnerResponse(message.metadata?.structuredResponse)
          ? formatPartnerResponse(message.metadata.structuredResponse) : message.content,
        kind: message.kind,
        status: message.status,
        metadata: message.metadata,
        createdAt: message.created_at,
      })),
    } });
  } catch (error) {
    const dbError = error as { code?: string; message?: string };
    if (isMissingConversationSchema(dbError)) {
      return jsonError(503, "conversation_storage_unavailable", "Apply the AI conversation migration in Supabase, then reload this page.");
    }
    console.error("ai.conversation.read.failed", { userId: auth.userId, code: dbError.code ?? null });
    return jsonError(500, "conversation_read_failed", "This AI conversation could not be opened.");
  }
}

/** Deletes one conversation and its messages. Files, tasks and events made from it stay. */
export async function DELETE(_request: NextRequest, context: RouteContext) {
  const auth = await getUserClient();
  if ("error" in auth) return auth.error;
  const { id } = await context.params;
  if (!UUID.test(id)) return jsonError(400, "invalid_conversation", "Choose a valid conversation.");
  try {
    await keepConversationFiles(auth.supabase, auth.userId, id);
  } catch (error) {
    console.error("ai.conversation.delete.keep_files_failed", { userId: auth.userId, conversationId: id, code: (error as { code?: string })?.code ?? null });
    return jsonError(503, "conversation_files_not_kept", "The files created in this conversation could not be kept in Files, so nothing was deleted. Try again.");
  }
  const { data, error } = await auth.supabase.from("ai_conversations").delete()
    .eq("id", id).eq("user_id", auth.userId).select("id");
  if (error) {
    console.error("ai.conversation.delete.failed", { userId: auth.userId, conversationId: id, code: error.code ?? null });
    return jsonError(503, "conversation_delete_failed", "This conversation could not be deleted. Try again.");
  }
  if (!data?.length) return jsonError(404, "conversation_not_found", "This conversation could not be found.");
  return NextResponse.json({ deleted: true });
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await getUserClient();
  if ("error" in auth) return auth.error;
  const { id } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "invalid_json", "The request body must be valid JSON.");
  }
  if (!isRecord(body) || body.action !== "retry_save" || typeof body.userMessageId !== "string" || !isRecord(body.reply)) {
    return jsonError(400, "invalid_request", "The save retry request is invalid.");
  }

  const reply = body.reply;
  const kind = reply.kind;
  let content: string;
  const metadata: Record<string, unknown> = {};
  if (kind === "structured_response" && isPartnerResponse(reply.result)) {
    content = formatPartnerResponse(reply.result);
    metadata.structuredResponse = reply.result;
  } else if (kind === "follow_up" && typeof reply.answer === "string" && reply.answer.trim().length > 0 && reply.answer.length <= 20000) {
    content = reply.answer.trim();
    if (reply.plannerChange !== undefined) {
      const plannerChange = validatePlannerChange(reply.plannerChange);
      if (!plannerChange) return jsonError(400, "invalid_reply", "The Planner suggestion is invalid.");
      metadata.plannerChange = plannerChange;
    }
  } else {
    return jsonError(400, "invalid_reply", "The saved AI response is invalid.");
  }
  if (reply.proposal !== undefined) {
    if (!isProposal(reply.proposal)) return jsonError(400, "invalid_reply", "The Planner suggestion is invalid.");
    metadata.proposal = reply.proposal;
    metadata.actionRequestId = body.userMessageId;
  }
  const documentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if ((reply.sourceDocumentId !== undefined && typeof reply.sourceDocumentId !== "string") ||
      (reply.sourceDocumentIds !== undefined && (!Array.isArray(reply.sourceDocumentIds) || reply.sourceDocumentIds.some((id: unknown) => typeof id !== "string"))))
    return jsonError(400, "invalid_reply", "The source document reference is invalid.");
  if (reply.spreadsheetArtifactReference !== undefined && !isSpreadsheetArtifactReference(reply.spreadsheetArtifactReference))
    return jsonError(400, "invalid_reply", "The spreadsheet reference is invalid.");
  const artifactReference = isSpreadsheetArtifactReference(reply.spreadsheetArtifactReference) ? reply.spreadsheetArtifactReference : undefined;
  if (artifactReference && reply.spreadsheetExport !== undefined)
    return jsonError(400, "invalid_reply", "A saved spreadsheet cannot be duplicated as a new artifact reference.");
  const rawSourceIds = [reply.sourceDocumentId, ...(Array.isArray(reply.sourceDocumentIds) ? reply.sourceDocumentIds : []), ...(artifactReference?.sourceDocumentIds ?? [])]
    .filter((id): id is string => typeof id === "string");
  if (new Set(rawSourceIds).size > 6 || rawSourceIds.some(id => !documentIdPattern.test(id)))
    return jsonError(400, "invalid_reply", "The source document reference is invalid.");
  const sourceIds = [...new Set(rawSourceIds)];
  if (reply.spreadsheetExport !== undefined) {
    if (!isSpreadsheetExportSnapshot(reply.spreadsheetExport)) return jsonError(400, "invalid_reply", "The spreadsheet artifact is invalid.");
    const snapshot = reply.spreadsheetExport;
    if (snapshot.artifact && (snapshot.artifact.ownerId !== auth.userId || snapshot.artifact.conversationId !== id))
      return jsonError(403, "artifact_access_denied", "This spreadsheet artifact is not available in the current account or conversation.");
    if (snapshot.sourceDocumentIds.some(sourceId => !sourceIds.includes(sourceId)))
      return jsonError(400, "invalid_reply", "The spreadsheet source reference is invalid.");
    if (snapshot.sourceDocumentIds.length && accessPreference(auth.user) !== true)
      return jsonError(403, "access_required", "Enable AI Data Access before saving a workbook made from a private document.");
    if (reply.spreadsheetPreview !== undefined && (!isSpreadsheetPreview(reply.spreadsheetPreview) || reply.spreadsheetPreview.requestMessageId !== body.userMessageId))
      return jsonError(400, "invalid_reply", "The spreadsheet preview is invalid.");
    metadata.spreadsheetExport = snapshot;
    if (isSpreadsheetPreview(reply.spreadsheetPreview)) metadata.spreadsheetPreview = reply.spreadsheetPreview;
  }
  if (artifactReference) {
    if (artifactReference.ownerId !== auth.userId || (accessPreference(auth.user) !== true && artifactReference.sourceDocumentIds.length))
      return jsonError(403, "artifact_access_denied", "This spreadsheet is not available to the current account or AI Data Access setting.");
    const { data: sourceReply, error: sourceReplyError } = await auth.supabase.from("ai_conversation_messages")
      .select("metadata")
      .eq("conversation_id", artifactReference.sourceConversationId).eq("user_id", auth.userId)
      .eq("role", "assistant").eq("reply_to_message_id", artifactReference.requestMessageId).maybeSingle();
    if (sourceReplyError) return jsonError(503, "artifact_unavailable", "The saved spreadsheet reference could not be verified.");
    const sourceSnapshot = sourceReply?.metadata?.spreadsheetExport;
    if (!isSpreadsheetExportSnapshot(sourceSnapshot) || sourceSnapshot.artifact?.ownerId !== auth.userId ||
        sourceSnapshot.artifact.id !== artifactReference.artifactId || sourceSnapshot.artifact.version !== artifactReference.version ||
        sourceSnapshot.fileName !== artifactReference.fileName || sourceSnapshot.artifact.conversationId !== artifactReference.sourceConversationId ||
        sourceSnapshot.sourceDocumentIds.join(",") !== artifactReference.sourceDocumentIds.join(","))
      return jsonError(404, "artifact_unavailable", "The referenced spreadsheet is no longer available to this account.");
    if (!isSpreadsheetPreview(reply.spreadsheetPreview) || reply.spreadsheetPreview.requestMessageId !== artifactReference.requestMessageId ||
        reply.spreadsheetPreview.artifactId !== artifactReference.artifactId || reply.spreadsheetPreview.artifactVersion !== artifactReference.version)
      return jsonError(400, "invalid_reply", "The spreadsheet preview does not match the saved workbook.");
    metadata.spreadsheetArtifactReference = artifactReference;
    metadata.spreadsheetPreview = reply.spreadsheetPreview;
  }
  if (sourceIds.length) {
    const { data: sources, error: sourceError } = await auth.supabase.from("documents").select("id,user_id")
      .eq("user_id", auth.userId).in("id", sourceIds);
    if (sourceError) return jsonError(503, "document_context_unavailable", "The source document ownership could not be verified.");
    if (!sources || sources.length !== sourceIds.length || sources.some(source => source.user_id !== auth.userId || !sourceIds.includes(source.id)))
      return jsonError(403, "document_access_denied", "A source document is unavailable to this account.");
    metadata.sourceDocumentId = (reply.sourceDocumentId as string | undefined) ?? sourceIds.at(-1);
    metadata.sourceDocumentIds = sourceIds;
    if (typeof reply.sourceDocumentTitle === "string") metadata.sourceDocumentTitle = reply.sourceDocumentTitle.trim().slice(0, 180);
  }
  if (reply.documentEvidence !== undefined) {
    if (!Array.isArray(reply.documentEvidence) || reply.documentEvidence.length > 4)
      return jsonError(400, "invalid_reply", "The saved document evidence is invalid.");
    const evidence = reply.documentEvidence.flatMap((item: unknown) => {
      if (!isRecord(item) || typeof item.id !== "string" || !sourceIds.includes(item.id)) return [];
      const fields = isRecord(item.fields) ? Object.fromEntries(Object.entries(item.fields)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .slice(0, 40).map(([key, value]) => [key.slice(0, 100), value.trim().slice(0, 500)])) : {};
      const lineItems = Array.isArray(item.lineItems) ? item.lineItems.slice(0, 30).flatMap((line: unknown) => {
        if (!isRecord(line) || typeof line.description !== "string") return [];
        return [{ description: line.description.slice(0, 240),
          ...(typeof line.quantity === "string" ? { quantity: line.quantity.slice(0, 80) } : {}),
          ...(typeof line.unitPrice === "string" ? { unitPrice: line.unitPrice.slice(0, 80) } : {}),
          ...(typeof line.amount === "string" ? { amount: line.amount.slice(0, 80) } : {}) }];
      }) : [];
      const sourceVersion = typeof item.sourceVersion === "string" && /^sha256:[a-f0-9]{32}$/i.test(item.sourceVersion) ? item.sourceVersion : undefined;
      const lineItemsState = typeof item.lineItemsState === "string" &&
        ["NOT_EXTRACTED", "NOT_PRESENT", "UNREADABLE", "UNCERTAIN", "ACCESS_DENIED", "VERIFIED"].includes(item.lineItemsState)
        ? item.lineItemsState : undefined;
      const fieldObservations = isRecord(item.fieldObservations) ? Object.fromEntries(Object.entries(item.fieldObservations).slice(0, 40).flatMap(([key, observations]) => {
        if (key.length > 100 || !Array.isArray(observations)) return [];
        const values = observations.slice(-4).flatMap((observation: unknown) => {
          if (!isRecord(observation) || typeof observation.value !== "string") return [];
          return [{ value: observation.value.slice(0, 180),
            ...(typeof observation.sourceVersion === "string" && /^sha256:[a-f0-9]{32}$/i.test(observation.sourceVersion) ? { sourceVersion: observation.sourceVersion } : {}),
            ...(typeof observation.sourceReference === "string" ? { sourceReference: observation.sourceReference.slice(0, 120) } : {}) }];
        });
        return values.length ? [[key, values] as const] : [];
      })) : {};
      const lineItemObservations = Array.isArray(item.lineItemObservations) ? item.lineItemObservations.slice(-3).flatMap((observation: unknown) => {
        if (!isRecord(observation) || !Array.isArray(observation.items)) return [];
        const items = observation.items.slice(0, 30).flatMap((line: unknown) => {
          if (!isRecord(line) || typeof line.description !== "string") return [];
          return [{ description: line.description.slice(0, 240),
            ...(typeof line.quantity === "string" ? { quantity: line.quantity.slice(0, 80) } : {}),
            ...(typeof line.unitPrice === "string" ? { unitPrice: line.unitPrice.slice(0, 80) } : {}),
            ...(typeof line.amount === "string" ? { amount: line.amount.slice(0, 80) } : {}) }];
        });
        return [{ items, ...(typeof observation.sourceVersion === "string" && /^sha256:[a-f0-9]{32}$/i.test(observation.sourceVersion)
          ? { sourceVersion: observation.sourceVersion } : {}) }];
      }) : [];
      return [{ id: item.id, perspective: typeof item.perspective === "string" ? item.perspective.slice(0, 1600) : "",
        fields, lineItems, risks: Array.isArray(item.risks) ? item.risks.filter((risk): risk is string => typeof risk === "string").slice(0, 4) : [],
        source: "authorized-original", method: "Vision-First source re-read", coverage: typeof item.coverage === "string" ? item.coverage.slice(0, 500) : "",
        ...(sourceVersion ? { sourceVersion } : {}), ...(lineItemsState ? { lineItemsState } : {}),
        fieldObservations, lineItemObservations }];
    });
    if (evidence.length !== reply.documentEvidence.length) return jsonError(400, "invalid_reply", "The saved document evidence could not be verified.");
    if (evidence.length) metadata.documentEvidence = evidence;
  }
  const model = typeof reply.model === "string" ? reply.model.trim().slice(0, 120) : "AI model";
  metadata.model = model || "AI model";
  if (isRecord(reply.usage)) {
    const usage: Record<string, number | null> = {};
    for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
      const value = reply.usage[key];
      usage[key] = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    }
    metadata.usage = usage;
  }

  try {
    const { data: conversation, error: conversationError } = await auth.supabase
      .from("ai_conversations")
      .select("id")
      .eq("id", id)
      .eq("user_id", auth.userId)
      .maybeSingle();
    if (conversationError) throw conversationError;
    if (!conversation) return jsonError(404, "conversation_not_found", "This conversation could not be found.");

    const { data: userMessage, error: userMessageError } = await auth.supabase
      .from("ai_conversation_messages")
      .select("id,role,status")
      .eq("id", body.userMessageId)
      .eq("conversation_id", id)
      .eq("user_id", auth.userId)
      .maybeSingle();
    if (userMessageError) throw userMessageError;
    if (!userMessage || userMessage.role !== "user") return jsonError(404, "message_not_found", "The question for this reply could not be found.");
    if (userMessage.status !== "save_failed" && userMessage.status !== "completed") {
      return jsonError(409, "message_not_retryable", "This response does not need a save retry.");
    }

    const { error: replyError } = await auth.supabase.from("ai_conversation_messages").upsert({
      conversation_id: id,
      user_id: auth.userId,
      role: "assistant",
      content,
      kind: kind as ConversationMessageKind,
      status: "completed",
      metadata,
      reply_to_message_id: userMessage.id,
    }, { onConflict: "reply_to_message_id" });
    if (replyError) throw replyError;

    const now = new Date().toISOString();
    const { error: updateMessageError } = await auth.supabase.from("ai_conversation_messages")
      .update({ status: "completed" })
      .eq("id", userMessage.id)
      .eq("conversation_id", id)
      .eq("user_id", auth.userId);
    if (updateMessageError) throw updateMessageError;
    const { error: updateConversationError } = await auth.supabase.from("ai_conversations")
      .update({ updated_at: now })
      .eq("id", id)
      .eq("user_id", auth.userId);
    if (updateConversationError) throw updateConversationError;

    return NextResponse.json({ saved: true, conversationId: id, userMessageId: userMessage.id });
  } catch (error) {
    const dbError = error as { code?: string; message?: string };
    if (isMissingConversationSchema(dbError)) {
      return jsonError(503, "conversation_storage_unavailable", "Apply the AI conversation migration in Supabase, then retry saving.");
    }
    console.error("ai.conversation.save_retry.failed", { userId: auth.userId, conversationId: id, code: dbError.code ?? null });
    return jsonError(503, "conversation_save_failed", "Save failed. Your generated answer is still on this page; retry when storage is available.");
  }
}
