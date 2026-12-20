import { additionalDetails, presentationFor } from "../../lib/ai/presentation";
import { checkPlan, type DraftPlan } from "../../lib/ai/plan";
import { createClientCalendarEvent } from "../../lib/calendar/client";
import type { useCloudTasks } from "../../lib/tasks/client";
import { useEffect, useRef, useState } from "react";
import { PARTNER_ROLE_ID, validateAIASKOutput, type PartnerRole, type AIASKWorkspaceContextOptions } from "../../lib/ai/contracts";
import { type AIConversation, isPartnerResponse } from "../../lib/ai/conversations";
import { readAIContextReceipt, describeAIContextReceipt } from "../../lib/ai/context-receipt";
import { routeRoles } from "../../lib/ai/role-router";
import { browserReminderPreferences, reminderIntent } from "../../lib/ai/capabilities";
import { savePrivateCapture } from "../../lib/documents/capture";
import { selectedOfficeText } from "../../lib/documents/client";
import { isOfficeDocumentMimeType, type DocumentRecord } from "../../lib/documents/types";

export type Source = File | DocumentRecord;
type Message = { role: "user" | "assistant"; content: string; detail?: string; receipt?: string; plan?: DraftPlan };
type Thread = { lastFile?: { id: string; title: string }; id: string; role: PartnerRole; original: string; perspective: string };
type Turn = {
  text: string; requestId: string; options: AIASKWorkspaceContextOptions;
  source?: Source; thread?: Thread; retryId?: string; role: PartnerRole;
};
type Failure = { message: string; retry: () => void; saveOnly?: boolean };
const blank = { notes: false, calendar: false, tasks: false, proactive: false };

function receiptText(raw: unknown) {
  const receipt = readAIContextReceipt(raw);
  return receipt ? describeAIContextReceipt(receipt).join(" · ") : undefined;
}

