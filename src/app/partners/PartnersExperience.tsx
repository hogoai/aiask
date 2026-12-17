"use client";

import { browserReminderPreferences, reminderIntent } from "../../lib/ai/capabilities";
import { routeRoles } from "../../lib/ai/role-router";
import { SIMPLE_MODE } from "../../lib/ai/simple-mode";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, BrainCircuit, CalendarDays, Check, ChartNoAxesCombined, ChevronDown, Compass, Lightbulb, MessageCircleQuestion, Sparkles, Target, X } from "lucide-react";
import SiteNavigation from "../SiteNavigation";
import MarkdownContent from "./MarkdownContent";
import FollowUpComposer from "./FollowUpComposer";
import { WorkflowConnect } from "../workspace/WorkflowConnection";
import { useWorkspaceAccount } from "../workspace/useWorkspaceAccount";
import { isPartnerResponse, type ConversationMessage } from "../../lib/ai/conversations";
import { PARTNER_ROLE_ID, validateAIASKOutput, type PartnerResponse, type PartnerRole } from "../../lib/ai/contracts";
import type { AIContextReceipt, AIContextSource, AIContextSourceStatus } from "../../lib/ai/context-engine";
import { AI_ROLE_REGISTRY } from "../../lib/ai/roles";
import { IDEA_KEY, PLANNER_KEY, readWorkspaceRecords, type IdeaRecord } from "../../lib/workspace/browser-records";
import { selectedOfficeText } from "../../lib/documents/client";
import { loadCloudIdeas } from "../../lib/workspace/notes-client";
import { defaultLocale } from "../../i18n/config";
import { useTranslations } from "next-intl";
import "./partners.css";

type SavedIdea = Pick<IdeaRecord, "id" | "text" | "createdAt" | "status" | "type">;
type AIUsage = { model: string; totalTokens: number | null };
type WorkspaceContextOptions = { notes: boolean; tasks: boolean; calendar: boolean; proactive: boolean };
type FollowUpMessage = { role: "user" | "assistant"; content: string };
type PastSession = { id: string; title: string; partnerRole: PartnerId; updatedAt: string };
type WorkspaceTab = "team" | "discussion" | "summary" | "next-steps";
type ConversationSaveStatus = "idle" | "saving" | "saved" | "failed";
type PendingReply =
  | { kind: "structured_response"; result: PartnerResponse; model: string; usage?: Record<string, unknown> }
  | { kind: "follow_up"; answer: string; model: string; usage?: Record<string, unknown> };
type FailedRequest = { partnerId: PartnerId; kind: "structured_response" | "follow_up"; conversationId: string; userMessageId: string; question: string };
type PartnerId = PartnerRole;
type PartnersExperienceProps = { home?: boolean; initialConversationId?: string; initialPartnerId?: string; initialIdeaId?: string; initialDocumentContext?: boolean; initialDocumentContextId?: string };
type AccountScope = ReturnType<typeof useWorkspaceAccount>;
type PastSessionsState = { key: string; sessions: PastSession[]; error: string };
type Partner = {
  id: PartnerId;
  name: string;
  icon: typeof Compass;
  color: string;
  description: string;
  lens: string;
  capabilities: string[];
};

const partnerPresentation: Record<PartnerRole, Omit<Partner, "id" | "name">> = {
  [PARTNER_ROLE_ID.guide]: { icon: MessageCircleQuestion, color: "sage", description: "Clarify intent and surface important unknowns.", lens: "Clarify the intention", capabilities: ["Intent", "Open questions"] },
  [PARTNER_ROLE_ID.planner]: { icon: CalendarDays, color: "clay", description: "Sequence milestones around capacity and dependencies.", lens: "Shape a workable path", capabilities: ["Milestones", "Dependencies"] },
  [PARTNER_ROLE_ID.knowledgePartner]: { icon: BrainCircuit, color: "blue", description: "Connect useful concepts and mark evidence gaps.", lens: "Build knowledge and evidence", capabilities: ["Concepts", "Evidence gaps"] },
  [PARTNER_ROLE_ID.evaluator]: { icon: ChartNoAxesCombined, color: "gold", description: "Check progress against fair, observable signals.", lens: "Make progress observable", capabilities: ["Signals", "Fair measures"] },
  [PARTNER_ROLE_ID.advisor]: { icon: Compass, color: "plum", description: "Compare options and trade-offs before deciding.", lens: "Compare paths and trade-offs", capabilities: ["Alternatives", "Trade-offs"] },
  [PARTNER_ROLE_ID.actionPartner]: { icon: Target, color: "green", description: "Shape one small, user-chosen first step.", lens: "Turn intention into action", capabilities: ["First steps", "Barriers"] },
};

const partners: Partner[] = Object.values(AI_ROLE_REGISTRY).map(role => ({
  id: role.id,
  name: role.name,
  ...partnerPresentation[role.id],
}));

const DEFAULT_WORKSPACE_CONTEXT_OPTIONS: WorkspaceContextOptions = { notes: false, tasks: false, calendar: false, proactive: false };
const PLANNER_STORAGE_MISSING = "\u0000aiask-planner-missing";
const PLANNER_STORAGE_UNAVAILABLE = "\u0000aiask-planner-unavailable";
const CONTEXT_SOURCE_LABELS: Record<AIContextSource, string> = {
  notes: "Notes & Ideas", tasks: "To-do", calendar: "Calendar", proactive: "Proactive follow-up", document: "Selected document reference",
};

function readAIContextReceipt(value: unknown): AIContextReceipt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.role !== "string" || !record.sources || typeof record.sources !== "object" || Array.isArray(record.sources)) return null;
  const sourceRecord = record.sources as Record<string, unknown>;
  const sourceKeys: AIContextSource[] = ["notes", "tasks", "calendar", "proactive", "document"];
  const validStatuses: AIContextSourceStatus[] = ["ready", "empty", "incomplete", "unavailable", "not_requested", "not_applicable", "missing"];
  const sources = {} as AIContextReceipt["sources"];
  for (const key of sourceKeys) {
    const item = sourceRecord[key];
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const source = item as Record<string, unknown>;
    if (!validStatuses.includes(source.status as AIContextSourceStatus) || !Number.isInteger(source.included) || !Number.isInteger(source.omitted)) return null;
    sources[key] = { status: source.status as AIContextSourceStatus, included: source.included as number, omitted: source.omitted as number };
  }
  if (!Number.isInteger(record.totalIncluded) || !Number.isInteger(record.characterLimit)) return null;
  return { role: record.role as PartnerRole, sources, totalIncluded: record.totalIncluded as number, characterLimit: record.characterLimit as number };
}

function describeAIContextReceipt(receipt: AIContextReceipt) {
  return (Object.keys(receipt.sources) as AIContextSource[]).flatMap(source => {
    const item = receipt.sources[source];
    if (item.status === "not_requested") return [];
    if (item.status === "not_applicable") return [`${CONTEXT_SOURCE_LABELS[source]} not included for this request`];
    if (item.status === "missing") return [`${CONTEXT_SOURCE_LABELS[source]} no longer available`];
    if (item.status === "unavailable") return [`${CONTEXT_SOURCE_LABELS[source]} unavailable`];
    if (item.status === "empty") return [`No ${CONTEXT_SOURCE_LABELS[source]} records found`];
    const suffix = item.status === "incomplete" || item.omitted > 0 ? "; selection limited" : "";
    return [`${CONTEXT_SOURCE_LABELS[source]}: ${item.included}${suffix}`];
  });
}

function getPartner(id: PartnerId | null) { return partners.find(partner => partner.id === id) ?? null; }

