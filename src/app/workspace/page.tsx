"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { SIMPLE_MODE } from "../../lib/ai/simple-mode";
import { Fragment, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { defaultLocale } from "../../i18n/config";
import { ArrowRight, ArrowUpRight, BookOpen, CalendarDays, Check, ChevronDown, Circle, Compass, FileText, Lightbulb, ListTodo, MessageSquare, Search, Trash2, TrendingUp, X } from "lucide-react";
import { useApplication, useHomeDraft } from "../ApplicationShell";
import MarkdownContent from "../partners/MarkdownContent";
import type { AIConversation, ConversationListItem } from "../../lib/ai/conversations";
import { PARTNER_ROLE_ID, type PartnerRole } from "../../lib/ai/contracts";
import "./workspace.css";
import WorkspaceCoach from "./WorkspaceCoach";
import DailyBriefing from "./DailyBriefing";
import WeeklyReview from "./WeeklyReview";
import ProactiveInsights from "./ProactiveInsights";
import { CalendarWorkflowStatus, WorkflowConnect } from "./WorkflowConnection";
import type { WorkflowCoachRequest, WorkflowConversationLink } from "../../lib/proactive/coach";
import { emptyIdeas, emptyPlanner, IDEA_KEY, localDateKey, PLANNER_KEY, readWorkspaceRecords, toggleStoredTodo, type IdeaRecord, type IdeaStatus, type PlannerTodo, type WorkspaceRecords } from "../../lib/workspace/browser-records";
import { loadCloudIdeas } from "../../lib/workspace/notes-client";
import { composeUnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { useGeneratedFiles } from "../documents/useGeneratedFiles";
import { GENERATED_FILE_LABELS } from "../../lib/documents/generated-file-types";
import { listPrivateDocumentSummaries, type DocumentSummary } from "../../lib/documents/client";
import { isSpreadsheetExportSnapshot, isSpreadsheetPreview } from "../../lib/documents/spreadsheet-contracts";
import { isSupabaseConfigured } from "../../lib/supabase/config";
import { TaskClientError } from "../../lib/tasks/client";
import { useCloudCalendarEvents } from "../../lib/calendar/client";

type WorkspaceTab = "Overview" | "Ideas" | "Actions" | "Outcomes" | "Conversations";
type IdeaFilter = "All" | IdeaStatus;
type DocumentSummaryState =
  | { status: "loading" }
  | { status: "ready"; ownerId: string; documents: DocumentSummary[] }
  | { status: "sign_in" | "unavailable"; message: string }
  | { status: "error"; ownerId: string; message: string };

const tabs: { label: WorkspaceTab; icon: typeof Compass }[] = [
  { label: "Overview", icon: Compass },
  { label: "Ideas", icon: Lightbulb },
  { label: "Actions", icon: ListTodo },
  { label: "Outcomes", icon: TrendingUp },
  { label: "Conversations", icon: MessageSquare },
];
const conversationRoles: { id: PartnerRole; label: string }[] = [
  { id: PARTNER_ROLE_ID.guide, label: "AI Guide" },
  { id: PARTNER_ROLE_ID.planner, label: "AI Planner" },
  { id: PARTNER_ROLE_ID.knowledgePartner, label: "AI Knowledge Specialist" },
  { id: PARTNER_ROLE_ID.evaluator, label: "AI Evaluator" },
  { id: PARTNER_ROLE_ID.advisor, label: "AI Advisor" },
  { id: PARTNER_ROLE_ID.actionPartner, label: "AI Action Coach" },
];

function formatDate(value: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(defaultLocale, options).format(date);
}

function formatEventDate(value: string) {
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "Date to be confirmed";
  return new Intl.DateTimeFormat(defaultLocale, { weekday: "short", month: "short", day: "numeric" }).format(date);
}

function formatDateOnly(value: string) {
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(defaultLocale, { month: "short", day: "numeric" }).format(date);
}

function ideaStatus(idea: IdeaRecord): IdeaStatus { return idea.status ?? "Saved"; }

export default function WorkspacePage() {
  return <Suspense fallback={null}><WorkspaceRoute/></Suspense>;
}

function WorkspaceRoute() {
  const history = useSearchParams().get("tab") === "conversations";
  return <WorkspaceContent key={String(history)} historyTab={history}/>;
}

function WorkspaceContent({ historyTab }: { historyTab: boolean }) {
  const ui = useTranslations("simple");
  const { account, tasks: cloudTasks } = useApplication();
  const ownerId = account.status === "ready" ? account.userId : null;
  const cloudTaskMode = isSupabaseConfigured();
  const cloudCalendar = useCloudCalendarEvents(ownerId, cloudTaskMode && account.status === "ready" && Boolean(ownerId));
  const reloadTasks = cloudTasks.reload;
  const reloadCalendar = cloudCalendar.reload;
  useEffect(() => {
    if (!cloudTaskMode || !ownerId) return;
    // Tasks live in the persistent shell. Calendar already fetches on mount.
    void reloadTasks();
    const refresh = () => {
      if (document.hidden) return;
      void reloadTasks();
      void reloadCalendar();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [cloudTaskMode, ownerId, reloadTasks, reloadCalendar]);
  const [coachRequest, setCoachRequest] = useState<WorkflowCoachRequest | undefined>();
  const workflowRequest = account.status === "ready" && coachRequest?.ownerId === ownerId ? coachRequest : undefined;
  const [conversationLinkState, setConversationLink] = useState<WorkflowConversationLink | null>(null);
  const conversationLink = account.status === "ready" && conversationLinkState?.ownerId === ownerId ? conversationLinkState : null;
  useEffect(() => {
    if (workflowRequest) document.getElementById("workspace-coach-title")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [workflowRequest]);
  const tReview = useTranslations("weeklyReview");
  const [records, setRecords] = useState<WorkspaceRecords | null>(null);
  const [recordsOwnerId, setRecordsOwnerId] = useState<string | null | undefined>();
  const [notesLoadError, setNotesLoadError] = useState("");
  const [notesRetryKey, setNotesRetryKey] = useState(0);
  const generatedFiles = useGeneratedFiles(account.status === "ready" ? ownerId : null);
  const [documentSummaryResult, setDocumentSummaryResult] = useState<Exclude<DocumentSummaryState, { status: "loading" }>>();
  const visibleDocumentSummary: DocumentSummaryState = account.status === "loading"
    ? { status: "loading" }
    : account.status === "unavailable"
      ? { status: "sign_in", message: "Sign in to view your private document library." }
      : !ownerId
        ? { status: "unavailable", message: isSupabaseConfigured() ? "Sign in to view your private document library." : "Connect Supabase to enable private document storage." }
        : documentSummaryResult?.status === "ready" && documentSummaryResult.ownerId === ownerId
          ? documentSummaryResult
          : documentSummaryResult?.status === "error" && documentSummaryResult.ownerId === ownerId
            ? documentSummaryResult
            : { status: "loading" };
  const visibleDocumentSummaryError = visibleDocumentSummary.status === "error" ? visibleDocumentSummary.message : undefined;
  const ready = records !== null && account.status !== "loading" && recordsOwnerId === ownerId;
  const [tab, setTab] = useState<WorkspaceTab>(historyTab ? "Conversations" : "Overview");
  const [ideaFilter, setIdeaFilter] = useState<IdeaFilter>("All");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [conversationSearch, setConversationSearch] = useState("");
  const [conversationRoleFilter, setConversationRoleFilter] = useState<"all" | PartnerRole>("all");
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [conversationsOwnerId, setConversationsOwnerId] = useState<string | null>(null);
  const [storedConversationStatus, setConversationStatus] = useState<"idle" | "loading" | "ready" | "sign_in" | "unavailable" | "error">("idle");
  const conversationStatus = account.status === "loading" ? "loading"
    : !ownerId ? "sign_in"
      : conversationsOwnerId === ownerId ? storedConversationStatus : "loading";
  const [conversationError, setConversationError] = useState("");
  const [selectedConversation, setSelectedConversation] = useState<AIConversation | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [followUpDraft, setFollowUpDraft] = useState("");
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [followUpError, setFollowUpError] = useState("");
  const [followUpNotice, setFollowUpNotice] = useState("");
  const { chat: homeChat } = useHomeDraft();
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null);
  const [deleteMessage, setDeleteMessage] = useState<{ text: string; failed?: boolean } | null>(null);

  const localRecords = useMemo(() => records ?? { ideas: { data: emptyIdeas, incomplete: true }, planner: { data: emptyPlanner, incomplete: true } }, [records]);
  const unifiedData = useMemo(() => composeUnifiedWorkspaceData({
    ownerId,
    cloudEnabled: cloudTaskMode,
    localRecords,
    tasks: { ownerId: cloudTasks.ownerId, records: cloudTasks.tasks, loading: cloudTasks.loading, error: cloudTasks.error || undefined },
    calendarEvents: { ownerId: cloudCalendar.ownerId, records: cloudCalendar.events, loading: cloudCalendar.loading, error: cloudCalendar.error || undefined },
    ideas: {
      ownerId: recordsOwnerId === ownerId ? recordsOwnerId ?? null : null,
      records: ready ? records?.ideas.data ?? emptyIdeas : emptyIdeas,
      loading: Boolean(ownerId && (!ready || recordsOwnerId !== ownerId) && !notesLoadError),
      error: notesLoadError || undefined,
    },
    documents: {
      ownerId: documentSummaryResult?.status === "ready" || documentSummaryResult?.status === "error" ? documentSummaryResult.ownerId : null,
      records: documentSummaryResult?.status === "ready" ? documentSummaryResult.documents : [],
      loading: visibleDocumentSummary.status === "loading",
      error: visibleDocumentSummaryError,
    },
    conversations: {
      ownerId: conversationsOwnerId === ownerId ? conversationsOwnerId : null,
      records: conversationsOwnerId === ownerId ? conversations : [],
      loading: conversationStatus === "idle" || conversationStatus === "loading",
      error: conversationStatus === "error" ? conversationError : undefined,
    },
  }), [cloudCalendar.error, cloudCalendar.events, cloudCalendar.loading, cloudCalendar.ownerId, cloudTaskMode, cloudTasks.error, cloudTasks.loading, cloudTasks.ownerId, cloudTasks.tasks, conversationError, conversationStatus, conversations, conversationsOwnerId, documentSummaryResult, localRecords, notesLoadError, ownerId, ready, records, recordsOwnerId, visibleDocumentSummaryError, visibleDocumentSummary.status]);
  const ideas = ready ? unifiedData.records.ideas.data : emptyIdeas;
  const planner = unifiedData.records.planner.data;
  const activeRecords = records ? { ...unifiedData.records, ideas: { ...unifiedData.records.ideas, incomplete: records.ideas.incomplete || unifiedData.records.ideas.incomplete } } : null;

  useEffect(() => {
    let active = true;
    const readLocal = () => readWorkspaceRecords({
      getItem: key => key === PLANNER_KEY || (account.status === "ready" && !ownerId && key === IDEA_KEY)
        ? window.localStorage.getItem(key)
        : null,
    });
    const refresh = async () => {
      if (account.status === "loading") {
        setRecords(null);
        setRecordsOwnerId(undefined);
        setNotesLoadError("");
        return;
      }
      const local = readLocal();
      if (!ownerId) {
        setRecords(account.status === "unavailable" ? { ...local, ideas: { data: emptyIdeas, incomplete: true } } : local);
        setRecordsOwnerId(null);
        setNotesLoadError(account.status === "unavailable" ? "Your sign-in could not be verified. Sign in again to open cloud notes." : "");
        return;
      }
      setRecords(null);
      setRecordsOwnerId(undefined);
      setNotesLoadError("");
      try {
        const cloud = await loadCloudIdeas(ownerId);
        if (!active) return;
        setRecords({ ideas: { data: cloud.notes, incomplete: false }, planner: local.planner });
        setRecordsOwnerId(ownerId);
      } catch (loadError) {
        if (!active) return;
        setRecords({ ideas: { data: emptyIdeas, incomplete: true }, planner: local.planner });
        setRecordsOwnerId(ownerId);
        setNotesLoadError(loadError instanceof Error ? loadError.message : "Cloud Notes & Ideas could not be loaded.");
      }
    };
    const onFocus = () => { void refresh(); };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PLANNER_KEY || (!ownerId && event.key === IDEA_KEY)) void refresh();
    };
    void refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    };
  }, [account.status, ownerId, notesRetryKey]);

  useEffect(() => {
    if (account.status !== "ready" || !ownerId) return;
    let active = true;
    void listPrivateDocumentSummaries(ownerId).then(documents => {
      if (active) setDocumentSummaryResult({ status: "ready", ownerId, documents });
    }).catch(loadError => {
      if (!active) return;
      const message = loadError instanceof Error ? loadError.message : "Your document summary could not be loaded.";
      setDocumentSummaryResult({
        status: "error",
        ownerId,
        message: /public\.documents|schema cache/i.test(message)
          ? "Private document storage is not ready. Apply the existing 0005 migration in Supabase, then reload."
          : message,
      });
    });
    return () => { active = false; };
  }, [account.status, ownerId]);

  useEffect(() => {
    if (tab !== "Conversations" || !ownerId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setConversationStatus("loading");
      setConversationError("");
      const params = new URLSearchParams();
      if (conversationRoleFilter !== "all") params.set("partnerRole", conversationRoleFilter);
      if (conversationSearch.trim()) params.set("q", conversationSearch.trim());
      try {
        const response = await fetch("/api/ai/conversations?" + params.toString(), { signal: controller.signal });
        const payload: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          const errorPayload = payload && typeof payload === "object" && "error" in payload ? (payload as { error?: { code?: string; message?: string } }).error : undefined;
          setConversations([]);
          setConversationsOwnerId(ownerId);
          setConversationStatus(errorPayload?.code === "sign_in_required" ? "sign_in" : errorPayload?.code === "conversation_storage_unavailable" ? "unavailable" : "error");
          setConversationError(errorPayload?.message || "AI conversation history could not be loaded.");
          return;
        }
        const results = payload && typeof payload === "object" && "conversations" in payload
          ? (payload as { conversations?: ConversationListItem[] }).conversations
          : null;
        if (!Array.isArray(results)) throw new Error("The conversation list response was invalid.");
        if (controller.signal.aborted) return;
        setConversations(results);
        setConversationsOwnerId(ownerId);
        setConversationStatus("ready");
      } catch (loadError) {
        if (controller.signal.aborted) return;
        setConversations([]);
        setConversationsOwnerId(ownerId);
        setConversationStatus("error");
        setConversationError(loadError instanceof Error ? loadError.message : "AI conversation history could not be loaded.");
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [tab, conversationRoleFilter, conversationSearch, ownerId]);

  const openTasks = useMemo(() => planner.todos.filter(todo => todo.status !== "Done").sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999")), [planner.todos]);
  const completedTasks = useMemo(() => planner.todos.filter(todo => todo.status === "Done"), [planner.todos]);
  const upcomingEvents = useMemo(() => planner.events.filter(event => event.scheduledDate >= localDateKey(new Date())).sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || (a.scheduledTime ?? "").localeCompare(b.scheduledTime ?? "")), [planner.events]);
  const inProgressIdeas = useMemo(() => ideas.filter(idea => ideaStatus(idea) === "In progress"), [ideas]);
  const focusIdeas = useMemo(() => {
    const candidates = inProgressIdeas.length > 0 ? inProgressIdeas : ideas.filter(idea => ideaStatus(idea) === "Saved");
    return [...candidates].sort((a, b) => (b.progressUpdatedAt ?? b.updatedAt ?? b.createdAt).localeCompare(a.progressUpdatedAt ?? a.updatedAt ?? a.createdAt)).slice(0, 5);
  }, [ideas, inProgressIdeas]);
  const completedCount = completedTasks.length + ideas.filter(idea => ideaStatus(idea) === "Done").length;
  const outcomes = useMemo(() => ideas.filter(idea => ideaStatus(idea) === "Done" || idea.progressUpdatedAt).sort((a, b) => (b.progressUpdatedAt ?? b.updatedAt ?? b.createdAt).localeCompare(a.progressUpdatedAt ?? a.updatedAt ?? a.createdAt)), [ideas]);
  const filteredIdeas = useMemo(() => ideas.filter(idea => (ideaFilter === "All" || ideaStatus(idea) === ideaFilter) && idea.text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [ideas, ideaFilter, search]);
  async function openConversation(conversationId: string) {
    setSelectedConversation(null);
    setDetailLoading(true);
    setDetailError("");
    setFollowUpDraft("");
    setFollowUpError("");
    setFollowUpNotice("");
    try {
      const response = await fetch("/api/ai/conversations/" + conversationId);
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === "object" && "error" in payload
          ? (payload as { error?: { message?: string } }).error?.message
          : undefined;
        throw new Error(message || "This conversation could not be opened.");
      }
      const conversation = payload && typeof payload === "object" && "conversation" in payload
        ? (payload as { conversation?: AIConversation }).conversation
        : null;
      if (!conversation || !Array.isArray(conversation.messages)) throw new Error("This conversation has an invalid history.");
      setSelectedConversation(conversation);
    } catch (openError) {
      setDetailError(openError instanceof Error ? openError.message : "This conversation could not be opened.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function deleteConversation(conversation: { id: string; title: string }) {
    if (deletingConversationId || followUpLoading) return;
    if (!window.confirm(`Delete the conversation “${conversation.title}”? This cannot be undone. Files, tasks and calendar events made from it stay.`)) return;
    setDeletingConversationId(conversation.id);
    setDeleteMessage(null);
    try {
      const response = await fetch("/api/ai/conversations/" + encodeURIComponent(conversation.id), { method: "DELETE" });
      // A conversation that is already gone only needs to leave the list.
      if (!response.ok && response.status !== 404) {
        const payload: unknown = await response.json().catch(() => null);
        const message = payload && typeof payload === "object" && "error" in payload
          ? (payload as { error?: { message?: string } }).error?.message : undefined;
        throw new Error(message || "This conversation could not be deleted. Try again.");
      }
      setConversations(current => current.filter(item => item.id !== conversation.id));
      setSelectedConversation(current => current?.id === conversation.id ? null : current);
      homeChat.forget(conversation.id);
      setDeleteMessage({ text: "Conversation deleted." });
    } catch (deleteError) {
      setDeleteMessage({ text: deleteError instanceof Error ? deleteError.message : "This conversation could not be deleted. Try again.", failed: true });
    } finally {
      setDeletingConversationId(null);
    }
  }

  async function submitConversationFollowUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const conversation = selectedConversation;
    const question = followUpDraft.trim();
    if (!conversation || !question || followUpLoading) return;
    if (question.length > 1000) {
      setFollowUpError("Keep follow-up questions under 1,000 characters.");
      return;
    }

    const originalIdea = conversation.messages.find(message => message.kind === "idea")?.content ?? conversation.title;
    const latestPerspective = conversation.messages
      .filter(message => message.role === "assistant" && message.kind === "structured_response")
      .at(-1)?.content.slice(0, 5000) ?? "";
    const history = [
      ...conversation.messages
        .filter(message => message.role === "user" || message.role === "assistant")
        .slice(-7)
        .map(message => ({ role: message.role, content: message.content.slice(0, 1200) })),
      { role: "user" as const, content: question.slice(0, 1200) },
    ].slice(-8);

    setFollowUpLoading(true);
    setFollowUpError("");
    setFollowUpNotice("");
    try {
      const response = await fetch("/api/ai/run", {
        method: "POST",
        headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "follow_up",
          partnerRole: conversation.partnerRole,
          conversationId: conversation.id,
          userMessage: question,
          originalIdea,
          perspectiveContext: JSON.stringify({ title: conversation.title, savedPerspective: latestPerspective }),
          history,
        }),
      });
      const payload: unknown = await response.json();
      const result = payload && typeof payload === "object" ? payload as {
        error?: { message?: string };
        answer?: string;
        saved?: boolean;
        userMessageId?: string;
        model?: string;
        usage?: { inputTokens?: number | null; outputTokens?: number | null; totalTokens?: number | null };
        spreadsheetExport?: unknown;
        spreadsheetPreview?: unknown;
      } : {};
      if (!response.ok) {
        setFollowUpError(result.error?.message || "Your follow-up could not be sent.");
        if (payload && typeof payload === "object" && "historySaved" in payload && payload.historySaved === true) {
          setFollowUpDraft("");
          setFollowUpNotice("Your question was saved. Continue in AI Partner if you want to retry the response.");
          await refreshConversationDetail(conversation.id);
        }
        return;
      }
      if (typeof result.answer !== "string") throw new Error("The AI reply was incomplete. Please try again.");
      setFollowUpDraft("");
      if (result.saved === false && result.userMessageId) {
        const saveResponse = await fetch(`/api/ai/conversations/${conversation.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "retry_save",
            userMessageId: result.userMessageId,
            reply: { kind: "follow_up", answer: result.answer, model: result.model, usage: result.usage,
              ...(isSpreadsheetExportSnapshot(result.spreadsheetExport) ? { spreadsheetExport: result.spreadsheetExport,
                sourceDocumentId: result.spreadsheetExport.sourceDocumentIds.at(-1), sourceDocumentIds: result.spreadsheetExport.sourceDocumentIds,
                ...(isSpreadsheetPreview(result.spreadsheetPreview) ? { spreadsheetPreview: result.spreadsheetPreview } : {}) } : {}) },
          }),
        });
        const savePayload: unknown = await saveResponse.json();
        if (!saveResponse.ok) {
          const saveError = savePayload && typeof savePayload === "object" && "error" in savePayload
            ? (savePayload as { error?: { message?: string } }).error?.message
            : undefined;
          throw new Error(saveError || "The AI replied, but the exchange could not be saved. Continue in AI Partner to retry.");
        }
      } else if (result.saved !== true) {
        throw new Error("The AI reply could not be confirmed as saved. Please reopen the conversation before continuing.");
      }

      setFollowUpNotice("Your follow-up is saved in this conversation.");
      await refreshConversationDetail(conversation.id);
      const params = new URLSearchParams();
      if (conversationRoleFilter !== "all") params.set("partnerRole", conversationRoleFilter);
      if (conversationSearch.trim()) params.set("q", conversationSearch.trim());
      const listResponse = await fetch("/api/ai/conversations?" + params.toString());
      if (listResponse.ok) {
        const listPayload: unknown = await listResponse.json();
        if (listPayload && typeof listPayload === "object" && "conversations" in listPayload && Array.isArray(listPayload.conversations)) {
          setConversations(listPayload.conversations as ConversationListItem[]);
        }
      }
    } catch (sendError) {
      setFollowUpError(sendError instanceof Error ? sendError.message : "Your follow-up could not be sent.");
    } finally {
      setFollowUpLoading(false);
    }
  }

  async function refreshConversationDetail(conversationId: string) {
    try {
      const response = await fetch("/api/ai/conversations/" + conversationId);
      const payload: unknown = await response.json();
      if (response.ok && payload && typeof payload === "object" && "conversation" in payload) {
        const conversation = payload.conversation as AIConversation;
        if (Array.isArray(conversation.messages)) setSelectedConversation(conversation);
      }
    } catch {
      // The send result remains visible; reopening the conversation will fetch the latest transcript.
    }
  }

  async function toggleTodo(todoId: string) {
    if (cloudTaskMode) {
      const task = cloudTasks.tasks.find(item => item.id === todoId);
      if (!task) return;
      try {
        await cloudTasks.update(task.id, task.version, { status: task.status === "done" ? "open" : "done", ...(task.status === "done" ? {} : { reminderPending: false }) });
        setError("");
      } catch (toggleError) {
        if (toggleError instanceof TaskClientError && toggleError.status === 409) void cloudTasks.reload();
        setError(toggleError instanceof Error ? toggleError.message : "That task change could not be confirmed.");
      }
      return;
    }
    try {
      const storage = window.localStorage;
      if (!toggleStoredTodo(storage, todoId)) {
        setRecords(readWorkspaceRecords(storage));
        setError("That action couldn’t be saved. Please check your browser storage and try again.");
        return;
      }
      setRecords(readWorkspaceRecords(storage));
      setError("");
    } catch {
      setError("That action couldn’t be saved. Please check your browser storage and try again.");
    }
  }

  const linkedEvents = (ideaId: string) => planner.events.filter(event => event.ideaId === ideaId);
  const linkedTodos = (ideaId: string) => planner.todos.filter(todo => todo.ideaId === ideaId);

  return <main className="workspace-page">
    <aside className="workspace-rail">
      <nav aria-label="Workspace sections" className="workspace-rail-nav">
        {tabs.map(({ label, icon: Icon }) => <Fragment key={label}><button type="button" className={tab === label ? "workspace-rail-link active" : "workspace-rail-link"} onClick={() => setTab(label)} aria-current={tab === label ? "page" : undefined}>
          <Icon size={16} /><span>{label === "Ideas" ? "Notes & Ideas" : label}</span>
          {ready && label === "Ideas" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={`Saved thoughts: ${ideas.length}`} title={`Saved thoughts: ${ideas.length}`}>{ideas.length}</small></span>}
          {ready && label === "Actions" && <span className="workspace-rail-counts">
            <small className="workspace-rail-count" aria-label={`Open actions: ${openTasks.length}`} title={`Open actions: ${openTasks.length}`}>{openTasks.length}</small>
            <small className="workspace-rail-count workspace-rail-count--secondary" aria-label={`In motion: ${inProgressIdeas.length}`} title={`In motion: ${inProgressIdeas.length}`}>{inProgressIdeas.length}</small>
          </span>}
          {ready && label === "Outcomes" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={`Completed: ${completedCount}`} title={`Completed: ${completedCount}`}>{completedCount}</small></span>}
          {label === "Conversations" && conversationStatus === "ready" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={`Conversations: ${conversations.length}`} title={`Conversations: ${conversations.length}`}>{conversations.length}</small></span>}
        </button>{label === "Ideas" && <Link className="workspace-rail-link workspace-documents-link" href="/?view=documents" title="Letters & Documents" aria-label="Letters & Documents">
          <FileText size={16} /><span>Letters &amp; Documents</span>
          {visibleDocumentSummary.status === "ready" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={`Saved documents: ${visibleDocumentSummary.documents.length}`} title={`Saved documents: ${visibleDocumentSummary.documents.length}`}>{visibleDocumentSummary.documents.length}</small></span>}
        </Link>}</Fragment>)}
      </nav>
    </aside>

    <div className="workspace-main">
      {cloudTaskMode && account.status === "ready" && cloudCalendar.loading && <p className="planner-sync-hint" role="status">Loading cloud Calendar events…</p>}
      {cloudTaskMode && account.status === "ready" && cloudCalendar.error && <p className="reminder-error" role="alert">{cloudCalendar.error} <button type="button" onClick={() => void cloudCalendar.reload()} disabled={cloudCalendar.loading}>Retry Calendar</button></p>}
      {account.status === "ready" && !ownerId && <p className="workspace-local-data-note">Demo records stay in this browser.</p>}
      <div className="workspace-content">
        <div className="workspace-heading-row"><div><p className="workspace-eyebrow">A SPACE FOR WHAT’S TAKING SHAPE</p><h1>My Workspace<span>.</span></h1><p className="workspace-subtitle">Your ideas, documents, conversations and knowledge — organized in one workspace.</p></div><Link className="workspace-capture-link workspace-header-capture" href="/?capture=1"><Lightbulb size={14} /><span>Quick Capture</span><ArrowUpRight size={13} /></Link></div>



         {cloudTaskMode && cloudTasks.loading && <p role="status">Loading cloud tasks…</p>}
         {(error || (cloudTaskMode ? cloudTasks.error : "")) && <p className="workspace-error" role="alert">{error || cloudTasks.error}</p>}
        {notesLoadError && <p className="workspace-error" role="alert">{notesLoadError} {account.status === "unavailable"
          ? <Link href="/login?next=%2Fworkspace">Sign in</Link>
          : <button type="button" onClick={() => setNotesRetryKey(value => value + 1)}>Retry Notes &amp; Ideas</button>}</p>}
        {!ready ? <div className="workspace-loading"><span className="workspace-loading-dot" /> Gathering your thoughts and plans…</div> : notesLoadError && tab === "Ideas" ? null : <>
          {tab === "Overview" && <>
       {activeRecords && <DailyBriefing data={unifiedData} />}
      <section className="workspace-panel document-summary-card" aria-labelledby="workspace-documents-title">
        <div className="workspace-panel-heading"><div><span className="panel-kicker">PRIVATE LIBRARY</span><h2 id="workspace-documents-title">Letters &amp; Documents{visibleDocumentSummary.status === "ready" && <small className="document-summary-count">{visibleDocumentSummary.documents.length}</small>}</h2></div><Link className="panel-link" href="/?view=documents">Open document library <ArrowRight size={13} /></Link></div>
        {visibleDocumentSummary.status === "loading" ? <p className="workspace-panel-empty" role="status">Loading your saved documents…</p>
          : visibleDocumentSummary.status === "ready" ? visibleDocumentSummary.documents.length === 0
            ? <div className="document-summary-empty"><p>Your private document library is ready.</p><Link href="/?view=documents&captureDocument=1">Start a Quick Capture <ArrowRight size={13} /></Link></div>
            : <div className="document-summary-list">{visibleDocumentSummary.documents.slice(0, 3).map(item => <Link className="document-summary-item" key={item.id} href={`/?view=documents&documentId=${encodeURIComponent(item.id)}`}><span className="document-summary-icon"><FileText size={15} /></span><span><strong>{item.title}</strong><small>{item.classification} · {formatDate(item.created_at, { dateStyle: "medium" })}</small></span><ArrowRight size={14} /></Link>)}</div>
          : <p className="workspace-panel-empty" role={visibleDocumentSummary.status === "error" ? "alert" : "status"}>{visibleDocumentSummary.message}</p>}
      </section>
      {generatedFiles.groups.length > 0 && <section className="workspace-panel document-summary-card" aria-labelledby="workspace-generated-title">
        <div className="workspace-panel-heading"><div><span className="panel-kicker">CREATED BY AIASK</span><h2 id="workspace-generated-title">Recent files<small className="document-summary-count">{generatedFiles.groups.length}</small></h2></div><Link className="panel-link" href="/?view=documents&files=created">Open created files <ArrowRight size={13} /></Link></div>
        <div className="document-summary-list">{generatedFiles.groups.slice(0, 3).map(({ latest, versions }) => <Link className="document-summary-item" key={latest.familyId} href="/?view=documents&files=created"><span className="document-summary-icon"><FileText size={15} /></span><span><strong>{latest.title}</strong><small>{GENERATED_FILE_LABELS[latest.kind]}{versions.length > 1 ? ` · Version ${latest.version}` : ""} · {formatDate(latest.createdAt, { dateStyle: "medium", timeStyle: "short" })}</small></span><ArrowRight size={14} /></Link>)}</div>
      </section>}
      <ProactiveInsights account={account} workspaceData={unifiedData} onDiscuss={setCoachRequest} conversationLink={conversationLink} />
            <div className="workspace-overview-grid">
              <section className="workspace-panel motion-panel">
                <div className="workspace-panel-heading">
                  <h2><Lightbulb size={21} aria-hidden="true" />My Ideas</h2>
                  <button type="button" className="panel-link" onClick={() => setTab("Ideas")}>Notes &amp; Ideas <ArrowRight size={13} /></button>
                </div>
                {!focusIdeas.length ? (
                  <div className="workspace-empty-state">
                    <span><Lightbulb size={19} /></span>
                    <h3>{ideas.length === 0 ? "Start wherever you are." : "Nothing in motion right now."}</h3>
                    <p>{ideas.length === 0 ? "Save a question, a small task, or a big ambition. It does not need a plan yet." : "Your completed ideas are in My Progress. Leave space open until you are ready to pick something up."}</p>
                    {ideas.length === 0 ? (
                      <Link href="/?capture=1">Quick Capture <ArrowRight size={13} /></Link>
                    ) : (
                      <button type="button" onClick={() => setTab("Outcomes")}>Review progress <ArrowRight size={13} /></button>
                    )}
                  </div>
                ) : (
                  <>
                    {!inProgressIdeas.length && <p className="workspace-panel-context">Saved ideas you can pick up whenever you are ready.</p>}
                    <div className="motion-list">
                      {focusIdeas.map(idea => <details className="motion-item" key={idea.id}>
                        <summary>
                          <span className={`idea-status-pill ${ideaStatus(idea).toLowerCase().replace(" ", "-")}`}><i />{ideaStatus(idea)}</span>
                          <span className="motion-item-copy"><b>{idea.text}</b><small>{idea.progressUpdatedAt ? `Updated ${formatDate(idea.progressUpdatedAt)}` : `Captured ${formatDate(idea.createdAt)}`}</small></span>
                          <ChevronDown size={15} />
                        </summary>
                        <div className="motion-detail">
                          {idea.nextStep && <p><strong>{ideaStatus(idea) === "Done" ? "Reflection" : "Next step"}</strong>{idea.nextStep}</p>}
                          <div className="motion-detail-links">
                            {linkedTodos(idea.id).length > 0 && <span><ListTodo size={12} />{linkedTodos(idea.id).filter(todo => todo.status === "Done").length}/{linkedTodos(idea.id).length} actions complete</span>}
                            {linkedEvents(idea.id).length > 0 && <span><CalendarDays size={12} />{linkedEvents(idea.id).length} calendar {linkedEvents(idea.id).length === 1 ? "plan" : "plans"}</span>}
                            {!idea.nextStep && linkedTodos(idea.id).length === 0 && linkedEvents(idea.id).length === 0 && <span><Circle size={12} />No plan attached yet. That is okay.</span>}
                          </div>
                        </div>
                      </details>)}
                    </div>
                  </>
                )}
              </section>

              <section className="workspace-panel next-panel"><div className="workspace-panel-heading"><h2><ListTodo size={21} aria-hidden="true" />My To-do</h2><button type="button" className="panel-link" onClick={() => setTab("Actions")}>All actions <ArrowRight size={13} /></button></div>
                {openTasks.length === 0 ? <div className="workspace-empty-state compact"><span><Check size={18} /></span><h3>Nothing pressing.</h3><p>Leave room for thinking, or add a task when you’re ready.</p><button type="button" onClick={() => setTab("Actions")}>View actions <ArrowRight size={13} /></button></div> : <div className="workspace-task-list">{openTasks.slice(0, 5).map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div>}
              </section>

              <section className="workspace-panel workspace-calendar-panel"><div className="workspace-panel-heading"><h2><CalendarDays size={21} aria-hidden="true" />My Calendar</h2></div>
                {upcomingEvents.length === 0 ? <p className="workspace-panel-empty">No calendar plans ahead. Keep your schedule open until something needs a time.</p> : <CalendarWorkflowStatus><div className="coming-list">{upcomingEvents.slice(0, 4).map(event => <div className="coming-event" key={event.id}><time>{formatEventDate(event.scheduledDate)}</time><div><b>{event.title}</b><small>{event.scheduledTime ?? "Any time"}{event.ideaId && ideas.find(idea => idea.id === event.ideaId) ? ` · ${ideas.find(idea => idea.id === event.ideaId)?.text}` : ""}</small>{event.sourceDocumentId && <Link className="workspace-source-link" href={`/?view=documents&documentId=${encodeURIComponent(event.sourceDocumentId)}`}>Open source document</Link>}<WorkflowConnect type="calendar" id={event.id} workspaceData={unifiedData} /></div></div>)}</div></CalendarWorkflowStatus>}
              </section>

              <section className="workspace-panel outcome-panel"><div className="workspace-panel-heading"><h2><TrendingUp size={21} aria-hidden="true" />My Progress</h2><button type="button" className="panel-link" onClick={() => setTab("Outcomes")}>{tReview("title")} <ArrowRight size={13} /></button></div>
                {outcomes.length === 0 && completedTasks.length === 0 ? <p className="workspace-panel-empty">Completed work and check-ins will gather here over time. There’s no pressure to turn every thought into a finished project.</p> : <div className="outcome-list">{outcomes.slice(0, 3).map(idea => <div className="outcome-row" key={idea.id}><span className="outcome-check"><Check size={12} /></span><div><b>{idea.text}</b><small>{ideaStatus(idea) === "Done" ? "Marked complete" : "Progress check-in"}{idea.progressUpdatedAt ? ` · ${formatDate(idea.progressUpdatedAt)}` : ""}{idea.nextStep ? ` · ${idea.nextStep}` : ""}</small></div></div>)}{completedTasks.slice(0, 2).map(todo => <div className="outcome-row" key={todo.id}><span className="outcome-check"><Check size={12} /></span><div><b>{todo.title}</b><small>Completed{todo.completedAt ? ` · ${formatDate(todo.completedAt)}` : todo.dueDate ? ` · Due ${formatDateOnly(todo.dueDate)}` : ""}</small></div></div>)}</div>}
              </section>
            </div>
        <WorkspaceCoach key={`${account.status}:${ownerId ?? "demo"}:${workflowRequest?.requestId ?? "workspace"}`}
          ideas={ideas} planner={planner} workflowRequest={workflowRequest} expectedUserId={ownerId ?? undefined}
          onClearWorkflow={() => setCoachRequest(undefined)}
          onConversationLinked={(caseId, conversationId) => { if (ownerId && workflowRequest) setConversationLink({ ownerId, caseId, conversationId, requestId: crypto.randomUUID() }); }}
          onShowHistory={() => { setConversationRoleFilter(SIMPLE_MODE ? "all" : workflowRequest?.handoff.partnerRole ?? PARTNER_ROLE_ID.actionPartner); setTab("Conversations"); }} />
          </>}

          {tab === "Ideas" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">YOUR NOTES &amp; IDEAS, WITH CONTEXT</span><h2>Notes and intentions</h2><p>Notes stay connected to the plans and progress you choose to make.</p></div><Link className="workspace-add-button" href="/?view=inbox"><Lightbulb size={14} /> Open Notes &amp; Ideas</Link></div><div className="idea-filter-bar"><div className="idea-filters" role="group" aria-label="Filter ideas">{(["All", "Saved", "In progress", "Done"] as IdeaFilter[]).map(filter => <button key={filter} type="button" className={ideaFilter === filter ? "selected" : ""} onClick={() => setIdeaFilter(filter)}>{filter}<span>{filter === "All" ? ideas.length : ideas.filter(item => ideaStatus(item) === filter).length}</span></button>)}</div><label className="workspace-search"><Search size={14} /><span className="sr-only">Search notes</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a note" /></label></div>
            {filteredIdeas.length === 0 ? <div className="workspace-empty-state list-empty"><span><BookOpen size={19} /></span><h3>{ideas.length ? "No notes match this view." : "Your Notes & Ideas space is ready."}</h3><p>{ideas.length ? "Try another progress filter or search term." : "Capture a note, reflection, action item, or idea when you are ready."}</p>{ideas.length === 0 && <Link href="/?view=inbox">Capture a note <ArrowRight size={13} /></Link>}</div> : <div className="workspace-idea-list">{filteredIdeas.map(idea => <details className="workspace-idea-card" key={idea.id}><summary><span className={`idea-status-pill ${ideaStatus(idea).toLowerCase().replace(" ", "-")}`}><i />{ideaStatus(idea)}</span><span className="workspace-idea-main"><b>{idea.text}</b><small>{idea.type ?? "Idea"} · Captured {formatDate(idea.createdAt)}{idea.updatedAt && ` · Updated ${formatDate(idea.updatedAt)}`}</small></span><span className="idea-related-counts">{linkedTodos(idea.id).length > 0 && <span><ListTodo size={12} />{linkedTodos(idea.id).length}</span>}{linkedEvents(idea.id).length > 0 && <span><CalendarDays size={12} />{linkedEvents(idea.id).length}</span>}</span><ChevronDown size={15} /></summary><div className="workspace-idea-expanded">{idea.nextStep && <div className="idea-reflection"><span>{ideaStatus(idea) === "Done" ? "REFLECTION / LAST NOTE" : "NEXT STEP"}</span><p>{idea.nextStep}</p></div>}<div className="idea-linked-grid">{linkedTodos(idea.id).map(todo => <div key={todo.id}><span><ListTodo size={12} />ACTION</span><b>{todo.title}</b><small>{todo.status}{todo.dueDate && ` · ${formatDate(todo.dueDate)}`}</small></div>)}{linkedEvents(idea.id).map(event => <div key={event.id}><span><CalendarDays size={12} />ON YOUR CALENDAR</span><b>{event.title}</b><small>{formatEventDate(event.scheduledDate)}{event.scheduledTime && ` · ${event.scheduledTime}`}</small></div>)}</div>{idea.progressUpdatedAt && <p className="idea-last-review">Last progress review · {formatDate(idea.progressUpdatedAt, { dateStyle: "medium", timeStyle: "short" })}</p>}</div></details>)}</div>}</section>}

          {tab === "Actions" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">PLANS YOU CHOSE TO MAKE</span><h2>Actions and calendar</h2><p>Tasks stay connected to the ideas they serve. Nothing here needs to become a rigid project plan.</p></div><Link className="workspace-add-button" href="/"><ArrowUpRight size={14} /> Back to AIASK</Link></div><div className="actions-columns"><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="panel-kicker">TO-DO</span><h3>Open actions <small>{openTasks.length}</small></h3></div></div>{openTasks.length ? <div className="workspace-task-list">{openTasks.map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div> : <p className="workspace-panel-empty">No open actions right now.</p>}</section><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="panel-kicker">ON YOUR CALENDAR</span><h3>Plans with a time <small>{upcomingEvents.length}</small></h3></div></div>{upcomingEvents.length ? <div className="coming-list">{upcomingEvents.map(event => <div className="coming-event" key={event.id}><time>{formatEventDate(event.scheduledDate)}</time><div><b>{event.title}</b><small>{event.scheduledTime ?? "Any time"}{event.ideaId && ideas.find(idea => idea.id === event.ideaId) ? ` · ${ideas.find(idea => idea.id === event.ideaId)?.text}` : ""}</small></div></div>)}</div> : <p className="workspace-panel-empty">No upcoming calendar plans. Your time is yours to shape.</p>}</section></div><section className="workspace-panel completed-actions"><div className="workspace-panel-heading"><div><span className="panel-kicker">ALREADY DONE</span><h3>Completed actions <small>{completedTasks.length}</small></h3></div></div>{completedTasks.length ? <div className="workspace-task-list">{completedTasks.map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div> : <p className="workspace-panel-empty">Small steps count. Completed tasks will appear here.</p>}</section></section>}

           {tab === "Outcomes" && activeRecords && <WeeklyReview records={activeRecords} />}

          {tab === "Outcomes" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">NOTICE WHAT CHANGED</span><h2>Progress &amp; outcomes</h2><p>Keep a gentle record of what you finished, what you learned, and what might come next.</p></div><div className="outcomes-count"><Check size={15} />{outcomes.length + completedTasks.length} recorded</div></div>{outcomes.length === 0 && completedTasks.length === 0 ? <div className="workspace-empty-state list-empty"><span><TrendingUp size={19} /></span><h3>Progress begins with a first step.</h3><p>When you check in or complete an action, you’ll find that progress here. It’s fine if an idea remains open-ended.</p><button type="button" onClick={() => setTab("Ideas")}>Explore your ideas <ArrowRight size={13} /></button></div> : <div className="outcomes-timeline">{outcomes.map((idea, index) => <article className="outcome-timeline-item" key={idea.id}><span className="timeline-marker"><Check size={12} /></span><div className="timeline-content"><div className="timeline-meta"><span>{ideaStatus(idea) === "Done" ? "IDEA COMPLETED" : "PROGRESS REVIEW"}</span><time>{formatDate(idea.progressUpdatedAt ?? idea.updatedAt ?? idea.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time></div><h3>{idea.text}</h3>{idea.nextStep && <p>{ideaStatus(idea) === "Done" ? "Reflection / note" : "Next step / note"}: {idea.nextStep}</p>}{linkedTodos(idea.id).length > 0 && <small>{linkedTodos(idea.id).filter(todo => todo.status === "Done").length} of {linkedTodos(idea.id).length} linked actions completed</small>}</div>{index < outcomes.length - 1 && <span className="timeline-connector" />}</article>)}{completedTasks.map(todo => <article className="outcome-timeline-item" key={todo.id}><span className="timeline-marker"><Check size={12} /></span><div className="timeline-content"><div className="timeline-meta"><span>ACTION COMPLETED</span><time>{todo.completedAt ? formatDate(todo.completedAt, { dateStyle: "medium", timeStyle: "short" }) : "Completion date not recorded"}</time></div><h3>{todo.title}</h3>{todo.ideaId && ideas.find(idea => idea.id === todo.ideaId) && <p>Connected to: {ideas.find(idea => idea.id === todo.ideaId)?.text}</p>}</div></article>)}</div>}</section>}
          {tab === "Conversations" && <section className="workspace-list-view conversation-history-view"><div className="list-view-heading"><div><span className="panel-kicker">AI PARTNER HISTORY</span><h2>All Conversations</h2><p>Return to a question, review the answer, and continue thinking at your own pace.</p></div><Link className="workspace-add-button" href="/partners"><MessageSquare size={14} /> Start a conversation</Link></div>
            <div className="conversation-controls">{!SIMPLE_MODE && <div className="conversation-role-filters" role="group" aria-label="Filter conversations by AI Partner role"><button type="button" className={conversationRoleFilter === "all" ? "selected" : ""} onClick={() => setConversationRoleFilter("all")}>All Conversations</button>{conversationRoles.map(role => <button type="button" key={role.id} className={conversationRoleFilter === role.id ? "selected" : ""} onClick={() => setConversationRoleFilter(role.id)}>{role.label}</button>)}</div>}<label className="workspace-search"><Search size={14} /><span className="sr-only">Search conversation titles and messages</span><input value={conversationSearch} onChange={event => setConversationSearch(event.target.value)} placeholder="Search conversations" /></label></div>
            {deleteMessage && <p className={deleteMessage.failed ? "workspace-error" : "conversation-delete-notice"} role={deleteMessage.failed ? "alert" : "status"}>{deleteMessage.text}</p>}
            {conversationStatus === "loading" && <div className="workspace-loading"><span className="workspace-loading-dot" /> Loading conversations…</div>}
            {conversationStatus === "sign_in" && <div className="workspace-empty-state list-empty"><span><MessageSquare size={19} /></span><h3>Sign in to view your conversations.</h3><p>Sign in to view your account conversations.</p><Link href="/login?next=%2Fworkspace">Sign in <ArrowRight size={13} /></Link></div>}
            {conversationStatus === "unavailable" && <div className="workspace-empty-state list-empty"><span><BookOpen size={19} /></span><h3>Conversation storage needs setup.</h3><p>{conversationError} Run <code>supabase/migrations/0002_ai_pilot_conversations.sql</code> after migration 0001.</p></div>}
            {conversationStatus === "error" && <p className="workspace-error" role="alert">{conversationError}</p>}
            {conversationStatus === "ready" && conversations.length === 0 && <div className="workspace-empty-state list-empty"><span><MessageSquare size={19} /></span><h3>{conversationSearch.trim() || conversationRoleFilter !== "all" ? "No matching conversations." : "Your conversations will appear here."}</h3><p>{conversationSearch.trim() || conversationRoleFilter !== "all" ? "Try another search." : "Start with an idea, explore it with the AI Partner, and return whenever you want to think further."}</p>{!conversationSearch.trim() && conversationRoleFilter === "all" && <Link href="/partners">Explore the AI Partner <ArrowRight size={13} /></Link>}</div>}
            {conversationStatus === "ready" && conversations.length > 0 && <div className="conversation-history-layout"><div className="conversation-record-list">{conversations.map(conversation => <div className="conversation-record-row" key={conversation.id}><button type="button" className={selectedConversation?.id === conversation.id ? "conversation-record selected" : "conversation-record"} onClick={() => void openConversation(conversation.id)}><span className="conversation-record-main"><b>{conversation.title}</b><small>{ui("partner")}{conversation.isFavorite ? " · Favorite" : ""}</small><small>{conversation.ideaId ? "Linked idea" : "AI Partner conversation"}{conversation.projectId ? " · Linked project" : ""}</small></span><time>{formatDate(conversation.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</time><ArrowRight size={14} /></button><button type="button" className="conversation-record-delete" aria-label={`Delete conversation ${conversation.title}`} title="Delete conversation" disabled={Boolean(deletingConversationId) || followUpLoading} onClick={() => void deleteConversation(conversation)}><Trash2 size={15} /></button></div>)}</div><section className="workspace-panel conversation-detail-panel" aria-label="Conversation details">{detailLoading ? <div className="workspace-loading"><span className="workspace-loading-dot" /> Opening conversation…</div> : detailError ? <p className="workspace-error" role="alert">{detailError}</p> : selectedConversation ? <><div className="conversation-detail-heading"><div><span className="panel-kicker">{ui("partner")}</span><h3>{selectedConversation.title}</h3><time>Updated {formatDate(selectedConversation.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</time></div><div className="conversation-detail-actions"><Link className="workspace-add-button" href={`/partners?conversationId=${encodeURIComponent(selectedConversation.id)}&partner=${encodeURIComponent(selectedConversation.partnerRole)}`}>Continue in AI Partner <ArrowUpRight size={13} /></Link><button type="button" className="conversation-close" aria-label="Close conversation details" onClick={() => setSelectedConversation(null)}><X size={15} /></button></div></div><div className="conversation-transcript">{selectedConversation.messages.map(message => <article className={message.role === "user" ? "conversation-transcript-message user" : "conversation-transcript-message assistant"} key={message.id}><div className="conversation-message-meta"><b>{message.role === "user" ? ui("you") : ui("partner")}</b><time>{formatDate(message.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time></div>{message.kind === "idea" && <span className="conversation-kind">Starting idea</span>}{message.role === "assistant" ? <MarkdownContent content={message.content} /> : <p className="conversation-user-content">{message.content}</p>}{message.role === "user" && message.status === "failed" && <p className="conversation-message-status failed">AI response failed. Your question is saved; open AI Partner to try again.</p>}{message.role === "user" && message.status === "save_failed" && <p className="conversation-message-status failed">The AI reply could not be saved. Retry saving from the open AI Partner page.</p>}{message.role === "user" && message.status === "pending" && <p className="conversation-message-status">Waiting for the AI response. Reopen AI Partner if the request was interrupted.</p>}</article>)}</div><form className="conversation-follow-up" onSubmit={submitConversationFollowUp}><label className="sr-only" htmlFor="workspace-conversation-follow-up">Continue this conversation</label><textarea id="workspace-conversation-follow-up" value={followUpDraft} onChange={event => { setFollowUpDraft(event.target.value); setFollowUpError(""); setFollowUpNotice(""); }} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} maxLength={1000} rows={2} placeholder="Ask a follow-up question…" disabled={followUpLoading} /><div className="conversation-follow-up-footer"><span>{followUpDraft.length}/1000 · Enter to send, Shift+Enter for a new line</span><button type="submit" disabled={!followUpDraft.trim() || followUpLoading}>{followUpLoading ? "Thinking…" : "Send follow-up"}<ArrowRight size={13} /></button></div>{followUpError && <p className="conversation-follow-up-error" role="alert">{followUpError}</p>}{followUpNotice && <p className="conversation-follow-up-notice" role="status">{followUpNotice}</p>}</form></> : <div className="workspace-empty-state conversation-detail-empty"><span><BookOpen size={19} /></span><h3>Choose a conversation.</h3><p>Open a record to read its full exchange.</p></div>}</section></div>}
          </section>}
        </>}
      </div>
      <footer className="page-footer workspace-page-footer"><Link href="/about">About Us</Link></footer>
    </div>
  </main>;
}

function TaskRow({ todo, ideas, onToggle }: { todo: PlannerTodo; ideas: IdeaRecord[]; onToggle: (id: string) => void }) {
  const linkedIdea = ideas.find(idea => idea.id === todo.ideaId);
  return <div className={todo.status === "Done" ? "workspace-task-row done" : "workspace-task-row"}><button type="button" className="task-toggle" aria-label={todo.status === "Done" ? `Reopen ${todo.title}` : `Mark ${todo.title} complete`} onClick={() => onToggle(todo.id)}>{todo.status === "Done" ? <Check size={12} /> : <Circle size={15} />}</button><div className="task-row-copy"><b>{todo.title}</b><small>{todo.dueDate ? `Due ${formatDateOnly(todo.dueDate)}` : "No due date"}{linkedIdea ? ` · ${linkedIdea.text}` : ""}</small>{todo.sourceDocumentId && <Link className="workspace-source-link" href={`/?view=documents&documentId=${encodeURIComponent(todo.sourceDocumentId)}`}>Open source document</Link>}</div>{todo.status === "Done" ? <span className="task-row-status complete">Done</span> : <span className="task-row-status">Open</span>}</div>;
}
