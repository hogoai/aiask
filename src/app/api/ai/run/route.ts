import { accessPreference } from "../../../../lib/ai/access";
import { liveContext, liveIntent, accessNeeded } from "../../../../lib/ai/live-context";
import { presentationFor } from "../../../../lib/ai/presentation";
import { localClock, homeReply } from "../../../../lib/ai/temporal";
import { productIntroduction } from "../../../../lib/ai/capabilities";
import { discussNotePhoto } from "../../../../lib/workspace/note-vision";
import { analyzeDocumentWithVerification } from "../../../../lib/documents/document-verification";
import { documentLineItemsNeedReanalysis } from "../../../../lib/documents/financial-consistency";
import { prepareDirectSpreadsheetSource } from "../../../../lib/documents/direct-spreadsheet-source";
import { DocumentError } from "../../../../lib/documents/visual-source";
import { answerFromSpreadsheetArtifact, loadPersistentDocumentContext, loadPersistentSpreadsheetArtifact, PersistentDocumentContextError, spreadsheetArtifactReference, trustedDocumentContextText, trustedSpreadsheetArtifactText } from "../../../../lib/documents/persistent-context";
import { classifySelectedDocumentSpreadsheetIntent, documentFieldsMissing, mergeDocumentEvidence, referencesPreviousDocument, referencesPreviousSpreadsheetArtifact, referencesRecentDocument, acceptsSpreadsheetOffer, isShortYes, requestsConversationTableWorkbook, requestsSavedSpreadsheetDownload, requestedDocumentFields, spreadsheetLanguage, type PersistedDocumentAnalysis } from "../../../../lib/documents/conversation-context";
import { buildConversationTableExport, buildInvoiceBatch, buildInvoiceExport, generateSpreadsheetFile, previewInvoiceExport, validateSpreadsheetBytes } from "../../../../lib/documents/invoice-export";
import { createWorkbookFromRequest, planSpreadsheetOperations, spreadsheetCapabilityText, translateProductRows, validateExistingWorkbook } from "../../../../lib/documents/spreadsheet-generation";
import { documentTranslationPlan, executeSpreadsheetEdits, parseSpreadsheetEditPlans, spreadsheetEditWorksheet, spreadsheetSortDiagnostic, SpreadsheetEditError } from "../../../../lib/documents/spreadsheet-edit";
import { withoutFileClaims } from "../../../../lib/documents/file-claims";
import { attachSpreadsheetArtifact } from "../../../../lib/documents/spreadsheet-artifact";
import { saveGeneratedSpreadsheet, saveGeneratedSlides, saveGeneratedWord } from "../../../../lib/documents/generated-files";
import { answerWordRequest, WordRequestError } from "../../../../lib/documents/word-request";
import { classifyPdfIntent, classifyWordIntent } from "../../../../lib/documents/word-contracts";
import { classifySlidesIntent } from "../../../../lib/documents/slides-contracts";
import { answerSlidesRequest } from "../../../../lib/documents/slides-request";
import { classifyAnalysisIntent, restylesChart } from "../../../../lib/analysis/analysis-contracts";
import { answerAnalysisRequest, newestFileHasChart } from "../../../../lib/analysis/analysis-request";
import { discussOriginals, refersToAttached, refersToPicture, type SourceReference } from "../../../../lib/documents/originals";
import { answerEmailRequest } from "../../../../lib/email/email-request";
import { asksAboutLetter, draftsAlone, isLetterSnapshot, leavesAnswerOpen, requestsLetterReply, type LetterSnapshot } from "../../../../lib/letters/letter-contracts";
import { readLetter } from "../../../../lib/letters/letter-request";
import { classifyEmailIntent, sendsFile, emailPlainText, isEmailSnapshot } from "../../../../lib/email/email-contracts";
import type { SpreadsheetArtifactReference, SpreadsheetExportSnapshot, SpreadsheetPreview } from "../../../../lib/documents/spreadsheet-contracts";
import { calculateArithmeticQuestion } from "../../../../lib/tools/calculator";
import { metered, refuseUsage, setUsageFeature } from "../../../../lib/ai/usage";
import { createRequestTrace } from "../../../../lib/ai/orchestrator/trace";
import { spreadsheetServerEnabled } from "../../../../lib/ai/experimental-features";

export const maxDuration = 90;
import { lookupKind, plannerSnapshot } from "../../../../lib/planner/lookup";
import { listPersonalTasks } from "../../../../lib/tasks/server-service";
import { cloudCalendarQuery, localCalendarRecords, localParts } from "../../../../lib/calendar/query";
import { listPersonalCalendarEvents } from "../../../../lib/calendar/server-service";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../lib/supabase/config";
import { AIConfigurationError, AIProviderError, DeepSeekChatError, classifyOverview, rephraseDailyQuestion, runPartnerFollowUpWithOpenAI, runPartnerWithOpenAI, summarizeWeeklyReview } from "../../../../lib/ai/openai";
import { isAppLocale } from "../../../../i18n/config";
import { isObject } from "../../../../lib/workspace/browser-records";
import { isDailyQuestionKind } from "../../../../lib/workspace/daily-question";
import { parseWeeklyCoachFacts } from "../../../../lib/workspace/weekly-coach";
import { getAuthorizedWorkspaceIdeas, MAX_AUTHORIZED_WORKSPACE_IDEAS } from "../../../../lib/workspace/authorized-ideas";
import { WorkspaceResolutionError } from "../../../../lib/workspace/server";
import { AIWorkspaceContextError, buildAuthenticatedAIWorkspaceContext } from "../../../../lib/ai/workspace-context";
import { formatPartnerResponse, titleFromIdea } from "../../../../lib/ai/conversations";
import {
  parseAIASKRunRequest,
  partnerRoleFromStoredId,
  partnerRoleToStoredId,
  validateAIASKOutput,
  type AIASKRunRequest,
  type PartnerFollowUpMessage,
  type NotesChatAction,
  type PartnerRole,
  validateNotesChatActions,
  verifiedNotesContextNoteIds,
} from "../../../../lib/ai/contracts";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 72 * 1024;
const RATE_LIMIT_COUNT = 60;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const requestsByUser = new Map<string, number[]>();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestLimitForAccount(email: string | undefined) {
  if (!email) return RATE_LIMIT_COUNT;
  try {
    const overrides: unknown = JSON.parse(process.env.AI_RATE_LIMIT_OVERRIDES || "{}");
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return RATE_LIMIT_COUNT;
    const accountEmail = email.trim().toLowerCase();
    const entry = Object.entries(overrides).find(([key]) => key.trim().toLowerCase() === accountEmail);
    const limit: unknown = entry?.[1];
    return typeof limit === "number" && Number.isInteger(limit) && limit > 0 && limit <= 1000
      ? limit
      : RATE_LIMIT_COUNT;
  } catch {
    return RATE_LIMIT_COUNT;
  }
}

class RequestTooLargeError extends Error {}

function jsonError(status: number, code: string, message: string, headers?: HeadersInit, details?: Record<string, unknown>) {
  return NextResponse.json({ error: { code, message }, ...details }, { status, headers });
}

async function readLimitedBody(request: NextRequest) {
  const declaredSize = Number(request.headers.get("content-length") ?? 0);
  if (declaredSize > MAX_REQUEST_BYTES) throw new RequestTooLargeError();
  if (!request.body) throw new SyntaxError("Missing request body");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw new RequestTooLargeError();
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

function consumeRateLimit(userId: string, requestLimit: number) {
  const now = Date.now();
  const recent = (requestsByUser.get(userId) ?? []).filter(timestamp => now - timestamp < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= requestLimit) {
    requestsByUser.set(userId, recent);
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - recent[0])) / 1000)) };
  }
  recent.push(now);
  requestsByUser.set(userId, recent);
  return { allowed: true, retryAfter: 0 };
}

function isMissingConversationSchema(error: { code?: string; message?: string } | null) {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || error.message?.includes("ai_conversation")));
}

function noteIdsInContext(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isObject(parsed) || !Array.isArray(parsed.records)) return new Set<string>();
    return new Set(parsed.records.flatMap(record => isObject(record) && typeof record.id === "string" ? [record.id] : []));
  } catch {
    return new Set<string>();
  }
}

async function setUserMessageStatus(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, messageId: string, status: "pending" | "completed" | "failed" | "save_failed") {
  return supabase.from("ai_conversation_messages")
    .update({ status })
    .eq("id", messageId)
    .eq("user_id", userId);
}

async function saveAssistantMessage(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  conversationId: string,
  userMessageId: string,
  kind: "structured_response" | "follow_up",
  content: string,
  metadata: Record<string, unknown>,
) {
  const { error: replyError } = await supabase.from("ai_conversation_messages").upsert({
    conversation_id: conversationId,
    user_id: userId,
    role: "assistant",
    content,
    kind,
    status: "completed",
    metadata,
    reply_to_message_id: userMessageId,
  }, { onConflict: "reply_to_message_id" });
  if (replyError) {
    await setUserMessageStatus(supabase, userId, userMessageId, "save_failed");
    return false;
  }

  const { error: userMessageError } = await setUserMessageStatus(supabase, userId, userMessageId, "completed");
  const { error: conversationError } = await supabase.from("ai_conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", conversationId)
    .eq("user_id", userId);
  if (userMessageError || conversationError) {
    await setUserMessageStatus(supabase, userId, userMessageId, "save_failed");
    return false;
  }
  return true;
}

