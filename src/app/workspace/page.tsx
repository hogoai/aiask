"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { SIMPLE_MODE } from "../../lib/ai/simple-mode";
import { Fragment, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useInterfaceText } from "../../i18n/client";
import { dateLocales } from "../../i18n/config";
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

function useWorkspaceDates() {
  const { say, locale } = useInterfaceText();
  const written = (date: Date, options: Intl.DateTimeFormatOptions, otherwise: string) => Number.isNaN(date.getTime())
    ? say(otherwise) : new Intl.DateTimeFormat(dateLocales[locale], options).format(date);
  return {
    formatDate: (value: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) => written(new Date(value), options, "Date unavailable"),
    formatEventDate: (value: string) => written(new Date(`${value}T00:00:00`), { weekday: "short", month: "short", day: "numeric" }, "Date to be confirmed"),
    formatDateOnly: (value: string) => written(new Date(`${value}T12:00:00`), { month: "short", day: "numeric" }, "Date unavailable"),
  };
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
  const { tx, say } = useInterfaceText();
  const { formatDate, formatEventDate, formatDateOnly } = useWorkspaceDates();
  const [records, setRecords] = useState<WorkspaceRecords | null>(null);
  const [recordsOwnerId, setRecordsOwnerId] = useState<string | null | undefined>();
  const [notesLoadError, setNotesLoadError] = useState("");
  const [notesRetryKey, setNotesRetryKey] = useState(0);
  const generatedFiles = useGeneratedFiles(account.status === "ready" ? ownerId : null);
  const [documentSummaryResult, setDocumentSummaryResult] = useState<Exclude<DocumentSummaryState, { status: "loading" }>>();
  const visibleDocumentSummary: DocumentSummaryState = account.status === "loading"
    ? { status: "loading" }
    : account.status === "unavailable"
      ? { status: "sign_in", message: "Sign in to view your files." }
      : !ownerId
        ? { status: "unavailable", message: isSupabaseConfigured() ? "Sign in to view your files." : "Connect Supabase to enable private document storage." }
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
        setNotesLoadError(loadError instanceof Error ? loadError.message : "Cloud Notes could not be loaded.");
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
    if (!window.confirm(tx("workspace.confirmDelete", { title: conversation.title }))) return;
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
          setFollowUpNotice("Your question was saved. Continue in chat if you want to retry the response.");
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
          throw new Error(saveError || "The AI replied, but the exchange could not be saved. Continue in chat to retry.");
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
      <nav aria-label={tx("workspace.sections")} className="workspace-rail-nav">
        {tabs.map(({ label, icon: Icon }) => <Fragment key={label}><button type="button" className={tab === label ? "workspace-rail-link active" : "workspace-rail-link"} onClick={() => setTab(label)} aria-current={tab === label ? "page" : undefined}>
          <Icon size={16} /><span>{say(label === "Ideas" ? "Notes" : label)}</span>
          {ready && label === "Ideas" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={tx("workspace.savedThoughts", { count: ideas.length })} title={tx("workspace.savedThoughts", { count: ideas.length })}>{ideas.length}</small></span>}
          {ready && label === "Actions" && <span className="workspace-rail-counts">
            <small className="workspace-rail-count" aria-label={tx("workspace.openActions", { count: openTasks.length })} title={tx("workspace.openActions", { count: openTasks.length })}>{openTasks.length}</small>
            {inProgressIdeas.length > 0 && <small className="workspace-rail-count workspace-rail-count--secondary" aria-label={tx("workspace.inMotion", { count: inProgressIdeas.length })} title={tx("workspace.inMotion", { count: inProgressIdeas.length })}>{inProgressIdeas.length}</small>}
          </span>}
          {ready && label === "Outcomes" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={tx("workspace.doneCount", { count: completedCount })} title={tx("workspace.doneCount", { count: completedCount })}>{completedCount}</small></span>}
          {label === "Conversations" && conversationStatus === "ready" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={tx("workspace.conversationCount", { count: conversations.length })} title={tx("workspace.conversationCount", { count: conversations.length })}>{conversations.length}</small></span>}
        </button>{label === "Ideas" && <Link className="workspace-rail-link workspace-documents-link" href="/?view=documents" title={tx("workspace.files")}>
          <FileText size={16} /><span>{tx("workspace.files")}</span>
          {visibleDocumentSummary.status === "ready" && <span className="workspace-rail-counts"><small className="workspace-rail-count" aria-label={tx("workspace.savedDocuments", { count: visibleDocumentSummary.documents.length })} title={tx("workspace.savedDocuments", { count: visibleDocumentSummary.documents.length })}>{visibleDocumentSummary.documents.length}</small></span>}
        </Link>}</Fragment>)}
      </nav>
    </aside>

    <div className="workspace-main">
      {cloudTaskMode && account.status === "ready" && cloudCalendar.loading && <p className="planner-sync-hint" role="status">{tx("workspace.loadingCalendar")}</p>}
      {cloudTaskMode && account.status === "ready" && cloudCalendar.error && <p className="reminder-error" role="alert">{say(cloudCalendar.error)} <button type="button" onClick={() => void cloudCalendar.reload()} disabled={cloudCalendar.loading}>{tx("common.retry")}</button></p>}
      {account.status === "ready" && !ownerId && <p className="workspace-local-data-note">{tx("workspace.demo")}</p>}
      <div className="workspace-content">
        <div className="workspace-heading-row"><div><p className="workspace-eyebrow">{tx("workspace.kicker")}</p><h1>{tx("workspace.title")}<span>.</span></h1><p className="workspace-subtitle">{tx("workspace.lead")}</p></div><Link className="workspace-capture-link workspace-header-capture" href="/?capture=1"><Lightbulb size={14} /><span>{tx("workspace.capture")}</span><ArrowUpRight size={13} /></Link></div>



         {cloudTaskMode && cloudTasks.loading && <p role="status">{tx("workspace.loadingTasks")}</p>}
         {(error || (cloudTaskMode ? cloudTasks.error : "")) && <p className="workspace-error" role="alert">{say(error || cloudTasks.error)}</p>}
        {notesLoadError && <p className="workspace-error" role="alert">{say(notesLoadError)} {account.status === "unavailable"
          ? <Link href="/login?next=%2Fworkspace">{tx("common.signIn")}</Link>
          : <button type="button" onClick={() => setNotesRetryKey(value => value + 1)}>{tx("common.retry")}</button>}</p>}
        {!ready ? <div className="workspace-loading"><span className="workspace-loading-dot" /> {tx("workspace.gathering")}</div> : notesLoadError && tab === "Ideas" ? null : <>
          {tab === "Overview" && <>
       {activeRecords && <DailyBriefing data={unifiedData} />}
      <section className="workspace-panel document-summary-card" aria-labelledby="workspace-documents-title">
        <div className="workspace-panel-heading"><div><span className="panel-kicker">{tx("workspace.library")}</span><h2 id="workspace-documents-title">{tx("workspace.files")}{visibleDocumentSummary.status === "ready" && <small className="document-summary-count">{visibleDocumentSummary.documents.length}</small>}</h2></div><Link className="panel-link" href="/?view=documents">{tx("workspace.openFiles")} <ArrowRight size={13} /></Link></div>
        {visibleDocumentSummary.status === "loading" ? <p className="workspace-panel-empty" role="status">{tx("workspace.loadingDocuments")}</p>
          : visibleDocumentSummary.status === "ready" ? visibleDocumentSummary.documents.length === 0
            ? <div className="document-summary-empty"><p>{tx("workspace.filesReady")}</p><Link href="/?view=documents&captureDocument=1">{tx("workspace.startCapture")} <ArrowRight size={13} /></Link></div>
            : <div className="document-summary-list">{visibleDocumentSummary.documents.slice(0, 3).map(item => <Link className="document-summary-item" key={item.id} href={`/?view=documents&documentId=${encodeURIComponent(item.id)}`}><span className="document-summary-icon"><FileText size={15} /></span><span><strong>{item.title}</strong><small>{say(item.classification)} · {formatDate(item.created_at, { dateStyle: "medium" })}</small></span><ArrowRight size={14} /></Link>)}</div>
          : <p className="workspace-panel-empty" role={visibleDocumentSummary.status === "error" ? "alert" : "status"}>{say(visibleDocumentSummary.message)}</p>}
      </section>
      {generatedFiles.groups.length > 0 && <section className="workspace-panel document-summary-card" aria-labelledby="workspace-generated-title">
        <div className="workspace-panel-heading"><div><span className="panel-kicker">{tx("workspace.createdBy")}</span><h2 id="workspace-generated-title">{tx("workspace.recentFiles")}<small className="document-summary-count">{generatedFiles.groups.length}</small></h2></div><Link className="panel-link" href="/?view=documents&files=created">{tx("workspace.openCreated")} <ArrowRight size={13} /></Link></div>
        <div className="document-summary-list">{generatedFiles.groups.slice(0, 3).map(({ latest, versions }) => <Link className="document-summary-item" key={latest.familyId} href="/?view=documents&files=created"><span className="document-summary-icon"><FileText size={15} /></span><span><strong>{latest.title}</strong><small>{GENERATED_FILE_LABELS[latest.kind]}{versions.length > 1 ? tx("workspace.version", { number: latest.version }) : ""} · {formatDate(latest.createdAt, { dateStyle: "medium", timeStyle: "short" })}</small></span><ArrowRight size={14} /></Link>)}</div>
      </section>}
      <ProactiveInsights account={account} workspaceData={unifiedData} onDiscuss={setCoachRequest} conversationLink={conversationLink} />
            <div className="workspace-overview-grid">
              <section className="workspace-panel motion-panel">
                <div className="workspace-panel-heading">
                  <h2><Lightbulb size={21} aria-hidden="true" />{tx("workspace.myIdeas")}</h2>
                  <button type="button" className="panel-link" onClick={() => setTab("Ideas")}>{tx("workspace.notes")} <ArrowRight size={13} /></button>
                </div>
                {!focusIdeas.length ? (
                  <div className="workspace-empty-state">
                    <span><Lightbulb size={19} /></span>
                    <h3>{ideas.length === 0 ? tx("workspace.startAnywhere") : tx("workspace.nothingMoving")}</h3>
                    <p>{ideas.length === 0 ? tx("workspace.startHint") : tx("workspace.nothingMovingHint")}</p>
                    {ideas.length === 0 ? (
                      <Link href="/?capture=1">{tx("workspace.capture")} <ArrowRight size={13} /></Link>
                    ) : (
                      <button type="button" onClick={() => setTab("Outcomes")}>{tx("workspace.reviewProgress")} <ArrowRight size={13} /></button>
                    )}
                  </div>
                ) : (
                  <>
                    {!inProgressIdeas.length && <p className="workspace-panel-context">{tx("workspace.savedIdeas")}</p>}
                    <div className="motion-list">
                      {focusIdeas.map(idea => <details className="motion-item" key={idea.id}>
                        <summary>
                          <span className={`idea-status-pill ${ideaStatus(idea).toLowerCase().replace(" ", "-")}`}><i />{say(ideaStatus(idea))}</span>
                          <span className="motion-item-copy"><b>{idea.text}</b><small>{idea.progressUpdatedAt ? tx("workspace.updated", { date: formatDate(idea.progressUpdatedAt) }) : tx("workspace.captured", { date: formatDate(idea.createdAt) })}</small></span>
                          <ChevronDown size={15} />
                        </summary>
                        <div className="motion-detail">
                          {idea.nextStep && <p><strong>{ideaStatus(idea) === "Done" ? tx("workspace.reflection") : tx("workspace.nextStep")}</strong>{idea.nextStep}</p>}
                          <div className="motion-detail-links">
                            {linkedTodos(idea.id).length > 0 && <span><ListTodo size={12} />{tx("workspace.actionsDone", { done: linkedTodos(idea.id).filter(todo => todo.status === "Done").length, total: linkedTodos(idea.id).length })}</span>}
                            {linkedEvents(idea.id).length > 0 && <span><CalendarDays size={12} />{tx("workspace.plans", { count: linkedEvents(idea.id).length })}</span>}
                            {!idea.nextStep && linkedTodos(idea.id).length === 0 && linkedEvents(idea.id).length === 0 && <span><Circle size={12} />{tx("workspace.noPlan")}</span>}
                          </div>
                        </div>
                      </details>)}
                    </div>
                  </>
                )}
              </section>

              <section className="workspace-panel next-panel"><div className="workspace-panel-heading"><h2><ListTodo size={21} aria-hidden="true" />{tx("workspace.myTodo")}</h2><button type="button" className="panel-link" onClick={() => setTab("Actions")}>{tx("workspace.allActions")} <ArrowRight size={13} /></button></div>
                {openTasks.length === 0 ? <div className="workspace-empty-state compact"><span><Check size={18} /></span><h3>{tx("workspace.nothingPressing")}</h3><p>{tx("workspace.nothingPressingHint")}</p><button type="button" onClick={() => setTab("Actions")}>{tx("workspace.viewActions")} <ArrowRight size={13} /></button></div> : <div className="workspace-task-list">{openTasks.slice(0, 5).map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div>}
              </section>

              <section className="workspace-panel workspace-calendar-panel"><div className="workspace-panel-heading"><h2><CalendarDays size={21} aria-hidden="true" />{tx("workspace.myCalendar")}</h2></div>
                {upcomingEvents.length === 0 ? <p className="workspace-panel-empty">{tx("workspace.noPlans")}</p> : <CalendarWorkflowStatus><div className="coming-list">{upcomingEvents.slice(0, 4).map(event => <div className="coming-event" key={event.id}><time>{formatEventDate(event.scheduledDate)}</time><div><b>{event.title}</b><small>{event.scheduledTime ?? tx("workspace.anyTime")}{event.ideaId && ideas.find(idea => idea.id === event.ideaId) ? ` · ${ideas.find(idea => idea.id === event.ideaId)?.text}` : ""}</small>{event.sourceDocumentId && <Link className="workspace-source-link" href={`/?view=documents&documentId=${encodeURIComponent(event.sourceDocumentId)}`}>{tx("workspace.openSource")}</Link>}<WorkflowConnect type="calendar" id={event.id} workspaceData={unifiedData} /></div></div>)}</div></CalendarWorkflowStatus>}
              </section>

              <section className="workspace-panel outcome-panel"><div className="workspace-panel-heading"><h2><TrendingUp size={21} aria-hidden="true" />{tx("workspace.myProgress")}</h2><button type="button" className="panel-link" onClick={() => setTab("Outcomes")}>{tReview("title")} <ArrowRight size={13} /></button></div>
                {outcomes.length === 0 && completedTasks.length === 0 ? <p className="workspace-panel-empty">{tx("workspace.progressHint")}</p> : <div className="outcome-list">{outcomes.slice(0, 3).map(idea => <div className="outcome-row" key={idea.id}><span className="outcome-check"><Check size={12} /></span><div><b>{idea.text}</b><small>{ideaStatus(idea) === "Done" ? tx("workspace.markedDone") : tx("workspace.checkIn")}{idea.progressUpdatedAt ? ` · ${formatDate(idea.progressUpdatedAt)}` : ""}{idea.nextStep ? ` · ${idea.nextStep}` : ""}</small></div></div>)}{completedTasks.slice(0, 2).map(todo => <div className="outcome-row" key={todo.id}><span className="outcome-check"><Check size={12} /></span><div><b>{todo.title}</b><small>{tx("workspace.completedOn", { when: todo.completedAt ? ` · ${formatDate(todo.completedAt)}` : todo.dueDate ? tx("workspace.dueOn", { date: formatDateOnly(todo.dueDate) }) : "" })}</small></div></div>)}</div>}
              </section>
            </div>
        <WorkspaceCoach key={`${account.status}:${ownerId ?? "demo"}:${workflowRequest?.requestId ?? "workspace"}`}
          ideas={ideas} planner={planner} workflowRequest={workflowRequest} expectedUserId={ownerId ?? undefined}
          onClearWorkflow={() => setCoachRequest(undefined)}
          onConversationLinked={(caseId, conversationId) => { if (ownerId && workflowRequest) setConversationLink({ ownerId, caseId, conversationId, requestId: crypto.randomUUID() }); }}
          onShowHistory={() => { setConversationRoleFilter(SIMPLE_MODE ? "all" : workflowRequest?.handoff.partnerRole ?? PARTNER_ROLE_ID.actionPartner); setTab("Conversations"); }} />
          </>}

          {tab === "Ideas" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">{tx("workspace.notesKicker")}</span><h2>{tx("workspace.notesTitle")}</h2><p>{tx("workspace.notesLead")}</p></div><Link className="workspace-add-button" href="/?view=inbox"><Lightbulb size={14} /> {tx("workspace.openNotes")}</Link></div><div className="idea-filter-bar"><div className="idea-filters" role="group" aria-label={tx("workspace.filterIdeas")}>{(["All", "Saved", "In progress", "Done"] as IdeaFilter[]).map(filter => <button key={filter} type="button" className={ideaFilter === filter ? "selected" : ""} onClick={() => setIdeaFilter(filter)}>{say(filter)}<span>{filter === "All" ? ideas.length : ideas.filter(item => ideaStatus(item) === filter).length}</span></button>)}</div><label className="workspace-search"><Search size={14} /><span className="sr-only">{tx("workspace.searchNotes")}</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder={tx("workspace.findNote")} /></label></div>
            {filteredIdeas.length === 0 ? <div className="workspace-empty-state list-empty"><span><BookOpen size={19} /></span><h3>{ideas.length ? tx("workspace.noMatch") : tx("workspace.notesReady")}</h3><p>{ideas.length ? tx("workspace.noMatchHint") : tx("workspace.notesReadyHint")}</p>{ideas.length === 0 && <Link href="/?view=inbox">{tx("workspace.captureNote")} <ArrowRight size={13} /></Link>}</div> : <div className="workspace-idea-list">{filteredIdeas.map(idea => <details className="workspace-idea-card" key={idea.id}><summary><span className={`idea-status-pill ${ideaStatus(idea).toLowerCase().replace(" ", "-")}`}><i />{say(ideaStatus(idea))}</span><span className="workspace-idea-main"><b>{idea.text}</b><small>{tx("workspace.noteMeta", { type: say(idea.type ?? "Idea"), date: formatDate(idea.createdAt), updated: idea.updatedAt ? tx("workspace.andUpdated", { date: formatDate(idea.updatedAt) }) : "" })}</small></span><span className="idea-related-counts">{linkedTodos(idea.id).length > 0 && <span><ListTodo size={12} />{linkedTodos(idea.id).length}</span>}{linkedEvents(idea.id).length > 0 && <span><CalendarDays size={12} />{linkedEvents(idea.id).length}</span>}</span><ChevronDown size={15} /></summary><div className="workspace-idea-expanded">{idea.nextStep && <div className="idea-reflection"><span>{ideaStatus(idea) === "Done" ? tx("workspace.lastNote") : tx("workspace.nextStepUpper")}</span><p>{idea.nextStep}</p></div>}<div className="idea-linked-grid">{linkedTodos(idea.id).map(todo => <div key={todo.id}><span><ListTodo size={12} />{tx("workspace.action")}</span><b>{todo.title}</b><small>{say(todo.status)}{todo.dueDate && ` · ${formatDate(todo.dueDate)}`}</small></div>)}{linkedEvents(idea.id).map(event => <div key={event.id}><span><CalendarDays size={12} />{tx("workspace.onCalendar")}</span><b>{event.title}</b><small>{formatEventDate(event.scheduledDate)}{event.scheduledTime && ` · ${event.scheduledTime}`}</small></div>)}</div>{idea.progressUpdatedAt && <p className="idea-last-review">{tx("workspace.lastReview", { date: formatDate(idea.progressUpdatedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}</div></details>)}</div>}</section>}

          {tab === "Actions" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">{tx("workspace.actionsKicker")}</span><h2>{tx("workspace.actionsTitle")}</h2><p>{tx("workspace.actionsLead")}</p></div><Link className="workspace-add-button" href="/"><ArrowUpRight size={14} /> {tx("workspace.backHome")}</Link></div><div className="actions-columns"><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="panel-kicker">{tx("workspace.todoUpper")}</span><h3>{tx("workspace.openActionsTitle")} <small>{openTasks.length}</small></h3></div></div>{openTasks.length ? <div className="workspace-task-list">{openTasks.map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div> : <p className="workspace-panel-empty">{tx("workspace.noActions")}</p>}</section><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="panel-kicker">{tx("workspace.onCalendar")}</span><h3>{tx("workspace.timedPlans")} <small>{upcomingEvents.length}</small></h3></div></div>{upcomingEvents.length ? <div className="coming-list">{upcomingEvents.map(event => <div className="coming-event" key={event.id}><time>{formatEventDate(event.scheduledDate)}</time><div><b>{event.title}</b><small>{event.scheduledTime ?? tx("workspace.anyTime")}{event.ideaId && ideas.find(idea => idea.id === event.ideaId) ? ` · ${ideas.find(idea => idea.id === event.ideaId)?.text}` : ""}</small></div></div>)}</div> : <p className="workspace-panel-empty">{tx("workspace.noTimedPlans")}</p>}</section></div><section className="workspace-panel completed-actions"><div className="workspace-panel-heading"><div><span className="panel-kicker">{tx("workspace.doneKicker")}</span><h3>{tx("workspace.doneTitle")} <small>{completedTasks.length}</small></h3></div></div>{completedTasks.length ? <div className="workspace-task-list">{completedTasks.map(todo => <TaskRow key={todo.id} todo={todo} ideas={ideas} onToggle={toggleTodo} />)}</div> : <p className="workspace-panel-empty">{tx("workspace.doneHint")}</p>}</section></section>}

           {tab === "Outcomes" && activeRecords && <WeeklyReview records={activeRecords} />}

          {tab === "Outcomes" && <section className="workspace-list-view"><div className="list-view-heading"><div><span className="panel-kicker">{tx("workspace.outcomesKicker")}</span><h2>{tx("workspace.outcomesTitle")}</h2><p>{tx("workspace.outcomesLead")}</p></div><div className="outcomes-count"><Check size={15} />{tx("workspace.recorded", { count: outcomes.length + completedTasks.length })}</div></div>{outcomes.length === 0 && completedTasks.length === 0 ? <div className="workspace-empty-state list-empty"><span><TrendingUp size={19} /></span><h3>{tx("workspace.outcomesEmpty")}</h3><p>{tx("workspace.outcomesEmptyHint")}</p><button type="button" onClick={() => setTab("Ideas")}>{tx("workspace.exploreIdeas")} <ArrowRight size={13} /></button></div> : <div className="outcomes-timeline">{outcomes.map((idea, index) => <article className="outcome-timeline-item" key={idea.id}><span className="timeline-marker"><Check size={12} /></span><div className="timeline-content"><div className="timeline-meta"><span>{ideaStatus(idea) === "Done" ? tx("workspace.ideaDone") : tx("workspace.progressReview")}</span><time>{formatDate(idea.progressUpdatedAt ?? idea.updatedAt ?? idea.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time></div><h3>{idea.text}</h3>{idea.nextStep && <p>{ideaStatus(idea) === "Done" ? tx("workspace.reflectionNote") : tx("workspace.nextStepNote")}: {idea.nextStep}</p>}{linkedTodos(idea.id).length > 0 && <small>{tx("workspace.linkedDone", { done: linkedTodos(idea.id).filter(todo => todo.status === "Done").length, total: linkedTodos(idea.id).length })}</small>}</div>{index < outcomes.length - 1 && <span className="timeline-connector" />}</article>)}{completedTasks.map(todo => <article className="outcome-timeline-item" key={todo.id}><span className="timeline-marker"><Check size={12} /></span><div className="timeline-content"><div className="timeline-meta"><span>{tx("workspace.actionDone")}</span><time>{todo.completedAt ? formatDate(todo.completedAt, { dateStyle: "medium", timeStyle: "short" }) : tx("workspace.noDate")}</time></div><h3>{todo.title}</h3>{todo.ideaId && ideas.find(idea => idea.id === todo.ideaId) && <p>{tx("workspace.connectedTo", { title: ideas.find(idea => idea.id === todo.ideaId)?.text ?? "" })}</p>}</div></article>)}</div>}</section>}
          {tab === "Conversations" && <section className="workspace-list-view conversation-history-view"><div className="list-view-heading"><div><span className="panel-kicker">{tx("workspace.historyKicker")}</span><h2>{tx("workspace.historyTitle")}</h2><p>{tx("workspace.historyLead")}</p></div><Link className="workspace-add-button" href="/home"><MessageSquare size={14} /> {tx("workspace.startConversation")}</Link></div>
            <div className="conversation-controls">{!SIMPLE_MODE && <div className="conversation-role-filters" role="group" aria-label="Filter conversations by AI Partner role"><button type="button" className={conversationRoleFilter === "all" ? "selected" : ""} onClick={() => setConversationRoleFilter("all")}>All Conversations</button>{conversationRoles.map(role => <button type="button" key={role.id} className={conversationRoleFilter === role.id ? "selected" : ""} onClick={() => setConversationRoleFilter(role.id)}>{role.label}</button>)}</div>}<label className="workspace-search"><Search size={14} /><span className="sr-only">{tx("workspace.searchConversationsLabel")}</span><input value={conversationSearch} onChange={event => setConversationSearch(event.target.value)} placeholder={tx("workspace.searchConversations")} /></label></div>
            {deleteMessage && <p className={deleteMessage.failed ? "workspace-error" : "conversation-delete-notice"} role={deleteMessage.failed ? "alert" : "status"}>{say(deleteMessage.text)}</p>}
            {conversationStatus === "loading" && <div className="workspace-loading"><span className="workspace-loading-dot" /> {tx("workspace.loadingConversations")}</div>}
            {conversationStatus === "sign_in" && <div className="workspace-empty-state list-empty"><span><MessageSquare size={19} /></span><h3>{tx("workspace.signInConversations")}</h3><p>{tx("workspace.signInConversationsHint")}</p><Link href="/login?next=%2Fworkspace">{tx("common.signIn")} <ArrowRight size={13} /></Link></div>}
            {conversationStatus === "unavailable" && <div className="workspace-empty-state list-empty"><span><BookOpen size={19} /></span><h3>{tx("workspace.storageSetup")}</h3><p>{say(conversationError)}</p></div>}
            {conversationStatus === "error" && <p className="workspace-error" role="alert">{say(conversationError)}</p>}
            {conversationStatus === "ready" && conversations.length === 0 && <div className="workspace-empty-state list-empty"><span><MessageSquare size={19} /></span><h3>{conversationSearch.trim() || conversationRoleFilter !== "all" ? tx("workspace.noConversations") : tx("workspace.conversationsEmpty")}</h3><p>{conversationSearch.trim() || conversationRoleFilter !== "all" ? tx("workspace.tryOther") : tx("workspace.conversationsEmptyHint")}</p>{!conversationSearch.trim() && conversationRoleFilter === "all" && <Link href="/home">{tx("workspace.askPartner")} <ArrowRight size={13} /></Link>}</div>}
            {conversationStatus === "ready" && conversations.length > 0 && <div className="conversation-history-layout"><div className="conversation-record-list">{conversations.map(conversation => <div className="conversation-record-row" key={conversation.id}><button type="button" className={selectedConversation?.id === conversation.id ? "conversation-record selected" : "conversation-record"} onClick={() => void openConversation(conversation.id)}><span className="conversation-record-main"><b>{conversation.title}</b><small>{ui("partner")}{conversation.isFavorite ? tx("workspace.favorite") : ""}</small><small>{conversation.ideaId ? tx("workspace.linkedIdea") : tx("workspace.partnerConversation")}{conversation.projectId ? tx("workspace.linkedProject") : ""}</small></span><time>{formatDate(conversation.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</time><ArrowRight size={14} /></button><button type="button" className="conversation-record-delete" aria-label={tx("workspace.deleteTitled", { title: conversation.title })} title={tx("workspace.deleteConversation")} disabled={Boolean(deletingConversationId) || followUpLoading} onClick={() => void deleteConversation(conversation)}><Trash2 size={15} /></button></div>)}</div><section className="workspace-panel conversation-detail-panel" aria-label={tx("workspace.details")}>{detailLoading ? <div className="workspace-loading"><span className="workspace-loading-dot" /> {tx("workspace.opening")}</div> : detailError ? <p className="workspace-error" role="alert">{say(detailError)}</p> : selectedConversation ? <><div className="conversation-detail-heading"><div><span className="panel-kicker">{ui("partner")}</span><h3>{selectedConversation.title}</h3><time>{tx("workspace.updated", { date: formatDate(selectedConversation.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}</time></div><div className="conversation-detail-actions"><Link className="workspace-add-button" href={`/home?conversationId=${encodeURIComponent(selectedConversation.id)}`}>{tx("workspace.continueChat")} <ArrowUpRight size={13} /></Link><button type="button" className="conversation-close" aria-label={tx("workspace.closeDetails")} onClick={() => setSelectedConversation(null)}><X size={15} /></button></div></div><div className="conversation-transcript">{selectedConversation.messages.map(message => <article className={message.role === "user" ? "conversation-transcript-message user" : "conversation-transcript-message assistant"} key={message.id}><div className="conversation-message-meta"><b>{message.role === "user" ? ui("you") : ui("partner")}</b><time>{formatDate(message.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time></div>{message.kind === "idea" && <span className="conversation-kind">{tx("workspace.startingIdea")}</span>}{message.role === "assistant" ? <MarkdownContent content={message.content} /> : <p className="conversation-user-content">{message.content}</p>}{message.role === "user" && message.status === "failed" && <p className="conversation-message-status failed">{tx("workspace.replyFailed")}</p>}{message.role === "user" && message.status === "save_failed" && <p className="conversation-message-status failed">{tx("workspace.replyUnsaved")}</p>}{message.role === "user" && message.status === "pending" && <p className="conversation-message-status">{tx("workspace.replyPending")}</p>}</article>)}</div><form className="conversation-follow-up" onSubmit={submitConversationFollowUp}><label className="sr-only" htmlFor="workspace-conversation-follow-up">{tx("workspace.continueConversation")}</label><textarea id="workspace-conversation-follow-up" value={followUpDraft} onChange={event => { setFollowUpDraft(event.target.value); setFollowUpError(""); setFollowUpNotice(""); }} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} maxLength={1000} rows={2} placeholder={tx("workspace.followUpHint")} disabled={followUpLoading} /><div className="conversation-follow-up-footer"><span>{tx("workspace.followUpKeys", { count: followUpDraft.length })}</span><button type="submit" disabled={!followUpDraft.trim() || followUpLoading}>{followUpLoading ? tx("workspace.thinking") : tx("workspace.sendFollowUp")}<ArrowRight size={13} /></button></div>{followUpError && <p className="conversation-follow-up-error" role="alert">{say(followUpError)}</p>}{followUpNotice && <p className="conversation-follow-up-notice" role="status">{say(followUpNotice)}</p>}</form></> : <div className="workspace-empty-state conversation-detail-empty"><span><BookOpen size={19} /></span><h3>{tx("workspace.choose")}</h3><p>{tx("workspace.chooseHint")}</p></div>}</section></div>}
          </section>}
        </>}
      </div>
      <footer className="page-footer workspace-page-footer"><Link href="/about">{tx("workspace.about")}</Link></footer>
    </div>
  </main>;
}

function TaskRow({ todo, ideas, onToggle }: { todo: PlannerTodo; ideas: IdeaRecord[]; onToggle: (id: string) => void }) {
  const { tx } = useInterfaceText();
  const { formatDateOnly } = useWorkspaceDates();
  const linkedIdea = ideas.find(idea => idea.id === todo.ideaId);
  return <div className={todo.status === "Done" ? "workspace-task-row done" : "workspace-task-row"}><button type="button" className="task-toggle" aria-label={todo.status === "Done" ? tx("workspace.reopen", { title: todo.title }) : tx("workspace.complete", { title: todo.title })} onClick={() => onToggle(todo.id)}>{todo.status === "Done" ? <Check size={12} /> : <Circle size={15} />}</button><div className="task-row-copy"><b>{todo.title}</b><small>{todo.dueDate ? tx("workspace.due", { date: formatDateOnly(todo.dueDate) }) : tx("workspace.noDue")}{linkedIdea ? ` · ${linkedIdea.text}` : ""}</small>{todo.sourceDocumentId && <Link className="workspace-source-link" href={`/?view=documents&documentId=${encodeURIComponent(todo.sourceDocumentId)}`}>{tx("workspace.openSource")}</Link>}</div>{todo.status === "Done" ? <span className="task-row-status complete">{tx("workspace.done")}</span> : <span className="task-row-status">{tx("workspace.open")}</span>}</div>;
}
