"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useInterfaceText } from "../../i18n/client";
import { ChevronDown, Send, Sparkles } from "lucide-react";
import MarkdownContent from "../partners/MarkdownContent";
import { additionalSections } from "../../lib/ai/presentation";
import { formatPartnerResponse } from "../../lib/ai/conversations";
import { PARTNER_ROLE_ID, type PartnerResponse } from "../../lib/ai/contracts";
import type { AIConversation } from "../../lib/ai/conversations";
import { workflowCoachContext, type WorkflowCoachRequest } from "../../lib/proactive/coach";
import type { IdeaRecord, PlannerData } from "../../lib/workspace/browser-records";
import AIDataAccess from "../AIDataAccess";

type CoachMessage = { id: string; role: "user" | "assistant"; content: string; status?: "pending" | "completed" | "failed"; result?: PartnerResponse };
type CoachRetry = { question: string; localMessageId: string; body: Record<string, unknown>; retryMessageId?: string; conversationId?: string };
type CoachError = { message: string; needsSignIn: boolean; retryable: boolean };
type WorkspaceCoachProps = {
  ideas: IdeaRecord[]; planner: PlannerData; onShowHistory: () => void;
  workflowRequest?: WorkflowCoachRequest; expectedUserId?: string;
  onClearWorkflow?: () => void; onConversationLinked?: (caseId: string, conversationId: string) => void;
};

const coachPrompts = [
  "Which note should I focus on now?",
  "What might be slowing my follow-through?",
  "How can I make my next step easier?",
  "What progress pattern do you notice?",
];
const workflowPrompts = ["What might be blocking this task?", "Help me list the questions to clarify this blocker.", "What is one useful next step?"];

function shortCoachText(value: string, maxLength = 320) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > maxLength ? normalized.slice(0, maxLength - 3).trimEnd() + "..." : normalized;
}

