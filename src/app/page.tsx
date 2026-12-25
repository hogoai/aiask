"use client";

import { useTranslations } from "next-intl";
import { SIMPLE_MODE } from "../lib/ai/simple-mode";
import TaskCreationBridge from "./workspace/TaskCreationBridge";
import { TASK_CREATED_EVENT } from "../lib/proactive/creation";
import PlannerAIChat from "./PlannerAIChat";
import { PhotoPicker, SavedPhoto, useNotePhotos } from "./NotePhotos";
import { savePrivateCapture } from "../lib/documents/capture";
import { uploadPhoto } from "../lib/workspace/note-photo";
import NotesAIChat from "./NotesAIChat";
import { applyPlannerChange, buildCalendarPlannerContext, buildTodoPlannerContext } from "../lib/planner/ai-planner";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUpRight, Bell, BookOpen, CalendarDays, Check, Clock3, Compass, Lightbulb, MessageCircleQuestion, MoreHorizontal, Pencil, Plus, Send, Sparkles, Trash2, X } from "lucide-react";
import { getTaskPriority, PriorityControl, type TaskPriority } from "./PriorityControl";
import { useApplication } from "./ApplicationShell";
import { ReminderBanner } from "./Reminder";
import { isFutureReminderTime, toDateTimeLocalValue } from "../lib/tasks/reminders";
import LandingPage from "./LandingPage";
import DocumentLibrary from "./documents/DocumentLibrary";
import NotesMigration from "./NotesMigration";
import TaskMigration from "./TaskMigration";
import CalendarMigration from "./CalendarMigration";
import { useInterfaceText } from "../i18n/client";
import { dateLocales } from "../i18n/config";
import "./site-navigation.css";
import { isSupabaseConfigured } from "../lib/supabase/config";
import { createClient } from "../lib/supabase/client";
import { getHomeView, homeViewUrl, type HomeView } from "../lib/home-navigation";
import { PARTNER_ROLE_ID, validateAIASKOutput, type NotesChatAction, type PartnerResponse, type PartnerRole, type PlannerChange } from "../lib/ai/contracts";
import { IDEA_KEY, inspectLocalIdeas, synchronizePlannerData, type IdeaRecord, type IdeaStatus, type NoteType } from "../lib/workspace/browser-records";
import { composeUnifiedWorkspaceData } from "../lib/workspace/unified-data";
import { deleteCloudIdea, createCloudIdea, loadCloudIdeas, updateCloudIdea } from "../lib/workspace/notes-client";
import { readWorkMemory, validateExtractedWorkMemory, workMemoryDuplicateKey, workMemoryKeyForAccount, WORK_MEMORY_KEY, type WorkMemoryItem, type WorkMemoryStatus } from "../lib/workspace/work-memory";
import { TaskClientError, type ClientTask, type ClientTaskChanges, type ClientTaskWrite } from "../lib/tasks/client";
import { CalendarClientError, useCloudCalendarEvents } from "../lib/calendar/client";
import type { CalendarEventChanges, CalendarEventWrite } from "../lib/calendar/contracts";
import { buildCalendarMonthGrid, calendarAgendaForDate, calendarDayCellItems, moveCalendarMonth, selectCalendarDate, shiftCalendarDate } from "../lib/calendar/view-model";

type IdeaInboxFilter = "All" | "Inbox" | "In progress" | "Done";
type NotesView = "daily" | "all";
type DocumentSource = { id: string; title: string };
type DocumentPlannerDraft = { title: string; description: string; sourceDocument?: DocumentSource };
type CalendarEventDraft = { title: string; description: string; date: string; time: string; reminderAt: string; sourceDocument: DocumentSource | null; ideaId: string };
type PlannerEvent = { ownerId?: string; cloudTaskId?: string; cloudBacked?: boolean; version?: number; timezoneName?: string | null; scheduleResolutionStatus?: "resolved" | "needs_review"; id: string; ideaId: string | null; todoId: string | null; title: string; scheduledDate: string; scheduledTime: string | null; description: string; priority?: TaskPriority; completed?: boolean; createdAt: string; origin?: "calendar" | "task-deadline"; sourceDocumentId?: string; sourceDocumentTitle?: string };
type PlannerTodo = { ownerId?: string; originConversationId?: string; id: string; ideaId: string | null; eventId: string | null; title: string; description?: string; dueDate: string; status: "Open" | "Done"; priority?: TaskPriority; createdAt?: string; completedAt?: string; updatedAt?: string; remindAt?: string; remindedAt?: string; reminderPending?: boolean; sourceDocumentId?: string; sourceDocumentTitle?: string; version?: number };
type PlannerData = { events: PlannerEvent[]; todos: PlannerTodo[] };
const PLANNER_STORAGE_KEY = "aiask-planner";
const EMPTY_PLANNER_DATA: PlannerData = { events: [], todos: [] };
const EMPTY_PLANNER_SNAPSHOT = JSON.stringify(EMPTY_PLANNER_DATA);
const PLANNER_STORAGE_UNAVAILABLE = "planner-storage-unavailable";
const PLANNER_STORAGE_EVENT = "aiask:planner-change";

function getPlannerSnapshot() {
  if (typeof window === "undefined") return EMPTY_PLANNER_SNAPSHOT;
  try { return window.localStorage.getItem(PLANNER_STORAGE_KEY) ?? EMPTY_PLANNER_SNAPSHOT; }
  catch { return PLANNER_STORAGE_UNAVAILABLE; }
}

function getServerPlannerSnapshot() { return EMPTY_PLANNER_SNAPSHOT; }

function subscribeToPlanner(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PLANNER_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PLANNER_STORAGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PLANNER_STORAGE_EVENT, listener);
  };
}

function savePlannerData(planner: PlannerData) {
  window.localStorage.setItem(PLANNER_STORAGE_KEY, JSON.stringify(planner));
  window.dispatchEvent(new Event(PLANNER_STORAGE_EVENT));
}

function parsePlannerSnapshot(snapshot: string): { data: PlannerData; error: string } {
  if (snapshot === PLANNER_STORAGE_UNAVAILABLE) {
    return { data: EMPTY_PLANNER_DATA, error: "To-do and Calendar data in this browser could not be read." };
  }
  try {
    const parsed: unknown = JSON.parse(snapshot);
    if (parsed && typeof parsed === "object" && "events" in parsed && "todos" in parsed
      && Array.isArray(parsed.events) && Array.isArray(parsed.todos)) {
      return { data: parsed as PlannerData, error: "" };
    }
  } catch { /* Report invalid local data without replacing the original. */ }
  return snapshot === EMPTY_PLANNER_SNAPSHOT
    ? { data: EMPTY_PLANNER_DATA, error: "" }
    : { data: EMPTY_PLANNER_DATA, error: "To-do and Calendar data in this browser could not be read safely. The original data was left untouched." };
}

let plannerRecoveryNoticeSnapshot = "";
const plannerRecoveryNoticeListeners = new Set<() => void>();

function subscribeToPlannerRecoveryNotice(listener: () => void) {
  plannerRecoveryNoticeListeners.add(listener);
  return () => plannerRecoveryNoticeListeners.delete(listener);
}

function getPlannerRecoveryNoticeSnapshot() { return plannerRecoveryNoticeSnapshot; }

function publishPlannerRecoveryNotice(scopeKey: string | null, message: string) {
  plannerRecoveryNoticeSnapshot = JSON.stringify({ scopeKey, message });
  plannerRecoveryNoticeListeners.forEach(listener => listener());
}

function clearPlannerRecoveryNotice() {
  if (!plannerRecoveryNoticeSnapshot) return;
  plannerRecoveryNoticeSnapshot = "";
  plannerRecoveryNoticeListeners.forEach(listener => listener());
}

const LOCAL_IDEA_EVENT = "aiask:ideas-change";
const MISSING_LOCAL_IDEA_SNAPSHOT = "local-idea-storage-empty";
const UNAVAILABLE_LOCAL_IDEA_SNAPSHOT = "local-idea-storage-unavailable";

function getLocalIdeaSnapshot() {
  if (typeof window === "undefined") return MISSING_LOCAL_IDEA_SNAPSHOT;
  try { return window.localStorage.getItem(IDEA_KEY) ?? MISSING_LOCAL_IDEA_SNAPSHOT; }
  catch { return UNAVAILABLE_LOCAL_IDEA_SNAPSHOT; }
}

function getServerLocalIdeaSnapshot() { return MISSING_LOCAL_IDEA_SNAPSHOT; }

function subscribeToLocalIdeas(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === IDEA_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(LOCAL_IDEA_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(LOCAL_IDEA_EVENT, listener);
  };
}

const WORK_MEMORY_EVENT = "aiask:work-memory-change";
const MISSING_WORK_MEMORY_SNAPSHOT = "work-memory-storage-empty";

function getWorkMemorySnapshot(userId: string | null) {
  if (typeof window === "undefined") return MISSING_WORK_MEMORY_SNAPSHOT;
  try { return window.localStorage.getItem(workMemoryKeyForAccount(userId)) ?? MISSING_WORK_MEMORY_SNAPSHOT; }
  catch { return "work-memory-storage-unavailable"; }
}

function getServerWorkMemorySnapshot() { return MISSING_WORK_MEMORY_SNAPSHOT; }

function subscribeToWorkMemory(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === WORK_MEMORY_KEY || event.key.startsWith(`${WORK_MEMORY_KEY}:user:`)) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(WORK_MEMORY_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(WORK_MEMORY_EVENT, listener);
  };
}

function parseDocumentPlannerDraft(raw: string | null): DocumentPlannerDraft | null {
  if (!raw?.trim()) return null;
  const legacyTitle = raw.trim().slice(0, 240);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { title: legacyTitle, description: "" }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return typeof value === "string" && value.trim() ? { title: value.trim().slice(0, 240), description: "" } : { title: legacyTitle, description: "" };
  }
  const draft = value as Record<string, unknown>;
  if (typeof draft.title !== "string" || !draft.title.trim()) return null;
  const sourceDocumentId = typeof draft.sourceDocumentId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(draft.sourceDocumentId) ? draft.sourceDocumentId : "";
  const sourceDocumentTitle = typeof draft.sourceDocumentTitle === "string" ? draft.sourceDocumentTitle.trim().slice(0, 180) : "";
  return {
    title: draft.title.trim().slice(0, 240),
    description: typeof draft.description === "string" ? draft.description.trim().slice(0, 1000) : "",
    ...(sourceDocumentId && sourceDocumentTitle ? { sourceDocument: { id: sourceDocumentId, title: sourceDocumentTitle } } : {}),
  };
}

function parseDraftOrigin(raw: string | null, ownerId: string | null): { ownerId: string; conversationId: string } | null {
  if (!raw || !ownerId) return null;
  try {
    const origin: unknown = JSON.parse(raw);
    if (!origin || typeof origin !== "object" || !("ownerId" in origin) || !("conversationId" in origin)) return null;
    return typeof origin.ownerId === "string" && origin.ownerId === ownerId && typeof origin.conversationId === "string"
      ? { ownerId, conversationId: origin.conversationId }
      : null;
  } catch {
    return null;
  }
}
const AI_PARTNER_OPTIONS: { id: PartnerRole; name: string }[] = [
  { id: PARTNER_ROLE_ID.guide, name: "AI Guide" },
  { id: PARTNER_ROLE_ID.planner, name: "AI Planner" },
  { id: PARTNER_ROLE_ID.knowledgePartner, name: "AI Knowledge Partner" },
  { id: PARTNER_ROLE_ID.evaluator, name: "AI Evaluator" },
  { id: PARTNER_ROLE_ID.advisor, name: "AI Advisor" },
  { id: PARTNER_ROLE_ID.actionPartner, name: "AI Action Partner" },
];

function aiPartnerName(role: PartnerRole) {
  if (SIMPLE_MODE) return "AI Partner";
  return AI_PARTNER_OPTIONS.find(partner => partner.id === role)?.name ?? "AI Partner";
}

function ideaTitleAndSummary(text: string) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return {
    title: lines[0] ?? text.trim(),
    summary: lines.slice(1).join(" "),
  };
}

function toDateInputValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const subscribeWithoutUpdates = () => () => {};
const getClientHydrationSnapshot = () => true;
const getServerHydrationSnapshot = () => false;

let browserClockSnapshot: number | null = null;
let browserClockTimer: number | null = null;
const browserClockListeners = new Set<() => void>();

function getBrowserClockSnapshot() {
  return browserClockSnapshot;
}

function getServerBrowserClockSnapshot() {
  return null;
}

function subscribeToBrowserClock(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  if (browserClockSnapshot === null) browserClockSnapshot = Date.now();
  browserClockListeners.add(listener);
  listener();
  if (browserClockTimer === null) {
    browserClockTimer = window.setInterval(() => {
      browserClockSnapshot = Date.now();
      browserClockListeners.forEach(onChange => onChange());
    }, 60_000);
  }
  return () => {
    browserClockListeners.delete(listener);
    if (browserClockListeners.size === 0 && browserClockTimer !== null) {
      window.clearInterval(browserClockTimer);
      browserClockTimer = null;
    }
  };
}

function getBrowserNotificationPermission(): NotificationPermission | "unsupported" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function getServerNotificationPermission(): NotificationPermission | "unsupported" {
  return "default";
}