function readPlannerStorageSnapshot() {
  try { return window.localStorage.getItem(PLANNER_KEY) ?? PLANNER_STORAGE_MISSING; }
  catch { return PLANNER_STORAGE_UNAVAILABLE; }
}

function subscribeToPlannerStorage(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PLANNER_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

function getServerPlannerStorageSnapshot() { return PLANNER_STORAGE_MISSING; }

export default function PartnersExperience(props: PartnersExperienceProps) {
  const workflowAccount = useWorkspaceAccount();
  const accountScopeKey = workflowAccount.status === "ready" ? workflowAccount.userId ?? "local" : workflowAccount.status;
  const instanceKey = JSON.stringify([
    accountScopeKey,
    props.initialConversationId ?? "",
    props.initialPartnerId ?? "",
    props.initialIdeaId ?? "",
    props.initialDocumentContext === true,
    props.initialDocumentContextId ?? "",
  ]);
  return <PartnersExperienceContent key={instanceKey} {...props} workflowAccount={workflowAccount} />;
}

function PartnersExperienceContent({ home = false, initialConversationId, initialPartnerId, initialIdeaId, initialDocumentContext = false, initialDocumentContextId, workflowAccount }: PartnersExperienceProps & { workflowAccount: AccountScope }) {
  const t = useTranslations("simple");
  const partnerOwnerId = workflowAccount.status === "ready" ? workflowAccount.userId : null;
  const [savedIdeas, setSavedIdeas] = useState<SavedIdea[]>([]);
  const subscribePlanner = useCallback((onChange: () => void) => partnerOwnerId ? () => {} : subscribeToPlannerStorage(onChange), [partnerOwnerId]);
  const getPlannerSnapshot = useCallback(() => partnerOwnerId ? PLANNER_STORAGE_MISSING : readPlannerStorageSnapshot(), [partnerOwnerId]);
  const plannerSnapshot = useSyncExternalStore(subscribePlanner, getPlannerSnapshot, getServerPlannerStorageSnapshot);
  const localPlanner = useMemo(() => readWorkspaceRecords({
    getItem: key => key === PLANNER_KEY && plannerSnapshot !== PLANNER_STORAGE_MISSING && plannerSnapshot !== PLANNER_STORAGE_UNAVAILABLE ? plannerSnapshot : null,
  }).planner.data, [plannerSnapshot]);
  const [sessionsRefreshKey, setSessionsRefreshKey] = useState(0);
  const [pastSessionsState, setPastSessionsState] = useState<PastSessionsState | null>(null);
  const [notesLoadError, setNotesLoadError] = useState("");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(SIMPLE_MODE ? "discussion" : "team");
  const [ideaText, setIdeaText] = useState("");
  const [selectedIdeaId, setSelectedIdeaId] = useState("");
  const [selectedDocumentContext, setSelectedDocumentContext] = useState<{ id: string; title: string; office: boolean } | null>(null);
  const [workspaceContextOptions, setWorkspaceContextOptions] = useState<WorkspaceContextOptions>(DEFAULT_WORKSPACE_CONTEXT_OPTIONS);
  const [contextReceipt, setContextReceipt] = useState<AIContextReceipt | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [activePartnerId, setActivePartnerId] = useState<PartnerId | null>(() => getPartner(initialPartnerId as PartnerId)?.id ?? PARTNER_ROLE_ID.guide);
  const [followUp, setFollowUp] = useState("");
  const [followUpMessages, setFollowUpMessages] = useState<FollowUpMessage[]>([]);
  const [followUpUsage, setFollowUpUsage] = useState<AIUsage | null>(null);
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [followUpError, setFollowUpError] = useState("");
  const [followUpNeedsSignIn, setFollowUpNeedsSignIn] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftPartnerId, setDraftPartnerId] = useState<PartnerId | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [liveResponse, setLiveResponse] = useState<PartnerResponse | null>(null);
  const [liveUsage, setLiveUsage] = useState<AIUsage | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState("");
  const [liveNeedsSignIn, setLiveNeedsSignIn] = useState(false);
  const [conversationIdsByPartner, setConversationIdsByPartner] = useState<Partial<Record<PartnerId, string>>>(() => {
    const partner = getPartner(initialPartnerId as PartnerId);
    return initialConversationId && partner ? { [partner.id]: initialConversationId } : {};
  });
  const [conversationFocusByPartner, setConversationFocusByPartner] = useState<Partial<Record<PartnerId, string>>>({});
  const [conversationSaveStatus, setConversationSaveStatus] = useState<ConversationSaveStatus>("idle");
  const [conversationStorageNeedsSetup, setConversationStorageNeedsSetup] = useState(false);
  const [pendingReply, setPendingReply] = useState<PendingReply | null>(null);
  const [failedRequest, setFailedRequest] = useState<FailedRequest | null>(null);
  const [conversationSaveError, setConversationSaveError] = useState("");
  const pendingSend = useRef<{ key: string; id: string } | null>(null);
  function messageId(key: string, retryId?: string) {
    if (retryId || pendingSend.current?.key !== key) pendingSend.current = { key, id: retryId ?? crypto.randomUUID() };
    return pendingSend.current.id;
  }
  const liveRequest = useRef<AbortController | null>(null);
  const followUpRequest = useRef<AbortController | null>(null);
  const resumeHandled = useRef(false);
  const processedDocumentContext = useRef("");

  const clearFollowUp = useCallback(() => {
    followUpRequest.current?.abort();
    followUpRequest.current = null;
    setFollowUpMessages([]);
    setFollowUpUsage(null);
    setFollowUpError("");
    setFollowUpNeedsSignIn(false);
    setFollowUpLoading(false);
    setFollowUp("");
  }, []);

  const clearLiveResponse = useCallback(() => {
    pendingSend.current = null;
    liveRequest.current?.abort();
    liveRequest.current = null;
    clearFollowUp();
    setLiveResponse(null);
    setContextReceipt(null);
    setLiveUsage(null);
    setLiveError("");
    setLiveNeedsSignIn(false);
    setLiveLoading(false);
    setConversationSaveStatus("idle");
    setConversationStorageNeedsSetup(false);
    setConversationSaveError("");
    setPendingReply(null);
    setFailedRequest(null);
  }, [clearFollowUp]);

  useEffect(() => {
    let active = true;
    if (workflowAccount.status === "loading") {
      return () => { active = false; };
    }
    void (async () => {
    try {
      const documentContextKey = initialDocumentContext ? `${partnerOwnerId ?? "signed-out"}:${initialDocumentContextId ?? "legacy-document-context"}` : "";
      if (!documentContextKey) processedDocumentContext.current = "";
      if (documentContextKey && processedDocumentContext.current === documentContextKey) return;

      const localRecords = readWorkspaceRecords({ getItem: key => !partnerOwnerId && (key === PLANNER_KEY || key === IDEA_KEY) ? window.localStorage.getItem(key) : null });
      const savedNotes = partnerOwnerId ? (await loadCloudIdeas(partnerOwnerId)).notes : localRecords.ideas.data;
      if (!active) return;
      setSavedIdeas(savedNotes);
      let selectedDocument: typeof selectedDocumentContext = null;
      if (initialDocumentContext) {
        const raw = window.sessionStorage.getItem("aiask-document-team-context");
        window.sessionStorage.removeItem("aiask-document-team-context");
        try {
          const value = raw && JSON.parse(raw);
          if (partnerOwnerId && value?.ownerId === partnerOwnerId && value.readOriginal === true
            && typeof value.id === "string" && value.id === initialDocumentContextId && typeof value.title === "string") {
            selectedDocument = { id: value.id, title: value.title.slice(0, 180),
              office: value.office === true };
          }
        } catch { /* Discard malformed handoffs. */ }
        processedDocumentContext.current = documentContextKey;
        clearLiveResponse();
        setConversationIdsByPartner({});
        setConversationFocusByPartner({});
        setSelectedIdeaId("");
        setActivePartnerId(PARTNER_ROLE_ID.knowledgePartner);
        setActiveTab(SIMPLE_MODE ? "discussion" : "team");
        if (selectedDocument) {
          setSelectedDocumentContext(selectedDocument);
          setLiveError("");
          setIdeaText("Explain the selected file and highlight what needs my attention.");
        } else {
          setSelectedDocumentContext(null);
          setIdeaText("");
          setLiveError("The selected document explanation could not be loaded. Return to Letters & Documents and choose Explain with AI again.");
        }
        return;
      }
      const selected = initialIdeaId ? savedNotes.find(item => item.id === initialIdeaId) : home ? undefined : savedNotes[0];
      setSelectedDocumentContext(null);
      if (selected) { setIdeaText(selected.text); setSelectedIdeaId(selected.id); }
      else if (initialIdeaId) setLiveError(partnerOwnerId ? "That saved note is not available in this account. Open Notes & Ideas and choose another note." : "That saved note is not available in this browser. Choose another note or write a different thought.");
    } catch (error) {
      if (active && partnerOwnerId) {
        setSavedIdeas([]);
        setNotesLoadError(error instanceof Error ? error.message : "Cloud Notes & Ideas could not be loaded.");
      }
      if (initialDocumentContext) {
        processedDocumentContext.current = `${partnerOwnerId ?? "signed-out"}:${initialDocumentContextId ?? "legacy-document-context"}`;
        clearLiveResponse();
        setConversationIdsByPartner({});
        setConversationFocusByPartner({});
        setSelectedDocumentContext(null);
        setSelectedIdeaId("");
        setIdeaText("");
        setLiveError("The selected document explanation could not be loaded. Return to Letters & Documents and choose Explain with AI again.");
      }
      // The input remains available even if this browser cannot read Notes & Ideas.
    } finally {
      if (active) setStorageReady(true);
    }
    })();
    return () => { active = false; };
  }, [home, workflowAccount.status, partnerOwnerId, initialIdeaId, initialDocumentContext, initialDocumentContextId, clearLiveResponse]);

  useEffect(() => () => {
    liveRequest.current?.abort();
    followUpRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (!storageReady || initialDocumentContext || !initialPartnerId || resumeHandled.current) return;
    resumeHandled.current = true;
    const partnerId = initialPartnerId as PartnerId;
    if (initialConversationId) {
      void loadPartnerConversation(partnerId, initialConversationId);
    }
    window.requestAnimationFrame(() => document.getElementById("partner-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [storageReady, initialConversationId, initialPartnerId, initialDocumentContext]);

  const activePartner = getPartner(activePartnerId);
  const hasIdea = Boolean(ideaText.trim());
  const focusKey = selectedDocumentContext ? `document:${selectedDocumentContext.id}` : selectedIdeaId ? `note:${selectedIdeaId}` : `text:${ideaText.trim()}`;
  const displayedUsage = followUpUsage || liveUsage;
  const sessionQueryKey = JSON.stringify([selectedIdeaId, sessionsRefreshKey]);
  const validSelectedIdea = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(selectedIdeaId);
  const visiblePastSessionsState = pastSessionsState?.key === sessionQueryKey ? pastSessionsState : null;
  const pastSessions = visiblePastSessionsState?.sessions ?? [];
  const sessionsError = visiblePastSessionsState?.error ?? "";
  const sessionsLoading = storageReady && validSelectedIdea && !visiblePastSessionsState;
  const relatedTodos = useMemo(() => selectedIdeaId ? localPlanner.todos.filter(todo => todo.ideaId === selectedIdeaId) : [], [localPlanner, selectedIdeaId]);
  const relatedEvents = useMemo(() => selectedIdeaId ? localPlanner.events.filter(event => event.ideaId === selectedIdeaId || Boolean(event.todoId && localPlanner.todos.some(todo => todo.id === event.todoId && todo.ideaId === selectedIdeaId))) : [], [localPlanner, selectedIdeaId]);

  useEffect(() => {
    if (!storageReady || !validSelectedIdea) return;
    const controller = new AbortController();
    void fetch(`/api/ai/conversations?ideaId=${encodeURIComponent(selectedIdeaId)}`, { signal: controller.signal })
      .then(async response => {
        const payload: unknown = await response.json();
        if (!response.ok) {
          const apiError = payload && typeof payload === "object" && "error" in payload
            ? (payload as { error?: { message?: unknown } }).error?.message
            : undefined;
          throw new Error(typeof apiError === "string" ? apiError : "Saved sessions could not be loaded.");
        }
        if (!payload || typeof payload !== "object" || !("conversations" in payload) || !Array.isArray(payload.conversations)) throw new Error("Saved sessions returned an invalid response.");
        const sessions = (payload.conversations as PastSession[])
          .filter(session => session && typeof session.id === "string" && typeof session.title === "string" && getPartner(session.partnerRole))
          .slice(0, 6);
        if (!controller.signal.aborted) setPastSessionsState({ key: sessionQueryKey, sessions, error: "" });
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setPastSessionsState({ key: sessionQueryKey, sessions: [], error: error instanceof Error ? error.message : "Saved sessions could not be loaded." });
        }
      });
    return () => controller.abort();
  }, [storageReady, selectedIdeaId, validSelectedIdea, sessionQueryKey]);

  function selectSavedIdea(id: string) {
    clearLiveResponse();
    setSelectedDocumentContext(null);
    const match = savedIdeas.find(idea => idea.id === id);
    setSelectedIdeaId(match ? match.id : "");
    setIdeaText(match ? match.text : "");
  }

  function changeIdea(value: string) {
    clearLiveResponse();
    setConversationIdsByPartner({});
    setIdeaText(value);
    setSelectedIdeaId("");
  }

  async function generatePartnerResponse(currentRole: PartnerId, retryMessageId?: string) {
    if (liveRequest.current || followUpRequest.current) return;
    if (selectedDocumentContext && selectedIdeaId) {
      setLiveError("The selected document and saved Note are out of sync. Reopen the document explanation before generating a perspective.");
      return;
    }
    const idea = ideaText.trim();
    if (!idea) {
      setLiveError("Add an idea above before asking the AI Partner.");
      return;
    }

    // Only new threads choose an ID. Retries and existing history retain their original scope.
    const continuing = retryMessageId || (conversationIdsByPartner[currentRole] && conversationFocusByPartner[currentRole] === focusKey);
    const partnerId = !SIMPLE_MODE || continuing ? currentRole
      : selectedDocumentContext ? PARTNER_ROLE_ID.knowledgePartner : routeRoles(idea)[0];
    setActivePartnerId(partnerId);
    const controller = new AbortController();
    liveRequest.current = controller;
    setLiveLoading(true);
    if (window.matchMedia("(max-width: 760px)").matches) {
      document.getElementById("partner-detail")?.scrollIntoView({ block: "nearest" });
    }
    setLiveError("");
    setLiveNeedsSignIn(false);
    setLiveResponse(null);
    setContextReceipt(null);
    setLiveUsage(null);
    setConversationSaveStatus("saving");
    setConversationStorageNeedsSetup(false);
    setConversationSaveError("");
    setPendingReply(null);
    setFailedRequest(null);
    clearFollowUp();

    try {
      const storedConversationId = conversationIdsByPartner[partnerId];
      const conversationId = conversationFocusByPartner[partnerId] === focusKey ? storedConversationId : undefined;
      const response = await fetch("/api/ai/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partnerRole: partnerId,
          requestId: messageId(JSON.stringify([focusKey, partnerId, idea]), retryMessageId),
          userMessage: idea,
          workspaceContextOptions,
          ...(partnerOwnerId ? { expectedUserId: partnerOwnerId } : {}),
          ...(selectedIdeaId || selectedDocumentContext || reminderIntent.test(idea) ? { context: {
            ...(reminderIntent.test(idea) ? { userPreferences: browserReminderPreferences(idea) } : {}),
            ...(selectedIdeaId ? { ideaId: selectedIdeaId } : {}),
            ...(selectedDocumentContext ? { selectedDocumentId: selectedDocumentContext.id, readOriginal: true, officeText: selectedDocumentContext.office && partnerOwnerId ? await selectedOfficeText(partnerOwnerId, selectedDocumentContext.id) : undefined } : {}),
          } } : {}),
          ...(conversationId ? { conversationId } : {}),
          ...(retryMessageId ? { retryMessageId } : {}),
        }),
        signal: controller.signal,
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const responsePayload = payload && typeof payload === "object" ? payload as {
          error?: { code?: string; message?: string };
          conversationId?: string;
          userMessageId?: string;
          historySaved?: boolean;
        } : {};
        const error = responsePayload.error;
        setLiveNeedsSignIn(error?.code === "sign_in_required");
        setConversationStorageNeedsSetup(error?.code === "conversation_storage_unavailable");
        if (responsePayload.conversationId) {
          setConversationIdsByPartner(current => ({ ...current, [partnerId]: responsePayload.conversationId }));
          setConversationFocusByPartner(current => ({ ...current, [partnerId]: focusKey }));
        }
        setConversationSaveStatus(responsePayload.historySaved ? "saved" : "idle");
        if (responsePayload.historySaved && responsePayload.conversationId && responsePayload.userMessageId) {
          setFailedRequest({ partnerId, kind: "structured_response", conversationId: responsePayload.conversationId, userMessageId: responsePayload.userMessageId, question: idea });
        }
        throw new Error(error?.code === "sign_in_required" ? t("notice") : error?.message || "The AI Partner could not complete this request.");
      }

      const data = validateAIASKOutput(payload);
      if (!data || data.partnerRole !== partnerId || !data.result || !isPartnerResponse(data.result)) {
        throw new Error("The AI service returned an incomplete response. Please try again.");
      }
      const result = data.result;
      setContextReceipt(readAIContextReceipt((payload as { contextReceipt?: unknown }).contextReceipt));
      if (data.conversationId) {
        setConversationIdsByPartner(current => ({ ...current, [partnerId]: data.conversationId }));
        setConversationFocusByPartner(current => ({ ...current, [partnerId]: focusKey }));
        if (selectedIdeaId) setSessionsRefreshKey(current => current + 1);
      }
      pendingSend.current = null;
      setLiveResponse(result);
      const usage = data.usage;
      const model = data.model || "AI model";
      setLiveUsage({ model, totalTokens: typeof usage?.totalTokens === "number" ? usage.totalTokens : null });
      if (data.saved === false) {
        setConversationSaveStatus("failed");
        setConversationSaveError("The AI answered, but the reply could not be saved.");
        setPendingReply({ kind: "structured_response", result, model, usage });
      } else {
        setConversationSaveStatus("saved");
        setConversationSaveError("");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setConversationSaveStatus(current => current === "saving" ? "idle" : current);
      setLiveError(error instanceof Error ? error.message : "The AI Partner could not complete this request.");
    } finally {
      if (liveRequest.current === controller) {
        liveRequest.current = null;
        setLiveLoading(false);
      }
    }
  }

  async function loadPartnerConversation(partnerId: PartnerId, conversationId: string) {
    setConversationIdsByPartner(current => ({ ...current, [partnerId]: conversationId }));
    setConversationFocusByPartner(current => ({ ...current, [partnerId]: focusKey }));
    setConversationSaveStatus("saving");
    setConversationStorageNeedsSetup(false);
    try {
      const response = await fetch("/api/ai/conversations/" + conversationId);
      const payload: unknown = await response.json();
      if (!response.ok || !payload || typeof payload !== "object" || !("conversation" in payload)) {
        throw new Error("This conversation could not be restored.");
      }
      const conversation = (payload as { conversation?: { messages?: ConversationMessage[] } }).conversation;
      const messages = conversation?.messages;
      if (!Array.isArray(messages)) throw new Error("This conversation has an invalid history.");
      const startingIdea = messages.find(message => message.kind === "idea")?.content;
      if (startingIdea) setIdeaText(startingIdea);

      const structuredMessages = messages.filter(message => message.role === "assistant" && message.kind === "structured_response");
      const latestStructured = structuredMessages[structuredMessages.length - 1];
      if (latestStructured && isPartnerResponse(latestStructured.metadata?.structuredResponse)) {
        setLiveResponse(latestStructured.metadata.structuredResponse);
        const usage = latestStructured.metadata.usage as { totalTokens?: unknown } | undefined;
        setLiveUsage({ model: typeof latestStructured.metadata.model === "string" ? latestStructured.metadata.model : "AI model", totalTokens: typeof usage?.totalTokens === "number" ? usage.totalTokens : null });
      }

      setFollowUpMessages(messages
        .filter(message => message.kind === "follow_up")
        .map(message => ({ role: message.role, content: message.content } as FollowUpMessage)));
      const latestFollowUp = messages.filter(message => message.role === "assistant" && message.kind === "follow_up").slice(-1)[0];
      if (latestFollowUp) {
        const usage = latestFollowUp.metadata?.usage as { totalTokens?: unknown } | undefined;
        setFollowUpUsage({ model: typeof latestFollowUp.metadata?.model === "string" ? latestFollowUp.metadata.model : "AI model", totalTokens: typeof usage?.totalTokens === "number" ? usage.totalTokens : null });
      }
      const latestContextMessage = messages.filter(message => message.role === "assistant" && (message.kind === "structured_response" || message.kind === "follow_up")).slice(-1)[0];
      setContextReceipt(readAIContextReceipt(latestContextMessage?.metadata?.workspaceContextReceipt));

      const failedUserMessage = messages.slice().reverse().find(message => message.role === "user" && (message.status === "failed" || message.status === "save_failed"));
      if (failedUserMessage) {
        setFailedRequest({
          partnerId,
          kind: failedUserMessage.kind === "follow_up" ? "follow_up" : "structured_response",
          conversationId,
          userMessageId: failedUserMessage.id,
          question: failedUserMessage.content,
        });
        if (failedUserMessage.status === "save_failed") {
          setConversationSaveStatus("failed");
          setConversationSaveError("The previous AI reply could not be restored from storage. Your question is saved; retry to generate and save a fresh reply.");
        }
        if (failedUserMessage.kind === "follow_up") {
          setFollowUpError(failedUserMessage.status === "save_failed" ? "The previous reply could not be saved. Your question is saved and can be retried." : "The previous AI response failed. Your question is saved and can be retried.");
        } else {
          setLiveError(failedUserMessage.status === "save_failed" ? "The previous reply could not be saved. Your idea is saved and can be retried." : "The previous AI response failed. Your idea is saved and can be retried.");
        }
      }
      setConversationSaveStatus("saved");
    } catch (error) {
      setConversationIdsByPartner(current => {
        if (current[partnerId] !== conversationId) return current;
        const next = { ...current };
        delete next[partnerId];
        return next;
      });
      setConversationSaveStatus("failed");
      setConversationSaveError(error instanceof Error ? error.message : "This conversation could not be restored.");
    }
  }

  function openPartner(id: PartnerId) {
    if (activePartnerId === id) {
      setActiveTab("discussion");
      return;
    }
    setActivePartnerId(id);
    clearLiveResponse();
    const conversationId = conversationIdsByPartner[id];
    if (conversationId && conversationFocusByPartner[id] === focusKey) void loadPartnerConversation(id, conversationId);
    setActiveTab("discussion");
    window.requestAnimationFrame(() => document.getElementById("partner-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function openPastSession(session: PastSession) {
    setActivePartnerId(session.partnerRole);
    clearLiveResponse();
    setConversationIdsByPartner(current => ({ ...current, [session.partnerRole]: session.id }));
    setConversationFocusByPartner(current => ({ ...current, [session.partnerRole]: focusKey }));
    setActiveTab("discussion");
    void loadPartnerConversation(session.partnerRole, session.id);
  }

  async function retryConversationSave() {
    if (!pendingReply || !failedRequest) return;
    setConversationSaveStatus("saving");
    setConversationStorageNeedsSetup(false);
    setConversationSaveError("");
    try {
      const response = await fetch("/api/ai/conversations/" + failedRequest.conversationId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "retry_save",
          userMessageId: failedRequest.userMessageId,
          reply: pendingReply,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === "object" && "error" in payload
          ? (payload as { error?: { message?: string } }).error?.message
          : undefined;
        throw new Error(message || "The conversation could not be saved.");
      }
      setConversationSaveStatus("saved");
      setConversationSaveError("");
      setPendingReply(null);
      setFailedRequest(null);
    } catch (error) {
      setConversationSaveStatus("failed");
      setConversationSaveError(error instanceof Error ? error.message : "The conversation could not be saved.");
    }
  }

  function retryFailedAIRequest() {
    if (pendingReply) {
      void retryConversationSave();
      return;
    }
    if (failedRequest) {
      if (failedRequest.kind === "structured_response") {
        void generatePartnerResponse(failedRequest.partnerId, failedRequest.userMessageId);
      } else {
        void submitFollowUp(undefined, failedRequest.userMessageId, failedRequest.question);
      }
      return;
    }
    if (followUpError && followUp.trim()) {
      void submitFollowUp(undefined, undefined, followUp.trim());
    } else if (activePartner) {
      void generatePartnerResponse(activePartner.id);
    }
  }

  function prepareNextStep(partner: Partner, suggestedStep?: string) {
    setDraft(suggestedStep || "");
    setDraftPartnerId(partner.id);
    setDraftReady(true);
    setDraftError("");
    window.requestAnimationFrame(() => document.getElementById("shared-draft")?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  function continueWithDraft() {
    const nextStep = draft.trim();
    if (!nextStep) return;
    try {
      window.localStorage.setItem("aiask-next-step-draft", nextStep);
      const conversationId = draftPartnerId ? conversationIdsByPartner[draftPartnerId] : undefined;
      if (workflowAccount.status === "ready" && workflowAccount.userId && conversationId) {
        window.localStorage.setItem("aiask-next-step-origin", JSON.stringify({ ownerId: workflowAccount.userId, conversationId }));
      } else {
        window.localStorage.removeItem("aiask-next-step-origin");
      }
      window.location.assign("/?view=todos&continue=1");
    } catch {
      setDraftError("This step couldn’t be passed to To-do. Check this browser’s storage and try again.");
    }
  }

  async function submitFollowUp(event?: FormEvent<HTMLFormElement>, retryMessageId?: string, retryQuestion?: string) {
    event?.preventDefault();
    if (liveRequest.current || followUpRequest.current) return;
    if (selectedDocumentContext && selectedIdeaId) {
      setFollowUpError("The selected document and saved Note are out of sync. Reopen the document explanation before continuing.");
      return;
    }
    const question = (retryQuestion ?? followUp).trim();
    if (!question || !activePartner || !hasIdea || followUpLoading) return;
    if (question.length > 1000) {
      setFollowUpError("Keep follow-up questions under 1,000 characters.");
      return;
    }

    if (!retryMessageId && failedRequest?.kind === "follow_up" && failedRequest.question === question)
      retryMessageId = failedRequest.userMessageId;
    const perspectiveContext = JSON.stringify(liveResponse ?? {});
    const previousMessages = followUpMessages;
    const nextHistory: FollowUpMessage[] = retryMessageId
      ? previousMessages
      : [...previousMessages.slice(-6), { role: "user", content: question }];
    const controller = new AbortController();
    followUpRequest.current = controller;
    let userQuestionSaved = !!retryMessageId;
    setFollowUpLoading(true);
    setFollowUpError("");
    setFollowUpNeedsSignIn(false);
    setContextReceipt(null);
    setConversationSaveStatus("saving");
    setConversationSaveError("");
    setPendingReply(null);
    setFailedRequest(null);
    setFollowUpMessages(nextHistory);
    setFollowUp("");

    try {
      const storedConversationId = conversationIdsByPartner[activePartner.id];
      const conversationId = conversationFocusByPartner[activePartner.id] === focusKey ? storedConversationId : undefined;
      const response = await fetch("/api/ai/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "follow_up",
          partnerRole: activePartner.id,
          requestId: messageId(JSON.stringify([focusKey, activePartner.id, "follow_up", question]), retryMessageId),
          userMessage: question,
          originalIdea: ideaText.trim(),
          perspectiveContext,
          workspaceContextOptions,
          ...(partnerOwnerId ? { expectedUserId: partnerOwnerId } : {}),
          // Full conversation context is loaded from saved messages by the server.
          history: nextHistory.map(message => ({ ...message, content: message.content.slice(0, 1200) })),
          ...(conversationId ? { conversationId } : {}),
        ...(selectedIdeaId || selectedDocumentContext || reminderIntent.test(question) ? { context: {
          ...(reminderIntent.test(question) ? { userPreferences: browserReminderPreferences(question) } : {}),
          ...(selectedIdeaId ? { ideaId: selectedIdeaId } : {}),
          ...(selectedDocumentContext ? { selectedDocumentId: selectedDocumentContext.id, readOriginal: true, officeText: selectedDocumentContext.office && partnerOwnerId ? await selectedOfficeText(partnerOwnerId, selectedDocumentContext.id) : undefined } : {}),
        } } : {}),
          ...(retryMessageId ? { retryMessageId } : {}),
        }),
        signal: controller.signal,
      });
      const payload: unknown = await response.json();
      if (response.ok && payload && typeof payload === "object") {
        const savedPayload = payload as { conversationId?: unknown; userMessageId?: unknown };
        userQuestionSaved = typeof savedPayload.conversationId === "string" && typeof savedPayload.userMessageId === "string";
      }
      if (!response.ok) {
        const responsePayload = payload && typeof payload === "object" ? payload as {
          error?: { code?: string; message?: string };
          conversationId?: string;
          userMessageId?: string;
          historySaved?: boolean;
        } : {};
        const error = responsePayload.error;
        setFollowUpNeedsSignIn(error?.code === "sign_in_required");
        setConversationStorageNeedsSetup(error?.code === "conversation_storage_unavailable");
        if (responsePayload.conversationId) {
          setConversationIdsByPartner(current => ({ ...current, [activePartner.id]: responsePayload.conversationId }));
          setConversationFocusByPartner(current => ({ ...current, [activePartner.id]: focusKey }));
        }
        userQuestionSaved = !!retryMessageId || responsePayload.historySaved === true;
        setConversationSaveStatus(userQuestionSaved ? "saved" : "idle");
        if (userQuestionSaved && responsePayload.conversationId && responsePayload.userMessageId) {
          setFailedRequest({ partnerId: activePartner.id, kind: "follow_up", conversationId: responsePayload.conversationId, userMessageId: responsePayload.userMessageId, question });
        }
        throw new Error(error?.message || "The AI Partner could not complete this follow-up.");
      }
      const result = validateAIASKOutput(payload);
      if (!result || result.partnerRole !== activePartner.id || typeof result.answer !== "string") {
        throw new Error("The AI service returned an unexpected follow-up response.");
      }
      setContextReceipt(readAIContextReceipt((payload as { contextReceipt?: unknown }).contextReceipt));

      if (result.conversationId) {
        setConversationIdsByPartner(current => ({ ...current, [activePartner.id]: result.conversationId }));
        setConversationFocusByPartner(current => ({ ...current, [activePartner.id]: focusKey }));
        if (selectedIdeaId) setSessionsRefreshKey(current => current + 1);
      }
      pendingSend.current = null;
      const completedHistory: FollowUpMessage[] = [...nextHistory, { role: "assistant" as const, content: result.answer }].slice(-8);
      setFollowUpMessages(completedHistory);
      setFollowUpUsage({
        model: result.model || "AI model",
        totalTokens: typeof result.usage?.totalTokens === "number" ? result.usage.totalTokens : null,
      });
      if (result.saved === false) {
        setConversationSaveStatus("failed");
        setConversationSaveError("The AI answered, but the reply could not be saved.");
        setPendingReply({ kind: "follow_up", answer: result.answer, model: result.model || "AI model", usage: result.usage });
        if (result.conversationId && result.userMessageId) {
          setFailedRequest({ partnerId: activePartner.id, kind: "follow_up", conversationId: result.conversationId, userMessageId: result.userMessageId, question });
        }
      } else {
        setConversationSaveStatus("saved");
        setConversationSaveError("");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setFollowUpMessages(userQuestionSaved ? nextHistory : previousMessages);
      if (retryMessageId && failedRequest) setFailedRequest(failedRequest);
      setFollowUp(userQuestionSaved ? "" : question);
      setConversationSaveStatus(current => current === "saving" ? "idle" : current);
      setFollowUpError(error instanceof Error ? error.message : "The AI Partner could not complete this follow-up.");
    } finally {
      if (followUpRequest.current === controller) {
        followUpRequest.current = null;
        setFollowUpLoading(false);
      }
    }
  }

  const selectedNote = savedIdeas.find(idea => idea.id === selectedIdeaId);
  const responseSections = liveResponse ? [
    { title: "Perspective", content: liveResponse.perspective },
    { title: "Questions to explore", items: liveResponse.questions },
    { title: "Risks", items: liveResponse.risks },
    { title: "Opportunities", items: liveResponse.opportunities },
    { title: "Possible next step", content: liveResponse.nextStep },
    { title: "Uncertainty", items: liveResponse.uncertainty },
  ] : [];

  const contextControls = (
    <details className="partner-context"><summary>{t("context")}{Object.values(workspaceContextOptions).some(Boolean) && <span> · {Object.values(workspaceContextOptions).filter(Boolean).length}</span>}</summary>
    <fieldset className="ai-context-controls" disabled={!partnerOwnerId || liveLoading || followUpLoading}>
      <legend className="sr-only">{t("context")}</legend>
      <p>All categories are off by default. Checked categories are summarized from your signed-in Personal Workspace for this request. Full documents and full conversation transcripts are excluded from these categories. A separately selected file is shared on send.</p>
      <div className="ai-context-options">
        {([ ["notes", t("notes")], ["tasks", t("tasks")], ["calendar", t("calendar")], ["proactive", t("proactive")] ] as const).map(([source, label]) => <label key={source}><input type="checkbox" checked={workspaceContextOptions[source]} onChange={event => setWorkspaceContextOptions(current => ({ ...current, [source]: event.target.checked }))} />{label}</label>)}
      </div>
      {!partnerOwnerId && <small>{t("signedOut")}</small>}
    </fieldset></details>
  );
  const inConversation = Boolean(liveResponse || followUpMessages.length);
  const showThread = inConversation || liveLoading || liveError || followUpError || conversationSaveStatus !== "idle";

  return <main className={home ? "partners-page conversation-home" : "partners-page"}>
    <SiteNavigation active="partners" />
    <div className={SIMPLE_MODE ? "partners-workspace-shell simple-partner" : "partners-workspace-shell"}>
      {home ? <header className="home-heading">
        <p><Sparkles size={16} /> {t("eyebrow")}</p>
        <h1>{inConversation ? t("conversation") : t("askTitle")}</h1>
        {inConversation ? <a href="/home">{t("newChat")}</a> :
          <div className="home-starters">
            {([["planToday", "planPrompt", CalendarDays], ["nextAction", "actionPrompt", Target], ["checkIn", "checkPrompt", Check]] as const).map(([label, prompt, Icon]) =>
              <button key={label} type="button" disabled={hasIdea || liveLoading || !storageReady} onClick={() => {
                changeIdea(t(prompt));
                document.getElementById("partner-idea")?.focus();
              }}><Icon size={16} />{t(label)}</button>)}
            <Link href="/?view=documents"><ArrowUpRight size={16} />{t("documentsTitle")}</Link>
          </div>}
      </header> : <header className="partners-workspace-header">
        <div>
          <Link href="/" className="partners-back"><ArrowLeft size={14} /> {t("back")}</Link>
          <p className="partners-eyebrow"><span /> AIASK</p>
          <h1>{t("partner")}</h1>
          <p>{t("askExamples")}</p>
        </div>
        {!SIMPLE_MODE && <div className="workspace-role-count"><Sparkles size={15} /><span>6 existing AI partners</span></div>}
      </header>}
      <p className="partners-storage-note" role="status">{partnerOwnerId ? t("cloud") : t("demo")}</p>
      {notesLoadError && <p className="partners-storage-error" role="alert">{notesLoadError} <Link href="/?view=inbox">Open Notes &amp; Ideas</Link> to retry.</p>}

      <div className="partners-workspace-grid">
        <aside className="partners-context-rail" hidden={home && inConversation} aria-label="Workspace context">
          <section className="workspace-side-card focus-card">
            {home ? <p className="home-hint">{t("shareHint")}</p> : <div className="workspace-card-heading"><div><span className="workspace-kicker">{t("focus")}</span><h2>{t("askTitle")}</h2></div><Lightbulb size={17} /></div>}
            {storageReady && <label className="saved-idea-select"><span>{t("saved")}</span><div className="select-wrap"><select aria-label={t("saved")} disabled={liveLoading || followUpLoading} value={selectedIdeaId || "custom"} onChange={event => selectSavedIdea(event.target.value)}><option value="custom">{t("custom")}</option>{savedIdeas.map(idea => <option value={idea.id} key={idea.id}>{idea.text.replace(/\s+/g, " ").slice(0, 82)}</option>)}</select><ChevronDown size={14} /></div></label>}
            <label className="sr-only" htmlFor="partner-idea">Current focus text</label>
            <textarea id="partner-idea" disabled={liveLoading || followUpLoading} value={ideaText} onChange={event => changeIdea(event.target.value)} rows={4} placeholder={t("placeholder")} />
            {(selectedDocumentContext || selectedNote) && <div className="focus-meta"><span>{selectedDocumentContext ? "Selected file" : selectedNote ? selectedNote.type ?? "Saved Note" : "Custom focus"}</span><span>{selectedDocumentContext ? "Shared with DeepSeek on send" : selectedNote ? "Linked to its source record" : "Not linked to a saved Note"}</span></div>}
            {selectedDocumentContext && <div className="selected-document-context" role="status"><span>Selected source: <Link href={`/?view=documents&documentId=${encodeURIComponent(selectedDocumentContext.id)}`}>{selectedDocumentContext.title}</Link></span><button type="button" onClick={() => { setSelectedDocumentContext(null); setSelectedIdeaId(""); setIdeaText(""); clearLiveResponse(); }}>Remove selected document</button><small>Each send shares images, up to four PDF pages or an Office text excerpt with DeepSeek. Ask for a specific PDF page by number.</small></div>}
            <p className="workspace-privacy-note">{t("privacy")}</p>
            {contextControls}
            {activePartner && <button type="button" className="chat-generate-button" onClick={() => void generatePartnerResponse(activePartner.id)} disabled={!hasIdea || liveLoading || followUpLoading}>{liveLoading ? t("thinking") : liveResponse ? t("again") : t("ask")}<Sparkles size={14} /></button>}
          </section>

          <section className="workspace-side-card related-card" hidden={SIMPLE_MODE && !selectedIdeaId}>
            <div className="workspace-card-heading"><div><span className="workspace-kicker">RELATED CONTEXT</span><h2>Linked records</h2></div></div>
            <div className="related-context-group notes-context-group"><div className="related-group-heading"><span>Notes &amp; Ideas</span><span>{selectedNote ? 1 : 0}</span></div>{selectedNote ? <div className="related-record-row"><Lightbulb size={13} />{selectedNote.type ?? "Saved Note"} · Current focus</div> : <p className="workspace-empty-small">No saved Note selected</p>}<Link href="/?view=inbox">Open Notes &amp; Ideas <ArrowUpRight size={12} /></Link></div>
            {!selectedIdeaId ? <p className="workspace-empty-small">Choose a saved Note or Idea to see records linked to it.</p> : <>
              <div className="related-context-group"><div className="related-group-heading"><span>To-do</span><span>{relatedTodos.length}</span></div>{relatedTodos.length ? relatedTodos.slice(0, 3).map(todo => <div className="related-record-row" key={todo.id}><span className={todo.status === "Done" ? "related-record-dot done" : "related-record-dot"} />{todo.title}</div>) : <p className="workspace-empty-small">No linked To-do items</p>}<Link href="/?view=todos">Open To-do <ArrowUpRight size={12} /></Link></div>
              <div className="related-context-group"><div className="related-group-heading"><span>Calendar</span><span>{relatedEvents.length}</span></div>{relatedEvents.length ? relatedEvents.slice(0, 3).map(event => <div className="related-record-row" key={event.id}><CalendarDays size={13} />{event.title}<time>{event.scheduledDate}</time></div>) : <p className="workspace-empty-small">No linked Calendar events</p>}<Link href="/?view=calendar">Open Calendar <ArrowUpRight size={12} /></Link></div>
            </>}
            <p className="workspace-privacy-note">Local Workspace links shown for reference; they are not sent to the model.</p>
          </section>

          <section className="workspace-side-card past-sessions-card" hidden={SIMPLE_MODE && !selectedIdeaId}>
            <div className="workspace-card-heading"><div><span className="workspace-kicker">PAST SESSIONS</span><h2>Pick up where you left off</h2></div></div>
            {!selectedIdeaId ? <p className="workspace-empty-small">Select a saved Note to see its linked conversations.</p> : sessionsLoading ? <p className="workspace-empty-small">Loading saved sessions…</p> : sessionsError ? <p className="workspace-empty-small" role="status">{sessionsError}</p> : pastSessions.length ? <div className="past-session-list">{pastSessions.map(session => <button type="button" key={session.id} onClick={() => openPastSession(session)}><span>{t("partner")}</span><strong>{session.title}</strong><time>{new Date(session.updatedAt).toLocaleDateString(defaultLocale)}</time></button>)}</div> : <p className="workspace-empty-small">No saved sessions for this Note yet.</p>}
          </section>
        </aside>

        {(!SIMPLE_MODE || liveResponse || draftReady) && <details className="partners-team-area" open={SIMPLE_MODE ? undefined : true}>
          <summary>{t("toolsForReply")}</summary>
          <nav className="workspace-tabs" role="tablist" aria-label="AI Partner views">
            {([ ["team", "Team View"], ["discussion", "Discussion"], ["summary", "Summary"], ["next-steps", "Next Steps"] ] as const).filter(([tab]) => !SIMPLE_MODE || tab !== "team").map(([tab, label]) => <button type="button" role="tab" key={tab} id={`workspace-tab-${tab}`} aria-selected={activeTab === tab} aria-controls={`workspace-panel-${tab}`} onClick={() => setActiveTab(tab)}>{label}{tab === "discussion" && followUpMessages.length > 0 && <span>{followUpMessages.filter(message => message.role === "user").length}</span>}</button>)}
          </nav>

          {!SIMPLE_MODE && activeTab === "team" && <div className="workspace-tab-panel" role="tabpanel" id="workspace-panel-team" aria-labelledby="workspace-tab-team">
            <div className="team-view-heading"><div><span className="workspace-kicker">SIX WAYS TO LOOK AT IT</span><h2>Choose a perspective</h2></div><p>Each role works from the same focus. Open one to start or continue its saved discussion.</p></div>
            <div className="workspace-partner-grid">{partners.map((partner, index) => { const Icon = partner.icon; const hasSession = Boolean(conversationIdsByPartner[partner.id] && conversationFocusByPartner[partner.id] === focusKey); return <button type="button" className={`workspace-partner-card ${partner.color}${activePartnerId === partner.id ? " selected" : ""}`} key={partner.id} onClick={() => openPartner(partner.id)} aria-pressed={activePartnerId === partner.id}>
              <span className="partner-card-index">0{index + 1}</span><span className="workspace-partner-icon"><Icon size={19} /></span><span className="workspace-partner-name">{partner.name}</span><strong>{partner.lens}</strong><span className="workspace-partner-description">{partner.description}</span><span className="workspace-capability-list">{partner.capabilities.map(capability => <small key={capability}>{capability}</small>)}</span><span className="workspace-partner-action">{hasSession ? "Continue discussion" : "Open perspective"} <ArrowUpRight size={13} /></span>
            </button>; })}</div>
          </div>}

          {activeTab === "discussion" && <div className="workspace-tab-panel response-panel" role="tabpanel" id="workspace-panel-discussion" aria-labelledby="workspace-tab-discussion">
            <div className="team-view-heading"><h2>{t("response")}</h2></div>
            {liveResponse ? <div className="structured-response-card">{responseSections.map(section => <section key={section.title}><h3>{section.title}</h3>{section.content && <MarkdownContent content={section.content} />}{section.items && <ul>{section.items.map((item, index) => <li key={`${section.title}-${index}`}>{item}</li>)}</ul>}</section>)}<div className="response-source-note"><Sparkles size={13} /> Live response from {t("partner")}{displayedUsage && <span>{displayedUsage.model}{displayedUsage.totalTokens !== null ? ` · ${displayedUsage.totalTokens} tokens` : ""}</span>}</div></div> : <div className="workspace-empty-state"><span className="workspace-empty-icon"><MessageCircleQuestion size={20} /></span><h3>No perspective generated yet</h3><p>This panel will show a real response after you request one. No sample AI answers are shown.</p>{activePartner && <button type="button" onClick={() => void generatePartnerResponse(activePartner.id)} disabled={!hasIdea || liveLoading}>{liveLoading ? "Thinking…" : "Generate a live perspective"}<Sparkles size={14} /></button>}</div>}
          </div>}

          {activeTab === "summary" && <div className="workspace-tab-panel response-panel" role="tabpanel" id="workspace-panel-summary" aria-labelledby="workspace-tab-summary">
            <div className="team-view-heading"><div><span className="workspace-kicker">SUMMARY</span><h2>Latest response recap</h2></div><p>Highlights the latest real AI response.</p></div>
            {liveResponse ? <div className="summary-response-card"><span className="summary-role-tag">{t("partner")} · model response</span><h3>{liveResponse.perspective}</h3><div className="summary-points"><div><b>Key questions</b><ul>{liveResponse.questions.map((item, index) => <li key={index}>{item}</li>)}</ul></div><div><b>Suggested next step</b><p>{liveResponse.nextStep}</p></div></div></div> : <div className="workspace-empty-state"><span className="workspace-empty-icon"><Sparkles size={20} /></span><h3>Nothing to summarize yet</h3><p>Ask one AI partner for a perspective first. The summary will reflect that response only.</p>{activePartner && <button type="button" onClick={() => void generatePartnerResponse(activePartner.id)} disabled={!hasIdea || liveLoading}>{liveLoading ? "Thinking…" : "Generate a live perspective"}<Sparkles size={14} /></button>}</div>}
          </div>}

          {activeTab === "next-steps" && <div className="workspace-tab-panel response-panel" role="tabpanel" id="workspace-panel-next-steps" aria-labelledby="workspace-tab-next-steps">
            <div className="team-view-heading"><div><span className="workspace-kicker">INSIGHT TO ACTION</span><h2>Carry it forward</h2></div><p>Review and edit a suggested next step before it moves to To-do.</p></div>
            <div className={draftReady ? "shared-draft ready" : "shared-draft"} id="shared-draft"><div className="shared-draft-head"><div><span className="detail-label">POTENTIAL NEXT STEP</span><h3>{draftReady ? `A draft from ${t("partner")}` : "No draft prepared"}</h3></div>{draftReady && <button type="button" className="draft-clear" onClick={() => { setDraft(""); setDraftPartnerId(null); setDraftReady(false); setDraftError(""); }}>Clear draft</button>}</div><label className="sr-only" htmlFor="shared-draft-input">Potential next step draft</label><textarea id="shared-draft-input" value={draft} onChange={event => { setDraft(event.target.value); setDraftReady(true); setDraftError(""); }} placeholder={liveResponse ? "Prepare a next step from the response in Discussion." : "Generate a live response, then prepare its suggested next step."} rows={4}/><div className="shared-draft-footer"><p><Check size={13} /> Draft only until you continue. To-do opens with this step for your review; it is not saved automatically.</p><button type="button" className="shared-draft-continue" onClick={continueWithDraft} disabled={!draft.trim()}>Continue to To-do <ArrowRight size={13}/></button></div>{draftError && <p className="shared-draft-error" role="alert">{draftError}</p>}</div>
            {liveResponse && <button type="button" className="prepare-step-button" onClick={() => { prepareNextStep(activePartner!, liveResponse.nextStep); }}>Prepare the response’s next step <ArrowRight size={14} /></button>}
          </div>}
        </details>}

        {(!home || showThread) && <aside className="partners-chat-panel" id="partner-detail" aria-label={t("conversation")}>
          <header className="chat-panel-header"><div className="chat-panel-mark"><MessageCircleQuestion size={20} /></div><div className="chat-panel-title"><h2>{t("partner")}</h2></div>{!SIMPLE_MODE && activePartnerId && <button type="button" className="chat-close-button" aria-label="Close selected partner" onClick={() => { clearLiveResponse(); setActivePartnerId(null); }}><X size={17} /></button>}</header>
          {!SIMPLE_MODE && <div className="chat-role-select"><label htmlFor="active-role">AI partner</label><div className="select-wrap"><select id="active-role" value={activePartnerId ?? ""} onChange={event => event.target.value && openPartner(event.target.value as PartnerId)}><option value="" disabled>Select an AI partner</option>{partners.map(partner => <option value={partner.id} key={partner.id}>{partner.name}</option>)}</select><ChevronDown size={14} /></div></div>}
          {(liveResponse || selectedDocumentContext || followUpMessages.length > 0) && <div className="chat-focus-strip"><span>{t("focus")}</span><p>{selectedDocumentContext ? `Discussion includes the selected source “${selectedDocumentContext.title}”.` : ideaText.trim() || "Enter a question to begin."}</p>{selectedNote && <small>{selectedNote.type ?? "Saved Note"} · original Note remains unchanged</small>}{selectedDocumentContext && <small>Selected file shared with DeepSeek on each send</small>}</div>}
          {contextReceipt && <div className="ai-context-receipt" role="status" aria-live="polite"><strong>Workspace context for {t("partner")}</strong><span>{describeAIContextReceipt(contextReceipt).join(" · ") || "No optional Workspace records were sent."}</span></div>}
          <div className="chat-history" aria-live="polite" aria-relevant="additions text">
            {!SIMPLE_MODE && !activePartner && <div className="chat-empty"><MessageCircleQuestion size={20} /><p>Choose a partner above or open a card to start a conversation.</p></div>}
            {activePartner && !liveResponse && followUpMessages.length === 0 && !liveLoading && <div className="chat-empty"><p>{hasIdea ? t("ready") : t("empty")}</p></div>}
            {home && inConversation && <article className="chat-message user"><span>{t("you")}</span><p>{ideaText}</p></article>}
            {liveResponse && <article className="chat-message assistant"><span>{t("partner")}</span><div className="chat-message-response"><h3>{t("answer")}</h3><MarkdownContent content={liveResponse.perspective} /><details><summary>{t("view")}</summary>{responseSections.slice(1).map(section => <section key={section.title}><h4>{section.title}</h4>{section.content && <MarkdownContent content={section.content} />}{section.items && <ul>{section.items.map((item, index) => <li key={index}>{item}</li>)}</ul>}</section>)}</details></div></article>}
            {followUpMessages.map((message, index) => <article className={`chat-message ${message.role}`} key={`${index}-${message.role}`}><span>{message.role === "user" ? t("you") : t("partner")}</span>{message.role === "assistant" ? <MarkdownContent content={message.content} /> : <p>{message.content}</p>}</article>)}
            {liveLoading && <p className="chat-status" role="status">{t("thinking")}</p>}
            {followUpLoading && <p className="chat-status" role="status">{t("thinking")}</p>}
            {(liveError || followUpError) && <div className="chat-error" role="alert">{liveError || followUpError}{(liveNeedsSignIn || followUpNeedsSignIn) && <> <Link href={home ? "/login?next=%2Fhome" : "/login?next=%2Fpartners"}>{t("signIn")}</Link></>}{(liveNeedsSignIn || followUpNeedsSignIn) && !conversationStorageNeedsSetup && <button type="button" onClick={retryFailedAIRequest}>Retry</button>}</div>}
          </div>
          {home && inConversation && contextControls}
          {activePartner && (liveResponse || followUpMessages.length > 0 || conversationSaveStatus !== "idle") && <div className="chat-panel-actions">{(liveResponse || followUpMessages.length > 0) && <FollowUpComposer id="partner-follow-up" value={followUp} onChange={setFollowUp} onSubmit={submitFollowUp} disabled={!activePartner || !hasIdea || liveLoading || followUpLoading} loading={followUpLoading} label={t("followUp")} />}{conversationSaveStatus !== "idle" && <p className={conversationSaveStatus === "failed" ? "chat-save-status failed" : "chat-save-status"} role="status">{conversationSaveStatus === "saving" ? t("savePending") : conversationSaveStatus === "saved" ? t("replySaved") : conversationSaveError || "Conversation save failed"}{conversationSaveStatus === "failed" && <button type="button" onClick={retryFailedAIRequest}>Retry save</button>}</p>}{conversationSaveStatus === "saved" && conversationIdsByPartner[activePartner.id] && <WorkflowConnect type="conversation" id={conversationIdsByPartner[activePartner.id]!} />}</div>}
        </aside>}
      </div>
      <footer className="partners-workspace-footer"><Link href="/about">{t("about")}</Link><Link href="/workspace">{t("workspace")} <ArrowUpRight size={13} /></Link></footer>
    </div>
  </main>;
}
