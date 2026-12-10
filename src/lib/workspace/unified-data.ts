import type { AIASKContext } from "../ai/contracts";
import { calendarEventForPlanner, type ClientCalendarEvent } from "../calendar/client";
import type { ClientTask } from "../tasks/client";
import {
  emptyIdeas,
  emptyPlanner,
  localDateKey,
  type IdeaRecord,
  type PlannerData,
  type PlannerEvent,
  type PlannerTodo,
  type WorkspaceRecords,
} from "./browser-records";
import type { PlannerEventRecord, PlannerTodoRecord } from "../planner/ai-planner";

export type WorkspaceDataStatus = "ready" | "loading" | "error" | "unavailable" | "not_requested";
export type WorkspaceDataSource = "authenticated_cloud" | "legacy_browser" | "derived" | "none";
export type WorkspaceCollection<T> = {
  ownerId: string | null;
  source: WorkspaceDataSource;
  status: WorkspaceDataStatus;
  records: T[];
  error?: string;
};
export type WorkspaceRemoteCollection<T> = {
  ownerId: string | null;
  records: readonly T[];
  loading: boolean;
  error?: string;
};
export type WorkspaceDocumentReference = { id: string; title: string; classification: string; created_at: string };
export type WorkspaceConversationReference = { id: string; title: string };

export type UnifiedPlannerEvent = PlannerEvent & PlannerEventRecord & {
  cloudTaskId?: string;
  cloudBacked?: boolean;
  version?: number;
  timezoneName?: string | null;
  scheduleResolutionStatus?: "resolved" | "needs_review";
  sourceDocumentId?: string;
  sourceDocumentTitle?: string;
};
export type UnifiedPlannerTodo = PlannerTodo & PlannerTodoRecord & {
  version?: number;
  sourceDocumentId?: string;
  sourceDocumentTitle?: string;
};
export type UnifiedPlannerData = { events: UnifiedPlannerEvent[]; todos: UnifiedPlannerTodo[] };
type UnifiedWorkspaceRecords = Omit<WorkspaceRecords, "planner"> & {
  planner: { data: UnifiedPlannerData; incomplete: boolean };
};

export type UnifiedWorkspaceData = {
  ownerId: string | null;
  mode: "cloud" | "local" | "signed_out";
  collections: {
    ideas: WorkspaceCollection<IdeaRecord>;
    tasks: WorkspaceCollection<UnifiedPlannerTodo>;
    calendarEvents: WorkspaceCollection<UnifiedPlannerEvent>;
    taskDeadlineProjections: WorkspaceCollection<UnifiedPlannerEvent>;
    documents: WorkspaceCollection<WorkspaceDocumentReference>;
    conversations: WorkspaceCollection<WorkspaceConversationReference>;
    legacyBrowser: WorkspaceCollection<WorkspaceRecords>;
  };
  /** Projection-ready records for existing Workspace and AI context builders. */
  records: UnifiedWorkspaceRecords;
};

type UnifiedWorkspaceInput = {
  ownerId: string | null;
  cloudEnabled: boolean;
  localRecords: WorkspaceRecords;
  tasks?: WorkspaceRemoteCollection<ClientTask>;
  calendarEvents?: WorkspaceRemoteCollection<ClientCalendarEvent>;
  ideas?: WorkspaceRemoteCollection<IdeaRecord>;
  documents?: WorkspaceRemoteCollection<WorkspaceDocumentReference>;
  conversations?: WorkspaceRemoteCollection<WorkspaceConversationReference>;
};

function localCollection<T>(records: readonly T[], incomplete: boolean): WorkspaceCollection<T> {
  return { ownerId: null, source: "legacy_browser", status: incomplete ? "error" : "ready", records: [...records] };
}

function remoteCollection<T>(ownerId: string | null, remote?: WorkspaceRemoteCollection<T>): WorkspaceCollection<T> {
  if (!ownerId) return { ownerId: null, source: "none", status: "unavailable", records: [] };
  if (!remote || remote.ownerId !== ownerId) return { ownerId, source: "authenticated_cloud", status: "loading", records: [] };
  return {
    ownerId,
    source: "authenticated_cloud",
    status: remote.error ? "error" : remote.loading ? "loading" : "ready",
    records: [...remote.records],
    ...(remote.error ? { error: remote.error } : {}),
  };
}