function subscribeToNotificationPermission(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("focus", listener);
  window.addEventListener("aiask:notification-permission-change", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("aiask:notification-permission-change", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

const handoffStorageKeys = [
  "aiask-document-todo-draft",
  "aiask-next-step-draft",
  "aiask-next-step-origin",
  "aiask-document-calendar-draft",
] as const;
const emptyHandoffStorageSnapshot = JSON.stringify(handoffStorageKeys.map(() => null));

function getHandoffStorageSnapshot() {
  if (typeof window === "undefined") return emptyHandoffStorageSnapshot;
  try {
    return JSON.stringify(handoffStorageKeys.map(key => window.localStorage.getItem(key)));
  } catch {
    return "storage-unavailable";
  }
}

function getServerHandoffStorageSnapshot() {
  return emptyHandoffStorageSnapshot;
}

function subscribeToHandoffStorage(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || (handoffStorageKeys as readonly string[]).includes(event.key)) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("aiask:handoff-change", listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("aiask:handoff-change", listener);
  };
}

function parseHandoffStorageSnapshot(snapshot: string) {
  if (snapshot === "storage-unavailable") return null;
  try {
    const values: unknown = JSON.parse(snapshot);
    if (!Array.isArray(values) || values.length !== handoffStorageKeys.length) return null;
    return {
      documentTodo: typeof values[0] === "string" ? values[0] : null,
      nextStep: typeof values[1] === "string" ? values[1] : null,
      nextStepOrigin: typeof values[2] === "string" ? values[2] : null,
      documentCalendar: typeof values[3] === "string" ? values[3] : null,
    };
  } catch {
    return null;
  }
}

function noteType(item: IdeaRecord): NoteType { return item.type ?? "Idea"; }

function workflowTitleFromNote(item: IdeaRecord) {
  return (item.nextStep?.trim() || ideaTitleAndSummary(item.text).title.trim()).slice(0, 240);
}

function notesViewContextKey(records: IdeaRecord[]) {
  let hash = 2166136261;
  for (const char of records.map(record => record.id).sort().join("|")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `${records.length}-${(hash >>> 0).toString(36)}`;
}

function addDays(dateKey: string, amount: number) {
  const date = dateFromInput(dateKey);
  date.setDate(date.getDate() + amount);
  return toDateInputValue(date);
}

function dateFromInput(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function overdueDays(dueDate: string, today: string) {
  if (!dueDate || !today || dueDate >= today) return 0;
  const dayNumber = (value: string) => {
    const [year, month, day] = value.split("-").map(Number);
    return Date.UTC(year, month - 1, day) / 86_400_000;
  };
  return dayNumber(today) - dayNumber(dueDate);
}

function plannerTodoFromCloud(task: ClientTask, ownerId: string): PlannerTodo {
  return {
    ownerId, id: task.id, ideaId: task.ideaId, eventId: null, title: task.title,
    description: task.description, dueDate: task.dueDate ?? "", status: task.status === "done" ? "Done" : "Open",
    priority: task.priority, createdAt: task.createdAt, updatedAt: task.updatedAt, completedAt: task.completedAt ?? undefined,
    remindAt: task.remindAt ?? undefined, remindedAt: task.remindedAt ?? undefined,
    reminderPending: task.reminderPending ?? undefined, sourceDocumentId: task.sourceDocumentId ?? undefined,
    originConversationId: task.originConversationId ?? undefined, version: task.version,
  };
}

function cloudWriteFromPlanner(todo: PlannerTodo): ClientTaskWrite {
  return {
    title: todo.title.trim(), description: todo.description?.trim() ?? "",
    status: todo.status === "Done" ? "done" : "open", priority: getTaskPriority(todo.priority),
    dueDate: todo.dueDate || null, remindAt: todo.remindAt ?? null, remindedAt: todo.remindedAt ?? null,
    reminderPending: todo.reminderPending ?? null, completedAt: todo.status === "Done" ? todo.completedAt ?? null : null,
    ideaId: todo.ideaId, sourceDocumentId: todo.sourceDocumentId ?? null,
    originConversationId: todo.originConversationId ?? null,
  };
}


export default function Home() {
  const tx = useTranslations();
  return <Suspense fallback={<main className="wrap auth-gate-loading" role="status">{tx("notes.opening")}</main>}><HomeContent /></Suspense>;
}

function HomeContent() {
  const ui = useTranslations("simple");
  const captureText = useTranslations("capture");
  const { tx, say, locale } = useInterfaceText();
  const { account: workflowAccount, tasks: taskCloud } = useApplication();
  const plannerSnapshot = useSyncExternalStore(subscribeToPlanner, getPlannerSnapshot, getServerPlannerSnapshot);
  const parsedPlannerSnapshot = useMemo(() => parsePlannerSnapshot(plannerSnapshot), [plannerSnapshot]);
  const plannerData = parsedPlannerSnapshot.data;
  const plannerRecoverySnapshot = useSyncExternalStore(subscribeToPlannerRecoveryNotice, getPlannerRecoveryNoticeSnapshot, () => "");
  const plannerRecoveryNotice = useMemo(() => {
    if (!plannerRecoverySnapshot) return null;
    try {
      const notice: unknown = JSON.parse(plannerRecoverySnapshot);
      return notice && typeof notice === "object" && "scopeKey" in notice && "message" in notice
        && (typeof notice.scopeKey === "string" || notice.scopeKey === null) && typeof notice.message === "string"
        ? { scopeKey: notice.scopeKey, message: notice.message }
        : null;
    } catch { return null; }
  }, [plannerRecoverySnapshot]);
  const workflowOwnerId = workflowAccount.status === "ready" ? workflowAccount.userId : null;
  const cloudTaskMode = isSupabaseConfigured();
  const calendarCloud = useCloudCalendarEvents(workflowOwnerId, cloudTaskMode && workflowAccount.status === "ready" && Boolean(workflowOwnerId));
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();
  const view = getHomeView(searchParams);
  const handoffSnapshot = useSyncExternalStore(subscribeToHandoffStorage, getHandoffStorageSnapshot, getServerHandoffStorageSnapshot);
  const handoffStorage = parseHandoffStorageSnapshot(handoffSnapshot);
  const queryParams = new URLSearchParams(queryString);
  function setView(nextView: HomeView) {
    if (resumedCalendarDraft) {
      setEventTitleState(eventTitle);
      setEventDescriptionState(eventDescription);
      setEventDateState(eventDate);
      setEventTimeState(eventTime);
      setEventReminderAtState(eventReminderAt);
      setEventSourceDocumentState(eventSourceDocument);
      setEventIdeaIdState(eventIdeaId);
      clearCalendarDraftHandoff();
    }
    router.push(homeViewUrl(nextView, queryString));
  }
  const [captureOverride, setCaptureOverride] = useState<{ queryString: string; open: boolean } | null>(null);
  const captureOpen = captureOverride?.queryString === queryString
    ? captureOverride.open
    : searchParams.get("capture") === "1";
  function setCaptureOpen(open: boolean) {
    setCaptureOverride({ queryString, open });
  }
  const [idea, setIdea] = useState("");
  const [ideaTypeDraft, setIdeaTypeDraft] = useState<NoteType>("Quick Note");
  const [documentSaved, setDocumentSaved] = useState(false);
  const [storedIdeas, setStoredIdeas] = useState<IdeaRecord[]>([]);
  const [notesFailedOwnerId, setNotesFailedOwnerId] = useState<string | null | undefined>();
  const [ideasOwnerId, setIdeasOwnerId] = useState<string | null | undefined>();
  const localIdeaSnapshot = useSyncExternalStore(subscribeToLocalIdeas, getLocalIdeaSnapshot, getServerLocalIdeaSnapshot);
  const localIdeas = useMemo(() => inspectLocalIdeas({ getItem: key => {
    if (key !== IDEA_KEY) return null;
    if (localIdeaSnapshot === UNAVAILABLE_LOCAL_IDEA_SNAPSHOT) throw new Error("local storage unavailable");
    return localIdeaSnapshot === MISSING_LOCAL_IDEA_SNAPSHOT ? null : localIdeaSnapshot;
  } }), [localIdeaSnapshot]);
  const localIdeaMode = workflowAccount.status === "ready" && !workflowOwnerId;
  const ideas = useMemo(() => workflowAccount.status !== "ready" ? [] : workflowOwnerId
    ? ideasOwnerId === workflowOwnerId ? storedIdeas : []
    : localIdeas.records, [workflowAccount.status, workflowOwnerId, ideasOwnerId, storedIdeas, localIdeas.records]);
  const ideasIncomplete = localIdeaMode && (!localIdeas.storageAvailable || localIdeas.invalidCount > 0);
  const notesReadFailed = workflowAccount.status === "unavailable"
    || workflowAccount.status === "ready" && Boolean(workflowOwnerId) && notesFailedOwnerId === workflowOwnerId;
  const [ideasSaving, setIdeasSaving] = useState(false);
  const workMemorySnapshot = useSyncExternalStore(subscribeToWorkMemory, () => getWorkMemorySnapshot(workflowOwnerId), getServerWorkMemorySnapshot);
  const workMemoryRead = useMemo(() => readWorkMemory({ getItem: key => key === WORK_MEMORY_KEY
    ? workMemorySnapshot === MISSING_WORK_MEMORY_SNAPSHOT ? null : workMemorySnapshot
    : null }), [workMemorySnapshot]);
  const workMemory = workMemoryRead.data;
  const workMemoryIncomplete = workMemoryRead.incomplete;
  const [extractingMemoryMemoId, setExtractingMemoryMemoId] = useState<string | null>(null);
  const [workMemoryFeedback, setWorkMemoryFeedback] = useState<{ memoId: string; message: string; error?: boolean } | null>(null);
  const [draftOriginState, setDraftOrigin] = useState<{ ownerId: string; conversationId: string } | null>(null);
  const pendingCloudCreateRef = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const pendingCalendarCreateRef = useRef<{ ownerId: string; fingerprint: string; eventId: string; task?: PlannerTodo } | null>(null);
  const pendingAIPlannerCreateRef = useRef<{ ownerId: string; fingerprint: string; eventId: string; task: PlannerTodo; event: CalendarEventWrite } | null>(null);
  const [editingTodoId, setEditingTodoId] = useState<string | null>(null);
  const [editingTodoOwnerKey, setEditingTodoOwnerKey] = useState<string | null>(null);
  const [editTodoTitle, setEditTodoTitle] = useState("");
  const [editTodoDescription, setEditTodoDescription] = useState("");
  const [editTodoDueDate, setEditTodoDueDate] = useState("");
  const [editTodoReminderAt, setEditTodoReminderAt] = useState("");
  const [todayDate, setTodayDate] = useState("");
  const [calendarCursor, setCalendarCursor] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(() => toDateInputValue(new Date()));
  const [eventTitleState, setEventTitleState] = useState("");
  const [eventDescriptionState, setEventDescriptionState] = useState("");
  const [eventDateState, setEventDateState] = useState(() => toDateInputValue(new Date()));
  const [eventTimeState, setEventTimeState] = useState("");
  const [eventReminderAtState, setEventReminderAtState] = useState("");
  const [eventCreateLinkedTask, setEventCreateLinkedTask] = useState(true);
  const [eventLinkedTaskIdState, setEventLinkedTaskIdState] = useState("");
  const [eventSourceDocumentState, setEventSourceDocumentState] = useState<DocumentSource | null>(null);
  const [eventIdeaIdState, setEventIdeaIdState] = useState("");
  const [eventDraftScopeKey, setEventDraftScopeKey] = useState<string | null>(null);
  const [editingCalendarEvent, setEditingCalendarEvent] = useState<{ id: string; scopeKey: string; version?: number } | null>(null);
  const [calendarFormOpen, setCalendarFormOpen] = useState(false);
  const [calendarDraftOverride, setCalendarDraftOverride] = useState<{ queryString: string; value: CalendarEventDraft } | null>(null);
  const [todoTitleState, setTodoTitle] = useState("");
  const [todoDescriptionState, setTodoDescription] = useState("");
  const [todoDraftScopeKey, setTodoDraftScopeKey] = useState<string | null>(null);
  const [todoSourceDocumentState, setTodoSourceDocument] = useState<DocumentSource | null>(null);
  const [todoDueDateState, setTodoDueDate] = useState("");
  const [todoReminderAtState, setTodoReminderAt] = useState("");
  const [reminderError, setReminderError] = useState("");
  const notificationPermission = useSyncExternalStore(
    subscribeToNotificationPermission,
    getBrowserNotificationPermission,
    getServerNotificationPermission,
  );
  const [activeReminderId, setActiveReminderId] = useState<string | null>(null);
  const [activeReminderOwnerKey, setActiveReminderOwnerKey] = useState<string | null>(null);
  const activeBrowserNotificationRef = useRef<Notification | null>(null);


  const [todoIdeaIdState, setTodoIdeaId] = useState("");
  const [todoPriority, setNewTodoPriority] = useState<TaskPriority>("onTrack");
  const [eventPriority, setNewEventPriority] = useState<TaskPriority>("onTrack");
  const [storageLoaded, setStorageLoaded] = useState(false);
  const storageReady = workflowAccount.status === "unavailable"
    || workflowAccount.status === "ready" && (!workflowOwnerId || ideasOwnerId === workflowOwnerId && storageLoaded);
  const [notesReloadKey, setNotesReloadKey] = useState(0);
  const [storageErrorState, setStorageErrorState] = useState<{ ownerId: string | null; message: string } | null>(null);
  const scopedStorageError = storageErrorState?.ownerId === workflowOwnerId ? storageErrorState.message : "";
  const setStorageError = useCallback((message: string) => {
    setStorageErrorState(previous => message
      ? { ownerId: workflowOwnerId, message }
      : previous?.ownerId === workflowOwnerId ? null : previous);
  }, [workflowOwnerId]);
  const storageError = scopedStorageError || parsedPlannerSnapshot.error
    || (workflowAccount.status === "unavailable" ? "Your sign-in could not be verified. Sign in again to open cloud notes."
      : localIdeaMode && !localIdeas.storageAvailable ? "Notes in this browser could not be read. Editing is paused so the original data is not overwritten."
        : localIdeaMode && localIdeas.invalidCount > 0 ? "Some saved notes could not be read safely. Editing is paused so the original data is not overwritten."
          : workMemoryIncomplete ? "Some saved Work Memory could not be read safely. Editing it is paused so the original data is not overwritten."
            : "");
  const visibleStorageError = storageError;
  const [plannerNoticeState, setPlannerNoticeState] = useState<{ scopeKey: string | null; message: string } | null>(null);
  const [linkDocumentDraftOverride, setLinkDocumentDraftOverride] = useState<{ queryString: string; value: DocumentPlannerDraft | null } | null>(null);
  const [linkExistingTodoId, setLinkExistingTodoId] = useState("");
  const [noteWorkflowNoticeState, setNoteWorkflowNoticeState] = useState<{ scopeKey: string | null; message: string; undoTodoId?: string; error?: boolean } | null>(null);
  const [selectedIdeaState, setSelectedIdeaState] = useState<{ ownerId: string | null; idea: IdeaRecord } | null>(null);
  const selectedIdea = workflowAccount.status === "ready" && selectedIdeaState?.ownerId === workflowOwnerId ? selectedIdeaState.idea : null;
  const setSelectedIdea = useCallback((idea: IdeaRecord | null) => {
    setSelectedIdeaState(idea ? { ownerId: workflowOwnerId, idea } : null);
  }, [workflowOwnerId]);
  const [ideaAnalysis, setIdeaAnalysis] = useState<{ ideaId: string; partnerRole: PartnerRole; result: PartnerResponse; saved: boolean } | null>(null);
  const [analyzingIdeaId, setAnalyzingIdeaId] = useState<string | null>(null);
  const [ideaAnalysisError, setIdeaAnalysisError] = useState<{ ideaId: string; partnerRole: PartnerRole; message: string } | null>(null);
  const [ideaInboxFilter, setIdeaInboxFilter] = useState<IdeaInboxFilter>("All");
  const [notesView, setNotesView] = useState<NotesView>("daily");
  const [noteTypeFilter, setNoteTypeFilter] = useState<NoteType | "All">("All");
  const [selectedNoteDate, setSelectedNoteDate] = useState(() => toDateInputValue(new Date()));
  const [chatNoteId, setChatNoteId] = useState<string | null>(null);
  const [notesChatOpen, setNotesChatOpen] = useState(false);
  const [notesChatSelectionIntent, setNotesChatSelectionIntent] = useState(0);
  const [openIdeaMenuId, setOpenIdeaMenuId] = useState<string | null>(null);
  const [editingIdeaId, setEditingIdeaId] = useState<string | null>(null);
  const photos = useNotePhotos(view === "inbox" ? workflowOwnerId : null, notesReloadKey);
  const [photoDraft, setPhotoDraft] = useState<{ owner: string; file: File; id: string; document?: boolean; saved?: boolean }>();
  const photo = photoDraft?.owner === workflowOwnerId && (view === "inbox" || captureOpen) ? photoDraft : undefined;
  const captureLock = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [homeIdea, setHomeIdea] = useState("");
  const [homeIdeaSaved, setHomeIdeaSaved] = useState(false);
  const homeIdeaInputRef = useRef<HTMLTextAreaElement>(null);
  const [proactiveOpen, setProactiveOpen] = useState(false);
  const [checkInIdeaId, setCheckInIdeaId] = useState<string | null>(null);
  const [checkInStatus, setCheckInStatus] = useState<IdeaStatus>("Saved");
  const [reviewPartnerRole, setReviewPartnerRole] = useState<PartnerRole>(PARTNER_ROLE_ID.guide);
  const [nextStepDraft, setNextStepDraft] = useState("");
  const [nextStepSuggestion, setNextStepSuggestion] = useState<{ ideaId: string; partnerRole: PartnerRole; text: string; saved: boolean } | null>(null);
  const [refiningNextStep, setRefiningNextStep] = useState(false);
  const [nextStepError, setNextStepError] = useState("");
  const [checkInSaved, setCheckInSaved] = useState(false);
  const [checkInSaving, setCheckInSaving] = useState(false);
  const [checkInSaveError, setCheckInSaveError] = useState("");
  const hydrated = useSyncExternalStore(subscribeWithoutUpdates, getClientHydrationSnapshot, getServerHydrationSnapshot);
  const browserClock = useSyncExternalStore(subscribeToBrowserClock, getBrowserClockSnapshot, getServerBrowserClockSnapshot);
  const reminderMinimumTime = browserClock === null
    ? undefined
    : toDateTimeLocalValue(new Date(browserClock + 60_000));
  const authCheckKey = `${view}:${captureOpen}`;
  const requiresAuthCheck = isSupabaseConfigured() && (view !== "home" || captureOpen);
  const [authCheck, setAuthCheck] = useState<{ key: string; ready: boolean } | null>(null);
  const authReady = !requiresAuthCheck || (authCheck?.key === authCheckKey && authCheck.ready);
  const checkInIdea = ideas.find(item => item.id === checkInIdeaId) ?? null;
  const selectedChatNote = ideas.find(item => item.id === chatNoteId) ?? null;
  const selectedMemoWorkMemory = selectedIdea ? workMemory.filter(item => item.memoId === selectedIdea.id) : [];
  const checkInAnalysis = ideaAnalysis?.ideaId === checkInIdea?.id ? ideaAnalysis : null;
  const checkInAnalysisError = ideaAnalysisError && ideaAnalysisError.ideaId === checkInIdea?.id && ideaAnalysisError.partnerRole === reviewPartnerRole ? ideaAnalysisError.message : "";
  const checkInSuggestion = nextStepSuggestion?.ideaId === checkInIdea?.id ? nextStepSuggestion : null;
  const isAnalyzingCheckInIdea = analyzingIdeaId === checkInIdea?.id;
  const ideaInboxFilters: IdeaInboxFilter[] = ["All", "Inbox", "In progress", "Done"];
  const statusFilteredIdeas = ideas.filter(item => {
    const status = item.status ?? "Saved";
    if (ideaInboxFilter === "All") return true;
    if (ideaInboxFilter === "Inbox") return status === "Saved";
    return status === ideaInboxFilter;
  });
  const typeFilteredIdeas = statusFilteredIdeas.filter(item => noteTypeFilter === "All" || noteType(item) === noteTypeFilter)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const visibleInboxIdeas = notesView === "daily"
    ? typeFilteredIdeas.filter(item => toDateInputValue(new Date(item.createdAt)) === selectedNoteDate)
    : typeFilteredIdeas;
  const inboxNoteDates = Array.from(new Set(visibleInboxIdeas.map(item => toDateInputValue(new Date(item.createdAt)))));
  const inboxNoteGroups = notesView === "daily"
    ? [[selectedNoteDate, visibleInboxIdeas] as const]
    : inboxNoteDates.map(date => [date, visibleInboxIdeas.filter(item => toDateInputValue(new Date(item.createdAt)) === date)] as const);
  const currentViewKey = notesViewContextKey(visibleInboxIdeas);
  const plannerScopeReady = workflowAccount.status === "ready" && (!cloudTaskMode || Boolean(workflowOwnerId));
  const plannerScopeKey = !cloudTaskMode ? "local-demo" : plannerScopeReady ? "user:" + workflowOwnerId : null;
  const continuingTodoDraft = queryParams.get("continue") === "1" && workflowAccount.status !== "loading";
  const resumedDocumentTodoDraft = continuingTodoDraft
    ? parseDocumentPlannerDraft(handoffStorage?.documentTodo ?? null)
    : null;
  const resumedTodoTitle = continuingTodoDraft
    ? resumedDocumentTodoDraft?.title || handoffStorage?.nextStep?.trim() || ""
    : "";
  const resumedTodoOrigin = continuingTodoDraft
    ? parseDraftOrigin(handoffStorage?.nextStepOrigin ?? null, workflowOwnerId)
    : null;
  const continueCalendarRequested = queryParams.get("continueCalendar") === "1";
  const resumedCalendarDraft = continueCalendarRequested
    ? parseDocumentPlannerDraft(handoffStorage?.documentCalendar ?? null)
    : null;
  const defaultCalendarDraft: CalendarEventDraft | null = resumedCalendarDraft ? {
    title: resumedCalendarDraft.title,
    description: resumedCalendarDraft.description,
    date: "",
    time: "",
    reminderAt: "",
    sourceDocument: resumedCalendarDraft.sourceDocument ?? null,
    ideaId: "",
  } : null;
  const calendarFormDraft = defaultCalendarDraft
    ? calendarDraftOverride?.queryString === queryString ? calendarDraftOverride.value : defaultCalendarDraft
    : null;
  const eventDraftBelongsToScope = eventDraftScopeKey === plannerScopeKey;
  const eventTitle = calendarFormDraft?.title ?? (eventDraftBelongsToScope ? eventTitleState : "");
  const eventDescription = calendarFormDraft?.description ?? (eventDraftBelongsToScope ? eventDescriptionState : "");
  const eventDate = calendarFormDraft?.date ?? (eventDraftBelongsToScope ? eventDateState : toDateInputValue(new Date()));
  const eventTime = calendarFormDraft?.time ?? (eventDraftBelongsToScope ? eventTimeState : "");
  const eventReminderAt = calendarFormDraft?.reminderAt ?? (eventDraftBelongsToScope ? eventReminderAtState : "");
  const eventSourceDocument = calendarFormDraft ? calendarFormDraft.sourceDocument : eventDraftBelongsToScope ? eventSourceDocumentState : null;
  const eventIdeaId = calendarFormDraft?.ideaId ?? (eventDraftBelongsToScope ? eventIdeaIdState : "");
  const eventLinkedTaskId = eventDraftBelongsToScope ? eventLinkedTaskIdState : "";
  function clearCalendarDraftHandoff() {
    setCalendarDraftOverride(null);
    try {
      window.localStorage.removeItem("aiask-document-calendar-draft");
      window.dispatchEvent(new Event("aiask:handoff-change"));
    } catch { /* The rendered draft remains available in the active query. */ }
  }
  function clearTodoDraftHandoff() {
    if (!continuingTodoDraft) return;
    try {
      if (handoffStorage?.documentTodo) {
        window.localStorage.removeItem("aiask-document-todo-draft");
      } else if (handoffStorage?.nextStep) {
        window.localStorage.removeItem("aiask-next-step-draft");
        window.localStorage.removeItem("aiask-next-step-origin");
      } else {
        return;
      }
      window.dispatchEvent(new Event("aiask:handoff-change"));
    } catch { /* Keep the handoff visible if browser storage cannot be updated. */ }
  }
  function updateCalendarEventDraft<K extends keyof CalendarEventDraft>(field: K, value: CalendarEventDraft[K]) {
    setEventDraftScopeKey(plannerScopeKey);
    if (calendarFormDraft) {
      setCalendarDraftOverride({ queryString, value: { ...calendarFormDraft, [field]: value } });
      return;
    }
    if (field === "title") setEventTitleState(value as string);
    else if (field === "description") setEventDescriptionState(value as string);
    else if (field === "date") setEventDateState(value as string);
    else if (field === "time") setEventTimeState(value as string);
    else if (field === "reminderAt") setEventReminderAtState(value as string);
    else if (field === "sourceDocument") setEventSourceDocumentState(value as DocumentSource | null);
    else setEventIdeaIdState(value as string);
  }
  const resumedLinkDocumentDraft = queryParams.get("linkDocument") === "1" && resumedDocumentTodoDraft?.sourceDocument
    ? resumedDocumentTodoDraft
    : null;
  const todoDraftBelongsToScope = todoDraftScopeKey === plannerScopeKey;
  const todoTitle = todoDraftBelongsToScope ? todoTitleState : resumedTodoTitle;
  const todoDescription = todoDraftBelongsToScope ? todoDescriptionState : (resumedDocumentTodoDraft?.description ?? "");
  const todoSourceDocument = todoDraftBelongsToScope ? todoSourceDocumentState : (resumedDocumentTodoDraft?.sourceDocument ?? null);
  const todoDueDate = todoDraftBelongsToScope ? todoDueDateState : "";
  const todoReminderAt = todoDraftBelongsToScope ? todoReminderAtState : "";
  const todoIdeaId = todoDraftBelongsToScope ? todoIdeaIdState : "";
  const draftOrigin = todoDraftBelongsToScope ? draftOriginState : resumedTodoOrigin;
  const linkDocumentDraft = linkDocumentDraftOverride?.queryString === queryString
    ? linkDocumentDraftOverride.value
    : resumedLinkDocumentDraft;
  function setLinkDocumentDraft(value: DocumentPlannerDraft | null) {
    setLinkDocumentDraftOverride({ queryString, value });
  }
  const resumedPlannerNotice = resumedTodoTitle
    ? resumedDocumentTodoDraft
      ? tx("planner.reviewAction", { title: resumedDocumentTodoDraft.sourceDocument?.title ?? tx("planner.yourDocument") })
      : "Review this next step, choose a due date or reminder, then add it to your To-do list."
    : "";
  const plannerNotice = plannerNoticeState?.scopeKey === plannerScopeKey
    ? plannerNoticeState.message
    : resumedPlannerNotice || (plannerRecoveryNotice?.scopeKey === plannerScopeKey ? plannerRecoveryNotice.message : "");
  const setPlannerNotice = useCallback((message: string) => {
    clearPlannerRecoveryNotice();
    setPlannerNoticeState(message ? { scopeKey: plannerScopeKey, message } : null);
  }, [plannerScopeKey]);
  const noteWorkflowNotice = noteWorkflowNoticeState?.scopeKey === plannerScopeKey ? noteWorkflowNoticeState : null;
  function setNoteWorkflowNotice(notice: { message: string; undoTodoId?: string; error?: boolean } | null) {
    setNoteWorkflowNoticeState(notice ? { ...notice, scopeKey: plannerScopeKey } : null);
  }
  function beginTodoDraftForCurrentScope() {
    if (todoDraftScopeKey !== plannerScopeKey) {
      setTodoTitle(resumedTodoTitle);
      setTodoDescription(resumedDocumentTodoDraft?.description ?? "");
      setTodoSourceDocument(resumedDocumentTodoDraft?.sourceDocument ?? null);
      setTodoDueDate("");
      setTodoReminderAt("");
      setTodoIdeaId("");
      setDraftOrigin(resumedTodoOrigin);
    }
    setTodoDraftScopeKey(plannerScopeKey);
  }
  const unifiedData = useMemo(() => composeUnifiedWorkspaceData({
    ownerId: workflowOwnerId,
    cloudEnabled: cloudTaskMode,
    localRecords: {
      ideas: { data: localIdeas.records, incomplete: !localIdeas.storageAvailable || localIdeas.invalidCount > 0 },
      planner: { data: plannerData, incomplete: Boolean(parsedPlannerSnapshot.error) },
    },
    tasks: { ownerId: taskCloud.ownerId, records: taskCloud.tasks, loading: taskCloud.loading, error: taskCloud.error || undefined },
    calendarEvents: { ownerId: calendarCloud.ownerId, records: calendarCloud.events, loading: calendarCloud.loading, error: calendarCloud.error || undefined },
    ideas: {
      ownerId: workflowOwnerId && ideasOwnerId === workflowOwnerId ? ideasOwnerId : null,
      records: ideas,
      loading: Boolean(workflowOwnerId && ideasOwnerId !== workflowOwnerId && notesFailedOwnerId !== workflowOwnerId),
      error: workflowOwnerId && notesFailedOwnerId === workflowOwnerId ? "Cloud Notes are unavailable." : undefined,
    },
  }), [calendarCloud.events, calendarCloud.error, calendarCloud.loading, calendarCloud.ownerId, cloudTaskMode, ideas, ideasOwnerId, localIdeas.invalidCount, localIdeas.records, localIdeas.storageAvailable, notesFailedOwnerId, parsedPlannerSnapshot.error, plannerData, taskCloud.error, taskCloud.loading, taskCloud.ownerId, taskCloud.tasks, workflowOwnerId]);
  const visibleTodos = unifiedData.records.planner.data.todos;
  const calendarEvents = unifiedData.records.planner.data.events;
  const actualCalendarEvents = unifiedData.collections.calendarEvents.records;
  const calendarDates = buildCalendarMonthGrid(calendarCursor);
  const { events: selectedDateEvents, tasks: selectedDateTasks } = calendarAgendaForDate(selectedCalendarDate, calendarEvents, visibleTodos);
  const openTodos = visibleTodos.filter(todo => todo.status !== "Done");
  const doneTodos = visibleTodos.filter(todo => todo.status === "Done");
  const accountScopedTodos = useMemo(() => plannerScopeReady ? visibleTodos : [], [plannerScopeReady, visibleTodos]);
  const activeReminder = activeReminderOwnerKey === plannerScopeKey
    ? accountScopedTodos.find(todo => todo.id === activeReminderId && todo.status !== "Done") ?? null
    : null;
  const activateReminder = useCallback((id: string) => {
    setActiveReminderOwnerKey(plannerScopeKey);
    setActiveReminderId(id);
  }, [plannerScopeKey]);
  const calendarAIContext = buildCalendarPlannerContext(selectedCalendarDate, calendarEvents, visibleTodos, ideas);
  const todosAIContext = buildTodoPlannerContext(visibleTodos, calendarEvents, ideas);

  function selectNoteForAIChat(id: string) {
    setChatNoteId(id);
    setNotesChatOpen(true);
    setNotesChatSelectionIntent(intent => intent + 1);
  }

  useEffect(() => {
    let midnightTimer: number;
    function refreshTodayDate() {
      const now = new Date();
      setTodayDate(toDateInputValue(now));
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnightTimer = window.setTimeout(refreshTodayDate, Math.max(1_000, nextMidnight.getTime() - now.getTime() + 50));
    }
    refreshTodayDate();
    return () => window.clearTimeout(midnightTimer);
  }, []);

  useEffect(() => {
    activeBrowserNotificationRef.current?.close();
    activeBrowserNotificationRef.current = null;
    return () => {
      activeBrowserNotificationRef.current?.close();
      activeBrowserNotificationRef.current = null;
    };
  }, [plannerScopeKey]);

  useEffect(() => {
    if (cloudTaskMode || !storageReady || !plannerScopeReady || activeReminder) return;
    function checkForReminder() {
      const pendingTodo = accountScopedTodos.find(todo => todo.status !== "Done" && todo.reminderPending);
      if (pendingTodo) {
        activateReminder(pendingTodo.id);
        return;
      }
      const now = Date.now();
      const dueTodo = accountScopedTodos.find(todo => todo.status !== "Done" && todo.remindAt && !todo.remindedAt && new Date(todo.remindAt).getTime() <= now);
      if (!dueTodo) return;
      const nextPlanner: PlannerData = {
        ...plannerData,
        todos: plannerData.todos.map(todo => todo.id === dueTodo.id ? { ...todo, remindedAt: new Date().toISOString(), reminderPending: true } : todo),
      };
      try {
        savePlannerData(nextPlanner);
      } catch {
        setStorageError("The reminder appeared, but its status couldn’t be saved in this browser.");
      }
      activateReminder(dueTodo.id);
      if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
        try {
          activeBrowserNotificationRef.current?.close();
          activeBrowserNotificationRef.current = new Notification(tx("planner.reminderTitle"), { body: tx("planner.reminderBody") + " " + dueTodo.title });
        } catch { /* The in-app reminder remains available. */ }
      }
    }
    checkForReminder();
    const timer = window.setInterval(checkForReminder, 10000);
    return () => window.clearInterval(timer);
  }, [activeReminder, plannerData, accountScopedTodos, plannerScopeReady, storageReady, cloudTaskMode, activateReminder, setStorageError, tx]);

  useEffect(() => {
    if (cloudTaskMode || parsedPlannerSnapshot.error) return;
    try {
      const { events, todos } = parsedPlannerSnapshot.data;
      const nextEvents = [...events];
      let repairedLinks = 0;
      const nextTodos = todos.map(todo => {
        const existingEvent = nextEvents.find(item => item.id === todo.eventId && (!item.todoId || item.todoId === todo.id))
          ?? nextEvents.find(item => item.todoId === todo.id);
        if (existingEvent) {
          if (todo.eventId !== existingEvent.id || existingEvent.todoId !== todo.id) {
            repairedLinks += 1;
            return { ...todo, eventId: existingEvent.id };
          }
          return todo;
        }
        if (!todo.dueDate) return todo.eventId ? { ...todo, eventId: null } : todo;
        const eventId = crypto.randomUUID();
        nextEvents.push({ id: eventId, todoId: todo.id, ideaId: todo.ideaId, title: todo.title, scheduledDate: todo.dueDate, scheduledTime: null, description: todo.title, priority: getTaskPriority(todo.priority), createdAt: todo.createdAt ?? new Date().toISOString(), origin: "task-deadline", completed: todo.status === "Done" });
        repairedLinks += 1;
        return { ...todo, eventId };
      });
      const loadedPlanner = synchronizePlannerData({ events: nextEvents, todos: nextTodos });
      if (JSON.stringify(loadedPlanner) !== JSON.stringify(parsedPlannerSnapshot.data)) {
        try {
          savePlannerData(loadedPlanner);
          publishPlannerRecoveryNotice(plannerScopeKey, repairedLinks > 0
            ? `${repairedLinks} task${repairedLinks === 1 ? " was" : "s were"} linked or synchronized with Calendar.`
            : "Linked tasks and Calendar items were synchronized.");
        } catch {
          publishPlannerRecoveryNotice(plannerScopeKey, "Some task and Calendar links were repaired in this session, but the update could not be saved to browser storage.");
        }
      }
    } catch { /* Invalid planner data is reported from the external-store snapshot. */ }
  }, [cloudTaskMode, parsedPlannerSnapshot, plannerScopeKey]);

  useEffect(() => {
    if (workflowAccount.status !== "ready" || !workflowOwnerId) return;
    let active = true;
    void loadCloudIdeas(workflowOwnerId).then(result => {
      if (!active) return;
      setStoredIdeas(result.notes);
      setIdeasOwnerId(workflowOwnerId);
      setNotesFailedOwnerId(null);
      setSelectedNoteDate(current => current || (result.notes.length
        ? toDateInputValue(new Date(result.notes.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0].createdAt))
        : current));
      setStorageError("");
      setStorageLoaded(true);
    }).catch(error => {
      if (!active) return;
      setIdeasOwnerId(workflowOwnerId);
      setNotesFailedOwnerId(workflowOwnerId);
      setStorageError(error instanceof Error ? error.message : "Cloud Notes could not be loaded.");
      setStorageLoaded(true);
    });
    return () => { active = false; };
  }, [workflowAccount.status, workflowOwnerId, notesReloadKey, setStorageError]);

  useEffect(() => {
    if (!requiresAuthCheck) return;
    let active = true;
    void createClient().auth.getUser().then(({ data }) => {
      if (!active) return;
      if (!data.user) {
        const next = `${window.location.pathname}${window.location.search}`;
        router.replace(`/login?next=${encodeURIComponent(next)}`);
      } else setAuthCheck({ key: authCheckKey, ready: true });
    }).catch(() => { if (active) router.replace("/login"); });
    return () => { active = false; };
  }, [requiresAuthCheck, authCheckKey, router]);

  useEffect(() => {
    if (view !== "inbox" || !selectedIdea || captureOpen || proactiveOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedIdea(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [view, selectedIdea, captureOpen, proactiveOpen, setSelectedIdea]);

  useEffect(() => {
    if (!openIdeaMenuId) return;
    const closeOnPointer = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".idea-inbox-row-menu-wrap")) setOpenIdeaMenuId(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenIdeaMenuId(null);
    };
    window.addEventListener("pointerdown", closeOnPointer);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnPointer);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [openIdeaMenuId]);

  async function persistIdeas(nextIdeas: IdeaRecord[]) {
    if (!storageReady || notesReadFailed || workflowAccount.status !== "ready") return false;
    if (ideasIncomplete) {
      setStorageError("Some saved notes could not be read safely. Editing is paused so the original data is not overwritten.");
      return false;
    }
    if (ideasSaving) return false;
    setIdeasSaving(true);
    try {
      if (workflowOwnerId) {
        const before = new Map(ideas.map(record => [record.id, record]));
        const after = new Map(nextIdeas.map(record => [record.id, record]));
        for (const record of nextIdeas) {
          const previous = before.get(record.id);
          if (!previous) await createCloudIdea(record, workflowOwnerId);
          else if (JSON.stringify(previous) !== JSON.stringify(record)) await updateCloudIdea(record, workflowOwnerId, previous.updatedAt ?? previous.createdAt);
        }
        for (const record of ideas) {
          if (!after.has(record.id)) await deleteCloudIdea(record.id, workflowOwnerId);
        }
        setStoredIdeas(nextIdeas);
        setIdeasOwnerId(workflowOwnerId);
      } else {
        window.localStorage.setItem(IDEA_KEY, JSON.stringify(nextIdeas));
        window.dispatchEvent(new Event(LOCAL_IDEA_EVENT));
      }
      setStorageError("");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "This note could not be saved. Please check your connection and try again.";
      setStorageError(message);
      if (workflowOwnerId) {
        try {
          const current = await loadCloudIdeas(workflowOwnerId);
          setStoredIdeas(current.notes);
          setIdeasOwnerId(workflowOwnerId);
          setNotesFailedOwnerId(null);
        } catch {
          setNotesFailedOwnerId(workflowOwnerId);
        }
      }
      return false;
    } finally {
      setIdeasSaving(false);
    }
  }

  async function reloadCloudNotes() {
    if (!workflowOwnerId) return;
    setStorageLoaded(false);
    try {
      const result = await loadCloudIdeas(workflowOwnerId);
      setStoredIdeas(result.notes);
      setIdeasOwnerId(workflowOwnerId);
      setNotesFailedOwnerId(null);
      setStorageError("");
    } catch (error) {
      setNotesFailedOwnerId(workflowOwnerId);
      setStorageError(error instanceof Error ? error.message : "Cloud Notes could not be loaded.");
      throw error;
    } finally {
      setStorageLoaded(true);
    }
  }

  function persistWorkMemory(nextItems: WorkMemoryItem[]) {
    if (workMemoryIncomplete) {
      setWorkMemoryFeedback({ memoId: selectedIdea?.id ?? "", message: "Some saved Work Memory could not be read safely. Editing is paused so the original data is not overwritten.", error: true });
      return false;
    }
    try {
      window.localStorage.setItem(workMemoryKeyForAccount(workflowOwnerId), JSON.stringify(nextItems));
      window.dispatchEvent(new Event(WORK_MEMORY_EVENT));
      return true;
    } catch {
      setWorkMemoryFeedback({ memoId: selectedIdea?.id ?? "", message: "Work Memory could not be saved in this browser. Check your browser storage and try again.", error: true });
      return false;
    }
  }

  async function extractMemoWorkMemory(item: IdeaRecord) {
    if (extractingMemoryMemoId || !workflowOwnerId || workMemoryIncomplete) return;
    setExtractingMemoryMemoId(item.id);
    setWorkMemoryFeedback(null);
    try {
      const response = await fetch("/api/work-memory/extract", {
        method: "POST",
        headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
        body: JSON.stringify({ memoText: item.text, expectedUserId: workflowOwnerId }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = payload && typeof payload === "object"
          ? (payload as { error?: { message?: string } }).error?.message
          : undefined;
        throw new Error(message || "Work Memory could not be extracted. Try again.");
      }
      const extracted = validateExtractedWorkMemory(payload, item.text);
      if (!extracted) throw new Error("AI returned an incomplete Work Memory review. Try again.");

      const existingKeys = new Set(workMemory.filter(memory => memory.memoId === item.id).map(workMemoryDuplicateKey));
      const newItems: WorkMemoryItem[] = extracted.flatMap(memory => {
        const key = workMemoryDuplicateKey(memory as WorkMemoryItem);
        if (existingKeys.has(key)) return [];
        existingKeys.add(key);
        return [{ ...memory, id: crypto.randomUUID(), memoId: item.id, sourceMemoUpdatedAt: item.updatedAt ?? item.createdAt, status: "suggested" as const, createdAt: new Date().toISOString() }];
      });
      if (newItems.length && !persistWorkMemory([...newItems, ...workMemory])) return;
      setWorkMemoryFeedback({ memoId: item.id, message: newItems.length
        ? tx("memory.ready", { count: newItems.length })
        : extracted.length
          ? "These details are already in this Memo’s Work Memory."
          : "No clear people, commitments, decisions, or facts found in this Memo." });
    } catch (error) {
      setWorkMemoryFeedback({ memoId: item.id, message: error instanceof Error ? error.message : "Work Memory could not be extracted. Try again.", error: true });
    } finally {
      setExtractingMemoryMemoId(null);
    }
  }

  function updateWorkMemoryStatus(id: string, status: WorkMemoryStatus) {
    if (workMemoryIncomplete) return;
    const next = workMemory.map(item => item.id === id ? { ...item, status } : item);
    if (persistWorkMemory(next)) setWorkMemoryFeedback(null);
  }

  async function deleteIdea(item: IdeaRecord) {
    if (item.id === photo?.id && uploading) return;
    if (!await persistIdeas(ideas.filter(record => record.id !== item.id))) return;
    if (photo?.id === item.id) { setPhotoDraft(undefined); setHomeIdea(""); }
    if (!workMemoryIncomplete && workMemory.some(memory => memory.memoId === item.id)) {
      persistWorkMemory(workMemory.filter(memory => memory.memoId !== item.id));
    }
    if (selectedIdea?.id === item.id) setSelectedIdea(null);
  }

  async function captureFromHome(event: React.FormEvent<HTMLFormElement>, type: NoteType = "Idea") {
    event.preventDefault();
    if ((!homeIdea.trim() && !photo) || (!photo?.document && !storageReady) || captureLock.current || ideasSaving) return;
    captureLock.current = true;
    if (photo?.document) {
      setUploading(true);
      try {
        const result = await savePrivateCapture(photo.owner, photo.file, "Document", "", homeIdea);
        if (!result?.id) throw new Error();
        setPhotoDraft(undefined);
        setHomeIdea("");
        setStorageError("");
        setDocumentSaved(true);
      } catch {
        setStorageError("Document save not confirmed. Check Files and retry with a valid PDF or Office file up to 10 MB.");
      } finally {
        setUploading(false);
        captureLock.current = false;
      }
      return;
    }
    const record: IdeaRecord = { id: photo?.id ?? crypto.randomUUID(), text: homeIdea.trim() || tx("notes.photoNote"),
      createdAt: new Date().toISOString(), status: "Saved", type };
    try {
      // Save the note first. A failed transfer can be retried without creating a second note.
      const existing = photo && ideas.find(item => item.id === photo.id);
      if (!existing && !photo?.saved && !await persistIdeas([record, ...ideas])) return;
      if (view === "inbox") setSelectedNoteDate(toDateInputValue(new Date(existing?.createdAt ?? record.createdAt)));
      if (photo) {
        setUploading(true);
        setPhotoDraft({ ...photo, saved: true });
        await uploadPhoto(createClient(), photo.owner, photo.id, photo.file);
        photos.refresh();
        setPhotoDraft(undefined);
      }
      if (view === "inbox") selectNoteForAIChat(record.id);
      setHomeIdea("");
      setStorageError("");
      setHomeIdeaSaved(true);
    } catch {
      setStorageError("Note saved. The photo did not finish uploading. Retry here before leaving this page.");
    } finally {
      captureLock.current = false;
      setUploading(false);
    }
  }

  async function requestPartnerAnalysis(partnerRole: PartnerRole, userMessage: string) {
    const response = await fetch("/api/ai/run", {
      method: "POST",
      headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
      body: JSON.stringify({ partnerRole, userMessage }),
    });
    const payload: unknown = await response.json();
    if (!response.ok) {
      const message = payload && typeof payload === "object"
        ? (payload as { error?: { message?: string } }).error?.message
        : undefined;
      throw new Error(message || `${aiPartnerName(partnerRole)} could not complete this review. Please try again.`);
    }

    const output = validateAIASKOutput(payload);
    if (!output || output.partnerRole !== partnerRole || !output.result) {
      throw new Error(`${aiPartnerName(partnerRole)} returned an incomplete response. Please try again.`);
    }
    return { result: output.result, saved: output.saved !== false };
  }

  async function analyzeIdea(item: IdeaRecord, partnerRole: PartnerRole = PARTNER_ROLE_ID.guide) {
    if (analyzingIdeaId || refiningNextStep) return;
    setAnalyzingIdeaId(item.id);
    setIdeaAnalysisError(null);
    setIdeaAnalysis(current => current?.ideaId === item.id ? null : current);
    try {
      const output = await requestPartnerAnalysis(partnerRole, item.text);
      setIdeaAnalysis({ ideaId: item.id, partnerRole, ...output });
    } catch (error) {
      setIdeaAnalysisError({
        ideaId: item.id,
        partnerRole,
        message: error instanceof Error ? error.message : `${aiPartnerName(partnerRole)} could not complete this review. Please try again.`,
      });
    } finally {
      setAnalyzingIdeaId(null);
    }
  }

  async function refineNextStep() {
    if (!checkInIdea || analyzingIdeaId || refiningNextStep) return;
    const partnerRole = reviewPartnerRole;
    const requestText = [
      "Suggest one clear, realistic next step based on the user's idea and current draft. Write it in the language of the original idea. Do not create or schedule anything.",
      `Original Idea:\n${checkInIdea.text.slice(0, 2200)}`,
      `Current Next Step:\n${nextStepDraft.trim().slice(0, 1000) || "No next step has been written yet."}`,
    ].join("\n\n").slice(0, 3900);
    setRefiningNextStep(true);
    setNextStepError("");
    setNextStepSuggestion(null);
    try {
      const output = await requestPartnerAnalysis(partnerRole, requestText);
      setNextStepSuggestion({ ideaId: checkInIdea.id, partnerRole, text: output.result.nextStep, saved: output.saved });
    } catch (error) {
      setNextStepError(error instanceof Error ? error.message : `${aiPartnerName(partnerRole)} could not refine this step. Please try again.`);
    } finally {
      setRefiningNextStep(false);
    }
  }

  function openCheckIn(ideaId?: string) {
    if (!storageReady) return;
    const candidate = ideas.find(item => item.id === ideaId) ?? ideas.find(item => item.status === "In progress") ?? ideas.find(item => item.status !== "Done") ?? ideas[0];
    setCheckInIdeaId(candidate?.id ?? null);
    setCheckInStatus(candidate?.status ?? "Saved");
    setNextStepDraft(candidate?.nextStep ?? "");
    setNextStepSuggestion(null);
    setNextStepError("");
    setCheckInSaved(false);
    setCheckInSaveError("");
    setProactiveOpen(true);
  }

  function selectCheckIn(itemId: string) {
    const item = ideas.find(record => record.id === itemId);
    if (!item) return;
    setCheckInIdeaId(item.id);
    setCheckInStatus(item.status ?? "Saved");
    setNextStepDraft(item.nextStep ?? "");
    setNextStepSuggestion(null);
    setNextStepError("");
    setCheckInSaved(false);
    setCheckInSaveError("");
  }

  async function saveCheckIn() {
    if (!checkInIdea || checkInSaving) return;
    setCheckInSaving(true);
    setCheckInSaveError("");
    setCheckInSaved(false);
    try {
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      const now = new Date().toISOString();
      const nextStep = nextStepDraft.trim();
      const next = ideas.map(item => item.id === checkInIdea.id
        ? { ...item, status: checkInStatus, nextStep, progressUpdatedAt: now, updatedAt: now }
        : item);
      if (!await persistIdeas(next)) {
        setCheckInSaveError("Progress could not be saved. Your edits are still here; please try again after checking browser storage.");
        return;
      }
      setSelectedIdea(next.find(item => item.id === checkInIdea.id) ?? null);

      const matchingTodo = visibleTodos.some(todo => todo.ideaId === checkInIdea.id && todo.title.trim() === nextStep);
      if (nextStep && !matchingTodo) {
        const todo: PlannerTodo = {
          id: crypto.randomUUID(),
          ideaId: checkInIdea.id,
          eventId: null,
          title: nextStep,
          dueDate: "",
          status: "Open",
          priority: "onTrack",
          createdAt: now,
          updatedAt: now,
        };
        if (cloudTaskMode ? !await createCloudTodo(todo) : !persistPlanner({ ...plannerData, todos: [todo, ...plannerData.todos] })) {
          setCheckInSaveError(cloudTaskMode
            ? "Progress was saved, but the next step couldn’t be added to cloud To-do. Review the error and try again."
            : "Progress was saved. The next step couldn’t be added to To-do. Please check your browser storage and try saving again.");
          return;
        }
      }

      setCheckInSaved(true);
    } catch {
      setCheckInSaveError("Progress could not be saved. Your edits are still here; please try again.");
    } finally {
      setCheckInSaving(false);
    }
  }

  function persistPlanner(nextPlanner: PlannerData) {
    const synchronizedPlanner = synchronizePlannerData(nextPlanner);
    try {
      savePlannerData(synchronizedPlanner);
      setStorageError("");
      setPlannerNotice("");
      return true;
    } catch {
      setStorageError("This calendar or to-do change couldn’t be saved. Please check your browser storage and try again.");
      return false;
    }
  }

  async function createCloudTodo(todo: PlannerTodo): Promise<PlannerTodo | null> {
    if (!workflowOwnerId || taskCloud.ownerId !== workflowOwnerId) {
      setPlannerNotice("Your signed-in account is still being verified. The task was not saved.");
      return null;
    }
    const write = cloudWriteFromPlanner(todo);
    const fingerprint = JSON.stringify([workflowOwnerId, write]);
    const pending = pendingCloudCreateRef.current;
    const requestId = pending?.fingerprint === fingerprint ? pending.requestId : crypto.randomUUID();
    pendingCloudCreateRef.current = { fingerprint, requestId };
    try {
      const created = await taskCloud.create(requestId, write);
      pendingCloudCreateRef.current = null;
      const saved = plannerTodoFromCloud(created, workflowOwnerId);
      window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, { detail: {
        record: saved,
        createdAt: saved.createdAt ?? new Date().toISOString(),
        sourceOrigin: "authenticated_cloud",
      } }));
      return saved;
    } catch (error) {
      setPlannerNotice(error instanceof Error ? error.message : "The task could not be saved. Its result has not been confirmed.");
      return null;
    }
  }

  async function updateCloudTodo(todo: PlannerTodo, changes: ClientTaskChanges): Promise<PlannerTodo | null> {
    if (!workflowOwnerId || taskCloud.ownerId !== workflowOwnerId || !todo.version) {
      setPlannerNotice("This task is not ready to update. Reload the list and try again.");
      return null;
    }
    try {
      const updated = await taskCloud.update(todo.id, todo.version, changes);
      return plannerTodoFromCloud(updated, workflowOwnerId);
    } catch (error) {
      if (error instanceof TaskClientError && error.status === 409) void taskCloud.reload();
      setPlannerNotice(error instanceof Error ? error.message : "The task update could not be confirmed.");
      return null;
    }
  }

  async function deleteCloudTodo(todo: PlannerTodo): Promise<boolean> {
    if (!workflowOwnerId || taskCloud.ownerId !== workflowOwnerId || !todo.version) {
      setPlannerNotice("This task is not ready to delete. Reload the list and try again.");
      return false;
    }
    try {
      await taskCloud.remove(todo.id, todo.version);
      return true;
    } catch (error) {
      if (error instanceof TaskClientError && error.status === 409) void taskCloud.reload();
      setPlannerNotice(error instanceof Error ? error.message : "The task deletion could not be confirmed.");
      return false;
    }
  }

  async function confirmNotesChatAction(action: NotesChatAction, scope: "selected-note" | "current-view" | "workspace-notes") {
    if (action.action === "create_todo") {
      const title = action.title.trim();
      if (!title) return { ok: false, message: "The suggested task has no title." };
      const linkedIdea = scope === "workspace-notes" ? null : ideas.find(item => item.id === action.noteId) ?? null;
      const dueDate = action.dueDate ?? "";
      const duplicate = visibleTodos.some(todo => todo.status === "Open"
        && todo.title.trim().replace(/\s+/g, " ").toLocaleLowerCase() === title.replace(/\s+/g, " ").toLocaleLowerCase()
        && todo.dueDate === dueDate);
      if (duplicate) return { ok: false, message: "A matching open To-do already exists. Review it before adding another." };
      const now = new Date().toISOString();
      const todoId = crypto.randomUUID();
      const eventId = dueDate ? crypto.randomUUID() : null;
      const ownerId = workflowAccount.status === "ready" ? workflowAccount.userId ?? undefined : undefined;
      const todo: PlannerTodo = { ownerId, id: todoId, eventId: cloudTaskMode ? null : eventId, ideaId: linkedIdea?.id ?? null, title, dueDate, status: "Open", priority: "onTrack", createdAt: now, updatedAt: now };
      const event: PlannerEvent | null = eventId ? { ownerId, id: eventId, todoId, ideaId: linkedIdea?.id ?? null, title, scheduledDate: dueDate, scheduledTime: null, description: title, priority: "onTrack", createdAt: now, origin: "task-deadline" } : null;
      if (cloudTaskMode) {
        if (!await createCloudTodo(todo)) return { ok: false, message: "The To-do could not be saved. Review the error and try again." };
      } else {
        if (!persistPlanner({ todos: [todo, ...plannerData.todos], events: event ? [...plannerData.events, event] : plannerData.events })) {
          return { ok: false, message: "The To-do could not be saved. Check browser storage and try again." };
        }
      }
      if (!cloudTaskMode) window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, { detail: { record: todo, createdAt: now } }));
      if (dueDate) {
        const due = dateFromInput(dueDate);
        setSelectedCalendarDate(dueDate);
        setCalendarCursor(new Date(due.getFullYear(), due.getMonth(), 1));
      }
      return { ok: true, message: dueDate ? tx("planner.addedBoth", { title, date: formatScheduleDate(dueDate) }) : tx("planner.added", { title }) };
    }

    if (action.action === "set_follow_up") {
      if (scope === "workspace-notes") return { ok: false, message: "Workspace Notes cannot be edited from this panel; the follow-up remains a suggestion." };
      if (ideasIncomplete) return { ok: false, message: "Notes are read-only because some saved records could not be verified." };
      const target = ideas.find(item => item.id === action.noteId);
      if (!target || !action.content?.trim()) return { ok: false, message: "That note is no longer available in this context. Reload the Notes view." };
      if (target.nextStep?.trim() === action.content.trim()) return { ok: true, message: "This follow-up is already saved to the note." };
      const now = new Date().toISOString();
      const next = ideas.map(item => item.id === target.id ? { ...item, nextStep: action.content!.trim(), updatedAt: now } : item);
      return await persistIdeas(next)
        ? { ok: true, message: "The follow-up was saved to the note." }
        : { ok: false, message: "The follow-up could not be saved. Check browser storage and try again." };
    }

    if (action.action === "save_summary") {
      if (!action.content?.trim()) return { ok: false, message: "The suggested summary is empty." };
      if (ideasIncomplete) return { ok: false, message: "Notes are read-only because some saved records could not be verified." };
      if (ideas.some(item => item.type === "Quick Note" && item.text.trim() === action.content!.trim())) return { ok: true, message: "An identical summary is already saved as a Quick Note." };
      const now = new Date();
      const record: IdeaRecord = { id: crypto.randomUUID(), text: action.content.trim(), createdAt: now.toISOString(), status: "Saved", type: "Quick Note" };
      if (!await persistIdeas([record, ...ideas])) return { ok: false, message: "The summary could not be saved. Check browser storage and try again." };
      if (view === "inbox") setSelectedNoteDate(toDateInputValue(now));
      return { ok: true, message: "The summary was saved as a new Quick Note. The source notes were left unchanged." };
    }

    return { ok: false, message: "Use the suggested question in the message box, then send it when ready." };
  }

  async function confirmAIPlannerChange(change: PlannerChange, conversationId: string): Promise<string | null> {
    if (cloudTaskMode) {
      if (!workflowOwnerId || workflowAccount.status !== "ready" || taskCloud.ownerId !== workflowOwnerId
        || calendarCloud.ownerId !== workflowOwnerId) return "Your signed-in account is still being verified. No change was saved.";
      if (change.action !== "create_task" && change.action !== "create_calendar_event") {
        return "Confirmed cloud edits and deletions should be made from the current task or Calendar controls.";
      }
      const fingerprint = JSON.stringify([workflowOwnerId, conversationId, change]);
      const applied = applyPlannerChange({ todos: visibleTodos, events: calendarEvents }, change, {
        now: new Date().toISOString(), ownerId: workflowOwnerId, conversationId, createId: () => crypto.randomUUID(),
      });
      if (!applied.ok) return applied.error;
      if (!applied.changed || !applied.createdTodo) return "There is no change to save.";
      if (change.action === "create_task") {
        const task = await createCloudTodo(applied.createdTodo as PlannerTodo);
        if (!task) return "The To-do could not be confirmed. Review the save message and try again.";
        if (applied.selectedDate) {
          const selectedDate = dateFromInput(applied.selectedDate);
          setSelectedCalendarDate(applied.selectedDate);
          setCalendarCursor(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
        }
        return null;
      }
      let pending = pendingAIPlannerCreateRef.current;
      if (pending && pending.ownerId !== workflowOwnerId) { pendingAIPlannerCreateRef.current = null; pending = null; }
      if (pending && pending.fingerprint !== fingerprint) return "A previous AI Partner save was only partly confirmed. Retry that unchanged suggestion first.";
      if (!pending) {
        const event = applied.planner.events.find(item => !calendarEvents.some(current => current.id === item.id));
        if (!event) return "The proposed Calendar event could not be prepared.";
        pending = {
          ownerId: workflowOwnerId, fingerprint, eventId: event.id, task: applied.createdTodo as PlannerTodo,
          event: {
            title: event.title, description: event.description ?? event.title, scheduledDate: event.scheduledDate,
            scheduledTime: event.scheduledTime, priority: getTaskPriority(event.priority),
            timezoneName: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } })(),
            ideaId: event.ideaId, taskId: applied.createdTodo.id,
          },
        };
        pendingAIPlannerCreateRef.current = pending;
      }
      const savedTask = pending.task.version ? pending.task : await createCloudTodo(pending.task);
      if (!savedTask) return "The linked To-do was not confirmed. Review the save message and try again.";
      pending.task = savedTask;
      pending.event = { ...pending.event, taskId: savedTask.id };
      try {
        await calendarCloud.create(pending.eventId, pending.event);
      } catch (error) {
        if (error instanceof CalendarClientError && error.status === 409) void calendarCloud.reload();
        return "The linked To-do was saved, but the Calendar event was not confirmed. Retry this same suggestion; it will reuse the same event.";
      }
      pendingAIPlannerCreateRef.current = null;
      if (applied.selectedDate) {
        const selectedDate = dateFromInput(applied.selectedDate);
        setSelectedCalendarDate(applied.selectedDate);
        setCalendarCursor(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
      }
      return null;
    }
    const applied = applyPlannerChange(plannerData, change, {
      now: new Date().toISOString(),
      ownerId: workflowOwnerId ?? undefined,
      conversationId,
      createId: () => crypto.randomUUID(),
    });
    if (!applied.ok) return applied.error;
    if (!applied.changed) return "There is no change to save.";
    if (!persistPlanner(applied.planner)) return "The change could not be saved. Check browser storage and try again.";
    if (applied.createdTodo) {
      window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, {
        detail: { record: applied.createdTodo, createdAt: applied.createdTodo.createdAt ?? new Date().toISOString() },
      }));
    }
    if (applied.selectedDate) {
      const selectedDate = dateFromInput(applied.selectedDate);
      setSelectedCalendarDate(applied.selectedDate);
      setCalendarCursor(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
    }
    return null;
  }

  async function linkSelectedTaskToDocument() {
    const source = linkDocumentDraft?.sourceDocument;
    const task = visibleTodos.find(item => item.id === linkExistingTodoId);
    if (!source || !task) return;
    if (task.sourceDocumentId === source.id) {
      setPlannerNotice("This To-do is already linked to the selected document.");
      return;
    }
    if (task.sourceDocumentId) {
      setPlannerNotice("This To-do is already linked to another document. Review it in Files before changing its source.");
      return;
    }
    if (cloudTaskMode) {
      if (!await updateCloudTodo(task, { sourceDocumentId: source.id })) return;
      setPlannerNotice(tx("planner.linked", { title: task.title, source: source.title }));
      clearTodoDraftHandoff();
      setLinkDocumentDraft(null);
      setLinkExistingTodoId("");
      return;
    }
    const todos = plannerData.todos.map(item => item.id === task.id
      ? { ...item, sourceDocumentId: source.id, sourceDocumentTitle: undefined }
      : item);
    const events = plannerData.events.map(item => item.id === task.eventId || item.todoId === task.id
      ? { ...item, sourceDocumentId: source.id, sourceDocumentTitle: undefined }
      : item);
    if (persistPlanner({ todos, events })) {
      setPlannerNotice(tx("planner.linkedLocal", { title: task.title, source: source.title }));
      clearTodoDraftHandoff();
      setLinkDocumentDraft(null);
      setLinkExistingTodoId("");
    }
  }

  function resetCalendarEventForm() {
    setEventTitleState("");
    setEventDescriptionState("");
    setEventDateState(selectedCalendarDate || toDateInputValue(new Date()));
    setEventTimeState("");
    setEventReminderAtState("");
    setEventCreateLinkedTask(true);
    setEventLinkedTaskIdState("");
    setEventSourceDocumentState(null);
    setEventIdeaIdState("");
    setCalendarDraftOverride(null);
    setEditingCalendarEvent(null);
    setCalendarFormOpen(false);
    setEventDraftScopeKey(plannerScopeKey);
    setNewEventPriority("onTrack");
    clearCalendarDraftHandoff();
  }

  function beginEditCalendarEvent(event: PlannerEvent) {
    if (!event.cloudBacked || !event.version) return;
    setCalendarFormOpen(true);
    setEditingCalendarEvent({ id: event.id, scopeKey: plannerScopeKey ?? "", version: event.version });
    setEventDraftScopeKey(plannerScopeKey);
    setEventTitleState(event.title);
    setEventDescriptionState(event.description);
    setEventDateState(event.scheduledDate);
    setEventTimeState(event.scheduledTime ?? "");
    setEventReminderAtState("");
    setEventSourceDocumentState(null);
    setEventIdeaIdState(event.ideaId ?? "");
    setNewEventPriority(getTaskPriority(event.priority));
    setCalendarDraftOverride(null);
    setSelectedCalendarDate(event.scheduledDate);
    const date = dateFromInput(event.scheduledDate);
    setCalendarCursor(new Date(date.getFullYear(), date.getMonth(), 1));
  }

  async function addCalendarEvent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!eventTitle.trim() || !eventDate) return;
    const editing = editingCalendarEvent?.scopeKey === plannerScopeKey ? editingCalendarEvent : null;
    if (editingCalendarEvent && !editing) {
      setPlannerNotice("Your signed-in account changed. Close this draft and review the current Calendar.");
      setEditingCalendarEvent(null);
      return;
    }
    const reminderDate = eventReminderAt ? new Date(eventReminderAt) : null;
    if (!editing && eventReminderAt && !eventCreateLinkedTask) {
      setReminderError("Calendar reminders are kept on a linked To-do. Add the linked To-do or clear the reminder.");
      return;
    }
    if (!editing && eventReminderAt && !isFutureReminderTime(eventReminderAt)) {
      setReminderError("Choose a reminder time in the future.");
      return;
    }
    const titleKey = eventTitle.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    if (!editing && eventSourceDocument && plannerData.events.some(item => item.sourceDocumentId === eventSourceDocument.id && item.title.trim().replace(/\s+/g, " ").toLocaleLowerCase() === titleKey)) {
      setPlannerNotice("A matching Calendar entry from this document already exists. Review it before adding another.");
      return;
    }
    setReminderError("");
    const now = new Date().toISOString();
    const ownerId = workflowAccount.status === "ready" ? workflowAccount.userId ?? undefined : undefined;
    const description = eventDescription.trim() || eventTitle.trim();

    if (cloudTaskMode) {
      if (!ownerId || calendarCloud.ownerId !== ownerId || taskCloud.ownerId !== ownerId) {
        setPlannerNotice("Your signed-in account is still being verified. The Calendar event was not saved.");
        return;
      }
      if (editing) {
        const current = calendarCloud.events.find(item => item.id === editing.id);
        if (!current || current.version !== editing.version) {
          setPlannerNotice("This Calendar event changed or is no longer available. Reload Calendar and review the latest event.");
          void calendarCloud.reload();
          return;
        }
        try {
          const changes: CalendarEventChanges = {
            title: eventTitle.trim(), description, priority: eventPriority, ideaId: eventIdeaId || null,
          };
          if (eventDate !== current.scheduledDate || (eventTime || null) !== current.scheduledTime) {
            changes.scheduledDate = eventDate;
            changes.scheduledTime = eventTime || null;
            changes.timezoneName = current.timezoneName || (() => {
              try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; }
              catch { return null; }
            })();
          }
          await calendarCloud.update(current.id, current.version, changes);
          setSelectedCalendarDate(eventDate);
          resetCalendarEventForm();
          setPlannerNotice("The Calendar event was updated in your signed-in account. Its linked To-do and reminder remain separate.");
        } catch (error) {
          if (error instanceof CalendarClientError && error.status === 409) void calendarCloud.reload();
          setPlannerNotice(error instanceof Error ? error.message : "The Calendar update could not be confirmed.");
        }
        return;
      }

      if (calendarEvents.some(item => item.origin === "calendar"
        && item.title.trim().replace(/\s+/g, " ").toLocaleLowerCase() === titleKey
        && item.scheduledDate === eventDate && item.scheduledTime === (eventTime || null))) {
        setPlannerNotice("A matching Calendar entry already exists at that date and time. Review it before adding another.");
        return;
      }
      const fingerprint = JSON.stringify([
        ownerId, eventTitle.trim(), description, eventDate, eventTime || null,
        eventReminderAt || null, eventPriority, eventIdeaId || null, eventCreateLinkedTask, eventLinkedTaskId || null,
      ]);
      let pending = pendingCalendarCreateRef.current;
      if (pending && pending.ownerId !== ownerId) {
        pendingCalendarCreateRef.current = null;
        pending = null;
      }
      if (pending && pending.fingerprint !== fingerprint) {
        setPlannerNotice("A previous Calendar save was only partly confirmed. Retry the unchanged event first; its saved To-do is being preserved.");
        return;
      }
      if (!pending) {
        pending = { ownerId, fingerprint, eventId: crypto.randomUUID() };
        pendingCalendarCreateRef.current = pending;
      }
      let linkedTask = pending.task;
      if (eventCreateLinkedTask && !linkedTask) {
        const todo: PlannerTodo = {
          ownerId,
          id: crypto.randomUUID(),
          eventId: null,
          ideaId: eventIdeaId || null,
          title: eventTitle.trim(),
          description: eventDescription.trim(),
          dueDate: eventDate,
          status: "Open",
          priority: eventPriority,
          createdAt: now,
          updatedAt: now,
          remindAt: reminderDate?.toISOString(),
        };
        linkedTask = await createCloudTodo(todo) ?? undefined;
        if (!linkedTask) return;
        pending.task = linkedTask;
      } else if (!eventCreateLinkedTask && eventLinkedTaskId && !linkedTask) {
        linkedTask = visibleTodos.find(todo => todo.id === eventLinkedTaskId);
        if (!linkedTask || linkedTask.ownerId !== ownerId) {
          setPlannerNotice("That To-do is not available in the current account. Reload Calendar and choose again.");
          return;
        }
        pending.task = linkedTask;
      }
      const timezoneName = (() => {
        try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; }
        catch { return null; }
      })();
      const cloudEvent: CalendarEventWrite = {
        title: eventTitle.trim(),
        description,
        scheduledDate: eventDate,
        scheduledTime: eventTime || null,
        priority: eventPriority,
        timezoneName,
        ideaId: eventIdeaId || null,
        taskId: linkedTask?.id ?? null,
        sourceDocumentId: eventSourceDocument?.id ?? null,
      };
      try {
        await calendarCloud.create(pending.eventId, cloudEvent);
        pendingCalendarCreateRef.current = null;
        setSelectedCalendarDate(eventDate);
        const date = dateFromInput(eventDate);
        setCalendarCursor(new Date(date.getFullYear(), date.getMonth(), 1));
        resetCalendarEventForm();
        setPlannerNotice(linkedTask ? "The Calendar event and linked To-do were saved to your signed-in account." : "The Calendar event was saved to your signed-in account.");
      } catch (error) {
        setPlannerNotice("The linked To-do was saved, but Calendar did not confirm the event. Retry the unchanged form; the same event ID will be reused.");
        if (error instanceof CalendarClientError && error.status === 409) void calendarCloud.reload();
      }
      return;
    }

    const eventId = crypto.randomUUID();
    const todoId = eventCreateLinkedTask ? crypto.randomUUID() : eventLinkedTaskId || null;
    const createdTodo: PlannerTodo | null = eventCreateLinkedTask ? { ownerId, id: todoId!, eventId, ideaId: eventIdeaId || null, title: eventTitle.trim(), description: eventDescription.trim(), dueDate: eventDate, status: "Open", priority: eventPriority, createdAt: now, remindAt: reminderDate?.toISOString(), sourceDocumentId: eventSourceDocument?.id } : null;
    const linkedTodo = createdTodo ?? (eventLinkedTaskId ? plannerData.todos.find(todo => todo.id === eventLinkedTaskId && (!todo.ownerId || todo.ownerId === ownerId)) ?? null : null);
    const calendarEvent: PlannerEvent = { ownerId, id: eventId, todoId: linkedTodo?.id ?? null, ideaId: eventIdeaId || null, title: eventTitle.trim(), scheduledDate: eventDate, scheduledTime: eventTime || null, description, priority: eventPriority, createdAt: now, origin: "calendar", sourceDocumentId: eventSourceDocument?.id };
    if (persistPlanner({ events: [...plannerData.events, calendarEvent], todos: createdTodo ? [...plannerData.todos, createdTodo] : plannerData.todos })) {
      setSelectedCalendarDate(eventDate);
      const date = dateFromInput(eventDate);
      setCalendarCursor(new Date(date.getFullYear(), date.getMonth(), 1));
      if (createdTodo) window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, { detail: { record: createdTodo, createdAt: now } }));
      resetCalendarEventForm();
      setPlannerNotice(linkedTodo ? "The Calendar event was saved in this browser and linked to its To-do." : "The Calendar event was saved in this browser.");
    }
  }

  async function addTodo(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plannerScopeKey || (!todoDraftBelongsToScope && !resumedTodoTitle) || !todoTitle.trim()) return;
    const titleKey = todoTitle.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    if (todoSourceDocument && visibleTodos.some(item => item.sourceDocumentId === todoSourceDocument.id && item.title.trim().replace(/\s+/g, " ").toLocaleLowerCase() === titleKey)) {
      setPlannerNotice("A matching To-do from this document already exists. Review it before adding another.");
      return;
    }
    const reminderDate = todoReminderAt ? new Date(todoReminderAt) : null;
    if (todoReminderAt && !isFutureReminderTime(todoReminderAt)) {
      setReminderError("Choose a reminder time in the future.");
      return;
    }
    setReminderError("");
    const now = new Date().toISOString();
    const todoId = crypto.randomUUID();
    const eventId = todoDueDate ? crypto.randomUUID() : null;
    const ownerId = workflowAccount.status === "ready" ? workflowAccount.userId ?? undefined : undefined;
    const hasDraftOrigin = workflowAccount.status === "ready" && workflowAccount.userId === draftOrigin?.ownerId;
    const todo: PlannerTodo = { ownerId, originConversationId: hasDraftOrigin ? draftOrigin?.conversationId : undefined, id: todoId, eventId: cloudTaskMode ? null : eventId, ideaId: todoIdeaId || null, title: todoTitle.trim(), description: todoDescription.trim(), dueDate: todoDueDate, status: "Open", priority: todoPriority, createdAt: now, updatedAt: now, remindAt: reminderDate?.toISOString(), sourceDocumentId: todoSourceDocument?.id };
    const calendarEvent: PlannerEvent | null = eventId ? { ownerId, id: eventId, todoId, ideaId: todoIdeaId || null, title: todo.title, scheduledDate: todoDueDate, scheduledTime: null, description: todo.description || todo.title, priority: todoPriority, createdAt: now, origin: "task-deadline", sourceDocumentId: todoSourceDocument?.id } : null;
    const nextPlanner: PlannerData = {
      todos: [todo, ...plannerData.todos],
      events: calendarEvent ? [...plannerData.events, calendarEvent] : plannerData.events,
    };
    const savedTodo = cloudTaskMode ? await createCloudTodo(todo) : persistPlanner(nextPlanner) ? todo : null;
    if (savedTodo) {
      if (!cloudTaskMode) window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, { detail: { record: savedTodo, createdAt: now } }));
      if (todoDueDate) {
        const dueDate = dateFromInput(todoDueDate);
        setSelectedCalendarDate(todoDueDate);
        setCalendarCursor(new Date(dueDate.getFullYear(), dueDate.getMonth(), 1));
      }
      setTodoTitle(""); setTodoDescription(""); setTodoSourceDocument(null); setDraftOrigin(null); setTodoDueDate(""); setTodoReminderAt(""); setTodoIdeaId(""); setNewTodoPriority("onTrack");
      clearTodoDraftHandoff();
      setPlannerNotice(calendarEvent
        ? reminderDate ? tx("planner.addedBothReminder", { title: todo.title, date: formatScheduleDate(todoDueDate), reminder: formatDate(reminderDate.toISOString()) }) : tx("planner.addedBoth", { title: todo.title, date: formatScheduleDate(todoDueDate) })
        : reminderDate ? tx("planner.addedReminder", { title: todo.title, reminder: formatDate(reminderDate.toISOString()) }) : tx("planner.addedNoDate", { title: todo.title }));
    }
  }

  function beginEditTodo(todo: PlannerTodo) {
    setEditingTodoId(todo.id);
    setEditingTodoOwnerKey(plannerScopeKey);
    setEditTodoTitle(todo.title);
    setEditTodoDescription(todo.description ?? "");
    setEditTodoDueDate(todo.dueDate);
    setEditTodoReminderAt(todo.remindAt ? toDateTimeLocalValue(new Date(todo.remindAt)) : "");
    setPlannerNotice("");
  }

  async function saveTodoEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const todo = visibleTodos.find(item => item.id === editingTodoId);
    if (!todo || !editTodoTitle.trim()) return;
    const reminder = editTodoReminderAt ? new Date(editTodoReminderAt) : null;
    if (reminder && !isFutureReminderTime(editTodoReminderAt)) {
      setPlannerNotice("Choose a reminder time in the future.");
      return;
    }
    const title = editTodoTitle.trim();
    const description = editTodoDescription.trim();
    const remindAt = reminder?.toISOString() ?? null;
    if (cloudTaskMode) {
      const updated = await updateCloudTodo(todo, {
        title, description, dueDate: editTodoDueDate || null, remindAt,
        remindedAt: null, reminderPending: false,
      });
      if (!updated) return;
    } else {
      const updated = { ...todo, title, description, dueDate: editTodoDueDate, remindAt: remindAt ?? undefined, remindedAt: undefined, reminderPending: false, updatedAt: new Date().toISOString() };
      if (!persistPlanner({ events: plannerData.events, todos: plannerData.todos.map(item => item.id === todo.id ? updated : item) })) return;
    }
    setEditingTodoId(null);
    setPlannerNotice(tx("planner.updated", { title }));
  }

  async function enableBrowserNotifications() {
    if (!("Notification" in window)) return;
    try {
      await Notification.requestPermission();
    } catch {
      // The snapshot remains the browser's current permission state.
    }
    window.dispatchEvent(new Event("aiask:notification-permission-change"));
  }

  function dismissReminder() {
    activeBrowserNotificationRef.current?.close();
    activeBrowserNotificationRef.current = null;
    setActiveReminderId(null);
    setActiveReminderOwnerKey(null);
    setReminderError("");
  }

  function startReminder() {
    if (!activeReminder) return;
    const nextPlanner: PlannerData = { ...plannerData, todos: plannerData.todos.map(todo => todo.id === activeReminder.id ? { ...todo, reminderPending: false } : todo) };
    persistPlanner(nextPlanner);
    dismissReminder();
    setView("todos");
  }

  function rescheduleLocalReminder(date: Date) {
    if (!activeReminder) return;
    const remindAt = date.toISOString();
    const todos = plannerData.todos.map(todo => todo.id === activeReminder.id
      ? { ...todo, remindAt, remindedAt: undefined, reminderPending: false } : todo);
    if (persistPlanner({ ...plannerData, todos })) {
      setPlannerNotice(tx("planner.reminderMoved", { title: activeReminder.title, date: formatDate(remindAt) }));
      dismissReminder();
    }
  }

  async function deleteCalendarEvent(eventId: string) {
    const event = calendarEvents.find(item => item.id === eventId);
    if (!event) return;
    if (event.origin === "task-deadline") {
      const todo = visibleTodos.find(item => item.id === event.todoId || item.id === event.cloudTaskId);
      if (!todo) return;
      if (cloudTaskMode) {
        await updateCloudTodo(todo, { dueDate: null });
      } else {
        persistPlanner({
          events: plannerData.events.filter(item => item.id !== eventId),
          todos: plannerData.todos.map(item => item.id === todo.id ? { ...item, dueDate: "", eventId: null } : item),
        });
      }
      return;
    }
    if (cloudTaskMode && event.cloudBacked && event.version) {
      try {
        await calendarCloud.remove(event.id, event.version);
        setPlannerNotice("The Calendar event was deleted. Its linked To-do was kept.");
      } catch (error) {
        if (error instanceof CalendarClientError && error.status === 409) void calendarCloud.reload();
        setPlannerNotice(error instanceof Error ? error.message : "The Calendar event could not be deleted.");
      }
      return;
    }
    if (event.cloudTaskId) return;
    persistPlanner({
      events: plannerData.events.filter(item => item.id !== eventId),
      todos: plannerData.todos.filter(todo => todo.id !== event.todoId && todo.eventId !== eventId),
    });
  }

  async function deleteTodo(todoId: string) {
    const todo = visibleTodos.find(item => item.id === todoId);
    if (cloudTaskMode) {
      if (!todo || !await deleteCloudTodo(todo)) return;
      if (activeReminderId === todoId) dismissReminder();
      if (editingTodoId === todoId) setEditingTodoId(null);
      return;
    }
    persistPlanner({
      todos: plannerData.todos.filter(item => item.id !== todoId),
      events: plannerData.events.filter(event => event.id !== todo?.eventId && event.todoId !== todoId),
    });
    if (activeReminderId === todoId) dismissReminder();
  }

  function changeCalendarMonth(offset: number) {
    const nextMonth = moveCalendarMonth(calendarCursor, offset);
    selectCalendarDay(toDateInputValue(nextMonth));
  }

  function selectCalendarDay(dateKey: string) {
    const selection = selectCalendarDate(dateKey);
    if (!selection) return;
    setSelectedCalendarDate(selection.selectedDate);
    setCalendarCursor(selection.calendarCursor);
    updateCalendarEventDraft("date", selection.eventDraftDate);
  }

  function handleCalendarDayKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, dateKey: string) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const nextDate = shiftCalendarDate(dateKey, offset);
    if (!nextDate) return;
    selectCalendarDay(nextDate);
    window.requestAnimationFrame(() => document.getElementById(`calendar-day-${nextDate}`)?.focus());
  }

  function openCalendarEventForm() {
    if (editingCalendarEvent?.scopeKey === plannerScopeKey) {
      setPlannerNotice("Finish or cancel the current Calendar edit before adding another event.");
      return;
    }
    setCalendarFormOpen(true);
    updateCalendarEventDraft("date", selectedCalendarDate);
    window.requestAnimationFrame(() => {
      const input = document.getElementById("event-title");
      input?.scrollIntoView({ behavior: "smooth", block: "center" });
      input?.focus();
    });
  }

  function quickAddCalendarTask() {
    beginTodoDraftForCurrentScope();
    setTodoDueDate(selectedCalendarDate);
    setView("todos");
  }

  async function togglePlannerTodo(todoId: string) {
    const currentTodo = visibleTodos.find(todo => todo.id === todoId);
    if (cloudTaskMode) {
      if (!currentTodo) return;
      const completing = currentTodo.status !== "Done";
      if (await updateCloudTodo(currentTodo, { status: completing ? "done" : "open", ...(completing ? { reminderPending: false } : {}) })) {
        if (completing && activeReminderId === todoId) dismissReminder();
      }
      return;
    }
    const now = new Date().toISOString();
    const nextPlanner: PlannerData = { ...plannerData, todos: plannerData.todos.map(todo => todo.id === todoId ? { ...todo, status: todo.status === "Done" ? "Open" : "Done", completedAt: todo.status === "Done" ? undefined : now, updatedAt: now, reminderPending: todo.status === "Done" ? todo.reminderPending : false } : todo) };
    persistPlanner(nextPlanner);
    if (currentTodo?.status === "Open" && activeReminderId === todoId) dismissReminder();
  }

  async function setTodoPriority(todoId: string, priority: TaskPriority) {
    const todo = visibleTodos.find(item => item.id === todoId);
    if (cloudTaskMode) {
      if (todo && todo.priority !== priority) await updateCloudTodo(todo, { priority });
      return;
    }
    const now = new Date().toISOString();
    const nextPlanner: PlannerData = {
      todos: plannerData.todos.map(item => item.id === todoId && item.priority !== priority ? { ...item, priority, updatedAt: now } : item),
      events: plannerData.events.map(event => event.todoId === todoId || event.id === todo?.eventId ? { ...event, priority } : event),
    };
    persistPlanner(nextPlanner);
  }

  async function setEventPriority(eventId: string, priority: TaskPriority) {
    const calendarEvent = calendarEvents.find(item => item.id === eventId);
    if (!calendarEvent) return;
    const linkedTodo = visibleTodos.find(todo => todo.id === calendarEvent.todoId || todo.eventId === eventId || todo.id === calendarEvent.cloudTaskId) ?? null;
    if (cloudTaskMode && calendarEvent.cloudBacked && calendarEvent.version) {
      try {
        await calendarCloud.update(calendarEvent.id, calendarEvent.version, { priority });
      } catch (error) {
        if (error instanceof CalendarClientError && error.status === 409) void calendarCloud.reload();
        setPlannerNotice(error instanceof Error ? error.message : "The Calendar priority could not be saved.");
      }
      return;
    }
    if (cloudTaskMode && linkedTodo) {
      await updateCloudTodo(linkedTodo, { priority });
      return;
    }
    const now = new Date().toISOString();
    const nextPlanner: PlannerData = {
      events: plannerData.events.map(event => event.id === eventId ? { ...event, priority } : event),
      todos: linkedTodo ? plannerData.todos.map(todo => todo.id === linkedTodo.id && todo.priority !== priority ? { ...todo, priority, updatedAt: now } : todo) : plannerData.todos,
    };
    persistPlanner(nextPlanner);
  }

  function closeCapture() {
    if (captureLock.current) return;
    if (!editingIdeaId && (homeIdea.trim() || photo) && !window.confirm(tx("notes.discard"))) return;
    if (!editingIdeaId) { setHomeIdea(""); setHomeIdeaSaved(false); setPhotoDraft(undefined); }
    if (workflowOwnerId && view === "home" && searchParams.get("capture") === "1") router.replace("/home");
    setCaptureOpen(false);
    setDocumentSaved(false);
    setIdea("");
    setIdeaTypeDraft("Quick Note");
    setEditingIdeaId(null);
  }

  async function saveEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingIdeaId || !idea.trim()) return;
    const next = ideas.map(item => item.id === editingIdeaId ? { ...item, text: idea.trim(), type: ideaTypeDraft, updatedAt: new Date().toISOString() } : item);
    if (await persistIdeas(next)) { setSelectedIdea(next.find(item => item.id === editingIdeaId) ?? null); closeCapture(); }
  }

  function openEditor(item: IdeaRecord) { setIdea(item.text); setIdeaTypeDraft(noteType(item)); setEditingIdeaId(item.id); setDocumentSaved(false); setCaptureOpen(true); }
  async function changeIdeaType(item: IdeaRecord, type: NoteType) {
    if (noteType(item) === type) return;
    const next = ideas.map(record => record.id === item.id ? { ...record, type } : record);
    if (await persistIdeas(next)) setSelectedIdea(next.find(record => record.id === item.id) ?? null);
  }
  function prepareTodoFromNote(item: IdeaRecord) {
    beginTodoDraftForCurrentScope();
    setTodoTitle(workflowTitleFromNote(item));
    setTodoIdeaId(item.id);
    setSelectedIdea(null);
    setPlannerNotice("Review this draft and add it to To-do when ready. No task has been created yet.");
    setView("todos");
  }

  async function addNoteToTodo(item: IdeaRecord) {
    setOpenIdeaMenuId(null);
    const title = workflowTitleFromNote(item);
    if (!title) {
      setNoteWorkflowNotice({ message: "This note needs a title before it can become a To-do.", error: true });
      return;
    }
    const normalizedTitle = title.replace(/\s+/g, " ").toLocaleLowerCase();
    const existing = visibleTodos.find(todo => todo.status === "Open" && todo.ideaId === item.id
      && todo.title.trim().replace(/\s+/g, " ").toLocaleLowerCase() === normalizedTitle);
    if (existing) {
      setNoteWorkflowNotice({ message: tx("planner.alreadyLinked", { title: existing.title }) });
      return;
    }

    const now = new Date().toISOString();
    const todo: PlannerTodo = {
      ownerId: workflowOwnerId ?? undefined,
      id: crypto.randomUUID(),
      ideaId: item.id,
      eventId: null,
      title,
      dueDate: "",
      status: "Open",
      priority: "onTrack",
      createdAt: now,
      updatedAt: now,
    };
    let savedTodo: PlannerTodo | null = null;
    if (cloudTaskMode) savedTodo = await createCloudTodo(todo);
    else if (persistPlanner({ ...plannerData, todos: [todo, ...plannerData.todos] })) savedTodo = todo;
    if (!savedTodo) {
      setNoteWorkflowNotice({ message: cloudTaskMode
        ? "This To-do could not be saved to your cloud account. Review the error and try again."
        : "This To-do could not be saved. Check browser storage and try again.", error: true });
      return;
    }
    if (!cloudTaskMode) window.dispatchEvent(new CustomEvent(TASK_CREATED_EVENT, { detail: { record: savedTodo, createdAt: now } }));
    setNoteWorkflowNotice({ message: tx("planner.addedFromNote", { title }), undoTodoId: savedTodo.id });
  }

  async function undoNoteToDo() {
    const todoId = noteWorkflowNotice?.undoTodoId;
    if (!todoId) return;
    const linkedTodo = visibleTodos.find(todo => todo.id === todoId);
    if (!linkedTodo) { setNoteWorkflowNotice(null); return; }
    if (cloudTaskMode) {
      if (await deleteCloudTodo(linkedTodo)) setNoteWorkflowNotice({ message: "The To-do was removed." });
      return;
    }
    const nextPlanner = {
      todos: plannerData.todos.filter(todo => todo.id !== todoId),
      events: plannerData.events.filter(event => event.todoId !== todoId && event.id !== linkedTodo.eventId),
    };
    if (persistPlanner(nextPlanner)) setNoteWorkflowNotice({ message: "The To-do was removed." });
    else setNoteWorkflowNotice({ message: "The To-do could not be undone. Check browser storage and try again.", error: true });
  }

  function scheduleNoteInCalendar(item: IdeaRecord) {
    const title = workflowTitleFromNote(item);
    if (!title) {
      setOpenIdeaMenuId(null);
      setNoteWorkflowNotice({ message: "This note needs a title before it can be scheduled.", error: true });
      return;
    }
    const date = eventDate || toDateInputValue(new Date());
    setEventTitleState(title);
    setEventIdeaIdState(item.id);
    setEventDateState(date);
    setEventTimeState("");
    setNewEventPriority("onTrack");
    setSelectedCalendarDate(date);
    const calendarDate = dateFromInput(date);
    setCalendarCursor(new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1));
    setPlannerNotice(tx("planner.reviewTime", { title }));
    setOpenIdeaMenuId(null);
    setView("calendar");
  }
  function formatDate(date: string) { return new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(date)); }
  function formatScheduleDate(date: string) { return new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "long" }).format(new Date(`${date}T00:00:00`)); }

  const quickCapture = <form className="idea-quick-capture" onSubmit={event => captureFromHome(event, "Quick Note")}>
          <div className="idea-quick-capture-heading">
            <button type="button" className="quick-capture-icon" aria-label={captureText("focus")} onClick={() => homeIdeaInputRef.current?.focus()}><Plus size={15}/></button>
            <div><b id="capture-title">{ui("capture")}</b></div>
          </div>
          <label className="sr-only" htmlFor="idea-inbox-capture">{captureText("label")}</label>
          <textarea ref={homeIdeaInputRef} id="idea-inbox-capture" disabled={ideasSaving || uploading || !!photo?.saved} value={homeIdea} onChange={event => { setHomeIdea(event.target.value); setHomeIdeaSaved(false); setDocumentSaved(false); }} placeholder={captureText("placeholder")} rows={2}/>
          {photo?.document ? <div className="note-photo">
            <span>{photo.file.name} · {Math.ceil(photo.file.size / 1024)} KB</span>
            <button type="button" disabled={uploading} onClick={() => { setPhotoDraft(undefined); setStorageError(""); }}>{captureText("removeFile")}</button>
          </div> : workflowOwnerId ? <PhotoPicker key={workflowOwnerId} file={photo?.file} busy={ideasSaving || uploading}
            onDocument={file => {
              setPhotoDraft({ owner: workflowOwnerId, file, document: true, id: crypto.randomUUID() });
              setHomeIdeaSaved(false);
              setDocumentSaved(false);
              setStorageError("");
            }}
            onChange={file => {
              if (photo?.saved) setHomeIdea("");
              setPhotoDraft(file ? { owner: workflowOwnerId, file, id: crypto.randomUUID() } : undefined);
              setHomeIdeaSaved(false); setDocumentSaved(false);
              setStorageError("");
            }}/> : <small>{captureText("demo")}</small>}
          {photo?.saved && <small role="status">{captureText(uploading ? "uploadingPhoto" : "retryPhoto")}</small>}
          <div className="idea-quick-capture-footer">
            <span>{ui(photo?.document ? "documentsTitle" : "inboxTitle")}</span>
            <button className="button button-dark" type="submit" disabled={(!homeIdea.trim() && !photo) || (!photo?.document && (!storageReady || notesReadFailed || ideasIncomplete)) || ideasSaving || uploading}>{captureText(uploading ? "uploading" : ideasSaving ? "saving" : photo?.document ? "saveFile" : photo?.saved ? "retryUpload" : "saveNote")} <ArrowUpRight size={15}/></button>
          </div>
          {captureOpen && storageError && <p role="alert" className="storage-error">{say(storageError)}</p>}
          {captureOpen && homeIdeaSaved && <small role="status">{captureText("noteSaved")}</small>}
          {documentSaved && <small role="status">{captureText("fileSaved")}</small>}
        </form>;

  return <main>
    {!cloudTaskMode && activeReminder && <ReminderBanner key={activeReminder.id} title={activeReminder.title}
      start={startReminder} done={() => { togglePlannerTodo(activeReminder.id); dismissReminder(); }} schedule={rescheduleLocalReminder}/>}

    {!hydrated || (isSupabaseConfigured() && !authReady) ? <div className="wrap auth-gate-loading" role="status">{captureText("checking")}</div> : <>
    {view !== "documents" && !workflowOwnerId && <div className="wrap local-data-notice" role="status"><b>{ui("storage")}</b>
      <span>{ui(workflowAccount.status === "unavailable" ? "storageAuth" : "storageLocal")}</span></div>}
    {(view === "calendar" || view === "todos") && <TaskCreationBridge workspaceData={unifiedData} />}
    {(view === "calendar" || view === "todos") && visibleStorageError && <div className="storage-error" role="alert">{say(visibleStorageError)}</div>}

    {view === "documents" ? <DocumentLibrary key={`${workflowOwnerId ?? workflowAccount.status}:${searchParams.get("captureDocument") === "1" ? "capture" : "library"}`} openCapture={searchParams.get("captureDocument") === "1"} openDocumentId={searchParams.get("documentId") ?? undefined} initialFilter={searchParams.get("files") === "created" ? "created" : "all"} ownerId={workflowOwnerId} authState={workflowAccount.status} onContinueCalendarDraft={draft => {
      clearCalendarDraftHandoff();
      setEventTitleState(draft.title);
      setEventDescriptionState(draft.description);
      setEventSourceDocumentState(draft.sourceDocument);
      setEventDateState("");
      setEventTimeState("");
      setEventReminderAtState("");
      setEventIdeaIdState("");
      setPlannerNotice(tx("planner.reviewEvent", { title: draft.sourceDocument.title }));
      router.push("/?view=calendar");
    }} /> : view === "inbox" ? (
      <section className="idea-box wrap">
        <button className="inbox-back" type="button" onClick={() => { router.push(workflowOwnerId ? "/home" : "/"); setSelectedIdea(null); setOpenIdeaMenuId(null); }}><ArrowLeft size={15}/> {tx("common.home")}</button>

        <div className="notes-page-heading"><div><span className="section-kicker">{tx("notes.kicker")}</span><h1>{tx("notes.title")}</h1><p>{tx("notes.lead")}</p></div>{storageReady && !notesReadFailed && <span className="idea-inbox-count">{tx("notes.records", { count: ideas.length })}</span>}</div>
        {workflowAccount.status === "ready" && <div className={`notes-storage-status${workflowOwnerId ? " cloud" : " demo"}`} role="status"><b>{workflowOwnerId ? tx("notes.cloud") : tx("notes.local")}</b><span>{workflowOwnerId ? tx("notes.cloudHint") : tx("notes.localHint")}</span></div>}
        {workflowOwnerId && storageReady && <NotesMigration userId={workflowOwnerId} onImported={reloadCloudNotes} />}
        {storageError && storageReady && <div className="notes-load-error" role="alert"><span>{say(storageError)}</span>{workflowAccount.status === "unavailable"
          ? <button type="button" onClick={() => router.push("/login?next=%2F%3Fview%3Dinbox")}>{tx("common.signIn")}</button>
          : workflowOwnerId && <button type="button" onClick={() => setNotesReloadKey(value => value + 1)}>{tx("common.retry")}</button>}</div>}
        {noteWorkflowNotice && <div className={`planner-sync-notice note-workflow-notice${noteWorkflowNotice.error ? " error" : ""}`} role={noteWorkflowNotice.error ? "alert" : "status"} aria-live="polite">{noteWorkflowNotice.error ? <X size={15}/> : <Check size={15}/>}<span>{say(noteWorkflowNotice.message)}</span>{noteWorkflowNotice.undoTodoId && <button type="button" className="note-workflow-undo" onClick={undoNoteToDo}>{tx("common.undo")}</button>}<button type="button" onClick={() => setNoteWorkflowNotice(null)} aria-label={tx("common.dismissNotice")}><X size={14}/></button></div>}

        {!captureOpen && quickCapture}
        {photos.failed && <p role="alert">{tx("notes.photosFailed")} <button type="button" onClick={photos.refresh}>{tx("common.retry")}</button></p>}
        {homeIdeaSaved && <div className="idea-capture-confirm" role="status"><Check size={15}/> {tx("notes.saved")}</div>}

        <div className="notes-ai-workbench">
        <section className="idea-inbox-panel" aria-labelledby="idea-inbox-title">
          <header className="idea-inbox-panel-heading">
            <div><span className="section-kicker">{tx("notes.bookKicker")}</span><h2 id="idea-inbox-title">{tx("notes.browse")}</h2></div>
          </header>
          <div className="notes-view-switch" role="tablist" aria-label={tx("notes.view")}>
            <button type="button" role="tab" aria-selected={notesView === "daily"} className={notesView === "daily" ? "selected" : ""} onClick={() => setNotesView("daily")}>{tx("notes.daily")}</button>
            <button type="button" role="tab" aria-selected={notesView === "all"} className={notesView === "all" ? "selected" : ""} onClick={() => setNotesView("all")}>{tx("notes.all")}</button>
          </div>
          {notesView === "daily" && <div className="notes-date-navigation"><button type="button" aria-label={tx("common.previousDay")} onClick={() => setSelectedNoteDate(date => addDays(date, -1))}><ArrowLeft size={14}/></button><label><span className="sr-only">{tx("notes.byDate")}</span><input type="date" value={selectedNoteDate} onChange={event => event.target.value && setSelectedNoteDate(event.target.value)}/></label><button type="button" aria-label={tx("common.nextDay")} onClick={() => setSelectedNoteDate(date => addDays(date, 1))}><ArrowRight size={14}/></button><button type="button" onClick={() => setSelectedNoteDate(toDateInputValue(new Date()))}>{tx("common.today")}</button></div>}
          <div className="idea-inbox-filters notes-type-filters" role="group" aria-label={tx("notes.filterType")}>
            {(["All", "Quick Note", "Idea", "Reflection", "Action Item"] as const).map(filter => <button key={filter} type="button" className={(noteTypeFilter === filter ? "selected" : "")} aria-pressed={noteTypeFilter === filter} onClick={() => setNoteTypeFilter(filter)}>{filter === "Quick Note" ? tx("notes.quickNotes") : filter === "Idea" ? tx("notes.ideas") : filter === "Reflection" ? tx("notes.reflections") : filter === "Action Item" ? tx("notes.actionItems") : say(filter)}{storageReady && !notesReadFailed && <span>{filter === "All" ? ideas.length : ideas.filter(item => noteType(item) === filter).length}</span>}</button>)}
          </div>
          <div className="idea-inbox-filters notes-status-filters" role="group" aria-label={tx("notes.filterProgress")}>
            {ideaInboxFilters.map(filter => <button key={filter} type="button" className={ideaInboxFilter === filter ? "selected" : ""} aria-pressed={ideaInboxFilter === filter} onClick={() => { setIdeaInboxFilter(filter); setOpenIdeaMenuId(null); }}>{filter === "All" ? tx("notes.allProgress") : say(filter)}</button>)}
          </div>

          {!storageReady ? <div className="inbox-loading" role="status">{tx("notes.loading")}</div> : notesReadFailed ? null : visibleInboxIdeas.length === 0 ? (
            <div className="idea-inbox-empty">
              <span className="empty-icon"><Lightbulb size={21}/></span>
              <h2>{ideas.length === 0 ? tx("notes.emptyTitle") : notesView === "daily" ? tx("notes.emptyDay") : tx("notes.emptyFilter")}</h2>
              <p>{ideas.length === 0 ? tx("notes.emptyTitleHint") : notesView === "daily" ? tx("notes.emptyDayHint") : tx("notes.emptyFilterHint")}</p>
            </div>
          ) : (
            <div className="notes-date-groups">
              {inboxNoteGroups.map(([dateKey, group]) => <section className="notes-date-group" key={dateKey} aria-label={new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "full" }).format(dateFromInput(dateKey))}>
                <header className="notes-date-heading"><h3>{new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "full" }).format(dateFromInput(dateKey))}</h3><span>{tx("notes.count", { count: group.length })}</span></header>
                <div className="idea-inbox-list">{group.map(item => {
                const display = ideaTitleAndSummary(item.text);
                const status = item.status ?? "Saved";
                const updatedAt = item.updatedAt ?? item.createdAt;
                const statusClass = status === "In progress" ? "in-progress" : status === "Done" ? "done" : "saved";
                return <article className="idea-inbox-row" key={item.id}>
                  <button className={`idea-inbox-row-open${chatNoteId === item.id ? " chat-selected" : ""}`} type="button" aria-pressed={chatNoteId === item.id} onClick={() => { selectNoteForAIChat(item.id); setOpenIdeaMenuId(null); }} aria-label={tx("notes.selectFor") + " " + display.title}>
                    <BookOpen size={22} strokeWidth={1.8}/>
                    <span className="idea-inbox-row-main">
                      <b>{display.title}</b>
                      <small>{display.summary || tx("notes.noDetails")}</small>
                    <span className="idea-inbox-row-meta"><span className="note-type-pill">{say(noteType(item))}</span><span className={"idea-inbox-status-pill " + statusClass}>{say(status)}</span><time>{tx("notes.created", { date: formatDate(item.createdAt), updated: updatedAt !== item.createdAt ? tx("notes.updated", { date: formatDate(updatedAt) }) : "" })}</time><span className="note-ai-select-action">{chatNoteId === item.id ? tx("notes.selected") : tx("notes.select")}</span></span>
                    </span>
                  </button>
                  <div className="idea-inbox-row-menu-wrap">
                    <button className="idea-inbox-row-menu-trigger" type="button" aria-label={tx("notes.actionsFor") + " " + display.title} aria-haspopup="menu" aria-expanded={openIdeaMenuId === item.id} onClick={() => setOpenIdeaMenuId(current => current === item.id ? null : item.id)}><MoreHorizontal size={20}/></button>
                    {openIdeaMenuId === item.id && <div className="idea-inbox-row-menu" role="menu">
                      <button type="button" role="menuitem" onClick={() => { setOpenIdeaMenuId(null); setSelectedIdea(item); }}>{tx("notes.openDetails")}</button>
                      <button type="button" role="menuitem" onClick={() => addNoteToTodo(item)}>{tx("notes.addTodo")}</button>
                      <button type="button" role="menuitem" onClick={() => scheduleNoteInCalendar(item)}>{tx("notes.schedule")}</button>
                      <button type="button" role="menuitem" onClick={() => { setOpenIdeaMenuId(null); router.push(`/home?ideaId=${encodeURIComponent(item.id)}`); }}>{ui("ask")}</button>
                      <button type="button" role="menuitem" onClick={() => { setOpenIdeaMenuId(null); setSelectedIdea(item); void analyzeIdea(item); }}>{tx("notes.organize")}</button>
                      <button type="button" role="menuitem" onClick={() => { setOpenIdeaMenuId(null); openEditor(item); }}>{tx("notes.edit")}</button>
                      <button type="button" role="menuitem" className="danger" disabled={ideasIncomplete || ideasSaving} onClick={() => { setOpenIdeaMenuId(null); void deleteIdea(item); }}>{tx("notes.delete")}</button>
                    </div>}
                  </div>
                  {workflowOwnerId && photos.has(item.id) && <SavedPhoto owner={workflowOwnerId} id={item.id} refresh={photos.refresh}/>}
                </article>;
                })}</div>
              </section>)}
            </div>
          )}
          {storageError && <p className="storage-error" role="alert">{say(storageError)}</p>}
        </section>
        <NotesAIChat hasPhoto={!!selectedChatNote && photos.has(selectedChatNote.id)} key={`${workflowOwnerId ?? "signed-out"}:${selectedChatNote?.id ?? "no-note"}`} note={selectedChatNote} currentViewNotes={visibleInboxIdeas} currentViewKey={currentViewKey} currentViewReady={storageReady} selectionIntent={notesChatSelectionIntent} userId={workflowOwnerId} accountStatus={workflowAccount.status} panelOpen={notesChatOpen} onTogglePanel={() => setNotesChatOpen(open => !open)} onConfirmAction={confirmNotesChatAction} />
        </div>
      </section>
    ) : view === "calendar" ? <section className="planner-page wrap calendar-page-redesign">
      <button className="planner-back" type="button" onClick={() => router.push(workflowOwnerId ? "/home" : "/")}><ArrowLeft size={14}/> {tx("common.home")}</button>
      <header className="planner-page-heading calendar-page-header">
        <div><div className="section-kicker">{tx("calendar.kicker")}</div><h1>AIASK <em>{tx("calendar.title")}</em></h1><p>{tx("calendar.lead")}</p></div>
        <div className="calendar-header-actions"><div className="planner-total"><CalendarDays size={17}/><span>{tx("calendar.eventCount", { count: actualCalendarEvents.length })}</span></div><button className="button button-dark" type="button" onClick={openCalendarEventForm}><Plus size={15}/> {tx("calendar.add")}</button></div>
      </header>
      {cloudTaskMode && calendarCloud.loading && <p className="planner-sync-hint" role="status">{tx("calendar.loading")}</p>}
      {cloudTaskMode && calendarCloud.error && <div className="reminder-error" role="alert">{say(calendarCloud.error)} <button type="button" onClick={() => void calendarCloud.reload()} disabled={calendarCloud.loading}>{tx("common.retry")}</button></div>}
      {cloudTaskMode && workflowOwnerId && <CalendarMigration key={`calendar-migration-${workflowOwnerId}`} userId={workflowOwnerId} onImported={calendarCloud.reload} />}
      {plannerNotice && <div className="planner-sync-notice" role="status" aria-live="polite"><Check size={15}/><span>{say(plannerNotice)}</span><button type="button" onClick={() => setPlannerNotice("")} aria-label={tx("common.dismissNotice")}><X size={14}/></button></div>}
      <div className="calendar-layout calendar-redesign-layout">
        <section className="calendar-panel calendar-month-panel" aria-label={tx("calendar.monthly")}>
          <div className="calendar-toolbar calendar-redesign-toolbar"><h2>{new Intl.DateTimeFormat(dateLocales[locale], { month: "long", year: "numeric" }).format(calendarCursor)}</h2><div className="calendar-month-actions"><button type="button" aria-label={tx("calendar.previousMonth")} onClick={() => changeCalendarMonth(-1)}><ArrowLeft size={15}/></button><button type="button" className="calendar-today" onClick={() => selectCalendarDay(toDateInputValue(new Date()))}>{tx("common.today")}</button><button type="button" aria-label={tx("calendar.nextMonth")} onClick={() => changeCalendarMonth(1)}><ArrowRight size={15}/></button></div></div>
          <div className="calendar-priority-legend" aria-label={tx("calendar.priorityKey")}><span><i className="priority-urgent"/>{tx("priority.urgent")}</span><span><i className="priority-attention"/>{tx("priority.attention")}</span><span><i className="priority-onTrack"/>{tx("priority.onTrack")}</span></div>
          <div className="calendar-weekdays" aria-hidden="true">{[1, 2, 3, 4, 5, 6, 7].map(day => <span key={day}>{new Intl.DateTimeFormat(dateLocales[locale], { weekday: "short" }).format(new Date(2024, 0, day))}</span>)}</div>
          <div className="calendar-grid calendar-redesign-grid" role="group" aria-label={tx("calendar.dates")}>{calendarDates.map(day => {
            const cell = calendarDayCellItems(day.date, calendarEvents, visibleTodos, 3);
            const today = day.date === toDateInputValue(new Date());
            const selected = selectedCalendarDate === day.date;
            const labels = cell.items.map(item => `${item.kind === "task" ? tx("calendar.todoDue") : tx("calendar.event")}: ${item.title}`);
            const ariaLabel = tx("calendar.dayLabel", { date: formatScheduleDate(day.date), events: cell.eventCount, tasks: cell.taskCount, items: labels.length ? `; ${labels.join("; ")}` : "", more: cell.overflow ? tx("calendar.dayMore", { count: cell.overflow }) : "" });
            return <button type="button" id={`calendar-day-${day.date}`} key={day.date} aria-label={ariaLabel} aria-pressed={selected} aria-current={today ? "date" : undefined} className={`calendar-day calendar-redesign-day${day.inMonth ? "" : " outside"}${selected ? " selected" : ""}${today ? " today" : ""}`} onClick={() => selectCalendarDay(day.date)} onKeyDown={event => handleCalendarDayKeyDown(event, day.date)}>
              <span className="calendar-day-number">{day.day}</span><span className="calendar-day-items" aria-hidden="true">
                {cell.items.map(item => <span className={`calendar-cell-item ${item.kind}${item.completed ? " completed" : ""} priority-${getTaskPriority(item.priority)}`} key={`${item.kind}:${item.id}`} title={item.title}><i/>{item.title}</span>)}
                {cell.overflow > 0 && <span className="calendar-cell-overflow">{tx("calendar.more", { count: cell.overflow })}</span>}{cell.items.length === 0 && <span className="calendar-no-events">—</span>}
              </span>{(cell.eventCount > 0 || cell.taskCount > 0) && <span className="calendar-cell-counts" aria-hidden="true">{cell.eventCount > 0 && <span className="calendar-event-count">{tx("calendar.eventCount", { count: cell.eventCount })}</span>}{cell.taskCount > 0 && <span className="calendar-task-count">{tx("calendar.taskCount", { count: cell.taskCount })}</span>}</span>}
            </button>;
          })}</div>
        </section>
        <aside className="calendar-agenda calendar-redesign-agenda" aria-labelledby="calendar-agenda-title">
          <div className="calendar-agenda-date"><div className="section-kicker">{tx("calendar.selectedDay")}</div><h2 id="calendar-agenda-title">{formatScheduleDate(selectedCalendarDate)}</h2></div>
          <section className="calendar-agenda-group" aria-labelledby="calendar-events-heading"><div className="calendar-agenda-group-heading"><h3 id="calendar-events-heading">{tx("calendar.agenda")}</h3><span>{selectedDateEvents.length}</span></div>
            {selectedDateEvents.length === 0 ? <p className="agenda-empty">{tx("calendar.noEvents")}</p> : selectedDateEvents.map(event => {
              const linkedTodo = visibleTodos.find(todo => todo.id === event.todoId || todo.eventId === event.id || todo.id === event.cloudTaskId);
              const priority = getTaskPriority(event.priority ?? linkedTodo?.priority);
              const lateDays = linkedTodo?.status === "Open" ? overdueDays(linkedTodo.dueDate, todayDate) : 0;
              return <article className={`agenda-event agenda-event-card priority-event-${priority}`} key={event.id}>
                <div className="agenda-event-time">{event.scheduledTime ?? tx("calendar.allDay")}</div><h4>{event.title}</h4>
                <PriorityControl value={priority} onChange={value => setEventPriority(event.id, value)} label={tx("planner.priorityFor", { title: event.title })} className="compact"/>
                {lateDays > 0 && <span className="todo-overdue-status">{tx("planner.overdue", { days: lateDays })}</span>}
                {event.description !== event.title && <p>{event.description}</p>}{event.ideaId && <small>{tx("calendar.linkedTo", { title: ideas.find(item => item.id === event.ideaId)?.text.slice(0, 58) ?? tx("planner.savedIdea") })}</small>}
                {event.sourceDocumentId && <small><Link href={`/?view=documents&documentId=${encodeURIComponent(event.sourceDocumentId)}`}>{tx("planner.openSource")}</Link></small>}
                <div className="agenda-event-actions">{linkedTodo && <button type="button" onClick={() => void togglePlannerTodo(linkedTodo.id)}><Check size={13}/>{linkedTodo.status === "Done" ? tx("calendar.reopen") : tx("calendar.complete")}</button>}{event.cloudBacked && <button type="button" onClick={() => beginEditCalendarEvent(event)}><Pencil size={13}/> {tx("common.edit")}</button>}<button type="button" aria-label={tx("planner.deleteItem", { title: event.title })} onClick={() => void deleteCalendarEvent(event.id)}><Trash2 size={13}/></button></div>
              </article>;
            })}
          </section>
          <section className="calendar-agenda-group" aria-labelledby="calendar-tasks-heading"><div className="calendar-agenda-group-heading"><h3 id="calendar-tasks-heading">{tx("calendar.tasksDue")}</h3><span>{selectedDateTasks.length}</span></div>
            {selectedDateTasks.length === 0 ? <p className="agenda-empty">{tx("calendar.noTasks")}</p> : selectedDateTasks.map(todo => <article className={`calendar-due-task${todo.status === "Done" ? " completed" : ""}`} key={todo.id}>
              <button type="button" className={`todo-check-button${todo.status === "Done" ? " checked" : ""}`} aria-label={todo.status === "Done" ? tx("planner.reopenItem", { title: todo.title }) : tx("planner.completeItem", { title: todo.title })} onClick={() => void togglePlannerTodo(todo.id)}>{todo.status === "Done" && <Check size={13}/>}</button>
              <div className="calendar-due-task-copy"><h4>{todo.title}</h4>{todo.remindAt && <small><Clock3 size={12}/> {tx("planner.reminderAt", { date: formatDate(todo.remindAt) })}</small>}</div>
              <PriorityControl value={getTaskPriority(todo.priority)} onChange={value => void setTodoPriority(todo.id, value)} label={tx("planner.priorityFor", { title: todo.title })} className="compact"/>
              <button type="button" className="calendar-agenda-icon-button" aria-label={tx("planner.editItem", { title: todo.title })} onClick={() => { setView("todos"); beginEditTodo(todo); }}><Pencil size={14}/></button>
              <button type="button" className="calendar-agenda-icon-button" aria-label={tx("planner.deleteItem", { title: todo.title })} onClick={() => void deleteTodo(todo.id)}><Trash2 size={14}/></button>
            </article>)}
          </section>
          <div className="calendar-quick-add"><span className="section-kicker">{tx("calendar.quickAdd")}</span><div><button type="button" onClick={openCalendarEventForm}><Plus size={14}/> {tx("calendar.event")}</button><button type="button" onClick={quickAddCalendarTask}><Check size={14}/> {tx("planner.todo")}</button></div></div>
          {calendarFormOpen && <form className="planner-form calendar-event-form" onSubmit={addCalendarEvent}>
            <div className="section-kicker">{editingCalendarEvent?.scopeKey === plannerScopeKey ? tx("calendar.editEvent") : tx("calendar.addToCalendar")}</div>
            <label htmlFor="event-title">{tx("calendar.what")}</label><input id="event-title" required value={eventTitle} onChange={event => updateCalendarEventDraft("title", event.target.value)} placeholder={tx("calendar.whatHint")}/>
            <div className="planner-form-row"><label>{tx("common.date")}<input type="date" required value={eventDate} onChange={event => updateCalendarEventDraft("date", event.target.value)}/></label><label>{tx("common.time")}<input type="time" step="1" value={eventTime} onChange={event => updateCalendarEventDraft("time", event.target.value)}/></label></div>
            <label htmlFor="event-description">{tx("common.description")} <span>{tx("common.optional")}</span></label><textarea id="event-description" value={eventDescription} onChange={event => updateCalendarEventDraft("description", event.target.value)} rows={3} placeholder={tx("calendar.descriptionHint")}/>
            {eventSourceDocument && <p className="planner-source-reference">{tx("planner.source")} <Link href={`/?view=documents&documentId=${encodeURIComponent(eventSourceDocument.id)}`}>{eventSourceDocument.title}</Link>{tx("planner.sourceHint")}</p>}
            {!editingCalendarEvent && <><label className="planner-event-link-task"><input type="checkbox" checked={eventCreateLinkedTask} onChange={event => { setEventCreateLinkedTask(event.target.checked); if (event.target.checked) { setEventDraftScopeKey(plannerScopeKey); setEventLinkedTaskIdState(""); } setReminderError(""); }}/> {tx("calendar.createTodo")}</label>
              {!eventCreateLinkedTask && <><label htmlFor="event-link-existing-task">{tx("calendar.linkTodo")} <span>{tx("common.optional")}</span></label><select id="event-link-existing-task" value={eventLinkedTaskId} onChange={event => { setEventDraftScopeKey(plannerScopeKey); setEventLinkedTaskIdState(event.target.value); }}><option value="">{tx("calendar.noTodo")}</option>{visibleTodos.filter(todo => todo.status !== "Done").map(todo => <option key={todo.id} value={todo.id}>{todo.title}</option>)}</select></>}
              {eventCreateLinkedTask ? <><label htmlFor="event-reminder">{tx("planner.remindMe")} <span>{tx("common.optional")}</span></label><input id="event-reminder" type="datetime-local" min={reminderMinimumTime} value={eventReminderAt} onChange={event => { updateCalendarEventDraft("reminderAt", event.target.value); setReminderError(""); }}/><small className="planner-sync-hint">{tx("calendar.reminderHint")}</small></> : <small className="planner-sync-hint">{tx("calendar.standalone")}</small>}</>}
            {reminderError && <p className="reminder-error" role="alert">{say(reminderError)}</p>}
            <label htmlFor="event-idea">{tx("planner.relatedIdea")} <span>{tx("common.optional")}</span></label><select id="event-idea" value={eventIdeaId} onChange={event => updateCalendarEventDraft("ideaId", event.target.value)}><option value="">{tx("planner.noIdea")}</option>{ideas.map(item => <option key={item.id} value={item.id}>{item.text.replace(/\s+/g, " ").slice(0, 60)}</option>)}</select>
            <PriorityControl value={eventPriority} onChange={setNewEventPriority} label={tx("calendar.priority")} className="priority-form-control"/>
            <div className="document-link-actions"><button className="button button-dark" type="submit">{editingCalendarEvent?.scopeKey === plannerScopeKey ? tx("calendar.save") : <><Plus size={14}/> {eventCreateLinkedTask ? tx("calendar.addBoth") : tx("calendar.add")}</>}</button><button className="button button-outline-light" type="button" onClick={resetCalendarEventForm}>{tx("common.cancel")}</button></div>
          </form>}
        </aside>
        <section className="calendar-ai-planner" aria-labelledby="calendar-ai-planner-title"><div className="calendar-ai-planner-heading"><Sparkles size={16}/><div><div className="section-kicker">{ui("partner")}</div><h2 id="calendar-ai-planner-title">{ui("plan")}</h2></div></div><PlannerAIChat key={`calendar-ai-chat-${workflowOwnerId ?? "local"}`} scope="calendar" context={calendarAIContext}
          calendarStatus={calendarCloud.mutating || workflowAccount.status === "loading" ? "loading" : unifiedData.collections.calendarEvents.status}
          demoEvents={!cloudTaskMode ? actualCalendarEvents.filter(event => !event.ownerId) : undefined} userId={workflowOwnerId} onConfirm={(change, conversationId) => confirmAIPlannerChange(change, conversationId)}/></section>
      </div>
    </section> : view === "todos" ? <section className="planner-page wrap">


      <button className="planner-back" onClick={() => router.push(workflowOwnerId ? "/home" : "/")}><ArrowLeft size={14}/> {tx("common.home")}</button><div className="planner-page-heading"><div><div className="section-kicker">{tx("todo.kicker")}</div><h1>{tx("todo.titleStart")} <em>{tx("todo.titleEnd")}</em></h1><p>{tx("todo.lead")}</p></div><div className="planner-total"><Check size={17}/><span>{tx("todo.open", { count: openTodos.length })}</span></div></div>
      {cloudTaskMode && workflowOwnerId && <TaskMigration key={`task-migration-${workflowOwnerId}`} userId={workflowOwnerId} onImported={taskCloud.reload} />}
      <PlannerAIChat key={`todo-ai-chat-${workflowOwnerId ?? "local"}`} scope="todos" context={todosAIContext} taskStatus={taskCloud.mutating ? "loading" : unifiedData.collections.tasks.status} userId={workflowOwnerId} onConfirm={(change, conversationId) => confirmAIPlannerChange(change, conversationId)} />
      {cloudTaskMode && <div className="planner-sync-hint" role="status">{tx("todo.cloudHint")}</div>}
      {cloudTaskMode && taskCloud.error && <div className="reminder-error" role="alert">{say(taskCloud.error)} <button type="button" onClick={() => void taskCloud.reload()} disabled={taskCloud.loading}>{tx("common.retry")}</button></div>}
      {cloudTaskMode && taskCloud.loading && visibleTodos.length === 0 && <p role="status">{tx("todo.loading")}</p>}
      {editingTodoId && editingTodoOwnerKey === plannerScopeKey && <form className="planner-form todo-edit-form" onSubmit={saveTodoEdit}>
        <div className="section-kicker">{tx("todo.editKicker")}</div>
        <label htmlFor="edit-todo-title">{tx("common.title")}</label><input id="edit-todo-title" required maxLength={240} value={editTodoTitle} onChange={event => setEditTodoTitle(event.target.value)} />
        <label htmlFor="edit-todo-description">{tx("common.description")}</label><textarea id="edit-todo-description" maxLength={4000} rows={3} value={editTodoDescription} onChange={event => setEditTodoDescription(event.target.value)} />
        <label htmlFor="edit-todo-date">{tx("todo.dueDate")}</label><input id="edit-todo-date" type="date" value={editTodoDueDate} onChange={event => setEditTodoDueDate(event.target.value)} />
        <label htmlFor="edit-todo-reminder">{tx("todo.reminder")}</label><input id="edit-todo-reminder" type="datetime-local" value={editTodoReminderAt} onChange={event => setEditTodoReminderAt(event.target.value)} />
        <div className="document-link-actions"><button className="button button-dark" type="submit" disabled={taskCloud.mutating}>{tx("common.saveChanges")}</button><button className="button button-outline-light" type="button" onClick={() => { setEditingTodoId(null); setEditingTodoOwnerKey(null); }}>{tx("common.cancel")}</button></div>
      </form>}
      {plannerNotice && <div className="planner-sync-notice" role="status" aria-live="polite"><Check size={15}/><span>{say(plannerNotice)}</span><button type="button" onClick={() => setPlannerNotice("")} aria-label={tx("common.dismissNotice")}><X size={14}/></button></div>}
      {linkDocumentDraft?.sourceDocument && <section className="document-link-review" aria-labelledby="document-link-title"><div><span className="section-kicker">{tx("todo.linkKicker")}</span><h2 id="document-link-title">{tx("todo.linkTitle")}</h2><p>{tx("todo.linkSource")} <Link href={`/?view=documents&documentId=${encodeURIComponent(linkDocumentDraft.sourceDocument.id)}`}>{linkDocumentDraft.sourceDocument.title}</Link>{tx("todo.linkHint", { kind: cloudTaskMode ? tx("todo.cloudTask") : tx("todo.browserTask") })}</p></div>{visibleTodos.length === 0 ? <p className="planner-sync-hint">{tx("todo.nothingToLink")}</p> : <><label htmlFor="link-existing-todo">{tx("todo.choose")}</label><select id="link-existing-todo" value={linkExistingTodoId} onChange={event => setLinkExistingTodoId(event.target.value)}><option value="">{tx("todo.chooseTask")}</option>{visibleTodos.map(item => <option key={item.id} value={item.id} disabled={Boolean(item.sourceDocumentId && item.sourceDocumentId !== linkDocumentDraft.sourceDocument?.id)}>{item.title} · {say(item.status)}{item.sourceDocumentId ? tx("todo.alreadyLinked") : ""}</option>)}</select><div className="document-link-actions"><button type="button" className="button button-dark" disabled={!linkExistingTodoId || taskCloud.mutating} onClick={linkSelectedTaskToDocument}>{tx("todo.link")}</button><button type="button" className="button button-outline-light" onClick={() => { setLinkDocumentDraft(null); setLinkExistingTodoId(""); setTodoSourceDocument(null); }}>{tx("common.cancel")}</button></div></>}</section>}
      <div className="todo-layout"><form className="planner-form todo-create-form" onSubmit={addTodo}><div className="section-kicker">{tx("todo.addKicker")}</div>{openTodos.length === 0 && doneTodos.length === 0 && <p className="reminder-first-use">{tx("todo.addLead")}</p>}<label htmlFor="todo-title">{tx("todo.what")}</label><input id="todo-title" required value={todoTitle} onChange={event => { beginTodoDraftForCurrentScope(); setTodoTitle(event.target.value); }} placeholder={tx("todo.whatHint")}/><label htmlFor="todo-description">{tx("common.description")} <span>{tx("common.optional")}</span></label><textarea id="todo-description" value={todoDescription} onChange={event => { beginTodoDraftForCurrentScope(); setTodoDescription(event.target.value); }} rows={3} placeholder={tx("todo.descriptionHint")}/>{todoSourceDocument && <p className="planner-source-reference">{tx("planner.source")} <Link href={`/?view=documents&documentId=${encodeURIComponent(todoSourceDocument.id)}`}>{todoSourceDocument.title}</Link>{tx("planner.sourceHint")}</p>}<label htmlFor="todo-date">{tx("todo.dueDate")} <span>{tx("common.optional")}</span></label><input id="todo-date" type="date" value={todoDueDate} onChange={event => { beginTodoDraftForCurrentScope(); setTodoDueDate(event.target.value); }}/><small className="planner-sync-hint">{todoDueDate ? tx("todo.dueHint") : tx("todo.noDueHint")}</small><label htmlFor="todo-reminder">{tx("planner.remindMe")} <span>{tx("common.optional")}</span></label><input id="todo-reminder" type="datetime-local" min={reminderMinimumTime} value={todoReminderAt} onChange={event => { beginTodoDraftForCurrentScope(); setTodoReminderAt(event.target.value); setReminderError(""); }}/><small className="planner-sync-hint">{tx("todo.notifyHint")}</small><div className="notification-permission-row">{notificationPermission === "default" && <button type="button" onClick={enableBrowserNotifications}><Bell size={13}/> {tx("todo.notifyEnable")}</button>}{notificationPermission === "granted" && <span><Bell size={13}/> {tx("todo.notifyOn")}</span>}{notificationPermission === "denied" && <span>{tx("todo.notifyBlocked")}</span>}{notificationPermission === "unsupported" && <span>{tx("todo.notifyInApp")}</span>}</div>{reminderError && <p className="reminder-error" role="alert">{say(reminderError)}</p>}<label htmlFor="todo-idea">{tx("planner.relatedIdea")} <span>{tx("common.optional")}</span></label><select id="todo-idea" value={todoIdeaId} onChange={event => { beginTodoDraftForCurrentScope(); setTodoIdeaId(event.target.value); }}><option value="">{tx("planner.noIdea")}</option>{ideas.map(item => <option key={item.id} value={item.id}>{item.text.replace(/\s+/g, " ").slice(0, 60)}</option>)}</select><PriorityControl value={todoPriority} onChange={setNewTodoPriority} label={tx("todo.priority")} className="priority-form-control"/><button className="button button-dark" type="submit"><Plus size={14}/> {todoDueDate ? tx("todo.addBoth") : tx("todo.add")}</button></form>
        <div className="todo-list-panel">
          <div className="todo-list-heading"><div><div className="section-kicker">{tx("todo.next")}</div><h2>{tx("todo.openTasks", { count: openTodos.length })}</h2></div></div>
          {cloudTaskMode && taskCloud.loading && visibleTodos.length === 0 ? <div className="todo-empty" role="status">{tx("todo.loading")}</div> : cloudTaskMode && taskCloud.error && visibleTodos.length === 0 ? <div className="todo-empty" role="alert">{tx("todo.unavailable")}</div> : openTodos.length === 0 && doneTodos.length === 0 ? <div className="todo-empty"><span className="empty-icon"><Check size={21}/></span><h3>{tx("todo.clear")}</h3><p>{tx("todo.clearHint")}</p></div> : <>
            {openTodos.slice().sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999")).map(todo => {
              const lateDays = overdueDays(todo.dueDate, todayDate);
              return <article className="todo-item" key={todo.id}>
                <button className="todo-check-button" aria-label={tx("planner.completeItem", { title: todo.title })} onClick={() => togglePlannerTodo(todo.id)}><span/></button>
                <div className="todo-item-copy">
                  <h3>{todo.title}</h3>
                  <div className="todo-item-meta">
                    {todo.dueDate && <span><CalendarDays size={12}/> {tx("todo.due", { date: formatScheduleDate(todo.dueDate) })}</span>}
                    {lateDays > 0 && <span className="todo-overdue-status">{tx("planner.overdue", { days: lateDays })}</span>}
                    {todo.remindAt && <span><Clock3 size={12}/> {tx("planner.reminderAt", { date: formatDate(todo.remindAt) })}</span>}
                    {todo.eventId && <span>{tx("todo.calendarLinked")}</span>}
                    {todo.ideaId && <span>{tx("todo.idea", { title: ideas.find(item => item.id === todo.ideaId)?.text.replace(/\s+/g, " ").slice(0, 45) ?? tx("planner.savedIdea") })}</span>}
                  </div>
                  {todo.description && <p className="todo-description">{todo.description}</p>}
                  {todo.sourceDocumentId && <Link className="planner-document-source-link" href={`/?view=documents&documentId=${encodeURIComponent(todo.sourceDocumentId)}`}>{tx("planner.openSource")}</Link>}
                </div>
                <button type="button" className="button button-outline-light" onClick={() => beginEditTodo(todo)} disabled={taskCloud.mutating}><Pencil size={13}/> {tx("common.edit")}</button>
                <PriorityControl value={todo.priority} onChange={value => setTodoPriority(todo.id, value)} label={tx("planner.priorityFor", { title: todo.title })}/>
                <button className="todo-delete" aria-label={tx("todo.delete")} onClick={() => deleteTodo(todo.id)}><Trash2 size={14}/></button>
              </article>;
            })}
            {doneTodos.length > 0 && <><div className="section-kicker todo-done-heading">{tx("todo.completedCount", { count: doneTodos.length })}</div>{doneTodos.map(todo => <article className="todo-item done" key={todo.id}><button className="todo-check-button checked" aria-label={tx("calendar.reopen")} onClick={() => togglePlannerTodo(todo.id)}><Check size={13}/></button><div className="todo-item-copy"><h3>{todo.title}</h3><div className="todo-item-meta"><span>{tx("todo.completed")}</span>{todo.dueDate && <span>{tx("todo.due", { date: formatScheduleDate(todo.dueDate) })}</span>}</div></div><button type="button" className="button button-outline-light" onClick={() => beginEditTodo(todo)} disabled={taskCloud.mutating}><Pencil size={13}/> {tx("common.edit")}</button><PriorityControl value={todo.priority} onChange={value => setTodoPriority(todo.id, value)} label={tx("planner.priorityFor", { title: todo.title })}/><button className="todo-delete" aria-label={tx("todo.delete")} onClick={() => deleteTodo(todo.id)}><Trash2 size={14}/></button></article>)}</>}
          </>}
        </div>
      </div>
    </section> : <>

    <LandingPage
      onOpenView={setView}
      capture={<>
        <form className="lp-capture-form" onSubmit={captureFromHome}>
          <label className="lp-capture-label" htmlFor="home-idea">{tx("notes.ideaTitle")}</label>
          <textarea id="home-idea" value={homeIdea} onChange={event => { setHomeIdea(event.target.value); setHomeIdeaSaved(false); }}
            placeholder={tx("notes.ideaHint")} rows={3} />
          <div><small>{tx("notes.ideaKeep")}</small><button type="submit" disabled={!homeIdea.trim() || !storageReady || ideasIncomplete || ideasSaving}>{ideasSaving ? "Saving…" : "Save my idea"} <ArrowUpRight size={14} aria-hidden="true" /></button></div>
        </form>
        {storageError && !captureOpen && <p className="storage-error" role="alert">{say(storageError)}</p>}
        {homeIdeaSaved && <div className="lp-capture-confirm" role="status"><Check size={14} />{tx("notes.ideaSaved")} <button type="button" onClick={() => { setView("inbox"); setSelectedIdea(null); }}>{tx("notes.open")} <ArrowRight size={13} /></button></div>}
      </>}
    />

    </>}

    {view !== "home" && <footer className="page-footer wrap"><Link href="/about">{tx("notes.about")}</Link></footer>}

    {view === "inbox" && selectedIdea && (() => {
      const display = ideaTitleAndSummary(selectedIdea.text);
      const currentAnalysis = ideaAnalysis?.ideaId === selectedIdea.id && ideaAnalysis.partnerRole === PARTNER_ROLE_ID.guide ? ideaAnalysis : null;
      const currentAnalysisError = ideaAnalysisError && ideaAnalysisError.ideaId === selectedIdea.id && ideaAnalysisError.partnerRole === PARTNER_ROLE_ID.guide ? ideaAnalysisError.message : "";
      const isAnalyzing = analyzingIdeaId === selectedIdea.id;
      return <div className="idea-drawer-layer">
        <button className="idea-drawer-backdrop" type="button" aria-label={tx("notes.closeIdea")} onClick={() => setSelectedIdea(null)} />
        <aside className="idea-drawer" role="dialog" aria-modal="true" aria-labelledby="idea-drawer-title">
            <div className="idea-drawer-heading">
            <div><span className="section-kicker">{tx("notes.titleUpper")}</span><h2 id="idea-drawer-title">{display.title}</h2></div>
            <button className="modal-close" type="button" onClick={() => setSelectedIdea(null)} aria-label={tx("notes.closeDetails")}><X size={18}/></button>
          </div>
          <div className="idea-drawer-scroll">
            <div className="idea-drawer-meta"><span className="idea-status"><i/> {say(selectedIdea.status ?? "Saved")}</span><time>{tx("notes.createdAt", { date: formatDate(selectedIdea.createdAt) })}</time></div>
              <label className="note-type-control">{tx("notes.recordType")}<select value={noteType(selectedIdea)} disabled={ideasIncomplete || ideasSaving} onChange={event => { void changeIdeaType(selectedIdea, event.target.value as NoteType); }}>{(["Quick Note", "Idea", "Reflection", "Action Item"] as NoteType[]).map(type => <option key={type} value={type}>{say(type)}</option>)}</select></label>
            <div className="idea-drawer-original"><span>{tx("notes.original")}</span><p>{selectedIdea.text}</p></div>

            <section className="work-memory-panel" aria-labelledby="work-memory-heading">
              <div className="work-memory-heading"><div><span className="section-kicker">{tx("memory.kicker")}</span><h3 id="work-memory-heading">{tx("memory.title")}</h3></div><Sparkles size={17}/></div>
              <p className="work-memory-intro">{tx("memory.lead")}</p>
              <button className="button button-dark work-memory-extract" type="button" onClick={() => void extractMemoWorkMemory(selectedIdea)} disabled={extractingMemoryMemoId !== null || workMemoryIncomplete || !workflowOwnerId || selectedIdea.text.length > 8000}>
                {extractingMemoryMemoId === selectedIdea.id ? tx("memory.reviewing") : tx("memory.extract")}<Sparkles size={14}/>
              </button>
              {!workflowOwnerId && <p className="work-memory-hint">{tx("memory.signIn")}</p>}
              {selectedIdea.text.length > 8000 && <p className="work-memory-hint">{tx("memory.tooLong")}</p>}
              {workMemoryIncomplete && <p className="work-memory-error" role="alert">{tx("memory.paused")}</p>}
              {workMemoryFeedback?.memoId === selectedIdea.id && <p className={workMemoryFeedback.error ? "work-memory-error" : "work-memory-feedback"} role={workMemoryFeedback.error ? "alert" : "status"}>{say(workMemoryFeedback.message)}</p>}

              {selectedMemoWorkMemory.filter(memory => memory.status !== "dismissed").map(memory => <article className={`work-memory-item ${memory.status}`} key={memory.id}>
                <div className="work-memory-item-heading"><span className="work-memory-type">{tx(`memory.${memory.type}`)}</span><span className={`work-memory-status ${memory.status}`}>{memory.status === "confirmed" ? tx("memory.confirmed") : tx("memory.suggested")}</span></div>
                <h4>{memory.label}</h4><p className="work-memory-value">{memory.value}</p>
                <blockquote><span>{tx("memory.source")}</span><p>“{memory.evidence}”</p></blockquote>
                {memory.sourceMemoUpdatedAt !== (selectedIdea.updatedAt ?? selectedIdea.createdAt) && <p className="work-memory-needs-confirmation">{tx("memory.changed")}</p>}
                {memory.needsConfirmation && <p className="work-memory-needs-confirmation">{tx("memory.needsReview")}</p>}
                {memory.status === "suggested" && <div className="work-memory-actions"><button type="button" className="button button-dark" onClick={() => updateWorkMemoryStatus(memory.id, "confirmed")} disabled={workMemoryIncomplete}><Check size={14}/> {tx("memory.confirm")}</button><button type="button" className="work-memory-dismiss" onClick={() => updateWorkMemoryStatus(memory.id, "dismissed")} disabled={workMemoryIncomplete}>{tx("common.dismiss")}</button></div>}
              </article>)}
              {selectedMemoWorkMemory.filter(memory => memory.status === "dismissed").length > 0 && <details className="work-memory-dismissed"><summary>{tx("memory.dismissed", { count: selectedMemoWorkMemory.filter(memory => memory.status === "dismissed").length })}</summary>{selectedMemoWorkMemory.filter(memory => memory.status === "dismissed").map(memory => <div key={memory.id}><span>{tx(`memory.${memory.type}`)}</span><p><b>{memory.label}:</b> {memory.value}</p><button type="button" onClick={() => updateWorkMemoryStatus(memory.id, "suggested")} disabled={workMemoryIncomplete}>{tx("memory.restore")}</button></div>)}</details>}
            </section>

            {calendarEvents.filter(event => event.ideaId === selectedIdea.id).map(event => <div className="detail-schedule" key={event.id}><span><CalendarDays size={14}/> {tx("notes.calendarTodo")}</span><b>{event.title}</b><small>{formatScheduleDate(event.scheduledDate)}{event.scheduledTime ? " - " + event.scheduledTime : tx("notes.allDay")} - {say(visibleTodos.find(todo => todo.id === event.todoId || todo.id === event.cloudTaskId)?.status ?? "Open")}</small></div>)}
            {visibleTodos.filter(todo => todo.ideaId === selectedIdea.id && !todo.eventId).map(todo => <div className="detail-schedule" key={todo.id}><span><Check size={14}/> {tx("notes.linkedTodo")}</span><b>{todo.title}</b><small>{todo.dueDate ? tx("notes.due") + " " + formatScheduleDate(todo.dueDate) : tx("notes.noDue")} - {say(todo.status)}</small></div>)}
            {selectedIdea.progressUpdatedAt && <p className="idea-drawer-updated">{tx("notes.lastCheckIn", { date: formatDate(selectedIdea.progressUpdatedAt) })}</p>}
            {selectedIdea.updatedAt && !selectedIdea.progressUpdatedAt && <p className="idea-drawer-updated">{tx("notes.editedAt", { date: formatDate(selectedIdea.updatedAt) })}</p>}

            {noteType(selectedIdea) === "Action Item" && <div className="note-action-item-help"><p>{tx("notes.actionKept")}</p><button type="button" className="button button-outline-light" onClick={() => prepareTodoFromNote(selectedIdea)}>{tx("notes.prepareTodo")} <ArrowRight size={14}/></button><small>{tx("notes.prepareHint")}</small></div>}

            <section className="idea-analysis" aria-labelledby="idea-analysis-heading">
              <div className="idea-analysis-heading"><div><span className="section-kicker">{ui("partner")}</span><h3 id="idea-analysis-heading">{tx("notes.organize")}</h3></div><Sparkles size={17}/></div>
              <p className="idea-analysis-intro">{tx("notes.organizeLead")}</p>
              <button className="button button-dark idea-analysis-button" type="button" onClick={() => void analyzeIdea(selectedIdea)} disabled={analyzingIdeaId !== null}>
                <Sparkles size={15}/>{isAnalyzing ? tx("notes.organizing") : currentAnalysis ? tx("notes.organizeAgain") : tx("notes.organize")}
              </button>
              {isAnalyzing && <div className="idea-analysis-loading" role="status" aria-live="polite"><span/> {tx("notes.reviewing")}</div>}
              {currentAnalysisError && <p className="idea-analysis-error" role="alert">{say(currentAnalysisError)}</p>}
              {currentAnalysis && <div className="idea-analysis-result">
                {!currentAnalysis.saved && <p className="idea-analysis-save-note" role="status">{tx("notes.notSaved")}</p>}
                <article><h4>{tx("review.perspective")}</h4><p>{currentAnalysis.result.perspective}</p></article>
                {currentAnalysis.result.questions.length > 0 && <article><h4>{tx("review.questions")}</h4><ul>{currentAnalysis.result.questions.map((question, index) => <li key={index}>{question}</li>)}</ul></article>}
                {currentAnalysis.result.risks.length > 0 && <article><h4>{tx("review.risks")}</h4><ul>{currentAnalysis.result.risks.map((risk, index) => <li key={index}>{risk}</li>)}</ul></article>}
                {currentAnalysis.result.opportunities.length > 0 && <article><h4>{tx("review.opportunities")}</h4><ul>{currentAnalysis.result.opportunities.map((opportunity, index) => <li key={index}>{opportunity}</li>)}</ul></article>}

                {currentAnalysis.result.uncertainty.length > 0 && <article><h4>{tx("review.uncertainties")}</h4><ul>{currentAnalysis.result.uncertainty.map((item, index) => <li key={index}>{item}</li>)}</ul></article>}
              </div>}
            </section>

            <div className="idea-actions idea-drawer-actions">
              <Link className="button button-outline-light" href={`/home?ideaId=${encodeURIComponent(selectedIdea.id)}`}><MessageCircleQuestion size={15}/> {ui("ask")}</Link>
              <button className="button button-outline-light" type="button" onClick={() => openCheckIn(selectedIdea.id)}><Sparkles size={15}/> {tx("notes.continue")}</button>
              <button className="button button-outline-light" type="button" disabled={ideasIncomplete || ideasSaving} onClick={() => openEditor(selectedIdea)}><Pencil size={15}/> {tx("notes.edit")}</button>
              <button className="icon-button danger" type="button" aria-label={tx("notes.delete")} disabled={ideasIncomplete || ideasSaving} onClick={() => { void deleteIdea(selectedIdea); }}><Trash2 size={16}/> {tx("common.delete")}</button>
            </div>
          </div>
        </aside>
      </div>;
    })()}

    {captureOpen && <div className="modal-backdrop" onClick={closeCapture}><section className="capture-modal" role="dialog" aria-modal="true" aria-labelledby="capture-title" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={closeCapture} aria-label={tx("common.close")}><X size={18}/></button>{!editingIdeaId ? quickCapture : <>
      <h2 id="capture-title">{tx("notes.editTitle")}</h2>
      <form onSubmit={saveEdit}><label htmlFor="idea-input">{tx("notes.note")}</label>
      <textarea autoFocus id="idea-input" value={idea} onChange={e => setIdea(e.target.value)} rows={4}/>
      <label className="note-type-control" htmlFor="idea-type-draft">{tx("notes.recordType")}<select id="idea-type-draft" value={ideaTypeDraft} disabled={ideasIncomplete} onChange={event => setIdeaTypeDraft(event.target.value as NoteType)}>{(["Quick Note", "Idea", "Reflection", "Action Item"] as NoteType[]).map(type => <option key={type} value={type}>{say(type)}</option>)}</select></label>{storageError && <p className="storage-error" role="alert">{say(storageError)}</p>}<div className="form-foot"><button className="button button-dark" type="submit" disabled={!idea.trim() || !storageReady || ideasIncomplete}>{tx("common.saveChanges")} <Send size={14}/></button></div>
      </form></>}</section></div>}

    {proactiveOpen && <div className="modal-backdrop proactive-backdrop" onClick={() => setProactiveOpen(false)}><section className="proactive-modal checkin-modal checkin-modal-v2" role="dialog" aria-modal="true" aria-label={tx("checkin.label")} onClick={event => event.stopPropagation()}>
      <button type="button" className="modal-close checkin-modal-close" onClick={() => setProactiveOpen(false)} aria-label={tx("common.close")}><X size={18}/></button>
      {!storageReady ? <div className="checkin-empty"><div className="section-kicker">{tx("notes.titleUpper")}</div><h2>{tx("checkin.loading")}</h2></div> : ideas.length === 0 ? <div className="checkin-empty"><span className="empty-icon"><Compass size={22}/></span><div className="section-kicker">{tx("notes.titleUpper")}</div><h2>{tx("checkin.empty")}</h2><p>{tx("checkin.emptyHint")}</p><button type="button" className="button button-dark" onClick={() => { setProactiveOpen(false); setView("inbox"); }}>{tx("checkin.viewNotes")} <ArrowRight size={14}/></button></div> : checkInIdea ? <>
        <header className="checkin-modal-header">
          <div className="checkin-header-copy">
            <div className="proactive-modal-eyebrow"><span className="pulse"/> {tx("checkin.kicker")}</div>
            <h2 id="proactive-title">{ideaTitleAndSummary(checkInIdea.text).title}</h2>
            <p>{tx("checkin.how")} <span>{tx("checkin.savedAt", { date: formatDate(checkInIdea.createdAt) })}</span></p>
          </div>
          <span className="checkin-count">{ideas.findIndex(item => item.id === checkInIdea.id) + 1} / {ideas.length}</span>
        </header>
        <div className="checkin-scroll">
          {ideas.length > 1 && <div className="checkin-select-wrap"><label className="checkin-select-label" htmlFor="checkin-item">{tx("checkin.choose")}</label><select id="checkin-item" className="checkin-select" value={checkInIdea.id} onChange={event => selectCheckIn(event.target.value)}>{ideas.map(item => <option key={item.id} value={item.id}>{item.text.replace(/\s+/g, " ").slice(0, 74)}</option>)}</select></div>}
          <article className="checkin-item"><div className="checkin-item-meta"><span><Lightbulb size={14}/> {tx("checkin.original")}</span><time>{tx("checkin.savedAt", { date: formatDate(checkInIdea.createdAt) })}</time></div><p>{checkInIdea.text}</p></article>

          <section className="checkin-review" aria-labelledby="checkin-review-title">
            <div className="checkin-review-head"><div><span className="section-kicker">{ui("partner")}</span><h3 id="checkin-review-title">{tx("checkin.review")}</h3></div>
              {!SIMPLE_MODE && <label className="checkin-role-picker"><span>Choose a partner</span><select aria-label="Choose an AI partner" value={reviewPartnerRole} onChange={event => setReviewPartnerRole(event.target.value as PartnerRole)}>{AI_PARTNER_OPTIONS.map(partner => <option key={partner.id} value={partner.id}>{partner.name}</option>)}</select></label>}
            </div>
            {!checkInAnalysis && !isAnalyzingCheckInIdea && !checkInAnalysisError && <p className="checkin-review-intro">{tx("checkin.reviewLead")}</p>}
            <button type="button" className="button button-dark checkin-ai-button" onClick={() => void analyzeIdea(checkInIdea, reviewPartnerRole)} disabled={analyzingIdeaId !== null || refiningNextStep || checkInSaving}>
              {isAnalyzingCheckInIdea ? tx("checkin.reviewing") : checkInAnalysisError ? tx("checkin.retryReview") : checkInAnalysis ? tx("checkin.askAgain") : tx("checkin.ask")}
              {!isAnalyzingCheckInIdea && <Sparkles size={14}/>}
            </button>
            {isAnalyzingCheckInIdea && <p className="checkin-ai-status" role="status">{tx("checkin.isReviewing")}</p>}
            {checkInAnalysisError && <p className="checkin-ai-error" role="alert">{say(checkInAnalysisError)}</p>}
            {checkInAnalysis && <div className="checkin-review-result">
              <div className="checkin-review-result-meta">{tx("checkin.suggestion")}</div>
              <p className="checkin-review-perspective">{checkInAnalysis.result.perspective}</p>
              {checkInAnalysis.result.questions.length > 0 && <div className="checkin-review-detail"><b>{tx("review.questionsShort")}</b><ul>{checkInAnalysis.result.questions.map((item, index) => <li key={`question-${index}`}>{item}</li>)}</ul></div>}
              {checkInAnalysis.result.risks.length > 0 && <div className="checkin-review-detail"><b>{tx("review.risksConsider")}</b><ul>{checkInAnalysis.result.risks.map((item, index) => <li key={`risk-${index}`}>{item}</li>)}</ul></div>}
              {checkInAnalysis.result.opportunities.length > 0 && <div className="checkin-review-detail"><b>{tx("review.angles")}</b><ul>{checkInAnalysis.result.opportunities.map((item, index) => <li key={`opportunity-${index}`}>{item}</li>)}</ul></div>}
              <div className="checkin-review-next-step"><b>{tx("review.nextStep")}</b><p>{checkInAnalysis.result.nextStep}</p></div>
              {checkInAnalysis.result.uncertainty.length > 0 && <div className="checkin-review-detail"><b>{tx("review.unclear")}</b><ul>{checkInAnalysis.result.uncertainty.map((item, index) => <li key={`uncertainty-${index}`}>{item}</li>)}</ul></div>}
              {!checkInAnalysis.saved && <p className="checkin-ai-save-note" role="status">{tx("checkin.reviewNotSaved")}</p>}
            </div>}
          </section>

          <section className="checkin-field checkin-progress-field" aria-labelledby="checkin-progress-title">
            <div className="checkin-section-heading"><div><span className="checkin-label">{tx("checkin.progressKicker")}</span><h3 id="checkin-progress-title">{tx("checkin.where")}</h3></div></div>
            <p className="checkin-field-hint">{tx("checkin.progressHint")}</p>
            <div className="status-options" role="group" aria-label={tx("checkin.progress")}>{(["Saved", "In progress", "Done"] as const).map(status => <button type="button" key={status} aria-pressed={checkInStatus === status} className={checkInStatus === status ? "selected" : ""} disabled={checkInSaving} onClick={() => { setCheckInStatus(status); setCheckInSaved(false); setCheckInSaveError(""); }}>{status === "Done" && <Check size={13}/>} {say(status)}</button>)}</div>
          </section>

          <section className="checkin-field checkin-next-step-field" aria-labelledby="checkin-next-step-title">
            <div className="checkin-next-step-heading"><label className="checkin-label" htmlFor="next-step">{tx("checkin.nextKicker")}</label><button type="button" className="checkin-refine-button" onClick={() => void refineNextStep()} disabled={!checkInIdea || refiningNextStep || analyzingIdeaId !== null || checkInSaving}>{refiningNextStep ? tx("checkin.refining") : <><Sparkles size={13}/> {tx("checkin.refine")}</>}</button></div>
            <textarea id="next-step" value={nextStepDraft} onChange={event => { setNextStepDraft(event.target.value); setCheckInSaved(false); setCheckInSaveError(""); }} placeholder={tx("checkin.nextHint")} rows={3} disabled={checkInSaving}/>
            {refiningNextStep && <p className="checkin-ai-status" role="status">{tx("checkin.drafting")}</p>}
            {nextStepError && <p className="checkin-ai-error" role="alert">{say(nextStepError)}</p>}
            {checkInSuggestion && <aside className="checkin-suggestion"><div className="checkin-suggestion-meta">{tx("checkin.suggestionFrom")}</div><p>{checkInSuggestion.text}</p><div className="checkin-suggestion-actions"><button type="button" className="button button-dark" onClick={() => { setNextStepDraft(checkInSuggestion.text); setNextStepSuggestion(null); setCheckInSaved(false); setCheckInSaveError(""); }}>{tx("checkin.use")}</button><button type="button" className="checkin-suggestion-dismiss" onClick={() => setNextStepSuggestion(null)}>{tx("common.dismiss")}</button></div>{!checkInSuggestion.saved && <small>{tx("checkin.suggestionNotSaved")}</small>}</aside>}
          </section>
          {checkInIdea.progressUpdatedAt && <p className="checkin-updated">{tx("checkin.lastUpdate", { date: formatDate(checkInIdea.progressUpdatedAt) })}</p>}
          {checkInSaveError && <p className="storage-error" role="alert">{say(checkInSaveError)}</p>}
        </div>
        <footer className="checkin-footer"><div className="proactive-modal-actions"><button type="button" className="button button-outline-light" onClick={() => { setProactiveOpen(false); setView("inbox"); setSelectedIdea(checkInIdea); }}>{tx("checkin.viewInNotes")} <ArrowUpRight size={14}/></button><button type="button" className="button button-dark" onClick={() => void saveCheckIn()} disabled={checkInSaving || checkInSaved}>{checkInSaving ? tx("common.saving") : checkInSaved ? tx("checkin.savedShort") : checkInSaveError ? tx("checkin.saveAgain") : tx("checkin.save")} {!checkInSaving && <Check size={14}/>}</button></div>{checkInSaved && <p className="checkin-saved" role="status"><Check size={14}/> {nextStepDraft.trim() ? tx("checkin.savedWithStep") : tx("checkin.savedNote")}</p>}</footer>
      </> : null}
    </section></div>}
    </>}
  </main>;
}