export function useConversation(owner: string | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [thread, setThread] = useState<Thread>();
  const [busy, setBusy] = useState(false);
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
    }
  }

  async function recover(id: string, body: string) {
    if (request.current) return;
    const signal = begin();
    try {
      const response = await fetch("/api/ai/conversations/" + id, {
        method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
      });
      if (!response.ok) throw new Error();
    } catch {
      if (!signal.aborted) setFailure({ message: "Reply still unsaved.", retry: () => recover(id, body), saveOnly: true });
    } finally { finish(signal); }
  }

  async function run(turn: Turn) {
    if (request.current || !owner) return;
    const signal = begin();
    try {
      if (turn.source instanceof File) {
        try {
          turn.source = await savePrivateCapture(owner, turn.source, "Document");
        } catch {
          throw new Error("Could not save this attachment. Check the file type and connection.");
        }
      }
      const doc = turn.source;
      const officeText = doc && isOfficeDocumentMimeType(doc.mime_type) ? await selectedOfficeText(owner, doc.id) : undefined;
      if (signal.aborted) return;
      const response = await fetch("/api/ai/run", {
        method: "POST", signal, headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "X-AIASK-Home": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedUserId: owner, partnerRole: turn.role, userMessage: turn.text,
          requestId: turn.retryId ?? turn.requestId, retryMessageId: turn.retryId,
          workspaceContextOptions: turn.options,
          context: {
            ...(doc ? { selectedDocumentId: doc.id, readOriginal: true, officeText } : {}),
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
        }
        throw new Error(response.status === 401 ? "Sign in again to continue." : "Could not get a reply. Please retry.");
      }
      const result = validateAIASKOutput(payload);
      if (!result?.conversationId || result.partnerRole !== turn.role || !(result.result || result.answer)) {
        throw new Error("The reply was incomplete. Please retry.");
      }
      const id = result.conversationId;
      // A reference can be linked without sending the original file again.
      const linked = doc ?? (/this (?:letter|document|file)|这(?:封信|份文件)|dies(?:en|em|es) (?:brief|dokument)/i.test(turn.text) ? turn.thread?.lastFile : undefined);
      setThread({ id, lastFile: doc ? { id: doc.id, title: doc.title } : undefined, role: turn.role, original: turn.thread?.original || turn.text,
        perspective: result.result ? JSON.stringify(result.result) : turn.thread?.perspective ?? "" });
      const proposal = payload.proposal;
      const plan: DraftPlan | undefined = proposal && ["event", "task", "reminder"].includes(proposal.kind) ?
        { ...proposal, id: turn.requestId, conversation: id, documentId: linked?.id, documentName: linked?.title } : undefined;
      const style = presentationFor(turn.text, { introduction: result.model === "aiask-registry", action: !!plan, document: !!doc });
      setMessages(previous => [...previous, { role: "assistant", plan, content: result.answer || result.result!.perspective,
        receipt: receiptText(payload.contextReceipt), detail: result.result && style !== "action" && style !== "introduction" ? additionalDetails(result.result) : undefined }]);
      if (result.saved === false) {
        const body = JSON.stringify({ action: "retry_save", userMessageId: result.userMessageId,
          reply: { kind: result.result ? "structured_response" : "follow_up", result: result.result,
            answer: result.answer, model: result.model, usage: result.usage } });
        setFailure({ message: "Reply received but not saved.", retry: () => recover(id, body), saveOnly: true });
      }
    } catch (error) {
      if (!signal.aborted) setFailure({ message: error instanceof Error ? error.message : "Could not send.", retry: () => run(turn) });
    } finally { finish(signal); }
  }

  function send(text: string, options: AIASKWorkspaceContextOptions, source?: Source) {
    if (!owner || request.current || failure) return;
    const role = thread?.role ?? (source ? PARTNER_ROLE_ID.knowledgePartner : routeRoles(text)[0]);
    setMessages(previous => [...previous, { role: "user", content: text,
      detail: source instanceof File ? source.name : source?.title }]);
    void run({ text, options, source, role, thread, requestId: crypto.randomUUID() });
  }

  async function resume(id: string) {
    if (!owner || request.current) return;
    const signal = begin();
    try {
      const response = await fetch("/api/ai/conversations/" + encodeURIComponent(id), { signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      const { conversation }: { conversation: AIConversation } = await response.json();
      if (signal.aborted || conversation.id !== id) throw new Error();
      const history = conversation.messages;
      const original = history.find(m => m.kind === "idea")?.content || history[0]?.content;
      if (!original) throw new Error();
      const role = conversation.partnerRole;
      const structured = history.find(m => m.kind === "structured_response")?.metadata?.structuredResponse;
      const restored = { id, role, original, perspective: JSON.stringify(structured ?? {}) };
      setThread(restored);
      setMessages(history.map(m => {
        const result = m.metadata?.structuredResponse;
        const receipt = receiptText(m.metadata?.workspaceContextReceipt);
        return isPartnerResponse(result) ? { role: m.role, content: result.perspective, detail: additionalDetails(result), receipt } : { role: m.role, content: m.content, receipt };
      }));
      const last = history.at(-1);
      if (last?.role === "user" && (last.status === "failed" || last.status === "save_failed")) {
        setFailure({ message: "Retry the last message without additional files or workspace context.",
          retry: () => run({ role, requestId: last.id, retryId: last.id, text: last.content, options: blank,
            thread: last.kind === "idea" ? { ...restored, original: "" } : restored }) });
      }
    } catch {
      if (!signal.aborted) setFailure({ message: "Could not open this conversation.", retry: () => resume(id) });
    } finally { finish(signal); }
  }
  // Keep the lock and the exact retry identity above route changes.
  const saving = useRef(new Set<string>());
  function updatePlan(id: string, plan?: DraftPlan) {
    setMessages(list => list.map(m => m.plan?.id === id ? { ...m, plan } : m));
  }
  async function savePlan(plan: DraftPlan, tasks: ReturnType<typeof useCloudTasks>) {
    if (!owner || plan.status === "saved" || saving.current.has(plan.id)) return;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const { error, instant } = checkPlan(plan, zone);
    if (error) { updatePlan(plan.id, { ...plan, error }); return; }
    const duplicate = messages.some(({ plan: other }) => other && other.id !== plan.id &&
      (other.status === "saving" || other.status === "saved") && other.kind === plan.kind &&
      other.date === plan.date && other.time === plan.time && other.title.trim().toLowerCase() === plan.title.trim().toLowerCase());
    if (duplicate) {
      updatePlan(plan.id, { ...plan, error: "Already confirmed in this conversation. Check Planner." });
      return;
    }
    saving.current.add(plan.id);
    updatePlan(plan.id, { ...plan, status: "saving", error: undefined });
    const base = { title: plan.title.trim(), description: plan.description.trim(), priority: "onTrack" as const,
      ideaId: null, sourceDocumentId: plan.documentId ?? null };
    try {
      if (plan.kind === "event") {
        const saved = await createClientCalendarEvent(plan.id, owner, { ...base, taskId: null, scheduledDate: plan.date,
          scheduledTime: plan.time || null, timezoneName: zone });
        // The RPC generates its own row ID. The supplied ID is an idempotency key.
        if (!saved.id) throw new Error();
      } else {
        const saved = await tasks.create(plan.id, { ...base, status: "open", dueDate: plan.kind === "reminder" ? plan.deadline || null : plan.date,
          remindAt: plan.kind === "reminder" ? instant : null, remindedAt: null, reminderPending: false,
          completedAt: null, originConversationId: plan.conversation });
        if (!saved.id) throw new Error();
      }
      updatePlan(plan.id, { ...plan, status: "saved" });
    } catch {
      updatePlan(plan.id, { ...plan, status: "failed", error: "Save not confirmed. Check Planner or retry this suggestion." });
      saving.current.delete(plan.id);
    }
  }
  function reset() {
    if (request.current) return;
    setMessages([]);
    setThread(undefined);
    setFailure(undefined);
  }
  return { messages, updatePlan, savePlan, send, resume, busy, failure, reset, dismissFailure: () => setFailure(undefined), limit: thread ? 1200 : 4000 };
}
