"use client";

import { useTranslations } from "next-intl";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, LoaderCircle, MessageCircle, Send, X } from "lucide-react";

import { PARTNER_ROLE_ID, validateAIASKOutput, validatePlannerChange, type AIASKContext, type PlannerChange } from "../lib/ai/contracts";

import { browserReminderPreferences, isStandaloneHelp } from "../lib/ai/capabilities";
import MarkdownContent from "./partners/MarkdownContent";
import { followUpScope, lookupKind } from "../lib/planner/lookup";
import { queryCalendar } from "../lib/calendar/query";
import type { PlannerEvent } from "../lib/workspace/browser-records";

type Props = {
  calendarStatus?: string;
  taskStatus?: string;
  demoEvents?: PlannerEvent[];
  scope: "calendar" | "todos";
  context: AIASKContext;
  userId: string | null;
  onConfirm: (change: PlannerChange, conversationId: string) => string | null | Promise<string | null>;
};
type RetryAction =
  | { kind: "request"; conversationId: string; userMessageId: string }
  | { kind: "save_reply"; userMessageId: string; model?: string; usage?: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } };
type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: string;
  metadata?: Record<string, unknown>;
  historical?: boolean;
  retry?: RetryAction;
};
type HistoryRequest = { identity: string; promise: Promise<ChatMessage[]> };

const STORAGE_UNAVAILABLE = "\u0000storage-unavailable";
const CONVERSATION_STORAGE_EVENT = "aiask:planner-conversation-storage";

function readConversationId(storageKey: string) {
  try {
    return window.sessionStorage.getItem(storageKey) ?? "";
  } catch {
    return STORAGE_UNAVAILABLE;
  }
}

function subscribeToConversationId(storageKey: string, onChange: () => void) {
  const onPlannerStorageChange = (event: Event) => {
    if ((event as CustomEvent<{ key?: string }>).detail?.key === storageKey) onChange();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey) onChange();
  };
  window.addEventListener(CONVERSATION_STORAGE_EVENT, onPlannerStorageChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CONVERSATION_STORAGE_EVENT, onPlannerStorageChange);
    window.removeEventListener("storage", onStorage);
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function readHistory(value: unknown, conversationId: string): ChatMessage[] | null {
  if (!isRecord(value) || !isRecord(value.conversation) || !Array.isArray(value.conversation.messages)) return null;
  const messages: ChatMessage[] = [];
  for (const item of value.conversation.messages) {
    if (!isRecord(item) || (item.role !== "user" && item.role !== "assistant") || typeof item.content !== "string") continue;
    const id = typeof item.id === "string" ? item.id : `${messages.length}`;
    const status = typeof item.status === "string" ? item.status : undefined;
    messages.push({
      id,
      role: item.role,
      content: item.content,
      status,
      historical: true,
      metadata: isRecord(item.metadata) ? item.metadata : undefined,
      retry: item.role === "user" && (status === "failed" || status === "save_failed") && typeof item.id === "string"
        ? { kind: "request", conversationId, userMessageId: item.id }
        : undefined,
    });
  }
  return messages;
}

function records(context: AIASKContext, field: "relevantTasks" | "relevantCalendarItems") {
  return (context[field] ?? []).flatMap(item => {
    try {
      const record: unknown = JSON.parse(item);
      return isRecord(record) ? [record] : [];
    } catch {
      return [];
    }
  });
}