export default function WorkspaceCoach({ onShowHistory, workflowRequest, expectedUserId, onClearWorkflow, onConversationLinked }: WorkspaceCoachProps) {
  const ui = useTranslations("simple");
  const { tx, say } = useInterfaceText();
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const [draft, setDraft] = useState(workflowRequest?.draft ?? "");
  const [contextEnabled, setContextEnabled] = useState(true);
  const [contextDetailsOpen, setContextDetailsOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(workflowRequest?.handoff.conversationId ?? null);
  const [historyLoading, setHistoryLoading] = useState(Boolean(workflowRequest?.handoff.conversationId));
  const [historyFailed, setHistoryFailed] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<CoachError | null>(null);
  const [retry, setRetry] = useState<CoachRetry | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const role = workflowRequest?.handoff.partnerRole ?? PARTNER_ROLE_ID.actionPartner;
  const snapshot = useMemo(() => workflowRequest ? workflowCoachContext(workflowRequest.handoff) : {}, [workflowRequest]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const existingId = workflowRequest?.handoff.conversationId;
    if (existingId && workflowRequest?.ownerId === expectedUserId) {
      void (async () => {
        try {
          const response = await fetch(`/api/ai/conversations/${encodeURIComponent(existingId)}`, { signal: controller.signal });
          const payload: { conversation?: AIConversation } = await response.json();
          if (controller.signal.aborted) return;
          if (!response.ok || !payload.conversation || !Array.isArray(payload.conversation.messages)) throw new Error("History unavailable");
          if (payload.conversation.partnerRole !== role) {
            setConversationId(null); // A different assigned Partner gets its own discussion; old history stays intact.
          } else {
            const history = payload.conversation.messages.filter(message => (message.role === "user" || message.role === "assistant") &&
              typeof message.content === "string" && message.status !== "pending" && message.status !== "failed");
            const selected = history.length > 30 ? [history[0], ...history.slice(-29)] : history;
            setMessages(selected.map(message => ({ id: message.id, role: message.role, content: message.content, status: "completed" })));
          }
        } catch {
          if (!controller.signal.aborted) { setHistoryFailed(true); setError({ message: "The linked discussion could not be loaded. You can explicitly start a new discussion.", needsSignIn: false, retryable: false }); }
        } finally { if (!controller.signal.aborted) setHistoryLoading(false); }
      })();
    }
    return () => { controller.abort(); lifetime.current = null; };
  }, [workflowRequest, expectedUserId, role]);
  const counts = {
    ideas: snapshot.relevantNotes?.length ?? 0,
    actions: snapshot.relevantTasks?.length ?? 0,
    calendar: snapshot.relevantCalendarItems?.length ?? 0,
    outcomes: snapshot.relevantDecisions?.length ?? 0,
  };
  const snapshotTotal = counts.ideas + counts.actions + counts.calendar + counts.outcomes;

  async function sendRequest(question: string, localMessageId: string, retryRequest?: CoachRetry) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || historyLoading || historyFailed || (workflowRequest && workflowRequest.ownerId !== expectedUserId)) return;
    const isFollowUp = messages.some(message => message.role === "assistant");
    const sharedContext = workflowRequest && contextEnabled && snapshotTotal > 0 ? snapshot : undefined;
    let body: Record<string, unknown>;
    if (retryRequest) {
      body = { ...retryRequest.body };
      if (retryRequest.conversationId) body.conversationId = retryRequest.conversationId;
      if (retryRequest.retryMessageId) body.retryMessageId = retryRequest.retryMessageId;
    } else if (isFollowUp) {
      const firstQuestion = messages.find(message => message.role === "user" && message.status !== "failed")?.content ?? question;
      const firstResponse = messages.find(message => message.role === "assistant");
      const history = [
        ...messages.filter(message => message.status !== "failed").map(message => ({ role: message.role, content: shortCoachText(message.content, 1200) })),
        { role: "user", content: question },
      ].slice(-8);
      body = {
        mode: "follow_up",
        partnerRole: role,
        userMessage: question,
        originalIdea: firstQuestion,
        perspectiveContext: firstResponse?.result ? formatPartnerResponse(firstResponse.result) : (firstResponse?.content ?? ""),
        history,
        ...(sharedContext ? { context: sharedContext } : {}),
        ...(conversationId ? { conversationId } : {}),
      };
    } else {
      body = {
        partnerRole: role,
        userMessage: question,
        responseMode: "normal",
        ...(sharedContext ? { context: sharedContext } : {}),
        ...(conversationId ? { conversationId } : {}),
      };
    }
    if (expectedUserId) body = { ...body, expectedUserId };

    setLoading(true);
    setError(null);
    setRetry(null);
    setSaveStatus("saving");
    try {
      const response = await fetch("/api/ai/run", {
        method: "POST",
        signal,
        headers: { "X-AIASK-Chat": workflowRequest ? "workflow" : "1", "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload: unknown = await response.json();
      if (signal.aborted) return;
      const data = payload && typeof payload === "object" ? payload as {
        answer?: string;
        conversationId?: string;
        error?: { code?: string; message?: string };
        historySaved?: boolean;
        result?: PartnerResponse;
        saved?: boolean;
        userMessageId?: string;
      } : {};
      if (data.conversationId) setConversationId(data.conversationId);
      if (!response.ok) {
        const code = data.error?.code ?? "";
        const needsSignIn = code === "sign_in_required";
        const retryable = !needsSignIn && code !== "auth_not_configured" && code !== "conversation_storage_unavailable";
        setMessages(current => current.map(message => message.id === localMessageId ? { ...message, status: "failed" } : message));
        setError({
          message: needsSignIn ? "Sign in to use AI Partner." : retryable ? (data.error?.message || "AI Partner could not complete this request.") : "AI Partner conversation storage is not ready for AI Partner yet.",
          needsSignIn,
          retryable,
        });
        setSaveStatus(data.historySaved ? "saved" : "idle");
        if (retryable) {
          setRetry({
            question,
            localMessageId,
            body: { ...body, ...(data.conversationId ? { conversationId: data.conversationId } : {}) },
            ...(data.historySaved && data.userMessageId ? { retryMessageId: data.userMessageId } : {}),
            ...(data.conversationId ? { conversationId: data.conversationId } : {}),
          });
        }
        return;
      }

      const result = data.result && typeof data.result === "object" ? data.result : undefined;
      const answer = typeof data.answer === "string" ? data.answer : result?.perspective;
      if (!answer) throw new Error("AI Partner returned an empty response. Please try again.");
      setMessages(current => [
        ...current.map(message => message.id === localMessageId ? { ...message, status: "completed" as const } : message),
        { id: "coach-ai-" + Date.now(), role: "assistant", content: answer, ...(result ? { result } : {}) },
      ]);
      setSaveStatus(data.saved === false ? "failed" : "saved");
      if (workflowRequest && data.conversationId) onConversationLinked?.(workflowRequest.handoff.caseId, data.conversationId);
    } catch (requestError) {
      if (signal.aborted) return;
      const message = requestError instanceof Error ? requestError.message : "AI Partner could not complete this request.";
      setMessages(current => current.map(item => item.id === localMessageId ? { ...item, status: "failed" } : item));
      setError({ message, needsSignIn: false, retryable: true });
      setSaveStatus("idle");
      setRetry({ question, localMessageId, body });
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  function submitQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || loading || historyLoading || historyFailed) return;
    const localMessageId = "coach-user-" + Date.now() + "-" + Math.random().toString(16).slice(2);
    setMessages(current => [...current, { id: localMessageId, role: "user", content: question, status: "pending" }]);
    setDraft("");
    void sendRequest(question, localMessageId);
  }

  function retryRequest() {
    if (!retry || loading) return;
    void sendRequest(retry.question, retry.localMessageId, retry);
  }

  function startNewConversation() {
    if (loading) return;
    setMessages([]);
    setDraft("");
    setConversationId(null);
    setError(null);
    setRetry(null);
    setSaveStatus("idle");
    setHistoryFailed(false);
  }

  return <section className="workspace-coach" aria-labelledby="workspace-coach-title">
    <div className="workspace-coach-heading">
      <div className="workspace-coach-identity">
        <span className="workspace-coach-icon"><Sparkles size={17} /></span>
        <div><span className="panel-kicker">{ui("partner")}</span><h2 id="workspace-coach-title">{ui("partnerNext")}</h2><p>{tx("coach.lead")}</p></div>
      </div>
      <div className="workspace-coach-actions">
        {messages.length > 0 && <button type="button" onClick={startNewConversation} disabled={loading}>{ui("newChat")}</button>}
        <button type="button" onClick={onShowHistory}>{ui("chatHistory")}</button>
      </div>
    </div>
    <p className="workspace-coach-boundary">{tx("coach.adviceOnly")}</p>
    {workflowRequest && <div className="proactive-coach-context"><strong>{tx("coach.workflowTitle")}</strong><p>{workflowRequest.handoff.context.source.snapshot.title}</p>
      <p>{tx("coach.workflowLead")}</p>
      <button type="button" onClick={onClearWorkflow} disabled={loading}>{tx("coach.back")}</button></div>}
    <AIDataAccess/>
    {workflowRequest && <div className="workspace-coach-context-controls">
      <label><input type="checkbox" checked={contextEnabled} onChange={event => setContextEnabled(event.target.checked)} /><span>{workflowRequest ? tx("coach.useWorkflow") : tx("coach.useWorkspace")}</span></label>
      <button type="button" aria-expanded={contextDetailsOpen} onClick={() => setContextDetailsOpen(open => !open)}>{tx("coach.shared")} <ChevronDown size={13} /></button>
      {contextEnabled && snapshotTotal > 0 && <span className="workspace-coach-context-count">{tx("coach.counts", { ideas: counts.ideas, actions: counts.actions, plans: counts.calendar, outcomes: counts.outcomes })}</span>}
      {contextEnabled && snapshotTotal === 0 && <span className="workspace-coach-context-count">{tx("coach.nothing")}</span>}
    </div>}
    {workflowRequest && contextDetailsOpen && <p className="workspace-coach-privacy">{tx("coach.workflowPrivacy")}</p>}
    <div className="workspace-coach-prompts" role="group" aria-label={tx("coach.suggested")}>
      {(workflowRequest ? workflowPrompts : coachPrompts).map(prompt => <button type="button" key={prompt} onClick={() => setDraft(say(prompt))} disabled={loading || historyLoading}>{say(prompt)}</button>)}
    </div>
    <div className="workspace-coach-thread" role="log" aria-label={tx("coach.region")} aria-live="polite">
      {messages.length === 0 && !loading && <p className="workspace-coach-empty">{tx("coach.empty")}</p>}
      {messages.map(message => <article className={"workspace-coach-message " + message.role} key={message.id}>
        <div className="workspace-coach-message-meta"><b>{message.role === "user" ? ui("you") : ui("partner")}</b>{message.role === "user" && message.status === "pending" && <span>{tx("coach.sending")}</span>}{message.role === "user" && message.status === "failed" && <span>{tx("coach.failed")}</span>}</div>
        {message.role === "user" ? <p className="workspace-coach-user-text">{message.content}</p> : message.result && additionalSections(message.result).length ? <div className="workspace-coach-result">
          <section><h3>{tx("coach.notice")}</h3><p>{message.result.perspective}</p></section>
          {message.result.opportunities.length > 0 && <section><h3>{tx("coach.improve")}</h3><ul>{message.result.opportunities.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
          {message.result.risks.length > 0 && <section><h3>{tx("coach.risks")}</h3><ul>{message.result.risks.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
          <section className="workspace-coach-next-step"><h3>{tx("coach.nextStep")}</h3><p>{message.result.nextStep}</p></section>
          {message.result.questions.length > 0 && <details><summary>{tx("coach.questions")}</summary><ul>{message.result.questions.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
          {message.result.uncertainty.length > 0 && <details><summary>{tx("coach.unknown")}</summary><ul>{message.result.uncertainty.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
        </div> : <MarkdownContent content={message.content} />}
      </article>)}
      {(loading || historyLoading) && <p className="workspace-coach-loading" role="status"><span />{historyLoading ? tx("coach.loadingLinked") : tx("coach.reading")}</p>}
    </div>
    <form className="workspace-coach-form" onSubmit={submitQuestion}>
      <label className="sr-only" htmlFor="workspace-coach-input">{tx("coach.askLabel")}</label>
      <textarea id="workspace-coach-input" value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} maxLength={1200} rows={2} placeholder={tx("coach.placeholder")} disabled={loading || historyLoading || historyFailed} />
      <div className="workspace-coach-form-footer"><span>{tx("coach.keys", { count: draft.length })}</span><button type="submit" disabled={!draft.trim() || loading || historyLoading || historyFailed}>{loading ? tx("coach.thinking") : ui("ask")}<Send size={14} /></button></div>
    </form>
    {error && <p className="workspace-coach-error" role="alert">{say(error.message)}{error.needsSignIn && <> <Link href="/login?next=%2Fworkspace">{tx("common.signIn")}</Link></>}{error.retryable && retry && <button type="button" onClick={retryRequest} disabled={loading}>{tx("common.tryAgain")}</button>}</p>}
    {historyFailed && <button type="button" onClick={startNewConversation}>{tx("coach.startNew")}</button>}
    {saveStatus !== "idle" && <p className="workspace-coach-save-status" role="status">{saveStatus === "saving" ? tx("coach.saving") : saveStatus === "saved" ? tx("coach.saved") : tx("coach.unsaved")}</p>}
    <div className="workspace-coach-footer"><Sparkles size={12} /><span>{tx("coach.basis")}</span><Link href="/about">{tx("coach.how")}</Link></div>
  </section>;
}
