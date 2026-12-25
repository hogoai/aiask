import { additionalDetails, presentationFor } from "../../lib/ai/presentation";
import { checkPlan, draftPlanFromProposal, isDuplicateConfirmedPlan, type DraftPlan } from "../../lib/ai/plan";
import { saveConfirmedPlan } from "../../lib/ai/confirmed-plan";
import type { useCloudTasks } from "../../lib/tasks/client";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { AppLocale } from "../../i18n/config";
import { phrase } from "../../i18n/phrases";
import { PARTNER_ROLE_ID, validateAIASKOutput, type PartnerRole } from "../../lib/ai/contracts";
import { type AIConversation, isPartnerResponse } from "../../lib/ai/conversations";
import { readAIContextReceipt, describeAIContextReceipt } from "../../lib/ai/context-receipt";
import { routeRoles } from "../../lib/ai/role-router";
import { browserReminderPreferences, reminderIntent } from "../../lib/ai/capabilities";
import { savePrivateCapture } from "../../lib/documents/capture";
import type { DocumentRecord } from "../../lib/documents/types";
import { isSpreadsheetArtifactReference, isSpreadsheetExportSnapshot, isSpreadsheetPreview, type SpreadsheetArtifactReference, type SpreadsheetPreview } from "../../lib/documents/spreadsheet-contracts";
import { classifySpreadsheetIntent, referencesPreviousDocument } from "../../lib/documents/conversation-context";
import { classifyPdfIntent, classifyWordIntent, isWordSnapshot, type WordSnapshot } from "../../lib/documents/word-contracts";
import { classifySlidesIntent, isSlideSnapshot, type SlideSnapshot } from "../../lib/documents/slides-contracts";
import { classifyAnalysisIntent, isAnalysisSnapshot, type AnalysisSnapshot } from "../../lib/analysis/analysis-contracts";
import { classifyEmailIntent, isEmailSnapshot, type EmailContent, type EmailSnapshot } from "../../lib/email/email-contracts";
import { settleEmailEdits } from "../../lib/email/email-client";
import { draftsAlone, isLetterSnapshot, type LetterSnapshot } from "../../lib/letters/letter-contracts";

export type Source = File | DocumentRecord;
type Message = { role: "user" | "assistant"; content: string; detail?: string; receipt?: string; sourceDocuments?: Array<{ id: string; title: string }>; plan?: DraftPlan; wordDocument?: WordSnapshot; slideDeck?: SlideSnapshot; dataAnalysis?: AnalysisSnapshot; emailDraft?: EmailSnapshot; letter?: LetterSnapshot; letterConversationId?: string; automatic?: boolean; spreadsheetPreview?: SpreadsheetPreview; spreadsheetConversationId?: string; spreadsheetArtifactReference?: SpreadsheetArtifactReference; requestMessageId?: string };
type Thread = { lastFile?: { id: string; title: string }; id: string; role: PartnerRole; original: string; perspective: string };
type Turn = {
  text: string; requestId: string;
  sources: Source[]; thread?: Thread; retryId?: string; role: PartnerRole;
  letterReply?: { form: "email" | "word"; id: string };
};
type Failure = { message: string; retry?: () => void; saveOnly?: boolean; draft?: Turn };