function describeChange(change: PlannerChange, context: AIASKContext) {
  const tasks = records(context, "relevantTasks");
  const events = records(context, "relevantCalendarItems");
  const target = change.action.includes("task")
    ? tasks.find(item => item.id === change.targetId)
    : events.find(item => item.id === change.targetId);
  const currentTitle = typeof target?.title === "string" ? target.title : "the selected record";
  const date = (value: string | null) => value || "no due date";

  if (change.action === "create_task") {
    return `Add task “${change.title}”${change.dueDate ? `, due ${change.dueDate}` : " without a due date"}${change.ideaId ? " and link its related idea" : ""}.`;
  }
  if (change.action === "create_calendar_event") {
    return `Add “${change.title}” to Calendar on ${change.scheduledDate}${change.scheduledTime ? ` at ${change.scheduledTime}` : " (all day)"}, with a linked task.`;
  }
  if (change.action === "delete_task") return `Delete task “${currentTitle}” and its linked calendar deadline, if any.`;
  if (change.action === "delete_calendar_event") return `Delete “${currentTitle}” and its linked task, if any.`;

  const updates: string[] = [];
  if (change.fields.includes("title")) updates.push(`title to “${change.title}”`);
  if (change.fields.includes("dueDate")) updates.push(`due date to ${date(change.dueDate)}`);
  if (change.fields.includes("scheduledDate")) updates.push(`date to ${date(change.scheduledDate)}`);
  if (change.fields.includes("scheduledTime")) updates.push(`time to ${change.scheduledTime || "all day"}`);
  if (change.fields.includes("status")) updates.push(`status to ${change.status}`);
  if (change.fields.includes("priority")) updates.push(`priority to ${change.priority}`);
  if (change.fields.includes("ideaId")) updates.push(change.ideaId ? "link the related idea" : "remove the related idea link");
  return `Update “${currentTitle}”: ${updates.join(", ")}. Linked task/calendar details will stay in sync.`;
}

function historicalChange(message: ChatMessage) {
  if (!message.historical || message.role !== "assistant") return null;
  const change = validatePlannerChange(message.metadata?.plannerChange);
  return change?.action === "none" ? null : change;
}