async function answer(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return jsonError(503, "auth_not_configured", "Connect Supabase before using live AI.");
  }

  let access: boolean | null;
  let userId: string;
  let userEmail: string | undefined;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return jsonError(401, "sign_in_required", "Sign in to use the AI Partner.");
    userId = data.user.id;
    access = accessPreference(data.user);
    userEmail = data.user.email;
  } catch {
    return jsonError(503, "auth_unavailable", "Account sign-in could not be verified right now.");
  }

  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return jsonError(415, "content_type_required", "Send this request as JSON.");
  }

  let body: unknown;
  try {
    body = await readLimitedBody(request);
  } catch (error) {
    if (error instanceof RequestTooLargeError) return jsonError(413, "request_too_large", "The idea or conversation context is too long. Shorten it and try again.");
    return jsonError(400, "invalid_json", "The request body must be valid JSON.");
  }

  const zone = request.headers.get("X-AIASK-Zone") ?? undefined;
  if (isObject(body) && body.mode === "daily_question") {
    const { kind, locale } = body;
    if (!isDailyQuestionKind(kind) || !isAppLocale(locale) ||
      Object.keys(body).some(key => !["mode", "kind", "locale", "expectedUserId"].includes(key)) ||
      typeof body.expectedUserId !== "string") {
      return jsonError(400, "invalid_daily_question", "Choose a supported question type and language.");
    }
    if (body.expectedUserId !== userId) return jsonError(409, "account_changed", "Reopen My Workspace after changing accounts.");
    const refused = await refuseUsage(await createClient(), "daily_question", () => consumeRateLimit(userId, requestLimitForAccount(userEmail)));
    if (refused) return jsonError(refused.status, refused.code, refused.message, refused.retryAfter ? { "Retry-After": String(refused.retryAfter) } : undefined);
    try {
      const { question, model, usage } = await rephraseDailyQuestion(kind, request.signal, zone, locale);
      console.info("ai.daily_question.completed", { kind, model, ...usage });
      return NextResponse.json({ question }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return jsonError(error instanceof AIConfigurationError ? 503 : 502, "daily_question_unavailable", "The original question is still available.");
    }
  }

  if (isObject(body) && body.mode === "weekly_review") {
    const facts = parseWeeklyCoachFacts(body.facts);
    const { locale } = body;
    if (!facts || !isAppLocale(locale) || typeof body.expectedUserId !== "string" ||
      !Object.values(facts.counts).some(count => count > 0) ||
      Object.keys(body).some(key => !["mode", "facts", "locale", "expectedUserId"].includes(key))) {
      return jsonError(400, "invalid_weekly_review", "The review must contain supported dates, counts, and language.");
    }
    if (body.expectedUserId !== userId) return jsonError(409, "account_changed", "Reopen My Workspace after changing accounts.");
    const refused = await refuseUsage(await createClient(), "weekly_review", () => consumeRateLimit(userId, requestLimitForAccount(userEmail)));
    if (refused) return jsonError(refused.status, refused.code, refused.message, refused.retryAfter ? { "Retry-After": String(refused.retryAfter) } : undefined);
    try {
      const { summary, model, usage } = await summarizeWeeklyReview(facts, request.signal, zone, locale);
      console.info("ai.weekly_review.completed", { model, ...usage });
      return NextResponse.json({ summary }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return jsonError(error instanceof AIConfigurationError ? 503 : 502, "weekly_review_unavailable", "Your local weekly review is still available.");
    }
  }

  // Match the existing daily/weekly guard for user-initiated Coach handoffs before any history/model writes.
  if (isObject(body) && body.expectedUserId !== undefined) {
    if (typeof body.expectedUserId !== "string") return jsonError(400, "invalid_request", "Expected account ID must be a string.");
    if (body.expectedUserId !== userId) return jsonError(409, "account_changed", "Reopen My Workspace after changing accounts.");
  }
  const parsedRequest = parseAIASKRunRequest(body);
  if (!parsedRequest.success) return jsonError(400, "invalid_request", parsedRequest.error);

  const runRequest = parsedRequest.data;
  const followUp = runRequest.kind === "follow_up" ? runRequest : null;
  const calendarZone = followUp?.plannerChat && followUp.input.context?.calendarTimeZone;
  const now = new Date();
  const clock = localClock(zone || calendarZone, now);
  const homePreview = request.headers.get("X-AIASK-Home") === "1" && !followUp?.plannerChat && !followUp?.notesChat;
  const actionSuggestions = (homePreview || request.headers.get("X-AIASK-Action-Suggestions") === "1") &&
    !followUp?.plannerChat && !followUp?.notesChat;
  const introduction = productIntroduction(runRequest.input.userMessage);
  const preferences = followUp?.input.context?.userPreferences;
  const lookup = calendarZone && followUp ? lookupKind(followUp.input.userMessage,
    localParts(now.toISOString(), calendarZone).date, preferences?.scope === "both" ? "both" : preferences?.scope === "todos" ? "todos" : "calendar") : null;
  if (calendarZone && (!lookup || !isObject(body) || body.expectedUserId !== userId)) {
    return jsonError(400, "invalid_calendar_query", "Reload the planner and try again.");
  }
  const livePartnerId: PartnerRole | null = runRequest.kind === "structured" ? runRequest.input.partnerRole : null;
  // Legacy client flags cannot grant consent or override server routing.
  const question = runRequest.input.userMessage;
  const orchestrationTrace = createRequestTrace(isObject(body) && typeof body.requestId === "string" && UUID_PATTERN.test(body.requestId)
    ? body.requestId : crypto.randomUUID());
  const selectedDocumentId = runRequest.input.context?.selectedDocumentId;
  const selectedOriginal = runRequest.input.context?.readOriginal && selectedDocumentId;
  // A request for a Word, PDF or PowerPoint file is never a spreadsheet request, even if it mentions a table or a receipt.
  const wordChat = homePreview && !followUp?.workspaceNotesScope && !runRequest.input.context?.ideaId;
  // The letter card asks for the answer to its letter and names the form. The wording of the answer decides nothing then.
  const replyForm = request.headers.get("X-AIASK-Letter-Reply");
  let letterId = request.headers.get("X-AIASK-Letter") ?? "";
  let letterReply = wordChat && runRequest.input.conversationId && UUID_PATTERN.test(letterId) && (replyForm === "email" || replyForm === "word") ? replyForm : null;
  let letterQuestion = question;
  // "Write the reply" typed by hand means the same as the choice on the card.
  let openLetter: LetterSnapshot | null = null;
  let repliesToFile = false;
  if (wordChat && !letterReply && !selectedOriginal && access === true && runRequest.input.conversationId && requestsLetterReply(question)) {
    const { data: earlier, error } = await (await createClient()).from("ai_conversation_messages").select("role,metadata,created_at")
      .eq("user_id", userId).eq("conversation_id", runRequest.input.conversationId).eq("status", "completed")
      .order("created_at", { ascending: false }).limit(40);
    if (error) return jsonError(503, "records_unavailable", "Could not verify the previous request.");
    const results = (earlier ?? []).filter(message => message.role === "assistant").map(message => message.metadata as Record<string, unknown> | null);
    // A draft that already exists is changed, not written a second time.
    const at = results.findIndex(metadata => metadata?.letter || metadata?.wordDocument || metadata?.emailDraft);
    const letter = at < 0 ? undefined : results[at]?.letter;
    // A file read after the letter is what the user talks about now. A question about the letter itself changes nothing.
    const otherFile = results.slice(0, at < 0 ? undefined : at).some(metadata => typeof metadata?.sourceDocumentId === "string" && !(isLetterSnapshot(letter) &&
      (metadata.sourceDocumentId === letter.documentId || Array.isArray(metadata.sourceDocumentIds) && metadata.sourceDocumentIds.includes(letter.documentId))));
    if (isLetterSnapshot(letter) && !otherFile) {
      const open = leavesAnswerOpen(question);
      if (open && letter.reply.options.length && !draftsAlone(letter)) openLetter = letter;
      else {
        letterId = letter.id;
        letterReply = /邮件|\be-?mail/iu.test(question) ? "email" : /\b(?:word|docx|pdf)\b|打印|\b(?:print|drucken)\b/iu.test(question) || !letter.email ? "word" : "email";
        if (open && letter.reply.options.length) letterQuestion = question + "\n" + letter.reply.options[0];
      }
    } else repliesToFile = otherFile;
  }
  // "Send this PDF to a@b.de" is about an email with a finished file, not about making one.
  const sending = wordChat && !letterReply && sendsFile(question);
  const slidesIntent = wordChat && !letterReply && !openLetter && !sending ? classifySlidesIntent(question) : null;
  const pdfIntent = wordChat && letterReply !== "email" && !openLetter && !sending && !slidesIntent ? classifyPdfIntent(question) : null;
  const wordIntent = openLetter ? null : letterReply ? letterReply === "word" ? "write" as const : null : pdfIntent ?? (wordChat && !sending && !slidesIntent ? classifyWordIntent(question) ?? (repliesToFile && !classifyEmailIntent(question) ? "write" as const : null) : null);
  const documentFormat = pdfIntent ? "pdf" as const : wordIntent ? "docx" as const : undefined;
  const emailIntent = openLetter ? null : letterReply === "email" ? "write" as const : wordChat && !wordIntent && !slidesIntent ? classifyEmailIntent(question) : null;
  const analysisIntent = wordChat && !wordIntent && !slidesIntent && !emailIntent ? classifyAnalysisIntent(question) : null;
  const writingIntent = slidesIntent ?? wordIntent ?? emailIntent ?? analysisIntent;
  const parsedSpreadsheetPlans = writingIntent ? [] : parseSpreadsheetEditPlans(question);
  const detectedSpreadsheetIntent = writingIntent ? null : classifySelectedDocumentSpreadsheetIntent(question, Boolean(selectedOriginal));
  const savedSpreadsheetDownload = !writingIntent && !parsedSpreadsheetPlans.length &&
    requestsSavedSpreadsheetDownload(question, detectedSpreadsheetIntent);
  // "Yes" to the offer of an Excel file is a request for that file.
  let acceptedOffer = false;
  if (wordChat && !writingIntent && !detectedSpreadsheetIntent && runRequest.input.conversationId && isShortYes(question)) {
    const { data: previous } = await (await createClient()).from("ai_conversation_messages").select("content")
      .eq("user_id", userId).eq("conversation_id", runRequest.input.conversationId).eq("role", "assistant")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    acceptedOffer = typeof previous?.content === "string" && acceptsSpreadsheetOffer(question, previous.content);
  }
  const wantsEarlierContent = !writingIntent && (acceptedOffer || requestsConversationTableWorkbook(question));
  const spreadsheetIntent = writingIntent ? null : detectedSpreadsheetIntent === "capability" ? "capability"
    : detectedSpreadsheetIntent === "document" ? "document"
    : parsedSpreadsheetPlans.length || detectedSpreadsheetIntent === "modify" ? "modify"
      : savedSpreadsheetDownload || wantsEarlierContent ? "export"
        : detectedSpreadsheetIntent ?? (referencesPreviousSpreadsheetArtifact(question) ? "export" : null);
  const original = savedSpreadsheetDownload || spreadsheetIntent === "modify" || spreadsheetIntent === "create" ? undefined : selectedOriginal;
  const originals = original ? runRequest.input.context?.selectedDocumentIds ?? [original] : [];
  const deploymentCommit = /^[a-f0-9]{7,64}$/i.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") ? process.env.VERCEL_GIT_COMMIT_SHA : null;
  const spreadsheetRequest = spreadsheetIntent !== null && spreadsheetIntent !== "capability";
  if (spreadsheetIntent && !spreadsheetServerEnabled())
    return jsonError(403, "feature_unavailable", "Spreadsheet generation and editing are unavailable in this version. You can still discuss documents and tables in AIASK.");
  orchestrationTrace.mark("intent_resolution", "passed", { category: spreadsheetRequest ? "spreadsheet" : "conversation" });
  const documentReferenceRequest = spreadsheetIntent !== "create" && spreadsheetIntent !== "capability" && referencesPreviousDocument(question);
  const selectedIdeaId = runRequest.input.context?.ideaId && UUID_PATTERN.test(runRequest.input.context.ideaId)
    ? runRequest.input.context.ideaId
    : undefined;
  const photoNote = runRequest.input.context?.includeNotePhoto && selectedIdeaId;
  if (photoNote && (!isObject(body) || body.expectedUserId !== userId))
    return jsonError(409, "account_changed", "Select the note again.");
  if (original && (!isObject(body) || body.expectedUserId !== userId || followUp?.notesChat || followUp?.plannerChat || followUp?.workspaceNotesScope)) {
    return jsonError(400, "invalid_document_context", "Select the file in Files.");
  }
  if (original && access !== true) {
    return jsonError(403, "access_required", "Enable AI Data Access in Settings before sharing this private file with the AI service.");
  }
  const ordinary = !followUp?.notesChat && !followUp?.plannerChat && !followUp?.workspaceNotesScope;
  const chat = request.headers.get("X-AIASK-Chat");
  const shared = runRequest.input.context;
  const bulk = followUp?.workspaceNotesScope || followUp?.notesContextKey?.startsWith("current-view-") ||
    followUp?.plannerChat || shared?.relevantCalendarItems?.length || shared?.relevantNotes?.length ||
    shared?.relevantTasks?.length || shared?.relevantDecisions?.length;
  if (!access && bulk && !introduction) {
    return jsonError(403, "access_required", "Enable AI Data Access in Settings to use workspace records.");
  }
  const eligible = !spreadsheetRequest && !writingIntent && !introduction && !selectedIdeaId && !selectedDocumentId &&
    ((ordinary && (homePreview || chat === "1" || chat === "0")) || (followUp?.plannerChat && !lookup));
  const modules = eligible ? liveIntent(question) : [];
  orchestrationTrace.mark("context_retrieval", modules.length ? "started" : "skipped", { sourceCount: modules.length });
  // A short date follow-up inherits only a verified source, never the older answer.
  let lookupText = question;
  if (eligible && !modules.length && followUp?.input.conversationId &&
      /^(?:and |what about |how about |那|那么|und )?(?:今天|明天|本周|下周|本月|这个月|下个月|today|tomorrow|(?:this|next) (?:week|month)|heute|morgen)(?:呢)?[?？!！。 ]*$/i.test(question.trim())) {
    const client = await createClient();
    const { data, error } = await client.from("ai_conversation_messages").select("metadata")
      .eq("user_id", userId).eq("conversation_id", followUp.input.conversationId).eq("role", "assistant")
      .order("created_at", { ascending: false }).limit(1);
    if (error) return jsonError(503, "records_unavailable", "Could not verify the previous request.");
    const receipt = data?.[0]?.metadata?.workspaceContextReceipt;
    if (receipt?.processing && ["ready","empty","incomplete"].includes(receipt.sources?.calendar?.status)) {
      modules.push("calendar");
      lookupText = question.trim().replace(/^(?:and |what about |how about |那么|那|und )/i, "").replace(/[呢?？!！。 ]+$/, "");
      if (/^(heute|morgen)$/i.test(lookupText)) lookupText = "Meine Termine " + lookupText;
    }
  }
  const automatic = modules.length > 0;
  if (automatic && (!isObject(body) || body.expectedUserId !== userId))
    return jsonError(409, "account_changed", "Reload your workspace before continuing.");
  let direct: string | null = automatic && !access ? accessNeeded(question) : null;
  let contextReceipt: Awaited<ReturnType<typeof buildAuthenticatedAIWorkspaceContext>>["receipt"] | undefined;

  if (automatic && access) {
    try {
      const current = await liveContext(userId, runRequest.input.partnerRole, lookupText, modules, clock.timeZone, now);
      direct = current.answer;
      contextReceipt = current.receipt;
      orchestrationTrace.mark("context_retrieval", "passed", { sourceCount: modules.length });
      runRequest.input.context = {
        workspaceSnapshot: current.snapshot, verifiedProactiveEnabled: current.proactiveEnabled,
        goal: "Use current verified records only. File metadata is not file contents. Respect limited selections. " +
          (current.receipt.range ? "Local date range: " + current.receipt.range : ""),
      };
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : "";
      if (code === "unsupported_range") return jsonError(400, "unsupported_range", "Please specify a valid calendar date or supported range.");
      if (code === "sign_in_required") return jsonError(401, "sign_in_required", "Sign in again.");
      if (code === "account_changed") return jsonError(409, "account_changed", "Reload your workspace.");
      console.warn("ai.live.retrieval_failed", { modules });
      orchestrationTrace.mark("context_retrieval", "failed", { sourceCount: modules.length, errorCategory: "retrieval" });
      return jsonError(503, "records_unavailable", "Could not verify current " + modules.join(", ") + " records. No AI request was sent.");
    }
  }
  if (selectedIdeaId || selectedDocumentId) {
    try {
      const workspaceContext = await buildAuthenticatedAIWorkspaceContext({
        expectedUserId: userId,
        role: runRequest.input.partnerRole,
        userRequest: followUp ? `${followUp.input.userMessage}\n${followUp.originalIdea}` : runRequest.input.userMessage,
        options: { notes: false, tasks: false, calendar: false, proactive: false },
        ...(selectedIdeaId ? { selectedIdeaId } : {}),
        ...(selectedDocumentId ? { selectedDocumentId } : {}),
        ...(runRequest.input.context?.selectedDocumentIds ? { selectedDocumentIds: runRequest.input.context.selectedDocumentIds } : {}),
      });
      if (selectedDocumentId) {
        runRequest.input.context = {
          ...runRequest.input.context,
          workspaceSnapshot: workspaceContext.snapshot,
          verifiedProactiveEnabled: workspaceContext.proactiveEnabled,
        };
        contextReceipt = workspaceContext.receipt;
        // Every attached original is read, whatever fits into the short workspace summary.
        if (contextReceipt && originals.length > 1)
          contextReceipt = { ...contextReceipt, sources: { ...contextReceipt.sources, document: { status: "ready", included: originals.length, omitted: 0 } } };
      }
    } catch (error) {
      if (error instanceof AIWorkspaceContextError) {
        return jsonError(error.status, error.code, error.message);
      }
      if (error instanceof WorkspaceResolutionError) {
        const status = error.code === "sign_in_required" ? 401 : 503;
        return jsonError(status, error.code, error.message);
      }
      const detail = error as { code?: unknown };
      const code = typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null;
      console.error("ai.workspace_context.failed", { code });
      return jsonError(503, "workspace_context_unavailable", "The selected Workspace context could not be verified, so no AI request was sent.");
    }
  }

  const style = presentationFor(runRequest.input.userMessage, {
    introduction: !!introduction, document: !!original, proactive: modules.includes("proactive"),
    detailed: runRequest.input.responseMode === "detailed",
  });
  const firstChat = !followUp && (automatic || originals.length > 1 || ((spreadsheetIntent !== null || writingIntent !== null) && !runRequest.input.conversationId) ||
    ((homePreview || request.headers.get("X-AIASK-Chat") === "1") && (style === "conversation" || style === "document")));
  let idea = followUp?.originalIdea ?? runRequest.input.userMessage;
  let notesContextMarker: string | null = followUp?.notesContextKey
    ? `AIASK context scope: ${followUp.notesContextKey}`
    : null;
  if (followUp?.workspaceNotesScope && !introduction) {
    if (runRequest.input.context?.ideaId) {
      return jsonError(400, "invalid_workspace_scope", "Workspace Notes cannot be combined with a selected Note reference.");
    }
    try {
      const authorized = await getAuthorizedWorkspaceIdeas();
      if (authorized.userId !== userId) return jsonError(409, "account_changed", "Reload Notes.");
      if (!authorized.complete) {
        return jsonError(413, "workspace_context_too_large", `This Workspace has more than ${MAX_AUTHORIZED_WORKSPACE_IDEAS} notes. Choose Current View or Selected Note.`);
      }
      const perspectiveContext = JSON.stringify({
        scope: "Authorized Workspace Notes",
        source: `Server-verified notes from the current personal Workspace: ${authorized.workspace.name}`,
        recordCount: authorized.notes.length,
        records: authorized.notes,
      });
      if (perspectiveContext.length > 8000) {
        return jsonError(413, "workspace_context_too_large", "These Workspace Notes exceed the AI context limit. Choose Current View or Selected Note, or shorten the saved notes.");
      }
      idea = `Authorized Workspace Notes (${authorized.notes.length} records)`;
      followUp.originalIdea = idea;
      followUp.perspectiveContext = perspectiveContext;
      notesContextMarker = "AIASK context scope: authorized personal Workspace Notes.";
    } catch (error) {
      if (error instanceof WorkspaceResolutionError) {
        const status = error.code === "sign_in_required" ? 401 : 503;
        return jsonError(status, error.code, error.message);
      }
      const dbError = error as { code?: string };
      console.error("ai.workspace_notes.context.failed", { code: dbError.code ?? null });
      return jsonError(503, "workspace_context_unavailable", "Authorized Workspace Notes could not be verified, so no note context was sent to the model.");
    }
  }
  if (followUp?.notesChat && !followUp.workspaceNotesScope
    && (!followUp.notesContextKey || !verifiedNotesContextNoteIds(followUp.perspectiveContext, followUp.notesContextKey))) {
    return jsonError(400, "invalid_notes_context", "The selected note or visible Notes view could not be verified. Reload the view and try again.");
  }
  const requestRole = runRequest.input.partnerRole;
  const notesContextNoteIds = followUp?.notesChat
    ? [...noteIdsInContext(followUp.perspectiveContext)].slice(0, MAX_AUTHORIZED_WORKSPACE_IDEAS)
    : [];
  if (followUp?.notesChat && !followUp.workspaceNotesScope && !photoNote && !introduction &&
      notesContextNoteIds.length && notesContextNoteIds.every(id => UUID_PATTERN.test(id))) {
    try {
      const current = await getAuthorizedWorkspaceIdeas();
      if (current.userId !== userId || !current.complete) throw Error();
      const records = current.notes.filter(note => notesContextNoteIds.includes(note.id));
      if (records.length !== notesContextNoteIds.length) return jsonError(409, "missing_reference", "A note changed. Reload Notes.");
      const text = JSON.stringify({ scope: selectedIdeaId ? "Selected Note" : "Current View", recordCount: records.length, records });
      if (text.length > 8000) return jsonError(413, "notes_too_large", "Narrow your selection.");
      followUp.perspectiveContext = text;
      followUp.originalIdea = selectedIdeaId ? "Selected Note" : "Current View";
    } catch { return jsonError(503, "records_unavailable", "Could not verify the current notes."); }
  }
  const requestedConversationId = runRequest.input.conversationId ?? null;
  const requestedIdeaId = runRequest.input.context?.ideaId ?? null;
  const linkedIdeaId = requestedIdeaId && UUID_PATTERN.test(requestedIdeaId) ? requestedIdeaId : null;
  let retryMessageId = runRequest.retryMessageId ?? null;
  const requestId = isObject(body) ? body.requestId : undefined;
  if (requestId !== undefined && (typeof requestId !== "string" || !UUID_PATTERN.test(requestId) ||
      (retryMessageId && retryMessageId !== requestId))) {
    return jsonError(400, "invalid_request_id", "Invalid message reference.");
  }

  let conversationId = requestedConversationId;
  let userMessageId: string | null = null;
  let createdConversation = false;
  const userMessageContent = followUp ? followUp.input.userMessage : runRequest.input.userMessage;
  try {
    // A client UUID is also the message primary key. Recover an acknowledgement lost in transit.
    if (requestId && !retryMessageId) {
      const client = await createClient();
      const { data: prior, error } = await client.from("ai_conversation_messages")
        .select("id,conversation_id,content,status").eq("user_id", userId).eq("role", "user").eq("id", requestId).maybeSingle();
      if (error) throw error;
      if (prior) {
        if (prior.content !== userMessageContent || (conversationId && conversationId !== prior.conversation_id))
          return jsonError(409, "message_mismatch", "Start a new message for a different question.");
        conversationId = prior.conversation_id;
        retryMessageId = requestId;
      }
    }
    if (conversationId) {
      const { data: conversation, error } = await (await createClient()).from("ai_conversations")
        .select("id,partner_role,idea_id")
        .eq("id", conversationId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (!conversation) return jsonError(404, "conversation_not_found", "This conversation could not be found.");
      if (partnerRoleFromStoredId(conversation.partner_role) !== requestRole) return jsonError(409, "conversation_partner_mismatch", "Reopen this conversation from its original history entry.");
      if (linkedIdeaId && conversation.idea_id !== linkedIdeaId) return jsonError(409, "conversation_note_mismatch", "This conversation belongs to a different note. Start a new AI Partner chat for this note.");
      if (notesContextMarker) {
        const { data: scopeMessage, error: scopeError } = await (await createClient()).from("ai_conversation_messages")
          .select("content")
          .eq("conversation_id", conversationId)
          .eq("user_id", userId)
          .eq("kind", "idea")
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (scopeError) throw scopeError;
        const legacySelectedNote = Boolean(linkedIdeaId && conversation.idea_id === linkedIdeaId && followUp?.notesContextKey?.startsWith("selected-note-"));
        if (scopeMessage?.content !== notesContextMarker && !legacySelectedNote) {
          return jsonError(409, "conversation_context_mismatch", "This conversation was started with a different context scope. Start a new AI Partner chat for Workspace Notes.");
        }
      }
    } else {
      const supabase = await createClient();
      const { data: conversation, error } = await supabase.from("ai_conversations").insert({
        user_id: userId,
        title: titleFromIdea(idea),
        partner_role: partnerRoleToStoredId(requestRole),
        ...(linkedIdeaId ? { idea_id: linkedIdeaId } : {}),
      }).select("id").single();
      if (error) throw error;
      conversationId = conversation.id;
      createdConversation = true;
    }

    const supabase = await createClient();
    if (retryMessageId) {
      const { data: message, error } = await supabase.from("ai_conversation_messages")
        .select("id,role,status,content")
        .eq("id", retryMessageId)
        .eq("conversation_id", conversationId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (!message || message.role !== "user" || message.content !== userMessageContent)
        return jsonError(409, "message_not_retryable", "This AI request is not available for retry.");
      if (requestId && (message.status === "completed" || message.status === "save_failed")) {
        const { data: reply, error: readError } = await supabase.from("ai_conversation_messages")
          .select("content,metadata,kind").eq("user_id", userId).eq("conversation_id", conversationId)
          .eq("reply_to_message_id", message.id).eq("role", "assistant").maybeSingle();
        if (readError) throw readError;
        if (reply && reply.kind === (followUp || firstChat || spreadsheetRequest || writingIntent ? "follow_up" : "structured_response")) {
          return NextResponse.json({ partnerRole: requestRole, role: requestRole, conversationId, userMessageId: message.id,
            contextReceipt: reply.metadata?.workspaceContextReceipt,
            ...(reply.metadata?.letter ? { letter: reply.metadata.letter } : {}),
            ...(reply.metadata?.wordDocument ? { wordDocument: reply.metadata.wordDocument } : {}),
            ...(reply.metadata?.slideDeck ? { slideDeck: reply.metadata.slideDeck } : {}),
            ...(reply.metadata?.dataAnalysis ? { dataAnalysis: reply.metadata.dataAnalysis } : {}),
            ...(reply.metadata?.emailDraft ? { emailDraft: reply.metadata.emailDraft } : {}),
            ...(reply.metadata?.spreadsheetPreview ? { spreadsheetPreview: reply.metadata.spreadsheetPreview } : {}),
            ...(reply.metadata?.spreadsheetArtifactReference ? { spreadsheetArtifactReference: reply.metadata.spreadsheetArtifactReference,
              spreadsheetConversationId: reply.metadata.spreadsheetArtifactReference.sourceConversationId } : {}),
            ...(reply.metadata?.proposal ? { proposal: reply.metadata.proposal } : {}),
            response: { summary: reply.content.slice(0, 5000), content: reply.content }, saved: true,
            ...(followUp || firstChat || spreadsheetRequest || writingIntent ? { answer: reply.content } : { result: reply.metadata?.structuredResponse }),
          }, { headers: { "Cache-Control": "no-store" } });
        }
      }
      if (message.status !== "failed" && message.status !== "save_failed")
        return jsonError(409, "message_not_retryable", "This message is already processing or completed. Reopen the conversation.");
      const { data: claimed, error: updateError } = await supabase.from("ai_conversation_messages")
        .update({ status: "pending" }).eq("id", message.id).eq("user_id", userId)
        .eq("conversation_id", conversationId).eq("status", message.status).select("id").maybeSingle();
      if (updateError) throw updateError;
      if (!claimed) return jsonError(409, "retry_in_progress", "This message is already being retried.");
      userMessageId = message.id;
    } else {
      if (createdConversation && followUp && !followUp.plannerChat) {
        const { error: ideaError } = await supabase.from("ai_conversation_messages").insert({
          conversation_id: conversationId,
          user_id: userId,
          role: "user",
          content: notesContextMarker ?? idea,
          kind: "idea",
          status: "completed",
          ...(followUp.notesChat ? { metadata: { notesContext: {
            scope: followUp.workspaceNotesScope ? "authorized-workspace-notes" : followUp.notesContextKey?.startsWith("selected-note-") ? "selected-note" : "current-view",
            noteIds: notesContextNoteIds,
          } } } : {}),
        });
        if (ideaError) throw ideaError;
      }
      const { data: message, error } = await supabase.from("ai_conversation_messages").insert({
        conversation_id: conversationId,
        user_id: userId,
        role: "user",
        ...(requestId ? { id: requestId } : {}),
        content: userMessageContent,
        kind: followUp || !createdConversation ? "follow_up" : "idea",
        status: "pending",
      }).select("id").single();
      if (error) throw error;
      userMessageId = message.id;
    }
  } catch (error) {
    const dbError = error as { code?: string; message?: string };
    if (createdConversation && conversationId) {
      const supabase = await createClient().catch(() => null);
      if (supabase) await supabase.from("ai_conversations").delete().eq("id", conversationId).eq("user_id", userId);
    }
    if (isMissingConversationSchema(dbError)) {
      return jsonError(503, "conversation_storage_unavailable", "Apply the AI conversation migration in Supabase before using live AI.");
    }
    console.error("ai.conversation.user_message_save.failed", { role: requestRole, code: dbError.code ?? null });
    return jsonError(503, "conversation_save_failed", "Your message could not be saved, so the AI request was not sent. Retry when storage is available.");
  }

  if (!conversationId || !userMessageId) {
    return jsonError(503, "conversation_save_failed", "Your message could not be saved, so the AI request was not sent.");
  }

  const supabase = await createClient();
  const feature = emailIntent ? "email" : slidesIntent ? "slides" : analysisIntent ? "analysis" : wordIntent ? "document"
    : spreadsheetRequest ? "spreadsheet" : original || photoNote ? "file" : followUp?.plannerChat ? "planner" : followUp?.notesChat ? "notes" : "chat";
  const refused = await refuseUsage(supabase, feature, () => consumeRateLimit(userId, requestLimitForAccount(userEmail)));
  if (refused) {
    await setUserMessageStatus(supabase, userId, userMessageId, "failed");
    return jsonError(refused.status, refused.code, refused.message + " Your question was saved.",
      refused.retryAfter ? { "Retry-After": String(refused.retryAfter) } : undefined, { conversationId, userMessageId, historySaved: true });
  }

  const startedAt = Date.now();
  try {
    if (openLetter) {
      // What the answer says is the user's decision. The card with its choices is shown again.
      const answer = { zh: "请先在下面的信件卡片里选择想怎么回，选好后马上起草。也可以直接告诉我你的意思，例如“写回信，说我需要更多时间”。",
        de: "Bitte wählen Sie zuerst unten in der Briefkarte, wie Sie antworten möchten. Danach wird sofort ein Entwurf geschrieben. Oder sagen Sie es direkt, zum Beispiel: „Schreib eine Antwort, dass ich mehr Zeit brauche.“",
        en: "First choose on the letter card below how you want to answer. The draft follows right away. Or tell me directly, for example: “Write a reply that I need more time.”" }[spreadsheetLanguage(question)];
      const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      const source = { id: openLetter.documentId, title: openLetter.documentTitle };
      const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", answer, {
        letter: openLetter, sourceDocumentId: source.id, sourceDocumentTitle: source.title, sourceDocumentIds: [source.id], sourceDocumentTitles: { [source.id]: source.title }, model: "aiask-registry", usage });
      return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: answer, content: answer }, answer, letter: openLetter, usage, model: "aiask-registry",
        conversationId, userMessageId, saved, documentContext: { documents: [source] } }, { headers: { "Cache-Control": "no-store" } });
    }
    if (homePreview && original && !writingIntent && !spreadsheetRequest && !introduction && asksAboutLetter(question)) {
      const reply = await readLetter({ supabase, userId, ids: originals, question, currentDate: clock.date, startedAt, signal: request.signal }).catch((error: unknown) => {
        // The ordinary reading is still possible after a quick failure.
        if (!(error instanceof AIProviderError) || request.signal.aborted || Date.now() - startedAt > 15_000 || [401, 402, 429].includes(error.status ?? 0)) throw error;
        console.warn("ai.letter.read_failed", { requestId: requestId ?? userMessageId });
        return null;
      });
      if (reply) {
        const { letter, sources } = reply;
        const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", reply.answer, {
          letter, documentEvidence: [reply.evidence], sourceDocumentId: letter.documentId, sourceDocumentTitle: letter.documentTitle,
          sourceDocumentIds: sources.map(source => source.id), sourceDocumentTitles: Object.fromEntries(sources.map(source => [source.id, source.title])),
          model: reply.model, usage: reply.usage,
        });
        console.info("ai.letter.completed", { requestId: requestId ?? userMessageId, deploymentCommit, files: sources.length, deadlines: letter.deadlines.length,
          replyNeeded: letter.reply.needed, saved, model: reply.model, ...reply.usage, durationMs: Date.now() - startedAt });
        return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: reply.answer.slice(0, 5000), content: reply.answer },
          answer: reply.answer, letter, usage: reply.usage, model: reply.model, conversationId, userMessageId, saved, documentContext: { documents: sources },
        }, { headers: { "Cache-Control": "no-store" } });
      }
    }
    // "Make the chart a line chart" changes the file that shows it, and is no new analysis.
    const inFile = analysisIntent === "analyse" && Boolean(requestedConversationId) && !original && restylesChart(question)
      && await newestFileHasChart({ supabase, userId, conversationId, continued: true });
    const analyses = inFile ? null : analysisIntent;
    // Without a named format, only a conversation that already has a document or an email can continue it.
    const continues = Boolean(wordChat && requestedConversationId && !original && !introduction && !analyses &&
      calculateArithmeticQuestion(question) === null && !/\b(?:excel|xlsx|spreadsheet|workbook|arbeitsmappe)\b|工作簿/iu.test(question));
    const emailReply = emailIntent || (continues && !wordIntent && !slidesIntent)
      ? await answerEmailRequest({ supabase, userId, question: letterQuestion, intent: emailIntent, conversationId, continued: Boolean(requestedConversationId),
        requestMessageId: userMessageId, access: access === true, originals, now, currentDate: clock.date, startedAt, signal: request.signal, ...(letterReply ? { letterId } : {}) })
      : null;
    if (emailReply) {
      setUsageFeature("email");
      const { snapshot, sourceDocuments } = emailReply;
      const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", emailReply.answer, {
        ...(snapshot ? { emailDraft: snapshot } : {}),
        ...(sourceDocuments.length ? { sourceDocumentId: sourceDocuments.at(-1)!.id, sourceDocumentTitle: sourceDocuments.at(-1)!.title,
          sourceDocumentIds: sourceDocuments.map(source => source.id), sourceDocumentTitles: Object.fromEntries(sourceDocuments.map(source => [source.id, source.title])) } : { generalChat: true }),
        model: emailReply.model, usage: emailReply.usage,
      });
      console.info("ai.email.completed", { requestId: requestId ?? userMessageId, deploymentCommit, intent: emailIntent ?? "continued",
        version: snapshot?.draft.version ?? null, saved, model: emailReply.model, ...emailReply.usage, durationMs: Date.now() - startedAt });
      if (!saved && snapshot) return jsonError(503, "email_save_failed", "The email draft could not be saved. Retry to write it again.",
        undefined, { conversationId, userMessageId, historySaved: true });
      return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: emailReply.answer.slice(0, 5000), content: emailReply.answer },
        answer: emailReply.answer, ...(snapshot ? { emailDraft: snapshot } : {}), usage: emailReply.usage, model: emailReply.model,
        conversationId, userMessageId, saved, ...(sourceDocuments.length ? { documentContext: { documents: sourceDocuments } } : {}),
      }, { headers: { "Cache-Control": "no-store" } });
    }
    const slidesReply = slidesIntent || (continues && !wordIntent)
      ? await answerSlidesRequest({ supabase, userId, question, intent: slidesIntent, conversationId, continued: Boolean(requestedConversationId),
        requestMessageId: userMessageId, access: access === true, originals, now, currentDate: clock.date, startedAt, signal: request.signal })
      : null;
    if (slidesReply) {
      setUsageFeature("slides");
      const { snapshot, bytes, sourceDocuments } = slidesReply;
      const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", slidesReply.answer, {
        ...(snapshot ? { slideDeck: snapshot } : {}),
        ...(sourceDocuments.length ? { sourceDocumentId: sourceDocuments.at(-1)!.id, sourceDocumentTitle: sourceDocuments.at(-1)!.title,
          sourceDocumentIds: sourceDocuments.map(source => source.id), sourceDocumentTitles: Object.fromEntries(sourceDocuments.map(source => [source.id, source.title])) } : { generalChat: true }),
        model: slidesReply.model, usage: slidesReply.usage,
      });
      console.info("ai.slides.completed", { requestId: requestId ?? userMessageId, deploymentCommit, intent: slidesIntent ?? "continued",
        version: snapshot?.artifact.version ?? null, slides: snapshot?.content.slides.length ?? 0, created: Boolean(bytes),
        unmet: snapshot?.requirements.filter(item => item.status === "unmet").length ?? 0, saved, model: slidesReply.model, ...slidesReply.usage, durationMs: Date.now() - startedAt });
      if (!saved && snapshot) return jsonError(503, "slides_save_failed", "The presentation could not be saved. Retry to create it again.",
        undefined, { conversationId, userMessageId, historySaved: true });
      if (snapshot && bytes) {
        try { await saveGeneratedSlides(supabase, userId, snapshot, bytes); }
        catch (error) {
          // The conversation already holds this presentation. Files saves it the next time it opens.
          console.warn("generated_files.save_deferred", { requestId: requestId ?? userMessageId, code: (error as { code?: string })?.code ?? null });
        }
      }
      return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: slidesReply.answer.slice(0, 5000), content: slidesReply.answer },
        answer: slidesReply.answer, ...(snapshot ? { slideDeck: snapshot } : {}), usage: slidesReply.usage, model: slidesReply.model,
        conversationId, userMessageId, saved, ...(sourceDocuments.length ? { documentContext: { documents: sourceDocuments } } : {}),
      }, { headers: { "Cache-Control": "no-store" } });
    }
    const analysisReply = analyses || (continues && !wordIntent && !slidesIntent && !emailIntent)
      ? await answerAnalysisRequest({ supabase, userId, question, intent: analyses, conversationId, continued: Boolean(requestedConversationId),
        requestMessageId: userMessageId, access: access === true, originals, now, currentDate: clock.date, startedAt, signal: request.signal })
      : null;
    if (analysisReply) {
      setUsageFeature("analysis");
      const { snapshot, sourceDocuments } = analysisReply;
      const ids = snapshot?.sourceDocumentIds ?? [];
      const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", analysisReply.answer, {
        ...(snapshot ? { dataAnalysis: snapshot } : {}),
        ...(ids.length ? { sourceDocumentIds: ids, ...(sourceDocuments.length ? { sourceDocumentId: sourceDocuments.at(-1)!.id, sourceDocumentTitle: sourceDocuments.at(-1)!.title, sourceDocumentTitles: Object.fromEntries(sourceDocuments.map(source => [source.id, source.title])) } : {}) }
          : { generalChat: true }),
        model: analysisReply.model, usage: analysisReply.usage,
      });
      console.info("ai.analysis.completed", { requestId: requestId ?? userMessageId, deploymentCommit, intent: analysisIntent ?? "continued", source: snapshot?.source.kind ?? null,
        charts: snapshot?.charts.length ?? 0, saved, model: analysisReply.model, ...analysisReply.usage, durationMs: Date.now() - startedAt });
      if (!saved && snapshot) return jsonError(503, "analysis_save_failed", "The analysis could not be saved. Retry to run it again.",
        undefined, { conversationId, userMessageId, historySaved: true });
      return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: analysisReply.answer.slice(0, 5000), content: analysisReply.answer },
        answer: analysisReply.answer, ...(snapshot ? { dataAnalysis: snapshot } : {}), usage: analysisReply.usage, model: analysisReply.model,
        conversationId, userMessageId, saved, ...(sourceDocuments.length ? { documentContext: { documents: sourceDocuments } } : {}),
      }, { headers: { "Cache-Control": "no-store" } });
    }
    const wordReply = wordIntent || continues
      ? await answerWordRequest({ supabase, userId, question: letterQuestion, intent: wordIntent, ...(documentFormat ? { format: documentFormat } : {}), conversationId, continued: Boolean(requestedConversationId),
        requestMessageId: userMessageId, access: access === true, originals, now, currentDate: clock.date, startedAt, signal: request.signal, ...(letterReply ? { letterId } : {}) })
      : null;
    if (wordReply) {
      setUsageFeature("document");
      const { snapshot, bytes, sourceDocuments } = wordReply;
      const saved = await saveAssistantMessage(supabase, userId, conversationId, userMessageId, "follow_up", wordReply.answer, {
        ...(snapshot ? { wordDocument: snapshot } : {}),
        ...(sourceDocuments.length ? { sourceDocumentId: sourceDocuments.at(-1)!.id, sourceDocumentTitle: sourceDocuments.at(-1)!.title,
          sourceDocumentIds: sourceDocuments.map(source => source.id), sourceDocumentTitles: Object.fromEntries(sourceDocuments.map(source => [source.id, source.title])) } : { generalChat: true }),
        model: wordReply.model, usage: wordReply.usage,
      });
      console.info("ai.word.completed", { requestId: requestId ?? userMessageId, deploymentCommit, intent: wordIntent ?? "continued", format: snapshot?.format ?? "docx",
        version: snapshot?.artifact.version ?? null, blocks: snapshot?.content.blocks.length ?? 0, created: Boolean(bytes),
        unmet: snapshot?.requirements.filter(item => item.status === "unmet").length ?? 0, saved, model: wordReply.model, ...wordReply.usage, durationMs: Date.now() - startedAt });
      if (!saved && snapshot) return jsonError(503, "word_save_failed", "The document could not be saved. Retry to create it again.",
        undefined, { conversationId, userMessageId, historySaved: true });
      if (snapshot && bytes) {
        try { await saveGeneratedWord(supabase, userId, snapshot, bytes); }
        catch (error) {
          // The conversation already holds this document. Files saves it the next time it opens.
          console.warn("generated_files.save_deferred", { requestId: requestId ?? userMessageId, code: (error as { code?: string })?.code ?? null });
        }
      }
      return NextResponse.json({ partnerRole: requestRole, role: requestRole, response: { summary: wordReply.answer.slice(0, 5000), content: wordReply.answer },
        answer: wordReply.answer, ...(snapshot ? { wordDocument: snapshot } : {}), usage: wordReply.usage, model: wordReply.model,
        conversationId, userMessageId, saved, ...(sourceDocuments.length ? { documentContext: { documents: sourceDocuments } } : {}),
      }, { headers: { "Cache-Control": "no-store" } });
    }
    const arithmeticResult = !original && spreadsheetIntent === null ? calculateArithmeticQuestion(question) : null;
    const overview = spreadsheetIntent === "capability" || arithmeticResult !== null ? undefined : introduction ??
      ((automatic || spreadsheetIntent !== null) ? undefined : await classifyOverview(userMessageContent, request.signal));
    const localReply = spreadsheetIntent === "capability" ? { answer: spreadsheetCapabilityText(question), model: "aiask-registry",
      plannerChange: undefined, notesActions: [], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      : arithmeticResult !== null ? { answer: /[\p{Script=Han}]/u.test(question) ? `计算结果：${arithmeticResult}`
        : /\b(?:der|die|das|und|bitte|was|wie)\b|[äöüß]/iu.test(question) ? `Das Ergebnis ist ${arithmeticResult}.`
          : `The result is ${arithmeticResult}.`, model: "aiask-calculator", plannerChange: undefined, notesActions: [],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      : overview ? { result: overview, answer: overview.perspective, model: "aiask-registry",
        plannerChange: undefined, notesActions: [], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } : null;
    // Keep the first user message as the history anchor. Natural replies use
    // the existing prose contract, with no synthetic user turn or role template.
    const exchange: Extract<AIASKRunRequest, { kind: "follow_up" }> | null = followUp ?? (firstChat || spreadsheetIntent !== null ? {
      kind: "follow_up", input: runRequest.input, originalIdea: userMessageContent, perspectiveContext: "", history: [],
    } : null);
    if (exchange) {
      if (spreadsheetIntent && spreadsheetIntent !== "capability") console.info("ai.spreadsheet.lifecycle", {
        requestId: requestId ?? userMessageId, deploymentCommit, stage: "intent_classified", resolvedIntent: spreadsheetIntent,
        artifactId: null, artifactVersion: null, worksheet: null,
        operation: parsedSpreadsheetPlans[0]?.kind ?? (referencesPreviousSpreadsheetArtifact(question) ? "artifact_reference" : "document_or_export"),
        validation: "not_started", persistence: "not_started",
      });
      let persistentDocuments: PersistedDocumentAnalysis[] = [];
      const { data: storedMessages, error: historyError } = localReply || firstChat || automatic || (lookup && lookup !== "reminder") ? { data: [], error: null } : await supabase.from("ai_conversation_messages")
        .select("id,reply_to_message_id,created_at,role,content,status,kind,metadata")
        .eq("conversation_id", conversationId)
        .eq("user_id", userId)
        .in("status", ["completed", "pending"])
        .order("created_at", { ascending: false })
        .limit(spreadsheetRequest || documentReferenceRequest || original || refersToPicture(question) ? 16 : 12);
      if (historyError) throw historyError;
      // Files that were attached together stay together for a later question about them.
      const newestSource = (storedMessages ?? []).find(message => message.role === "assistant" && typeof message.metadata?.sourceDocumentId === "string");
      const together: string[] = Array.isArray(newestSource?.metadata?.sourceDocumentIds)
        ? newestSource.metadata.sourceDocumentIds.filter((id: unknown): id is string => typeof id === "string" && UUID_PATTERN.test(id)).slice(0, 6)
        : newestSource ? [newestSource.metadata.sourceDocumentId].filter((id: string) => UUID_PATTERN.test(id)) : [];
      const again = !original && access === true && ordinary && !selectedIdeaId && !localReply && together.length > 1 &&
        (spreadsheetIntent === "document" || (spreadsheetIntent === null && (documentReferenceRequest || refersToAttached(question) || requestedDocumentFields(question).length > 0)));
      // One picture is read again when the message names it: the earlier answer rarely says everything about it.
      const pictureAgain = !original && access === true && ordinary && !selectedIdeaId && !localReply && together.length === 1 &&
        spreadsheetIntent === null && refersToPicture(question) && !requestedDocumentFields(question).length;
      let attached = originals.length > 1 ? originals : again || pictureAgain ? together : [];
      let attachedSources: SourceReference[] = [];
      // The context receipt describes access, not whether the assistant's answer
      // contains an exportable table. Keep that answer available to the exporter.
      const spreadsheetMessages = spreadsheetRequest ? (storedMessages ?? []).filter(message => message.role === "assistant" &&
        message.status === "completed" && typeof message.content === "string" && message.content.trim()) : [];
      const makesNewWorkbook = spreadsheetIntent === "document" || spreadsheetIntent === "create";
      const artifactReference = !makesNewWorkbook && referencesPreviousSpreadsheetArtifact(question);
      const artifactFactQuestion = !makesNewWorkbook && Boolean(access === true && exchange.input.conversationId && requestedDocumentFields(question).length > 0);
      const genericFileFollowUp = /^(?:please\s+)?(?:generate|create|make|prepare|download|export|give\s+me)\s+(?:(?:the|a|an|new|updated|modified|final)\s+)*(?:excel|xlsx|spreadsheet|workbook|file)(?:\s+file)?[.!?\s]*$/iu.test(question) ||
        /^(?:请|帮我|麻烦)?(?:重新)?(?:生成|创建|给我|导出|下载)(?:一下|一个|一份|新的|更新后的|修改后的)*(?:excel|xlsx|表格|工作簿|文件)(?:文件)?[。！？\s]*$/iu.test(question) ||
        /^(?:bitte\s+)?(?:erstelle|generiere|exportiere|lade|gib\s+mir)\s+(?:(?:die|eine|neue|aktualisierte)\s+)*(?:excel|xlsx|tabelle|arbeitsmappe|datei)(?:\s+datei)?[.!?\s]*$/iu.test(question);
      const explicitlyNewWorkbook = /\b(?:new|blank|empty|template|neue[nrs]?|leer[e]?)\b|空白|模板|新的|新建/iu.test(question);
      const genericCreateFollowUp = spreadsheetIntent === "create" && genericFileFollowUp && !explicitlyNewWorkbook;
      if ((artifactReference || artifactFactQuestion || spreadsheetIntent === "modify" || spreadsheetIntent === "export") && access !== true) {
        await setUserMessageStatus(supabase, userId, userMessageId, "failed");
        return jsonError(403, "access_required", "Enable AI Data Access in Settings to use or modify a saved workbook.", undefined,
          { conversationId, userMessageId, historySaved: true });
      }
      let persistentArtifact: Awaited<ReturnType<typeof loadPersistentSpreadsheetArtifact>> = null;
      if ((!makesNewWorkbook && (spreadsheetRequest || artifactReference || artifactFactQuestion)) || genericCreateFollowUp) {
        try {
          persistentArtifact = await loadPersistentSpreadsheetArtifact(supabase, userId, conversationId,
            question, { crossConversation: artifactReference, timeZone: zone });
          console.info("ai.spreadsheet.lifecycle", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "artifact_lookup",
            resolvedIntent: spreadsheetIntent, artifactId: persistentArtifact?.artifact.id ?? null,
            artifactVersion: persistentArtifact?.artifact.version ?? null, worksheetCount: persistentArtifact?.artifact.worksheetNames.length ?? 0,
            operation: artifactReference ? "cross_conversation_lookup" : "conversation_lookup",
            validation: persistentArtifact ? "owner_verified" : "not_found", persistence: "read_only" });
        } catch (error) {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          if (error instanceof PersistentDocumentContextError)
            return jsonError(error.status, error.code, error.message, undefined, { conversationId, userMessageId, historySaved: true });
          throw error;
        }
      }
      let resolvedSpreadsheetIntent = spreadsheetIntent;
      if (genericCreateFollowUp && persistentArtifact) resolvedSpreadsheetIntent = "export";
      if (persistentArtifact && resolvedSpreadsheetIntent === "export" && access !== true) {
        await setUserMessageStatus(supabase, userId, userMessageId, "failed");
        return jsonError(403, "access_required", "Enable AI Data Access in Settings to retrieve a saved workbook.", undefined,
          { conversationId, userMessageId, historySaved: true });
      }
      const savedSpreadsheetMessage = spreadsheetMessages.find(message => validateExistingWorkbook(message.metadata?.spreadsheetExport));
      const savedSpreadsheetSnapshot = persistentArtifact?.snapshot ??
        (validateExistingWorkbook(savedSpreadsheetMessage?.metadata?.spreadsheetExport) ? savedSpreadsheetMessage.metadata.spreadsheetExport : null);
      if (persistentArtifact && !spreadsheetRequest) {
        exchange.perspectiveContext = [exchange.perspectiveContext, trustedSpreadsheetArtifactText(persistentArtifact.snapshot)]
          .filter(Boolean).join("\n").slice(0, 10_000);
      }
      const tableSourceMessage = resolvedSpreadsheetIntent === "export" || resolvedSpreadsheetIntent === "modify" || resolvedSpreadsheetIntent === "document"
        ? spreadsheetMessages.find(message => buildConversationTableExport(message.content, now, spreadsheetLanguage(question)) ||
          (typeof message.metadata?.structuredResponse?.perspective === "string" &&
            buildConversationTableExport(message.metadata.structuredResponse.perspective, now, spreadsheetLanguage(question))))
        : undefined;
      const spreadsheetSourceMessage = tableSourceMessage;
      const tableSourceIds = spreadsheetSourceMessage ? [spreadsheetSourceMessage.metadata?.sourceDocumentId,
        ...(Array.isArray(spreadsheetSourceMessage.metadata?.sourceDocumentIds) ? spreadsheetSourceMessage.metadata.sourceDocumentIds : [])]
        .filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)) : [];
      const tableSnapshot = spreadsheetSourceMessage ? buildConversationTableExport(spreadsheetSourceMessage.content, now,
        spreadsheetLanguage(question), tableSourceIds) ??
        (typeof spreadsheetSourceMessage.metadata?.structuredResponse?.perspective === "string"
          ? buildConversationTableExport(spreadsheetSourceMessage.metadata.structuredResponse.perspective, now,
            spreadsheetLanguage(question), tableSourceIds) : null) : null;
      const savedHasData = Boolean(savedSpreadsheetSnapshot && (
        savedSpreadsheetSnapshot.kind === "table" ? savedSpreadsheetSnapshot.table?.rows.length :
          savedSpreadsheetSnapshot.kind === "invoice" || !savedSpreadsheetSnapshot.kind ? savedSpreadsheetSnapshot.lineItems.length || savedSpreadsheetSnapshot.records.length :
            savedSpreadsheetSnapshot.workbook?.rows.some((row: Array<string | number | null>) =>
              row.some((value: string | number | null) => value !== null && value !== ""))));
      // "Put this into Excel" right after a file was discussed means that file, unless a table about it is already there.
      const discussedFile = (storedMessages ?? []).find(message => message.role === "assistant" && typeof message.metadata?.sourceDocumentId === "string" &&
        !message.metadata.spreadsheetExport && !message.metadata.spreadsheetArtifactReference);
      const discussedId: string | undefined = discussedFile?.metadata?.sourceDocumentId;
      const fromDiscussedFile = Boolean(resolvedSpreadsheetIntent === "export" && wantsEarlierContent && !original && ordinary && !selectedIdeaId && discussedId &&
        (!savedHasData || !savedSpreadsheetSnapshot?.sourceDocumentIds.includes(discussedId)) &&
        (!savedHasData || !savedSpreadsheetSnapshot?.artifact?.createdAt || discussedFile!.created_at > savedSpreadsheetSnapshot.artifact.createdAt) &&
        !(tableSourceMessage && (tableSourceIds.includes(discussedId) || tableSourceMessage.created_at > discussedFile!.created_at)));
      if (fromDiscussedFile) {
        resolvedSpreadsheetIntent = "document";
        if (together.length > 1) attached = together;
      }
      if (spreadsheetRequest) orchestrationTrace.mark("evidence_selection", "passed", {
        category: "spreadsheet", sourceCount: tableSnapshot ? tableSourceIds.length + 1 : persistentArtifact ? 1 : 0 });
      const retrievingSavedArtifact = resolvedSpreadsheetIntent === "export" && (persistentArtifact || savedSpreadsheetDownload);
      const needsStoredDocument = Boolean(!attached.length && !retrievingSavedArtifact && resolvedSpreadsheetIntent !== "modify" && resolvedSpreadsheetIntent !== "create" && ordinary && !selectedIdeaId && !original &&
        (documentReferenceRequest || resolvedSpreadsheetIntent === "document" ||
          (access === true && exchange.input.conversationId && requestedDocumentFields(question).length > 0)));
      const needsRelatedDocumentEvidence = Boolean(!attached.length && !retrievingSavedArtifact && resolvedSpreadsheetIntent !== "modify" &&
        exchange.input.conversationId && ordinary && !selectedIdeaId && original && access === true);
      if (needsStoredDocument && access !== true) {
        await setUserMessageStatus(supabase, userId, userMessageId, "failed");
        return jsonError(403, "access_required", "Enable AI Data Access in Settings to use a previously analyzed private document.", undefined,
          { conversationId, userMessageId, historySaved: true });
      }
      if (needsStoredDocument || needsRelatedDocumentEvidence) {
        try {
          let restored = exchange.input.conversationId
            ? await loadPersistentDocumentContext(supabase, userId, exchange.input.conversationId, question,
              { includeRecent: !original && (fromDiscussedFile || needsRelatedDocumentEvidence || requestedDocumentFields(question).length > 0), ...(original ? { selectedDocumentId: original } : {}) })
            : { referenced: false, documents: [] as PersistedDocumentAnalysis[] };
          if (!restored.referenced && !original && referencesRecentDocument(question)) {
            restored = await loadPersistentDocumentContext(supabase, userId, null, question, { crossConversation: true });
          }
          persistentDocuments = restored.documents;
          if (resolvedSpreadsheetIntent === "document" && !restored.referenced && !original) {
            await setUserMessageStatus(supabase, userId, userMessageId, "failed");
            return jsonError(409, "document_context_required", "Select the invoice or receipt in Files so AIASK can read its authorized original and create the spreadsheet.", undefined,
              { conversationId, userMessageId, historySaved: true });
          }
          if (persistentDocuments.length && !original) {
            // Re-read the owner-verified source only when the user's question
            // requires fields that the saved analysis did not contain. This is
            // bounded and consent-gated; the same private source is not uploaded again.
            const refreshed: PersistedDocumentAnalysis[] = [];
            for (const document of persistentDocuments.slice(0, 2)) {
              const missingFields = documentFieldsMissing(question, document);
              if (!missingFields.length && !documentLineItemsNeedReanalysis(document.lineItems)) continue;
              try {
                const checked = await analyzeDocumentWithVerification(supabase, userId, document.id,
                  "Re-read the original and extract visible invoice or receipt fields requested by the user. Also verify each line's quantity, unit price and printed amount against the source. Mark unreadable or absent fields as unknown; do not infer missing values.",
                  exchange.input.context, [], false, true, { prior: document, title: document.title, fileName: document.fileName });
                if (!checked.document) throw new Error("Document reanalysis did not return verified evidence.");
                refreshed.push(missingFields.length ? mergeDocumentEvidence(checked.document, {
                  summary: checked.document.summary, fields: checked.document.fields, lineItems: checked.document.lineItems,
                  risks: checked.document.risks, coverage: checked.document.coverage, fieldStates: checked.document.fieldStates,
                  fieldReferences: checked.document.fieldReferences, sourceVersion: checked.document.sourceVersion,
                }, missingFields) : checked.document);
              } catch (error) {
                // For a workbook, what was already read is enough. Lost access still stops it.
                if (resolvedSpreadsheetIntent === "document" && !(error instanceof DocumentError && [403, 404, 409].includes(error.status)) &&
                    (document.lineItems.length || Object.keys(document.fields).length)) continue;
                console.warn("ai.document_context.original_reread_failed", {
                  requestId: requestId ?? userMessageId, conversationId,
                  selectedSources: persistentDocuments.length, retrievalStatus: "original_unavailable",
                });
                await setUserMessageStatus(supabase, userId, userMessageId, "failed");
                return jsonError(503, "document_data_incomplete", "The saved document analysis was missing requested details, and its private original could not be re-read. Reopen the document and retry.", undefined,
                  { conversationId, userMessageId, historySaved: true });
              }
            }
            const refreshedById = new Map(refreshed.map(document => [document.id, document]));
            persistentDocuments = persistentDocuments.map(document => refreshedById.get(document.id) ?? document);
            exchange.perspectiveContext = trustedDocumentContextText(persistentDocuments);
          }
          if (persistentDocuments.length && original) {
            exchange.perspectiveContext = trustedDocumentContextText(persistentDocuments);
            exchange.input.context = { ...exchange.input.context, priorDocumentEvidence: exchange.perspectiveContext };
          }
          console.info("ai.document_context.retrieved", {
            requestId: requestId ?? userMessageId,
            conversationId,
            sourceCategories: persistentDocuments.length ? ["saved_document_analysis", ...(persistentDocuments.some(document => document.evidenceStatus === "fresh-source-read") ? ["private_original_reread"] : [])] : [],
            documentCount: persistentDocuments.length,
            retrievalStatus: persistentDocuments.length ? "ready" : "empty",
            retrievalScope: needsRelatedDocumentEvidence ? "active_document_relation" : "intent_selected",
            savedAnalysisUsed: persistentDocuments.some(document => document.evidenceStatus !== "fresh-source-read"),
            privateOriginalReread: persistentDocuments.filter(document => document.evidenceStatus === "fresh-source-read").length,
          });
        } catch (error) {
          console.warn("ai.document_context.retrieval_failed", {
            requestId: requestId ?? userMessageId, conversationId,
            retrievalStatus: error instanceof PersistentDocumentContextError ? error.code : "context_unavailable",
          });
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          if (error instanceof PersistentDocumentContextError) {
            return jsonError(error.status, error.code, error.message, undefined, { conversationId, userMessageId, historySaved: true });
          }
          throw error;
        }
      }
      let spreadsheetSnapshot: SpreadsheetExportSnapshot | null = null;
      let spreadsheetBytes: Buffer | undefined;
      let spreadsheetModel: string | undefined;
      let spreadsheetUsage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } | undefined;
      let spreadsheetArtifactRef: SpreadsheetArtifactReference | undefined;
      let documentTranslation: ReturnType<typeof documentTranslationPlan> = null;
      if (resolvedSpreadsheetIntent === "document" && attached.length) {
        const prepared = await Promise.all(attached.map(id => prepareDirectSpreadsheetSource(supabase, userId, id, question,
          exchange.input.context, undefined, { now })));
        persistentDocuments = prepared.map(item => item.document);
        spreadsheetModel = prepared.find(item => item.model)?.model;
        const total = (key: "inputTokens" | "outputTokens" | "totalTokens") => prepared.reduce<number | null>((sum, item) => {
          const value = item.usage ? item.usage[key] : 0;
          return sum === null || value === null ? null : sum + value;
        }, 0);
        spreadsheetUsage = { inputTokens: total("inputTokens"), outputTokens: total("outputTokens"), totalTokens: total("totalTokens") };
        exchange.perspectiveContext = trustedDocumentContextText(persistentDocuments);
      }
      // An explicitly selected source is the primary evidence for direct Excel
      // conversion. A prior analysis is optional; missing fields cause one
      // bounded, owner-verified Vision-First reread of the original.
      if (resolvedSpreadsheetIntent === "document" && original && !attached.length) {
        const selected = persistentDocuments.find(document => document.id === original);
        const evidenceStarted = Date.now();
        console.info("ai.document_spreadsheet.stage", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "evidence_acquisition",
          selectedDocumentCount: 1, authorization: access === true ? "granted" : "required" });
        try {
          const prepared = await prepareDirectSpreadsheetSource(supabase, userId, original, question,
            exchange.input.context, selected, { now });
          persistentDocuments = [prepared.document];
          if (prepared.reanalyzed) {
            spreadsheetModel = prepared.model;
            spreadsheetUsage = prepared.usage;
          }
          console.info("ai.document_spreadsheet.stage", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "evidence_acquired",
            sourceRetrieval: prepared.reanalyzed ? "owner_verified_original" : "saved_evidence_reused",
            visionExtraction: prepared.reanalyzed ? "completed" : "not_needed",
            validatedFieldCount: Object.keys(prepared.document.fields).length, lineItemCount: prepared.document.lineItems.length,
            durationMs: Date.now() - evidenceStarted });
        } catch (error) {
          console.warn("ai.document_spreadsheet.stage", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "evidence_acquisition",
            status: "failed", errorCategory: error instanceof DocumentError ? `document_http_${error.status}` : "evidence_failure",
            durationMs: Date.now() - evidenceStarted });
          throw error;
        }
        exchange.perspectiveContext = trustedDocumentContextText(persistentDocuments);
        exchange.input.context = { ...exchange.input.context, priorDocumentEvidence: exchange.perspectiveContext };
      }
      const createFromText = async (text: string, documentIds: string[]) => {
        const generated = await createWorkbookFromRequest(question, userMessageId, now, { signal: request.signal, source: { text, documentIds } });
        spreadsheetSnapshot = generated.snapshot;
        spreadsheetBytes = generated.bytes;
        const previous = spreadsheetUsage;
        const total = (key: "inputTokens" | "outputTokens" | "totalTokens") => !previous ? generated.usage[key]
          : previous[key] === null || generated.usage[key] === null ? null : previous[key] + generated.usage[key];
        spreadsheetModel = generated.model;
        spreadsheetUsage = { inputTokens: total("inputTokens"), outputTokens: total("outputTokens"), totalTokens: total("totalTokens") };
      };
      const freshDocumentSource = persistentDocuments.some(document => document.evidenceStatus === "fresh-source-read");
      if (resolvedSpreadsheetIntent === "create") {
        const generated = await createWorkbookFromRequest(question, userMessageId, now, { signal: request.signal });
        spreadsheetSnapshot = generated.snapshot;
        spreadsheetBytes = generated.bytes;
        spreadsheetModel = generated.model;
        spreadsheetUsage = generated.usage;
      } else if (resolvedSpreadsheetIntent === "document") {
        spreadsheetSnapshot = (attached.length ? buildInvoiceBatch : buildInvoiceExport)(persistentDocuments, now, spreadsheetLanguage(question));
        // Not an invoice or receipt: use the table already made from it, or put what was read into a table.
        if (!spreadsheetSnapshot && persistentDocuments.length) {
          const ids = persistentDocuments.map(document => document.id);
          if (tableSnapshot && tableSourceIds.some(id => ids.includes(id))) spreadsheetSnapshot = tableSnapshot;
          else {
            const text = persistentDocuments.map(document => [document.title, document.summary,
              ...Object.entries(document.fields).map(([field, content]) => `${field}: ${content}`),
              ...document.lineItems.map(item => Object.values(item).filter(Boolean).join(" | "))].filter(Boolean).join("\n")).join("\n\n");
            if (persistentDocuments.some(document => document.summary.trim() || Object.keys(document.fields).length)) await createFromText(text, ids);
          }
        }
        documentTranslation = spreadsheetSnapshot?.kind === "invoice" ? documentTranslationPlan(question) : null;
        if (spreadsheetSnapshot && documentTranslation) {
          try {
            spreadsheetSnapshot = await executeSpreadsheetEdits(spreadsheetSnapshot, [documentTranslation], async (rows, language) => {
              const translated = await translateProductRows(rows, language, request.signal);
              const previous = spreadsheetUsage;
              const total = (key: "inputTokens" | "outputTokens" | "totalTokens") => !previous ? translated.usage[key]
                : previous[key] === null || translated.usage[key] === null ? null : previous[key] + translated.usage[key];
              spreadsheetModel = translated.model;
              spreadsheetUsage = { inputTokens: total("inputTokens"), outputTokens: total("outputTokens"), totalTokens: total("totalTokens") };
              return translated.values;
            });
          } catch (error) {
            // Never return the workbook without the requested column as if it were complete.
            if (!(error instanceof SpreadsheetEditError)) throw error;
            await setUserMessageStatus(supabase, userId, userMessageId, "failed");
            return jsonError(422, "spreadsheet_edit_invalid", error.message, undefined,
              { conversationId, userMessageId, historySaved: true });
          }
        }
      } else if (resolvedSpreadsheetIntent === "export") {
        if (savedSpreadsheetDownload && !persistentArtifact) {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(404, "spreadsheet_artifact_required", "I couldn't find that saved workbook. Open the conversation where it was created or name the workbook to retrieve.",
            undefined, { conversationId, userMessageId, historySaved: true });
        }
        const tableIsNewer = Boolean(tableSourceMessage?.created_at && savedSpreadsheetSnapshot?.artifact?.createdAt &&
          tableSourceMessage.created_at > savedSpreadsheetSnapshot.artifact.createdAt);
        const useConversationTable = !savedSpreadsheetDownload && tableSnapshot &&
          (!savedHasData || tableIsNewer);
        spreadsheetSnapshot = useConversationTable ? tableSnapshot : savedSpreadsheetSnapshot ??
          tableSnapshot ?? buildInvoiceExport(persistentDocuments, now, spreadsheetLanguage(question));
        // The content was discussed as plain text, so there is no table to copy yet.
        const discussed = spreadsheetMessages.find(message => !message.metadata?.spreadsheetExport && !message.metadata?.spreadsheetArtifactReference && message.content.trim().length >= 40);
        if (!spreadsheetSnapshot && wantsEarlierContent && discussed) await createFromText(discussed.content, []);
        if (persistentArtifact && spreadsheetSnapshot === persistentArtifact.snapshot) {
          spreadsheetArtifactRef = spreadsheetArtifactReference(persistentArtifact);
          console.info("ai.spreadsheet.lifecycle", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "artifact_resolved",
            resolvedIntent: "retrieve", artifactId: persistentArtifact.artifact.id, artifactVersion: persistentArtifact.artifact.version,
            worksheetCount: persistentArtifact.artifact.worksheetNames.length, operation: "download_existing", validation: "pending" });
        }
      } else if (resolvedSpreadsheetIntent === "modify") {
        const previous = persistentArtifact?.snapshot;
        if (!previous) {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(409, "spreadsheet_artifact_required", "Open the saved workbook in this conversation or ask for the previous workbook first.", undefined,
            { conversationId, userMessageId, historySaved: true });
        }
        let stage = "operation_planning";
        const editDiagnostic = { requestId: requestId ?? userMessageId, deploymentCommit, resolvedIntent: "modify",
          artifactId: previous.artifact?.id, artifactVersion: previous.artifact?.version,
          // Worksheet names can contain private text.
          worksheet: previous.workbook ? "custom" : previous.table ? "conversation_data" : "line_items" };
        try {
          const editPlans = parsedSpreadsheetPlans.length ? parsedSpreadsheetPlans : await planSpreadsheetOperations(question, previous, request.signal);
          orchestrationTrace.mark("operation_planning", "passed", { category: "spreadsheet", operationCount: editPlans.length });
          orchestrationTrace.mark("capability_dispatch", "passed", { category: "spreadsheet", operationCount: editPlans.length });
          console.info("ai.spreadsheet.lifecycle", { ...editDiagnostic, stage,
            operations: editPlans.map(plan => plan.kind),
            semanticColumns: editPlans.flatMap(plan => plan.kind === "sort-rows" ? [spreadsheetSortDiagnostic(previous, plan.column)]
              : plan.kind === "add-column" && plan.source ? ["product_description"] : []),
            editableRows: spreadsheetEditWorksheet(previous).rows });
          stage = "edit_application";
          spreadsheetSnapshot = await executeSpreadsheetEdits(previous, editPlans, async (rows, language) => {
            stage = "translation";
            const result = await translateProductRows(rows, language, request.signal);
            spreadsheetModel = result.model;
            spreadsheetUsage = result.usage;
            stage = "edit_application";
            return result.values;
          }, operation => {
            console.info("ai.spreadsheet.lifecycle", { ...editDiagnostic, stage: "edit_verified", operation, validation: "passed", persistence: "pending" });
          });
          orchestrationTrace.mark("execution", "passed", { category: "spreadsheet", operationCount: editPlans.length });
          if (JSON.stringify(spreadsheetSnapshot) === JSON.stringify(previous) && persistentArtifact) {
            spreadsheetSnapshot = previous;
            spreadsheetArtifactRef = spreadsheetArtifactReference(persistentArtifact);
            resolvedSpreadsheetIntent = "export";
          }
        } catch (error) {
          console.warn("ai.spreadsheet.lifecycle", { ...editDiagnostic, stage, validation: "failed", persistence: "not_attempted",
            failureStage: stage, ...(error instanceof SpreadsheetEditError ? { editError: error.code } : {}),
            ...(error instanceof DeepSeekChatError ? {
              endpointCategory: error.endpointCategory, httpStatus: error.status ?? null, providerCode: error.providerCode ?? null,
            } : {}),
          });
          if (error instanceof DeepSeekChatError) {
            await setUserMessageStatus(supabase, userId, userMessageId, "failed");
            const operation = stage === "translation" ? "translate the product names" : "plan the spreadsheet edit";
            const details = { conversationId, userMessageId, historySaved: true };
            if (error.status === 401 || error.status === 402 || error.status === 403)
              return jsonError(503, "spreadsheet_provider_unavailable", "DeepSeek access or quota prevented the spreadsheet edit. The saved version is still available.", undefined, details);
            if (error.status === 429 || error.status === 504 || error.status === 503)
              return jsonError(error.status === 504 ? 504 : 503, "spreadsheet_provider_busy", `DeepSeek couldn't ${operation} in time. Retry this message to continue.`, undefined, details);
            return jsonError(502, "spreadsheet_provider_response_invalid", `DeepSeek couldn't ${operation}. Retry this message. The saved workbook is still available.`, undefined, details);
          }
          if (!(error instanceof SpreadsheetEditError)) throw error;
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(422, "spreadsheet_edit_invalid", error.message, undefined,
            { conversationId, userMessageId, historySaved: true });
        }
        spreadsheetModel ??= "aiask-spreadsheet-editor";
        spreadsheetUsage ??= { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      }
      if (spreadsheetSnapshot && !spreadsheetArtifactRef &&
          (resolvedSpreadsheetIntent !== "export" || spreadsheetSnapshot !== savedSpreadsheetSnapshot)) {
        const parent = resolvedSpreadsheetIntent === "modify" || resolvedSpreadsheetIntent === "export"
          ? persistentArtifact?.artifact ?? savedSpreadsheetSnapshot?.artifact : undefined;
        spreadsheetSnapshot = attachSpreadsheetArtifact(spreadsheetSnapshot, { id: userMessageId, conversationId, ownerId: userId,
          createdAt: now.toISOString(), ...(parent ? { parent } : {}) });
      }
      if (spreadsheetSnapshot?.sourceDocumentIds.length) {
        if (access !== true) {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(403, "access_required", "Enable AI Data Access to use a workbook made from private document analysis.", undefined,
            { conversationId, userMessageId, historySaved: true });
        }
        const { data: ownedSources, error: sourceError } = await supabase.from("documents").select("id,user_id")
          .eq("user_id", userId).in("id", spreadsheetSnapshot.sourceDocumentIds);
        if (sourceError) throw sourceError;
        if (!ownedSources || ownedSources.length !== spreadsheetSnapshot.sourceDocumentIds.length ||
            ownedSources.some(document => document.user_id !== userId || !spreadsheetSnapshot!.sourceDocumentIds.includes(document.id))) {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(404, "source_unavailable", "A workbook source is no longer available to this account.", undefined,
            { conversationId, userMessageId, historySaved: true });
        }
      }
      if (spreadsheetRequest && spreadsheetSnapshot) {
        const generationStarted = Date.now();
        try {
          orchestrationTrace.mark("capability_dispatch", "passed", { category: "spreadsheet" });
          spreadsheetBytes ??= await generateSpreadsheetFile(spreadsheetSnapshot);
          orchestrationTrace.mark("execution", "passed", { category: "spreadsheet" });
          const validation = validateSpreadsheetBytes(spreadsheetSnapshot, spreadsheetBytes);
          orchestrationTrace.mark("verification", "passed", { category: "spreadsheet" });
          console.info("ai.document_spreadsheet.stage", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "workbook_validation",
            status: "passed", workbookKind: spreadsheetSnapshot.kind ?? "invoice", sheetCount: validation.sheets,
            lineItemCount: spreadsheetSnapshot.lineItems.length, durationMs: Date.now() - generationStarted });
          console.info("ai.spreadsheet.lifecycle", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "xlsx_validation",
            resolvedIntent: resolvedSpreadsheetIntent, artifactId: spreadsheetSnapshot.artifact?.id ?? null,
            artifactVersion: spreadsheetSnapshot.artifact?.version ?? null, worksheetCount: validation.sheets,
            operation: spreadsheetArtifactRef ? "reuse_existing" : parsedSpreadsheetPlans[0]?.kind ?? resolvedSpreadsheetIntent,
            validation: "passed", persistence: spreadsheetArtifactRef ? "registry_reference" : "pending" });
        } catch (error) {
          console.warn("ai.document_spreadsheet.stage", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "workbook_validation",
            status: "failed", errorCategory: "generation_or_validation_failure", durationMs: Date.now() - generationStarted });
          throw error;
        }
      }
      if (spreadsheetRequest && !spreadsheetSnapshot) {
        await setUserMessageStatus(supabase, userId, userMessageId, "failed");
        const message = resolvedSpreadsheetIntent === "document"
          ? /^[\s]*[\p{Script=Han}]/u.test(question) ? "我无法从当前选定或已授权的文件中确认发票/收据字段。请重新选择原文件，或检查文件是否清晰后重试。"
            : /[äöüß]/i.test(question) ? "Ich konnte aus der ausgewählten oder freigegebenen Datei keine verlässlichen Rechnungs- oder Belegdaten bestätigen. Wähle das Original erneut aus oder prüfe die Lesbarkeit und versuche es noch einmal."
              : "I couldn't verify invoice or receipt fields from the selected or authorized file. Select the original again, check that it is readable, and retry."
          : resolvedSpreadsheetIntent === "modify"
            ? /^[\s]*[\p{Script=Han}]/u.test(question) ? "我没有找到可修改的已验证工作簿或表格。请先创建工作簿或在对话中生成表格。"
              : /[äöüß]/i.test(question) ? "Ich habe keine geprüfte Arbeitsmappe oder Tabelle zum Ändern gefunden. Erstelle zuerst eine Arbeitsmappe oder Tabelle im Gespräch."
                : "I couldn't find a validated workbook or table to modify. Create a workbook or table in this conversation first."
            : /^[\s]*[\p{Script=Han}]/u.test(question) ? "还没有可以放进 Excel 的内容。请上传文件，或告诉我表格要包含哪些列和数据。"
              : /[äöüß]/i.test(question) ? "Es gibt noch keinen Inhalt für eine Excel-Datei. Laden Sie eine Datei hoch oder nennen Sie die gewünschten Spalten und Daten."
                : "There is no content for an Excel file yet. Upload a file, or tell me which columns and data the table should have.";
        return jsonError(422, "spreadsheet_table_unavailable", message, undefined,
          { conversationId, userMessageId, historySaved: true });
      }
      const spreadsheetPreview: SpreadsheetPreview | undefined = spreadsheetSnapshot
        ? previewInvoiceExport(spreadsheetSnapshot, spreadsheetArtifactRef?.requestMessageId ?? userMessageId, spreadsheetBytes) : undefined;
      const artifactAnswer = persistentArtifact && !spreadsheetRequest && !persistentDocuments.length
        ? answerFromSpreadsheetArtifact(persistentArtifact.snapshot, question) : null;
      const referencedDocumentIds = new Set([...persistentDocuments.map(document => document.id), ...(original ? [original] : []), ...attached]);
      const storedHistory: PartnerFollowUpMessage[] = (storedMessages ?? [])
        .filter(message => {
          if (!ordinary) return true;
          const sourceIds = [message.metadata?.sourceDocumentId,
            ...(Array.isArray(message.metadata?.sourceDocumentIds) ? message.metadata.sourceDocumentIds : [])]
            .filter((id): id is string => typeof id === "string");
          // Calendar, task and note records are looked up fresh every time. An answer about a file stays valid.
          if (message.metadata?.workspaceContextReceipt && !sourceIds.length) return false;
          // The latest answer about a file is part of the conversation, for example for "translate that" or "make it shorter".
          const current = access === true && !original && message === newestSource;
          if (sourceIds.length && !current && !sourceIds.some(id => referencedDocumentIds.has(id))) return false;
          return access === true || message.role === "user" || message.metadata?.generalChat === true;
        })
        .filter(message => message.kind !== "idea" && (!(original || photoNote) || message.status === "completed"))
        .reverse()
        .map((message, index, list) => ({ role: message.role as "user" | "assistant", content: (isEmailSnapshot(message.metadata?.emailDraft)
          ? emailPlainText(message.metadata.emailDraft.content) : message.content).slice(0, message.id === newestSource?.id || index >= list.length - 3 ? 4000 : 1200) }));
      let calendarAnswer: string | null = direct;
      if (!localReply && calendarZone && lookup) {
        try {
          const message = exchange.input.userMessage;
          if (lookup === "calendar") {
            const result = cloudCalendarQuery(message, await listPersonalCalendarEvents(userId), calendarZone, now);
            exchange.input.context = result.context;
            calendarAnswer = result.answer;
          } else {
            const [tasks, events] = await Promise.all([
              listPersonalTasks(userId), lookup === "tasks" ? [] : listPersonalCalendarEvents(userId),
            ]);
            const previous = storedHistory.filter(item => item.role === "assistant").at(-1)?.content;
            exchange.input.context = plannerSnapshot(message, calendarZone, now, localCalendarRecords(events, calendarZone), tasks, previous);
          }
          exchange.input.context.verifiedPlannerSources = lookup === "tasks" ? ["tasks"] : lookup === "calendar" ? ["calendar"] : ["tasks", "calendar"];
          if (lookup === "reminder") exchange.input.context.userPreferences = { notificationPermission: preferences?.notificationPermission };
        } catch {
          await setUserMessageStatus(supabase, userId, userMessageId, "failed");
          return jsonError(503, lookup === "calendar" ? "calendar_unavailable" : "planner_unavailable",
            "The requested planner records could not be verified. Please retry.", undefined, { conversationId, userMessageId, historySaved: true });
        }
      }
      exchange.input.context = { ...exchange.input.context, currentDate: clock.date, serverZone: clock.timeZone, homePreview: actionSuggestions };
      const completion = (artifactAnswer ? {
        answer: artifactAnswer, model: "aiask-validated-workbook", plannerChange: undefined, notesActions: undefined,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } : persistentDocuments.length ? null : localReply) ?? (spreadsheetSnapshot ? {
        answer: spreadsheetArtifactRef
          ? spreadsheetLanguage(question) === "zh" ? `已找到保存的 Excel 工作簿（版本 ${spreadsheetArtifactRef.version}），可以直接下载。`
            : spreadsheetLanguage(question) === "de" ? `Die gespeicherte Excel-Datei (Version ${spreadsheetArtifactRef.version}) steht zum Download bereit.`
              : `I found the saved Excel workbook (version ${spreadsheetArtifactRef.version}). You can download it below.`
          : resolvedSpreadsheetIntent === "modify"
          ? spreadsheetLanguage(question) === "zh" ? "已更新并校验 Excel 工作簿。请查看预览并下载新版本。"
            : spreadsheetLanguage(question) === "de" ? "Die Arbeitsmappe wurde aktualisiert und geprüft. In der Vorschau kannst du die neue Version herunterladen."
              : "The workbook was updated and validated. Review the preview and download the new version."
          : documentTranslation
          ? spreadsheetLanguage(question) === "zh" ? `已生成 Excel，并在商品说明旁添加了“${documentTranslation.header}”列。译名由 AI 翻译，请与原件核对后再下载。`
            : spreadsheetLanguage(question) === "de" ? `Die Excel-Datei enthält neben der Beschreibung die Spalte „${documentTranslation.header}“. Prüfe die KI-Übersetzung vor dem Download.`
              : `The Excel workbook includes a "${documentTranslation.header}" column next to the description. Check the AI translation before downloading.`
          : spreadsheetSnapshot.kind === "table"
          ? /^[\s]*[\p{Script=Han}]/u.test(question)
            ? "我已将上一条回复整理为 Excel 表格预览。下载 .xlsx 文件前，请先检查内容。"
            : /\b(?:ich|bitte|mach|erstelle|tabelle)\b/i.test(question)
              ? "Ich habe die vorherige Antwort als Excel-Tabelle aufbereitet. Bitte prüfe den Inhalt vor dem Download der .xlsx-Datei."
              : "I turned the previous reply into an Excel table preview. Review the content before downloading the .xlsx file."
          : spreadsheetSnapshot.kind === "template"
            ? /^[\s]*[\p{Script=Han}]/u.test(question) ? "空白 Excel 模板已生成，包含 100 行输入空间和金额计算公式。请先核对预览再下载。"
              : /[äöüß]/i.test(question) ? "Die leere Excel-Vorlage mit 100 Eingabezeilen und Betragsformeln ist bereit. Prüfe die Vorschau vor dem Download."
                : "Your blank Excel template is ready with 100 entry rows and trusted amount formulas. Review the preview before downloading."
          : spreadsheetSnapshot.kind === "custom"
            ? /^[\s]*[\p{Script=Han}]/u.test(question) ? "Excel 工作簿已生成并通过文件校验。请先核对预览再下载。"
              : /[äöüß]/i.test(question) ? "Die Excel-Arbeitsmappe wurde erstellt und geprüft. Prüfe die Vorschau vor dem Download."
                : "The Excel workbook was generated and validated. Review the preview before downloading."
          : /^[\s]*[\p{Script=Han}]/u.test(question)
            ? freshDocumentSource ? "我已检查授权的原始文件并生成 Excel 预览。请核对提取内容和提示，再下载 .xlsx 文件。"
              : "我已根据授权文档证据生成 Excel 预览。请核对提取内容和提示，再下载 .xlsx 文件。"
            : /\b(?:ich|bitte|mach|erstelle|rechnung|tabelle)\b/i.test(question)
              ? freshDocumentSource ? "Ich habe das freigegebene Original geprüft und eine Excel-Vorschau erstellt. Prüfe die extrahierten Werte und Hinweise vor dem Download."
                : "Die Excel-Vorschau basiert auf freigegebenen Dokumentbelegen. Prüfe die extrahierten Werte und Hinweise vor dem Download."
              : freshDocumentSource ? "I checked the authorized original and prepared an Excel preview. Review the extracted values and warnings before downloading."
                : "I prepared an Excel preview from authorized document evidence. Review the extracted values and warnings before downloading.",
        model: spreadsheetModel ?? "aiask-structured-export", plannerChange: undefined, notesActions: undefined,
        usage: spreadsheetUsage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } : photoNote
        ? await discussNotePhoto(userId, photoNote, exchange.input.userMessage, storedHistory, clock.timeZone)
        : attached.length
        ? await (async () => {
          const { analysis, sources } = await discussOriginals(supabase, userId, attached, exchange.input.userMessage, exchange.input.context, storedHistory);
          attachedSources = sources;
          return analysis;
        })()
        : original
        ? await (async () => {
          const selected = persistentDocuments.find(document => document.id === original);
          const checked = await analyzeDocumentWithVerification(supabase, userId, original, exchange.input.userMessage,
            exchange.input.context, storedHistory, false, false, selected ? { prior: selected } : {});
          if (checked.document) persistentDocuments = [checked.document];
          return checked.analysis;
        })()
        : calendarAnswer ? {
        answer: calendarAnswer, model: automatic ? "aiask-workspace" : "calendar", plannerChange: undefined, notesActions: undefined,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } : await runPartnerFollowUpWithOpenAI(
        exchange.input,
        automatic ? "" : exchange.originalIdea,
        automatic || (ordinary && !access && !selectedIdeaId) ? "" : exchange.perspectiveContext,
        calendarZone ? [{ role: "user", content: exchange.input.userMessage }] : storedHistory,
        exchange.plannerChat === true,
        exchange.notesChat === true,
        firstChat || automatic,
      ));
      // No file was made in this branch, so the answer must not say otherwise.
      if (!direct && !spreadsheetSnapshot && !artifactAnswer && !exchange.notesChat && !exchange.plannerChat)
        completion.answer = withoutFileClaims(completion.answer, spreadsheetLanguage(question));
      const parsed = actionSuggestions && !direct && !spreadsheetSnapshot ? homeReply(completion.answer, exchange.input.userMessage, clock.timeZone, storedHistory.filter(m => m.role === "user").map(m => m.content)) : undefined;
      if (parsed) completion.answer = parsed.text;
      const allowedNoteIds = noteIdsInContext(exchange.perspectiveContext);
      const notesActions: NotesChatAction[] | null = exchange.notesChat
        ? validateNotesChatActions(completion.notesActions, allowedNoteIds)
        : null;
      if (exchange.notesChat && !notesActions) throw new AIProviderError("The model provider returned an invalid Notes chat response.");
      const outputCandidate = {
        partnerRole: requestRole,
        role: requestRole,
        response: { summary: completion.answer.slice(0, 5000), content: completion.answer },
        answer: completion.answer,
        ...(exchange.plannerChat && !calendarZone && completion.plannerChange ? { plannerChange: completion.plannerChange } : {}),
        ...(exchange.notesChat ? { suggestions: notesActions ?? [] } : {}),
        ...(spreadsheetPreview ? { spreadsheetPreview } : {}),
        ...(spreadsheetArtifactRef && persistentArtifact ? { spreadsheetConversationId: persistentArtifact.conversationId,
          spreadsheetArtifactReference: spreadsheetArtifactRef } : {}),
        usage: completion.usage,
        model: completion.model,
        conversationId,
        userMessageId,
        saved: false,
      };
      if (!validateAIASKOutput(outputCandidate)) throw new AIProviderError("The model provider returned an invalid response.");
      const sourceDocumentIds = [...new Set([...persistentDocuments.map(document => document.id), ...(original ? [original] : []), ...attached, ...(spreadsheetSnapshot?.sourceDocumentIds ?? [])])];
      const primarySourceDocumentId = original ?? attached[0] ?? persistentDocuments.at(-1)?.id ?? spreadsheetSnapshot?.sourceDocumentIds.at(-1);
      const primarySourceDocument = [...persistentDocuments, ...attachedSources].find(document => document.id === primarySourceDocumentId);
      const refreshedDocumentEvidence = persistentDocuments.filter(document => document.evidenceStatus === "fresh-source-read").map(document => ({
        id: document.id, perspective: document.summary, fields: document.fields, lineItems: document.lineItems, risks: document.risks,
        source: "authorized-original", method: "Vision-First source re-read", coverage: document.coverage,
        fieldStates: document.fieldStates, fieldReferences: document.fieldReferences, reanalysisAttempts: document.reanalysisAttempts,
        sourceVersion: document.sourceVersion, lineItemsState: document.lineItemsState,
        fieldObservations: document.fieldObservations, lineItemObservations: document.lineItemObservations,
      }));
      const saved = await saveAssistantMessage(
        supabase,
        userId,
        conversationId,
        userMessageId,
        "follow_up",
        completion.answer,
        {
          ...(sourceDocumentIds.length ? { sourceDocumentId: primarySourceDocumentId,
            ...(primarySourceDocument ? { sourceDocumentTitle: primarySourceDocument.title } : {}), sourceDocumentIds,
            ...(attached.length ? { sourceDocumentTitles: Object.fromEntries([...persistentDocuments, ...attachedSources].map(source => [source.id, source.title])) } : {}) } : {}),
          ...("result" in completion && original ? { structuredResponse: completion.result } : {}),
          ...(refreshedDocumentEvidence.length ? { documentEvidence: refreshedDocumentEvidence } : {}),
          ...(spreadsheetSnapshot && spreadsheetPreview && !spreadsheetArtifactRef ? { spreadsheetExport: spreadsheetSnapshot, spreadsheetPreview } : {}),
          ...(spreadsheetArtifactRef && spreadsheetPreview ? { spreadsheetArtifactReference: spreadsheetArtifactRef, spreadsheetPreview } : {}),
          ...(parsed?.proposal ? { proposal: parsed.proposal, actionRequestId: userMessageId } : {}),
          ...(ordinary && !contextReceipt && !selectedIdeaId && !original && !attached.length && !bulk ? { generalChat: true } : {}),
          model: completion.model,
          usage: completion.usage,
          ...(exchange.plannerChat && !calendarZone && completion.plannerChange ? { plannerChange: completion.plannerChange } : {}),
          ...(exchange.notesChat ? { notesActions: notesActions ?? [] } : {}),
          ...(contextReceipt ? { workspaceContextReceipt: contextReceipt } : {}),
        },
      );
      orchestrationTrace.mark("persistence", saved ? "passed" : "failed", {
        category: spreadsheetRequest ? "spreadsheet" : "conversation", ...(saved ? {} : { errorCategory: "persistence" }) });
      console.info(`ai.request.completed ${JSON.stringify({
        role: requestRole,
        mode: "follow_up",
        ...(automatic ? { modules, processing: contextReceipt?.processing ?? "access_required",
          counts: modules.map(key => contextReceipt?.sources[key].included ?? 0) } : {}),
        answerCharacters: completion.answer.length,
        model: completion.model,
        status: saved ? "completed" : "history_save_failed",
        ...completion.usage,
        durationMs: Date.now() - startedAt,
      })}`);
      if (spreadsheetRequest) console.info("ai.spreadsheet.lifecycle", { requestId: requestId ?? userMessageId, deploymentCommit, stage: "persistence",
        resolvedIntent: spreadsheetArtifactRef ? "retrieve" : spreadsheetIntent, artifactId: spreadsheetSnapshot?.artifact?.id ?? spreadsheetArtifactRef?.artifactId ?? null,
        artifactVersion: spreadsheetSnapshot?.artifact?.version ?? spreadsheetArtifactRef?.version ?? null,
        worksheetCount: spreadsheetSnapshot?.artifact?.worksheetNames.length ?? spreadsheetArtifactRef?.worksheetNames.length ?? 0,
        operation: spreadsheetArtifactRef ? "artifact_reference_saved" : "artifact_snapshot_saved",
        validation: "passed", persistence: saved ? "saved" : "failed" });
      if (!saved && spreadsheetSnapshot) {
        return jsonError(503, "spreadsheet_save_failed", "The workbook version could not be saved. Retry to finish saving and make the download available.",
          undefined, { conversationId, userMessageId, historySaved: true });
      }
      if (spreadsheetSnapshot?.artifact && spreadsheetBytes && !spreadsheetArtifactRef) {
        try {
          await saveGeneratedSpreadsheet(supabase, userId, { id: spreadsheetSnapshot.artifact.id, snapshot: spreadsheetSnapshot,
            bytes: spreadsheetBytes, conversationId, createdAt: spreadsheetSnapshot.artifact.createdAt });
        } catch (error) {
          // The conversation already holds this workbook. Files saves it the next time it opens.
          console.warn("generated_files.save_deferred", { requestId: requestId ?? userMessageId, code: (error as { code?: string })?.code ?? null });
        }
      }
      const sourceReferences = [...attachedSources, ...persistentDocuments.map(document => ({ id: document.id, title: document.title })), ...(persistentArtifact?.sourceDocuments ?? [])];
      orchestrationTrace.mark("response_generation", "passed", { category: spreadsheetRequest ? "spreadsheet" : "conversation" });
      return NextResponse.json({ ...outputCandidate, saved, proposal: parsed?.proposal,
        ...(saved && spreadsheetSnapshot && !spreadsheetArtifactRef ? { spreadsheetExport: spreadsheetSnapshot } : {}),
        ...(spreadsheetArtifactRef ? { spreadsheetArtifactReference: spreadsheetArtifactRef } : {}),
        ...(sourceReferences.length ? { documentContext: { documents: [...new Map(sourceReferences.map(document => [document.id, document])).values()] } } : {}),
        ...(refreshedDocumentEvidence.length ? { documentEvidence: refreshedDocumentEvidence } : {}),
        ...(contextReceipt ? { contextReceipt } : {}) }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!livePartnerId) return jsonError(400, "invalid_partner", "This conversation is unavailable. Reopen AI Partner.");
    runRequest.input.context = { ...runRequest.input.context, currentDate: clock.date, serverZone: clock.timeZone, homePreview: actionSuggestions };
    const structuredReply = localReply && "result" in localReply ? localReply : undefined;
    const verifiedDocument = original ? await analyzeDocumentWithVerification(supabase, userId, original,
      runRequest.input.userMessage, runRequest.input.context, [], false, false) : undefined;
    const completion = structuredReply ?? (original
      ? verifiedDocument!.analysis
      : await runPartnerWithOpenAI(runRequest.input));
    if (!completion.result) throw new AIProviderError("The structured partner reply did not include its response fields.");
    const parsed = actionSuggestions ? homeReply(completion.result.perspective, runRequest.input.userMessage, clock.timeZone) : undefined;
    if (parsed) {
      completion.result.perspective = parsed.text;
      if (parsed.proposal) {
        completion.result.nextStep = /[\u3400-\u9fff]/.test(parsed.text) ? "核对建议后再确认保存。" :
          /\b(ich|bitte|prüfe|der|das|die)\b/i.test(parsed.text) ? "Prüfe den Vorschlag vor dem Speichern." :
          "Review the suggestion before confirming.";
      }
    }
    const responseContent = formatPartnerResponse(completion.result);
    const outputCandidate = {
      partnerRole: livePartnerId,
      role: livePartnerId,
      response: { summary: completion.result.perspective, content: responseContent },
      result: completion.result,
      usage: completion.usage,
      model: completion.model,
      conversationId,
      userMessageId,
      saved: false,
    };
    if (!validateAIASKOutput(outputCandidate)) throw new AIProviderError("The model provider returned an invalid response.");
    const saved = await saveAssistantMessage(
      supabase,
      userId,
      conversationId,
      userMessageId,
      "structured_response",
      responseContent,
      { ...(original ? { sourceDocumentId: original } : {}),
        ...(verifiedDocument?.document ? { documentEvidence: [{ id: verifiedDocument.document.id,
          perspective: verifiedDocument.document.summary, fields: verifiedDocument.document.fields,
          lineItems: verifiedDocument.document.lineItems, risks: verifiedDocument.document.risks,
          source: "authorized-original", method: "Vision-First source read", coverage: verifiedDocument.document.coverage,
          fieldStates: verifiedDocument.document.fieldStates, fieldReferences: verifiedDocument.document.fieldReferences,
          reanalysisAttempts: verifiedDocument.document.reanalysisAttempts, sourceVersion: verifiedDocument.document.sourceVersion,
          lineItemsState: verifiedDocument.document.lineItemsState, fieldObservations: verifiedDocument.document.fieldObservations,
          lineItemObservations: verifiedDocument.document.lineItemObservations }] } : {}),
        ...(parsed?.proposal ? { proposal: parsed.proposal, actionRequestId: userMessageId } : {}),
        model: completion.model, usage: completion.usage, structuredResponse: completion.result,
        ...(contextReceipt ? { workspaceContextReceipt: contextReceipt } : {}) },
    );
    console.info("ai.request.completed", {
      role: livePartnerId,
      model: completion.model,
      status: saved ? "completed" : "history_save_failed",
      ...completion.usage,
      durationMs: Date.now() - startedAt,
    });
    return NextResponse.json({ ...outputCandidate, saved, proposal: parsed?.proposal, ...(contextReceipt ? { contextReceipt } : {}) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const elapsed = Date.now() - startedAt;
    await setUserMessageStatus(supabase, userId, userMessageId, "failed");
    await supabase.from("ai_conversations").update({ updated_at: new Date().toISOString() }).eq("id", conversationId).eq("user_id", userId);
    const retryDetails = { conversationId, userMessageId, historySaved: true };
    if (error instanceof DocumentError) return jsonError(error.status, "document_analysis_failed", error.message, undefined, retryDetails);
    if (error instanceof WordRequestError) return jsonError(error.status, error.code, error.message, undefined, retryDetails);
    if (error instanceof AIConfigurationError) {
      console.warn("ai.request.unavailable", { role: requestRole, status: "configuration_missing", durationMs: elapsed });
      return jsonError(503, "ai_not_configured", "The server DeepSeek API key is missing. Add it to .env.aiask-dev.local and restart the DEV server.", undefined, retryDetails);
    }
    if (error instanceof DeepSeekChatError) {
      console.warn("ai.spreadsheet.lifecycle", { requestId: requestId ?? userMessageId, deploymentCommit,
        resolvedIntent: spreadsheetIntent, stage: "provider_request", endpointCategory: error.endpointCategory,
        httpStatus: error.status ?? null, providerCode: error.providerCode ?? null, persistence: "not_attempted" });
      if (/\bletter\b/.test(error.message))
        return error.status === 504 ? jsonError(504, "ai_timeout", "The AI request took too long. Your question was saved and can be retried.", undefined, retryDetails)
          : jsonError(503, "provider_unavailable", "DeepSeek is temporarily unavailable. Your question was saved and can be retried shortly.", undefined, retryDetails);
      if (emailIntent || /\bemail draft\b/.test(error.message))
        return jsonError(error.status === 504 ? 504 : error.status === 429 || error.status === 503 ? 503 : 502, "email_provider_failed",
          error.status === 504 ? "Writing this email took too long. Your question was saved. Retry, or ask for a shorter email."
            : "DeepSeek could not complete the email. Your question was saved. Retry to continue.", undefined, retryDetails);
      if (analysisIntent || /\banalysis\b/.test(error.message))
        return jsonError(error.status === 504 ? 504 : error.status === 429 || error.status === 503 ? 503 : 502, "analysis_provider_failed",
          error.status === 504 ? "This analysis took too long. Your question was saved. Retry, or ask for one chart at a time."
            : "DeepSeek could not complete the analysis. Your question was saved. Retry to continue.", undefined, retryDetails);
      if (wordIntent || / (?:Word|PDF) document /.test(error.message))
        return jsonError(error.status === 504 ? 504 : error.status === 429 || error.status === 503 ? 503 : 502, "word_provider_failed",
          error.status === 504 ? "Writing this document took too long. Your question was saved. Retry, or ask for a shorter document."
            : "DeepSeek could not complete the document. Your question was saved. Retry to continue.", undefined, retryDetails);
      return jsonError(error.status === 504 ? 504 : error.status === 429 || error.status === 503 ? 503 : 502,
        "spreadsheet_provider_failed", "DeepSeek could not complete the spreadsheet request. Your question was saved. Retry to continue.", undefined, retryDetails);
    }
    if (error instanceof AIProviderError) {
      console.warn(`ai.request.failed ${JSON.stringify({
        role: requestRole,
        providerStatus: error.status ?? null,
        category: error.providerReason === "max_output_tokens" ? "output_limit" : "provider_error",
        durationMs: elapsed,
      })}`);
      if (error.status === 504) return jsonError(504, "ai_timeout", "The AI request took too long. Your question was saved and can be retried.", undefined, retryDetails);
      if (error.status === 429) return jsonError(503, "provider_busy", "The AI provider is busy or has reached its usage limit. Your question was saved and can be retried.", undefined, retryDetails);
      if (error.status === 401) return jsonError(502, "provider_auth_failed", "The model provider rejected the configured key. Your question was saved and can be retried after checking the provider settings.", undefined, retryDetails);
      if (error.status === 402) return jsonError(503, "provider_balance_required", "The model provider account may need balance or quota. Your question was saved and can be retried later.", undefined, retryDetails);
      if (error.status === 400) return jsonError(502, "provider_request_invalid", "The model provider rejected this request. Your question was saved. Retry the request. If the problem continues, check the DeepSeek configuration.", undefined, retryDetails);
      if (error.status === 404) return jsonError(502, "model_unavailable", "This model is not available on the selected API endpoint. Your question was saved and can be retried with a supported model.", undefined, retryDetails);
      if (error.status === 422 && error.providerDiagnostics?.responseStatus === "incomplete") {
        if (error.providerReason === "max_output_tokens") {
          return jsonError(502, "provider_output_limit", "DeepSeek reached its answer-length limit before finishing. Try asking for a shorter answer or narrowing the records, then retry.", undefined, retryDetails);
        }
        if (error.providerReason === "content_filter") {
          return jsonError(502, "provider_content_filter", "DeepSeek's content filter stopped this response. Rephrase the question or ask about fewer records, then retry.", undefined, retryDetails);
        }
        const reason = error.providerReason && /^[a-z0-9_-]{1,64}$/i.test(error.providerReason)
          ? ` (provider reason: ${error.providerReason})`
          : " (provider reason not reported)";
        return jsonError(502, "provider_response_incomplete", `DeepSeek returned an incomplete response${reason}. Your question was saved and can be retried.`, undefined, retryDetails);
      }
      if (error.status === 422) {
        return jsonError(502, "provider_request_invalid", "DeepSeek rejected this request. Your question was saved.", undefined, retryDetails);
      }
      if (error.status === 500 || error.status === 503) return jsonError(503, "provider_unavailable", "DeepSeek is temporarily unavailable. Your question was saved and can be retried shortly.", undefined, retryDetails);
      if (error.status === 403) return jsonError(502, "provider_access_denied", "DeepSeek denied this request. Check the API key and account access, then retry.", undefined, retryDetails);
      const outputErrors: Record<string, string> = {
        "The model provider could not be reached.": "DeepSeek could not be reached. Your question was saved and can be retried.",
        "The model provider returned invalid planner JSON.": "DeepSeek responded, but the Planner answer was not valid JSON. Your question was saved and can be retried.",
        "The model provider returned invalid Notes chat JSON.": "DeepSeek responded, but the Notes answer was not valid JSON. Your question was saved and can be retried.",
        "The model provider returned no Notes chat response.": "DeepSeek returned no Notes answer. Your question was saved and can be retried.",
        "The model provider returned an invalid Notes chat response.": "DeepSeek's Notes answer did not match the required format. Your question was saved and can be retried.",
        "The model provider returned no planner response.": "DeepSeek responded without the required Planner answer. Your question was saved and can be retried.",
        "The model provider returned an invalid planner response.": "DeepSeek responded, but its Planner answer did not match the required format. Your question was saved and can be retried.",
        "The model provider returned no follow-up text.": "DeepSeek returned an empty answer. Your question was saved and can be retried.",
      };
      const outputError = outputErrors[error.message];
      if (outputError) return jsonError(502, "provider_output_invalid", outputError, undefined, retryDetails);
      return jsonError(502, "ai_request_failed", "The AI Partner could not complete this request. Your question was saved and can be retried.", undefined, retryDetails);
    }
    console.error("ai.request.failed", { role: requestRole, status: "unexpected_error", durationMs: elapsed });
    return jsonError(500, "unexpected_error", "Something went wrong while preparing the AI response. Your question was saved and can be retried.", undefined, retryDetails);
  }
}

export const POST = metered(answer);