export function cloudTaskToPlanner(task: ClientTask, ownerId: string): UnifiedPlannerTodo {
  return {
    ownerId,
    id: task.id,
    ideaId: task.ideaId,
    eventId: null,
    title: task.title,
    description: task.description,
    dueDate: task.dueDate ?? "",
    status: task.status === "done" ? "Done" : "Open",
    priority: task.priority,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    completedAt: task.completedAt ?? undefined,
    remindAt: task.remindAt ?? undefined,
    remindedAt: task.remindedAt ?? undefined,
    reminderPending: task.reminderPending ?? undefined,
    sourceDocumentId: task.sourceDocumentId ?? undefined,
    originConversationId: task.originConversationId ?? undefined,
    version: task.version,
  };
}

function localPlannerData(planner: PlannerData): UnifiedPlannerData {
  return {
    todos: planner.todos.map(todo => ({ ...todo })),
    events: planner.events.map(event => ({
      ...event,
      description: event.description ?? event.title,
      createdAt: typeof (event as Partial<PlannerEventRecord>).createdAt === "string"
        ? (event as Partial<PlannerEventRecord>).createdAt!
        : "",
    })),
  };
}

function uniqueById<T extends { id: string }>(records: readonly T[]) {
  const seen = new Set<string>();
  return records.filter(record => {
    if (seen.has(record.id)) return false;
    seen.add(record.id);
    return true;
  });
}

/**
 * Composes the authenticated Workspace view. A configured cloud account never falls back to
 * browser business records; those remain available only in the separate legacyBrowser collection.
 */
export function composeUnifiedWorkspaceData(input: UnifiedWorkspaceInput): UnifiedWorkspaceData {
  const legacyBrowser: WorkspaceCollection<WorkspaceRecords> = {
    ownerId: null,
    source: "legacy_browser",
    status: input.localRecords.ideas.incomplete || input.localRecords.planner.incomplete ? "error" : "ready",
    records: [input.localRecords],
  };

  if (!input.cloudEnabled) {
    const ideas = localCollection(input.localRecords.ideas.data, input.localRecords.ideas.incomplete);
    const localPlanner = localPlannerData(input.localRecords.planner.data);
    const taskDeadlineProjections = localCollection(localPlanner.events.filter(event => event.origin === "task-deadline"), input.localRecords.planner.incomplete);
    return {
      ownerId: null,
      mode: "local",
      collections: {
        ideas,
        tasks: localCollection(localPlanner.todos, input.localRecords.planner.incomplete),
        calendarEvents: localCollection(localPlanner.events.filter(event => event.origin !== "task-deadline"), input.localRecords.planner.incomplete),
        taskDeadlineProjections: { ...taskDeadlineProjections, source: "derived" },
        documents: { ownerId: null, source: "none", status: "not_requested", records: [] },
        conversations: { ownerId: null, source: "none", status: "not_requested", records: [] },
        legacyBrowser,
      },
      records: { ...input.localRecords, planner: { ...input.localRecords.planner, data: localPlanner } },
    };
  }

  if (!input.ownerId) {
    const unavailableIdeas: WorkspaceCollection<IdeaRecord> = { ownerId: null, source: "none", status: "unavailable", records: [] };
    const unavailableTasks: WorkspaceCollection<UnifiedPlannerTodo> = { ownerId: null, source: "none", status: "unavailable", records: [] };
    const unavailableCalendar: WorkspaceCollection<UnifiedPlannerEvent> = { ownerId: null, source: "none", status: "unavailable", records: [] };
    return {
      ownerId: null,
      mode: "signed_out",
      collections: {
        ideas: unavailableIdeas,
        tasks: unavailableTasks,
        calendarEvents: unavailableCalendar,
        taskDeadlineProjections: { ...unavailableCalendar, source: "derived" },
        documents: { ownerId: null, source: "none", status: "unavailable", records: [] },
        conversations: { ownerId: null, source: "none", status: "unavailable", records: [] },
        legacyBrowser,
      },
      records: { ideas: { data: emptyIdeas, incomplete: true }, planner: { data: localPlannerData(emptyPlanner), incomplete: true } },
    };
  }

  const taskCollection = remoteCollection(input.ownerId, input.tasks);
  const calendarCollection = remoteCollection(input.ownerId, input.calendarEvents);
  const ideaCollection = remoteCollection(input.ownerId, input.ideas);
  const tasks = uniqueById(taskCollection.records).map(task => cloudTaskToPlanner(task, input.ownerId!));
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const actualEvents: UnifiedPlannerEvent[] = uniqueById(calendarCollection.records).map(record => {
    const event = calendarEventForPlanner(record);
    const linkedTask = record.taskId ? tasksById.get(record.taskId) : undefined;
    return {
      ...event,
      description: event.description ?? record.description,
      createdAt: record.createdAt,
      ownerId: input.ownerId!,
      completed: linkedTask?.status === "Done",
      cloudTaskId: record.taskId ?? undefined,
      cloudBacked: true,
      version: record.version,
      timezoneName: record.timezoneName,
      scheduleResolutionStatus: record.scheduleResolutionStatus,
      sourceDocumentId: record.sourceDocumentId ?? undefined,
    };
  });
  const taskDeadlineProjections = tasks.filter(task => task.dueDate
    && !actualEvents.some(event => event.todoId === task.id && event.scheduledDate === task.dueDate))
    .map(task => ({
      ownerId: input.ownerId!,
      id: "cloud-task-deadline:" + task.id,
      todoId: task.id,
      cloudTaskId: task.id,
      title: task.title,
      description: task.title,
      scheduledDate: task.dueDate,
      scheduledTime: null,
      ideaId: task.ideaId,
      priority: task.priority,
      createdAt: task.createdAt ?? "",
      completed: task.status === "Done",
      origin: "task-deadline" as const,
    }));
  const projections: WorkspaceCollection<UnifiedPlannerEvent> = {
    ownerId: input.ownerId,
    source: "derived",
    status: taskCollection.status,
    records: taskDeadlineProjections,
    ...(taskCollection.error ? { error: taskCollection.error } : {}),
  };
  const documents = remoteCollection(input.ownerId, input.documents);
  const conversations = remoteCollection(input.ownerId, input.conversations);
  const records: UnifiedWorkspaceRecords = {
    ideas: { data: ideaCollection.records, incomplete: ideaCollection.status !== "ready" },
    planner: {
      data: { todos: tasks, events: [...actualEvents, ...taskDeadlineProjections] },
      incomplete: taskCollection.status !== "ready" || calendarCollection.status !== "ready",
    },
  };
  return {
    ownerId: input.ownerId,
    mode: "cloud",
    collections: {
      ideas: ideaCollection,
      tasks: { ...taskCollection, records: tasks },
      calendarEvents: { ...calendarCollection, records: actualEvents },
      taskDeadlineProjections: projections,
      documents,
      conversations,
      legacyBrowser,
    },
    records,
  };
}