export default function PlannerAIChat({ scope, context, userId, onConfirm, calendarStatus, taskStatus, demoEvents }: Props) {
  const status = scope === "calendar" ? calendarStatus : taskStatus;
  const blocked = status !== "ready";
  const ui = useTranslations("simple");
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const requestInFlight = useRef(false);
  const historyRequest = useRef<HistoryRequest | null>(null);
  const [historyCycle, setHistoryCycle] = useState(0);
  const [historySettledKey, setHistorySettledKey] = useState("");
  const [savingMessageId, setSavingMessageId] = useState<string | null>(null);
  const [pendingChange, setPendingChange] = useState<PlannerChange | null>(null);
  const [savingChange, setSavingChange] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const storageKey = "aiask-ai-planner-conversation:" + (userId ?? "local");
  const subscribe = useCallback((onChange: () => void) => subscribeToConversationId(storageKey, onChange), [storageKey]);
  const getSnapshot = useCallback(() => readConversationId(storageKey), [storageKey]);
  const storedConversationId = useSyncExternalStore(subscribe, getSnapshot, () => "");
  const storageReady = storedConversationId !== STORAGE_UNAVAILABLE;
  const conversationId = storageReady ? storedConversationId : "";
  const historyIdentity = JSON.stringify([userId, conversationId]);
  const historyRequestKey = JSON.stringify([userId, conversationId, historyCycle]);
  const shouldLoadHistory = Boolean(open && storageReady && conversationId && userId && messages.length === 0);
  const loadingHistory = shouldLoadHistory && historySettledKey !== historyRequestKey;
  const preview = useMemo(() => pendingChange ? describeChange(pendingChange, context) : "", [pendingChange, context]);

  useEffect(() => {
    if (!shouldLoadHistory || historySettledKey === historyRequestKey) return;
    let active = true;
    let request = historyRequest.current;
    if (!request || request.identity !== historyIdentity) {
      const promise = fetch("/api/ai/conversations/" + encodeURIComponent(conversationId), { cache: "no-store" })
        .then(async response => {
          const payload: unknown = await response.json();
          if (response.status === 404) {
            // The conversation was deleted. Start a new one with the next message.
            window.sessionStorage.removeItem(storageKey);
            window.dispatchEvent(new CustomEvent(CONVERSATION_STORAGE_EVENT, { detail: { key: storageKey } }));
            return [];
          }
          if (!response.ok) {
            const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
              ? payload.error.message : "The AI Partner conversation could not be loaded.";
            throw new Error(message);
          }
          const history = readHistory(payload, conversationId);
          if (!history) throw new Error("The AI Partner returned an invalid conversation history.");
          return history;
        });
      request = { identity: historyIdentity, promise };
      historyRequest.current = request;
    }
    void request.promise
      .then(history => { if (active) setMessages(history); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "The AI Partner conversation could not be loaded."); })
      .finally(() => {
        if (!active) return;
        if (historyRequest.current === request) historyRequest.current = null;
        setHistorySettledKey(historyRequestKey);
      });
    return () => { active = false; };
  }, [shouldLoadHistory, historySettledKey, historyRequestKey, historyIdentity, conversationId, storageKey]);
  async function runMessageRequest(userMessage: string, messageId: string, retryAction?: RetryAction) {
    let nextRetry: RetryAction | undefined = retryAction;
    const now = new Date();
    const currentDate = localDateKey(now);
    const index = messages.findIndex(message => message.id === messageId);
    const prior = index < 0 ? messages : messages.slice(0, index);
    const previous = prior.filter(message => message.role === "user").at(-1)?.content;
    const source = followUpScope(userMessage, previous, scope);
    const lookup = lookupKind(userMessage, currentDate, source);
    const calendarTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const requestContext: AIASKContext = isStandaloneHelp(userMessage) ? { currentDate } : lookup ? {
      currentDate, calendarTimeZone,
      userPreferences: { scope: source, ...browserReminderPreferences(userMessage) },
    } : { ...context, currentDate };
    try {
      if (demoEvents) {
        const answer = lookup === "calendar" ? queryCalendar(userMessage, demoEvents, calendarTimeZone, now).answer
          : lookup === "reminder" ? "To set an in-app reminder, open To-do, edit an open task, choose a future Reminder time and save. Keep the planner open. AIASK cannot send push reminders when the page is closed. No reminder was set."
          : null;
        setMessages(current => [
          ...current.map(message => message.id === messageId ? { ...message, status: "completed" } : message),
          { id: crypto.randomUUID(), role: "assistant", content: answer ?? "Sign in for AI analysis. In demo mode, try “What are my upcoming events?”" },
        ]);
        return;
      }
      const response = await fetch("/api/ai/run", {
        method: "POST",
        headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "follow_up",
          plannerChat: true,
          partnerRole: PARTNER_ROLE_ID.planner,
          conversationId: retryAction?.kind === "request" ? retryAction.conversationId : conversationId || undefined,
          retryMessageId: retryAction?.kind === "request" ? retryAction.userMessageId : undefined,
          userMessage,
          originalIdea: `AI Partner conversation for ${scope === "calendar" ? "Calendar" : "To-do"}`,
          perspectiveContext: "The user is asking for planning help grounded in their current Calendar or To-do page.",
          history: [{ role: "user", content: userMessage }],
          context: requestContext,
          expectedUserId: userId ?? undefined,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        if (isRecord(payload) && typeof payload.conversationId === "string") {
          saveConversationId(payload.conversationId);
          if (payload.historySaved === true && typeof payload.userMessageId === "string") {
            nextRetry = { kind: "request", conversationId: payload.conversationId, userMessageId: payload.userMessageId };
          }
        }
        const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
          ? payload.error.message : "The AI Partner could not respond. Please try again.";
        throw new Error(message);
      }

      const output = validateAIASKOutput(payload);
      if (!output || output.partnerRole !== PARTNER_ROLE_ID.planner || !output.answer || !output.conversationId) {
        throw new Error("The AI Partner returned an incomplete response. Please try again.");
      }
      saveConversationId(output.conversationId);
      const replyRetry: RetryAction | undefined = output.saved === false && output.userMessageId
        ? { kind: "save_reply", userMessageId: output.userMessageId, model: output.model, usage: output.usage }
        : undefined;
      setMessages(current => [
        ...current.map(message => message.id === messageId ? { ...message, status: "completed", retry: undefined } : message),
        {
          id: output.messageId ?? `${Date.now()}-assistant`,
          role: "assistant",
          content: output.answer!,
          status: output.saved === false ? "save_failed" : "completed",
          metadata: output.plannerChange ? { plannerChange: output.plannerChange } : undefined,
          retry: replyRetry,
        },
      ]);
      setPendingChange(output.plannerChange && output.plannerChange.action !== "none" ? output.plannerChange : null);
      if (output.saved === false) setError("The reply is shown, but it could not be saved to conversation history.");
    } catch (cause) {
      setMessages(current => current.map(message => message.id === messageId ? { ...message, status: "failed", retry: nextRetry } : message));
      setError(cause instanceof Error ? cause.message : "The AI Partner could not respond. Please try again.");
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const userMessage = draft.trim();
    if (!userMessage || requestInFlight.current || loading || pendingChange || blocked || (!demoEvents && (!storageReady || !userId))) return;
    requestInFlight.current = true;
    setLoading(true);
    setError("");
    setNotice("");
    setDraft("");
    const messageId = `local-${crypto.randomUUID()}`;
    setMessages(current => [...current, { id: messageId, role: "user", content: userMessage, status: "pending" }]);
    try {
      await runMessageRequest(userMessage, messageId);
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }

  function saveConversationId(id: string) {
    try {
      window.sessionStorage.setItem(storageKey, id);
      window.dispatchEvent(new CustomEvent(CONVERSATION_STORAGE_EVENT, { detail: { key: storageKey } }));
    } catch {
      setError("The conversation is saved on the server, but this browser could not remember it for later.");
    }
  }

  async function retrySavingReply(message: ChatMessage) {
    const retry = message.retry;
    if (!retry || retry.kind !== "save_reply" || !conversationId || savingMessageId) return;
    setSavingMessageId(message.id);
    setError("");
    try {
      const response = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "retry_save",
          userMessageId: retry.userMessageId,
          reply: {
            kind: "follow_up",
            answer: message.content,
            plannerChange: message.metadata?.plannerChange,
            model: retry.model,
            usage: retry.usage,
          },
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const messageText = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
          ? payload.error.message : "The AI reply could not be saved.";
        throw new Error(messageText);
      }
      setMessages(current => current.map(item => item.id === message.id ? { ...item, status: "completed", retry: undefined } : item));
      setNotice("The reply was saved to your AI Partner history.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The AI reply could not be saved.");
    } finally {
      setSavingMessageId(null);
    }
  }

  async function retryFailedRequest(message: ChatMessage) {
    const retry = message.retry;
    if (!retry || retry.kind !== "request" || requestInFlight.current || loading || pendingChange || blocked || !userId) return;
    requestInFlight.current = true;
    setLoading(true);
    setError("");
    setNotice("");
    setMessages(current => current.map(item => item.id === message.id ? { ...item, status: "pending", retry: undefined } : item));
    try {
      await runMessageRequest(message.content, message.id, retry);
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }

  async function confirmChange() {
    if (!pendingChange || savingChange) return;
    setSavingChange(true);
    setError("");
    try {
      const failure = await onConfirm(pendingChange, conversationId);
      if (failure) {
        setError(failure);
        return;
      }
      setPendingChange(null);
      setNotice("Confirmed change saved to your Calendar and To-do.");
    } catch {
      setError("The confirmed change could not be saved. Review the current Calendar and try again.");
    } finally {
      setSavingChange(false);
    }
  }

  return <section className="planner-ai" aria-label="AI Partner">
    <button className="planner-ai-trigger" type="button" aria-expanded={open} onClick={() => { const nextOpen = !open; setOpen(nextOpen); if (nextOpen) setHistoryCycle(cycle => cycle + 1); setError(""); }}>
      <MessageCircle size={16}/>{open ? ui("close") : ui("ask")}
    </button>
    {open && <div className="planner-ai-panel">
      <header className="planner-ai-heading">
        <div><span className="section-kicker">{ui("partner")}</span><h2>Plan with your current {scope === "calendar" ? "calendar" : "tasks"}</h2><p>Questions use only relevant records from this page. Suggested changes need your confirmation.</p></div>
        <button type="button" className="planner-ai-close" aria-label="Close AI Partner" onClick={() => setOpen(false)}><X size={17}/></button>
      </header>
      <div className="planner-ai-messages" aria-live="polite">
        {loadingHistory && <p className="planner-ai-state" role="status"><LoaderCircle size={15} className="planner-ai-spin"/> Loading conversation history…</p>}
        {blocked && <p className="planner-ai-state" role="status">{status === "loading" ? "Loading planner records…" : "Planner records are unavailable. Reload the page before asking about your schedule."}</p>}
        {!userId && !demoEvents && <p className="planner-ai-state" role="status">Verify your sign-in before starting an AI Partner conversation.</p>}
        {!loadingHistory && messages.length === 0 && <p className="planner-ai-empty">Ask about free time, overdue tasks, priorities, schedule conflicts, or a next step.</p>}
        {messages.map(message => <article className={`planner-ai-message ${message.role}`} key={message.id}>
          <div className="planner-ai-message-label">
            {message.role === "user" ? "You" : ui("partner")}
            {message.role === "user" && message.status === "failed" && " · response failed"}
            {message.role === "user" && message.status === "save_failed" && " · answer not saved"}
            {message.role === "assistant" && message.status === "save_failed" && " · history not saved"}
          </div>
          {message.role === "assistant" ? <MarkdownContent content={message.content}/> : <p>{message.content}</p>}
          {historicalChange(message) && <small className="planner-ai-history-preview">Past suggestion: {describeChange(historicalChange(message)!, context)}</small>}
          {message.retry?.kind === "request" && <button type="button" className="planner-ai-retry" onClick={() => void retryFailedRequest(message)} disabled={Boolean(pendingChange) || blocked || loading || savingMessageId !== null}>
            {loading && message.status === "pending" ? "Retrying answer…" : "Retry answer"}
          </button>}
          {message.retry?.kind === "save_reply" && <button type="button" className="planner-ai-retry" onClick={() => void retrySavingReply(message)} disabled={blocked || loading || savingMessageId !== null}>
            {savingMessageId === message.id ? "Saving reply…" : "Retry saving reply"}
          </button>}
        </article>)}
        {loading && <p className="planner-ai-state" role="status"><LoaderCircle size={15} className="planner-ai-spin"/> AI Partner is thinking…</p>}
      </div>
      {pendingChange && <div className="planner-ai-preview" role="group" aria-label="Proposed change preview">
        <b>Review before saving</b><p>{preview}</p>
        <div><button type="button" className="button button-dark" onClick={() => void confirmChange()} disabled={savingChange}>{savingChange ? <><LoaderCircle size={14} className="planner-ai-spin"/> Saving…</> : <><Check size={14}/> Confirm and save</>}</button><button type="button" className="planner-ai-cancel" onClick={() => { setPendingChange(null); setError(""); setNotice("Suggestion cancelled. No planner data was changed."); }}>Cancel</button></div>
      </div>}
      {notice && <p className="planner-ai-notice" role="status">{notice}</p>}
      {!storageReady && <p className="planner-ai-error" role="alert">This browser could not access session storage. Conversation history may not be resumed after navigation.</p>}
      {error && <p className="planner-ai-error" role="alert">{error}</p>}
      <form className="planner-ai-form" onSubmit={sendMessage}>
        <label className="sr-only" htmlFor={`planner-ai-input-${scope}`}>Ask AI Partner</label>
        <textarea id={`planner-ai-input-${scope}`} value={draft} onChange={event => setDraft(event.target.value)} placeholder="Ask about your schedule or tasks…" rows={2} disabled={loading || Boolean(pendingChange) || loadingHistory}/>
        <button type="submit" className="button button-dark" disabled={!draft.trim() || loading || Boolean(pendingChange) || loadingHistory || blocked || (!demoEvents && (!storageReady || !userId))} aria-label="Send message"><Send size={15}/><span>Ask</span></button>
      </form>
    </div>}
  </section>;
}