function boundedSignal(signal: AbortSignal, timeoutMs: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

function savedTitle(titles: unknown, id: string) {
  const title = titles && typeof titles === "object" ? (titles as Record<string, unknown>)[id] : undefined;
  return typeof title === "string" && title ? title : undefined;
}

function receiptText(raw: unknown, locale: AppLocale) {
  const receipt = readAIContextReceipt(raw);
  return receipt ? describeAIContextReceipt(receipt).map(line => phrase(line, locale)).join(" · ") : undefined;
}

export function useConversation(owner: string | null) {
  const t = useTranslations("chat");
  const letterText = useTranslations("letter");
  const locale = useLocale();
  const [messages, setMessages] = useState<Message[]>([]);
  const [thread, setThread] = useState<Thread>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string>();
  const [failure, setFailure] = useState<Failure>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function begin() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(undefined);
    return controller.signal;
  }
  function finish(signal: AbortSignal) {
    if (!signal.aborted) {
      request.current = null;
      setBusy(false);
      setProgress(undefined);
    }
  }

  async function recover(id: string, body: string) {
    if (request.current) return;
    const signal = begin();
    try {
      const response = await fetch("/api/ai/conversations/" + id, {
        method: "POST", headers: { "Content-Type": "application/json" }, body, signal: boundedSignal(signal, 30_000),
      });
      if (!response.ok) throw new Error();
    } catch {
      if (!signal.aborted) setFailure({ message: t("unsaved"), retry: () => recover(id, body), saveOnly: true });
    } finally { finish(signal); }
  }

  /** The answer is asked for in words, so that the conversation shows what was wanted. */
  function replyTurn(letter: LetterSnapshot, option: string, role: PartnerRole, target: Thread): Turn {
    const form = letter.email ? "email" : "word";
    let language = letter.language;
    try { language = new Intl.DisplayNames([locale], { type: "language" }).of(letter.language) ?? language; } catch { /* The code itself is still understood. */ }
    return { text: letterText(form === "email" ? "askEmail" : "askWord", { language, option }), sources: [], role, thread: target, requestId: crypto.randomUUID(), letterReply: { form, id: letter.id } };
  }
  function answerLetter(letter: LetterSnapshot, option: string) {
    if (!owner || request.current || !thread) return;
    const turn = replyTurn(letter, option, thread.role, thread);
    setMessages(previous => [...previous, { role: "user", content: turn.text }]);
    void run(turn);
  }

  async function run(turn: Turn) {
    if (request.current || !owner) return;
    const signal = begin();
    let next: Turn | undefined;
    const working = turn.letterReply ? t("letterReply") : classifySlidesIntent(turn.text) === "write" ? t("slides") :
      classifyPdfIntent(turn.text) === "write" ? t("pdf") :
      classifyWordIntent(turn.text) === "write" ? t("word") :
      classifyEmailIntent(turn.text) === "write" ? t("email") :
      classifyAnalysisIntent(turn.text) === "analyse" ? t("charts") :
      classifySpreadsheetIntent(turn.text) === "document" ? t("spreadsheet") :
      turn.sources.length > 1 ? t("files") : turn.sources.length ? t("document") : undefined;
    try {
      const docs: DocumentRecord[] = [];
      for (const [index, source] of turn.sources.entries()) {
        if (!(source instanceof File)) { docs.push(source); continue; }
        if (turn.sources.length > 1) setProgress(t("saving", { index: index + 1, total: turn.sources.length }));
        try {
          // A retry continues with the files that are already saved.
          docs.push(turn.sources[index] = await savePrivateCapture(owner, source, "Document"));
        } catch {
          throw new Error(turn.sources.length > 1 ? t("saveNamed", { name: source.name }) : t("saveOne"));
        }
        if (signal.aborted) return;
      }
      setProgress(working);
      const doc = docs.at(0);
      // The assistant continues from the email as the user left it.
      await settleEmailEdits().catch(() => { throw new Error(t("emailEdits")); });
      if (signal.aborted) return;
      const response = await fetch("/api/ai/run", {
        method: "POST", signal: boundedSignal(signal, 82_000), headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "X-AIASK-Home": "1", ...(turn.letterReply ? { "X-AIASK-Letter-Reply": turn.letterReply.form, "X-AIASK-Letter": turn.letterReply.id } : {}), "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedUserId: owner, partnerRole: turn.role, userMessage: turn.text,
          requestId: turn.retryId ?? turn.requestId, retryMessageId: turn.retryId,
          context: {
            ...(doc ? { selectedDocumentId: doc.id, readOriginal: true, ...(docs.length > 1 ? { selectedDocumentIds: docs.map(item => item.id) } : {}) } : {}),
            ...(reminderIntent.test(turn.text) ? { userPreferences: browserReminderPreferences(turn.text) } : {}),
          },
          conversationId: turn.thread?.id,
          ...(turn.thread?.original ? {
            mode: "follow_up", originalIdea: turn.thread.original,
            perspectiveContext: turn.thread.perspective.slice(0, 8000),
            // The server restores the trusted history from the conversation ID.
            history: [{ role: "user", content: turn.text }],
          } : {}),
        }),
      });
      const payload = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        if (payload.historySaved && payload.conversationId && payload.userMessageId) {
          turn.retryId = payload.userMessageId;
          turn.thread ??= { id: payload.conversationId, role: turn.role, original: "", perspective: "" };
          setThread(turn.thread);
        }
        const serverMessage = typeof payload.error?.message === "string" && payload.error.message.trim().length <= 500
          ? phrase(payload.error.message.trim(), locale) : "";
        const error = new Error(response.status === 401 ? t("signIn") : serverMessage || t("noReply")) as Error & { retryable?: boolean };
        error.retryable = response.status >= 500 || response.status === 408 || response.status === 429;
        throw error;
      }
      const result = validateAIASKOutput(payload);
      if (!result?.conversationId || result.partnerRole !== turn.role || !(result.result || result.answer)) {
        throw new Error(t("incomplete"));
      }
      const id = result.conversationId;
      // A reference can be linked without sending the original file again.
      const restoredDocuments: unknown = payload.documentContext?.documents;
      const restoredDocument = Array.isArray(restoredDocuments)
        ? restoredDocuments.find((item: unknown): item is { id: string; title: string } => !!item && typeof item === "object" &&
          typeof (item as Record<string, unknown>).id === "string" && typeof (item as Record<string, unknown>).title === "string")
        : undefined;
      const linked = doc ?? (referencesPreviousDocument(turn.text) ? turn.thread?.lastFile : undefined) ??
        (restoredDocument ? { id: restoredDocument.id, title: restoredDocument.title } : undefined);
      const current: Thread = { id, lastFile: doc ? { id: doc.id, title: doc.title } : linked ?? turn.thread?.lastFile, role: turn.role, original: turn.thread?.original || turn.text,
        perspective: result.result ? JSON.stringify(result.result) : turn.thread?.perspective ?? "" };
      setThread(current);
      const letter = result.saved === true && isLetterSnapshot(payload.letter) ? payload.letter : undefined;
      // An answer that commits the user to nothing is drafted at once. Otherwise the user decides first what to say.
      if (letter && draftsAlone(letter)) next = replyTurn(letter, letter.reply.options[0], turn.role, current);
      const proposal = payload.proposal;
      const plan = draftPlanFromProposal(proposal, turn.requestId, id, linked);
      const style = presentationFor(turn.text, { introduction: result.model === "aiask-registry", action: !!plan, document: !!doc });
      const spreadsheetPreview = isSpreadsheetPreview(payload.spreadsheetPreview) ? payload.spreadsheetPreview : undefined;
      const spreadsheetArtifactReference = isSpreadsheetArtifactReference(payload.spreadsheetArtifactReference) ? payload.spreadsheetArtifactReference : undefined;
      const spreadsheetConversationId = spreadsheetArtifactReference?.sourceConversationId ??
        (typeof payload.spreadsheetConversationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.spreadsheetConversationId)
          ? payload.spreadsheetConversationId : id);
      const sourceRecords = [
        ...docs.map(item => ({ id: item.id, title: item.title })),
        ...(Array.isArray(payload.documentContext?.documents) ? payload.documentContext.documents.flatMap((item: unknown) => item && typeof item === "object" &&
          typeof (item as Record<string, unknown>).id === "string" ? [{ id: (item as Record<string, string>).id,
            title: typeof (item as Record<string, unknown>).title === "string" ? (item as Record<string, string>).title : t("savedDocument") }] : []) : []),
      ];
      const sourceDocuments = [...new Map(sourceRecords.map(item => [item.id, item])).values()];
      setMessages(previous => [...previous.filter(message => !result.userMessageId || message.requestMessageId !== result.userMessageId), { role: "assistant", plan, content: result.answer || result.result!.perspective,
        ...(result.saved === true && isWordSnapshot(payload.wordDocument) ? { wordDocument: payload.wordDocument } : {}),
        ...(result.saved === true && isSlideSnapshot(payload.slideDeck) ? { slideDeck: payload.slideDeck } : {}),
        ...(result.saved === true && isAnalysisSnapshot(payload.dataAnalysis) ? { dataAnalysis: payload.dataAnalysis } : {}),
        ...(result.saved === true && isEmailSnapshot(payload.emailDraft) ? { emailDraft: payload.emailDraft } : {}),
        ...(letter ? { letter, letterConversationId: id } : {}),
        ...(spreadsheetPreview && result.saved === true ? { spreadsheetPreview, spreadsheetConversationId,
          ...(spreadsheetArtifactReference ? { spreadsheetArtifactReference } : {}) } : {}),
        ...(sourceDocuments.length ? { sourceDocuments } : {}), requestMessageId: result.userMessageId,
        receipt: receiptText(payload.contextReceipt, locale), detail: result.result && style !== "action" && style !== "introduction" ? additionalDetails(result.result) : undefined }]);
      if (result.saved === false) {
        const spreadsheetExport = isSpreadsheetExportSnapshot(payload.spreadsheetExport) ? payload.spreadsheetExport : undefined;
        if (spreadsheetPreview && (spreadsheetExport || spreadsheetArtifactReference)) {
          const sourceIds = [...new Set([...(spreadsheetExport?.sourceDocumentIds ?? []), ...(spreadsheetArtifactReference?.sourceDocumentIds ?? []), ...sourceDocuments.map(item => item.id)])];
          const body = JSON.stringify({ action: "retry_save", userMessageId: result.userMessageId,
            reply: { kind: "follow_up", answer: result.answer, model: result.model, usage: result.usage,
              ...(spreadsheetExport ? { spreadsheetExport } : {}), ...(spreadsheetArtifactReference ? { spreadsheetArtifactReference } : {}),
              spreadsheetPreview, sourceDocumentId: sourceIds.at(-1), sourceDocumentIds: sourceIds } });
          setFailure({ message: t("previewUnsaved"),
            retry: () => recover(id, body), saveOnly: true });
        } else if (spreadsheetPreview) setFailure({ message: t("previewUnsaved"),
          retry: () => run({ ...turn, thread: turn.thread ?? { id, role: turn.role, original: "", perspective: "" }, retryId: result.userMessageId }) });
        else {
          const body = JSON.stringify({ action: "retry_save", userMessageId: result.userMessageId,
            reply: { kind: result.result ? "structured_response" : "follow_up", result: result.result,
              answer: result.answer, model: result.model, usage: result.usage, proposal,
              sourceDocumentId: doc?.id ?? linked?.id ?? plan?.documentId,
              sourceDocumentTitle: doc?.title ?? linked?.title,
              sourceDocumentIds: Array.isArray(payload.documentContext?.documents)
                ? payload.documentContext.documents.flatMap((item: unknown) => item && typeof item === "object" &&
                  typeof (item as Record<string, unknown>).id === "string" ? [(item as Record<string, string>).id] : [])
                : doc ? docs.map(item => item.id) : undefined,
              documentEvidence: Array.isArray(payload.documentEvidence) ? payload.documentEvidence : undefined } });
          setFailure({ message: t("replyUnsaved"), retry: () => recover(id, body), saveOnly: true });
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        const retryable = !(error instanceof Error && "retryable" in error && error.retryable === false);
        setFailure({ message: error instanceof Error && !(error instanceof TypeError) ? error.message : t("sendFailed"),
          ...(retryable ? { retry: () => run(turn) } : {}), draft: turn });
      }
    } finally { finish(signal); }
    if (next && !signal.aborted) {
      const content = next.text;
      setMessages(previous => [...previous, { role: "user", content, automatic: true }]);
      void run(next);
    }
  }

  function send(text: string, sources: readonly Source[] = []) {
    if (!owner || request.current) return;
    const role = thread?.role ?? (sources.length ? PARTNER_ROLE_ID.knowledgePartner : routeRoles(text)[0]);
    setMessages(previous => [...previous, { role: "user", content: text,
      ...(sources.length ? { detail: sources.map(source => source instanceof File ? source.name : source.title).join(" · ") } : {}) }]);
    void run({ text, sources: [...sources], role, thread, requestId: crypto.randomUUID() });
  }

  async function resume(id: string) {
    if (!owner || request.current) return;
    const signal = begin();
    try {
      const response = await fetch("/api/ai/conversations/" + encodeURIComponent(id), { signal: boundedSignal(signal, 45_000), cache: "no-store" });
      if (!response.ok) throw new Error();
      const { conversation }: { conversation: AIConversation } = await response.json();
      if (signal.aborted || conversation.id !== id) throw new Error();
      const history = conversation.messages;
      const original = history.find(m => m.kind === "idea")?.content || history[0]?.content;
      if (!original) throw new Error();
      const role = conversation.partnerRole;
      const structured = [...history].reverse().find(m => isPartnerResponse(m.metadata?.structuredResponse))?.metadata?.structuredResponse;
      const previousDocumentMessage = [...history].reverse().find(m => m.role === "assistant" && typeof m.metadata?.sourceDocumentId === "string");
      const lastFile = previousDocumentMessage && typeof previousDocumentMessage.metadata?.sourceDocumentId === "string"
        ? { id: previousDocumentMessage.metadata.sourceDocumentId,
            title: typeof previousDocumentMessage.metadata?.sourceDocumentTitle === "string" ? previousDocumentMessage.metadata.sourceDocumentTitle : t("originalDocument") }
        : undefined;
      const restored = { id, role, original, perspective: JSON.stringify(structured ?? {}), ...(lastFile ? { lastFile } : {}) };
      setThread(restored);
      setMessages(history.map(m => {
        const result = m.metadata?.structuredResponse;
        const receipt = receiptText(m.metadata?.workspaceContextReceipt, locale);
        const proposalId = typeof m.metadata?.actionRequestId === "string" ? m.metadata.actionRequestId : m.id;
        const sourceDocumentId = typeof m.metadata?.sourceDocumentId === "string" ? m.metadata.sourceDocumentId : undefined;
        const plan = draftPlanFromProposal(m.metadata?.proposal, proposalId, id,
          sourceDocumentId ? { id: sourceDocumentId, title: t("originalDocument") } : undefined);
        const spreadsheetPreview = isSpreadsheetPreview(m.metadata?.spreadsheetPreview) ? m.metadata.spreadsheetPreview : undefined;
        const spreadsheetArtifactReference = isSpreadsheetArtifactReference(m.metadata?.spreadsheetArtifactReference)
          ? m.metadata.spreadsheetArtifactReference : undefined;
        const spreadsheet = spreadsheetPreview ? { spreadsheetPreview,
          spreadsheetConversationId: spreadsheetArtifactReference?.sourceConversationId ?? id,
          ...(spreadsheetArtifactReference ? { spreadsheetArtifactReference } : {}) } : {};
        const ids = [...new Set([m.metadata?.sourceDocumentId,
          ...(Array.isArray(m.metadata?.sourceDocumentIds) ? m.metadata.sourceDocumentIds : [])].filter((value): value is string => typeof value === "string"))];
        const sourceDocuments = ids.map(sourceId => ({ id: sourceId,
          title: savedTitle(m.metadata?.sourceDocumentTitles, sourceId) ?? (sourceId === m.metadata?.sourceDocumentId && typeof m.metadata?.sourceDocumentTitle === "string" ? m.metadata.sourceDocumentTitle : t("savedDocument")) }));
        return isPartnerResponse(result) ? { role: m.role, content: result.perspective, detail: additionalDetails(result), receipt, plan,
          ...(sourceDocuments.length ? { sourceDocuments } : {}), ...spreadsheet }
          : { role: m.role, content: m.content, receipt, plan, ...(isWordSnapshot(m.metadata?.wordDocument) ? { wordDocument: m.metadata.wordDocument } : {}),
            ...(isSlideSnapshot(m.metadata?.slideDeck) ? { slideDeck: m.metadata.slideDeck } : {}),
            ...(isAnalysisSnapshot(m.metadata?.dataAnalysis) ? { dataAnalysis: m.metadata.dataAnalysis } : {}),
            ...(isEmailSnapshot(m.metadata?.emailDraft) ? { emailDraft: m.metadata.emailDraft } : {}),
            ...(isLetterSnapshot(m.metadata?.letter) ? { letter: m.metadata.letter, letterConversationId: id } : {}), ...(sourceDocuments.length ? { sourceDocuments } : {}), ...spreadsheet };
      }));
      const last = history.at(-1);
      if (last?.role === "user" && (last.status === "failed" || last.status === "save_failed")) {
        setFailure({ message: t("retryLast"),
          retry: () => run({ role, requestId: last.id, retryId: last.id, text: last.content, sources: [],
            thread: last.kind === "idea" ? { ...restored, original: "" } : restored }) });
      }
    } catch {
      if (!signal.aborted) setFailure({ message: t("openFailed"), retry: () => resume(id) });
    } finally { finish(signal); }
  }
  /** Keep edits when the user leaves Home and comes back. */
  function updateEmail(id: string, content: EmailContent) {
    setMessages(list => list.map(m => m.emailDraft?.draft.id === id ? { ...m, emailDraft: { ...m.emailDraft, content } } : m));
  }
  // Keep the lock and the exact retry identity above route changes.
  const saving = useRef(new Set<string>());
  function updatePlan(id: string, plan?: DraftPlan) {
    setMessages(list => list.map(m => m.plan?.id === id ? { ...m, plan } : m));
  }
  async function savePlan(plan: DraftPlan, tasks: ReturnType<typeof useCloudTasks>) {
    if (!owner || plan.status === "saved" || saving.current.has(plan.id)) return;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const { error } = checkPlan(plan, zone);
    if (error) { updatePlan(plan.id, { ...plan, error }); return; }
    const duplicate = isDuplicateConfirmedPlan(plan, messages.flatMap(message => message.plan ? [message.plan] : []));
    if (duplicate) {
      updatePlan(plan.id, { ...plan, error: t("duplicate") });
      return;
    }
    saving.current.add(plan.id);
    updatePlan(plan.id, { ...plan, status: "saving", error: undefined });
    try {
      await saveConfirmedPlan(plan, owner, tasks, zone);
      updatePlan(plan.id, { ...plan, status: "saved" });
    } catch {
      updatePlan(plan.id, { ...plan, status: "failed", error: t("planFailed") });
      saving.current.delete(plan.id);
    }
  }
  function reset() {
    if (request.current) return;
    setMessages([]);
    setThread(undefined);
    setFailure(undefined);
  }
  /** Close the open conversation after it was deleted elsewhere in the app. */
  function forget(id: string) {
    if (thread?.id !== id) return;
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setProgress(undefined);
    reset();
  }
  return { messages, answerLetter, updateEmail, updatePlan, savePlan, send, resume, busy, progress, failure, reset, forget, dismissFailure: () => setFailure(undefined), limit: thread ? 1200 : 4000 };
}