function shortContextText(value: string, limit = 320) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit - 3).trimEnd() + "..." : text;
}

/** Bounded Workspace context for the Coach. It intentionally excludes document bodies and transcripts. */
export function buildUnifiedWorkspaceAIContext(ideas: readonly IdeaRecord[], planner: PlannerData, now: Date): AIASKContext {
  const orderedIdeas = [...ideas].sort((a, b) => (b.progressUpdatedAt ?? b.updatedAt ?? b.createdAt).localeCompare(a.progressUpdatedAt ?? a.updatedAt ?? a.createdAt));
  const recentIdeas = orderedIdeas.slice(0, 5);
  const outcomes = orderedIdeas.filter(idea => idea.status === "Done" || Boolean(idea.progressUpdatedAt)).slice(0, 3);
  const openTasks = [...planner.todos].filter(todo => todo.status !== "Done").sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999")).slice(0, 5);
  const completedTasks = [...planner.todos].filter(todo => todo.status === "Done").sort((a, b) => (b.completedAt ?? b.dueDate ?? "").localeCompare(a.completedAt ?? a.dueDate ?? "")).slice(0, 3);
  const today = localDateKey(now);
  const end = new Date(now);
  end.setDate(end.getDate() + 14);
  const endDate = localDateKey(end);
  const upcomingEvents = planner.events.filter(event => event.origin !== "task-deadline" && event.scheduledDate >= today && event.scheduledDate <= endDate)
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || (a.scheduledTime ?? "").localeCompare(b.scheduledTime ?? "")).slice(0, 5);
  return {
    relevantNotes: recentIdeas.map(idea => `${idea.type ?? "Idea"}: ${shortContextText(idea.text)} | Status: ${idea.status ?? "Saved"}${idea.nextStep ? " | Next step: " + shortContextText(idea.nextStep) : ""}`),
    relevantDecisions: outcomes.map(idea => `Progress record: ${shortContextText(idea.text)} | Status: ${idea.status ?? "Saved"}${idea.nextStep ? " | Note: " + shortContextText(idea.nextStep) : ""}`),
    relevantTasks: [
      ...openTasks.map(todo => `Open action: ${shortContextText(todo.title)}${todo.dueDate ? " | Due: " + todo.dueDate : ""}`),
      ...completedTasks.map(todo => `Completed action: ${shortContextText(todo.title)}${todo.completedAt ? " | Completed: " + todo.completedAt.slice(0, 10) : ""}`),
    ],
    relevantCalendarItems: upcomingEvents.map(event => `Calendar plan: ${shortContextText(event.title)} | Date: ${event.scheduledDate}${event.scheduledTime ? " | Time: " + event.scheduledTime : ""}`),
  };
}
