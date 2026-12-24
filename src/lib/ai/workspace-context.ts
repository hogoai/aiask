import "server-only";

import type { PartnerRole } from "./contracts";
import {
  buildAIWorkspaceContext,
  getRoleAIContextSources,
  type AIContextCandidate,
  type AIContextSource,
  type AIContextSourceData,
  type AIWorkspaceContextOptions,
} from "./context-engine";
import { getCurrentPersonalWorkspace, WorkspaceResolutionError } from "../workspace/server";
import { isCloudWorkflowState } from "../proactive/validation";
import type { WorkflowState } from "../proactive/contracts";

const MAX_SOURCE_ROWS = 80;
const MAX_PROACTIVE_CASES = 8;

export class AIWorkspaceContextError extends Error {
  constructor(readonly code: "account_changed" | "missing_reference" | "workspace_unavailable", readonly status: number, message: string) {
    super(message);
    this.name = "AIWorkspaceContextError";
  }
}

function safeCode(error: unknown) {
  const detail = error as { code?: unknown };
  return typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null;
}

function reportFailure(source: string, error: unknown) {
  console.error("ai.workspace_context.source_failed", { source, code: safeCode(error) });
}

function sourceData(records: AIContextCandidate[], truncated: boolean): AIContextSourceData {
  return { status: truncated ? "incomplete" : records.length ? "ready" : "empty", records };
}

export function activeWorkflowRecords(value: unknown, ownerId: string, role?: PartnerRole): { records: AIContextCandidate[]; incomplete: boolean; proactiveEnabled: boolean } {
  if (!isCloudWorkflowState(value, ownerId)) throw new Error("workflow_state_invalid");
  const state = value as WorkflowState;
  const activeCases = state.cases
    .filter(item => !["resolved", "dismissed", "snoozed"].includes(item.workflowStatus))
    .filter(item => !role || item.assignedRoleId === role)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const records: AIContextCandidate[] = [];
  if (state.settings) {
    const categories = state.settings.notificationCategories?.join(", ") || "default categories";
    records.push({
      source: "proactive",
      evidence: "user_record",
      text: `Saved proactive preferences: assistance ${state.settings.enabled ? "enabled" : "disabled"}; notification categories: ${categories}.`,
      relevanceText: "proactive user preferences follow-up reminders daily question limit",
    });
  }
  for (const item of activeCases.slice(0, MAX_PROACTIVE_CASES)) {
    records.push({
      source: "proactive",
      recordId: item.id,
      evidence: "derived_signal",
      updatedAt: item.updatedAt,
      text: `Active workflow signal for ${item.sourceType}: ${item.triggerType}; workflow status ${item.workflowStatus}. Trigger reason: ${item.triggerReason}.`,
      relevanceText: `${item.triggerReason} ${item.sourceSnapshot.title} ${item.sourceSnapshot.dueDate ?? ""}`,
    });
    const confirmed = item.memory.confirmedFacts.slice(-1)[0];
    if (confirmed) records.push({
      source: "proactive",
      recordId: confirmed.id,
      evidence: "user_confirmed",
      updatedAt: confirmed.confirmedAt,
      text: `User-confirmed follow-up: ${confirmed.text}`,
      relevanceText: confirmed.text,
    });
    const answer = item.memory.answers.slice(-1)[0];
    if (answer && !confirmed) records.push({
      source: "proactive",
      recordId: answer.id,
      evidence: "user_confirmed",
      updatedAt: answer.answeredAt,
      text: `User follow-up answer: ${answer.text}`,
      relevanceText: answer.text,
    });
  }
  return { records, proactiveEnabled: state.settings.enabled, incomplete: activeCases.length > MAX_PROACTIVE_CASES };
}

/** Reads only user-selected categories from the server-verified personal Workspace. */
export async function buildAuthenticatedAIWorkspaceContext(input: {
  expectedUserId: string;
  role: PartnerRole;
  userRequest: string;
  options: AIWorkspaceContextOptions;
  selectedIdeaId?: string;
  selectedDocumentId?: string;
  selectedDocumentIds?: readonly string[];
}) {
  let context;
  try {
    context = await getCurrentPersonalWorkspace();
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) throw error;
    throw new AIWorkspaceContextError("workspace_unavailable", 503, "The personal Workspace could not be verified.");
  }
  if (context.userId !== input.expectedUserId) {
    throw new AIWorkspaceContextError("account_changed", 409, "The signed-in account changed. Reload the AI Partner before continuing.");
  }

  const sources: Record<AIContextSource, AIContextSourceData> = {
    notes: { status: "not_requested", records: [] },
    tasks: { status: "not_requested", records: [] },
    calendar: { status: "not_requested", records: [] },
    proactive: { status: "not_requested", records: [] },
    document: { status: "not_requested", records: [] },
  };
  const allowedSources = new Set(getRoleAIContextSources(input.role));
  const requestedByRole: Record<AIContextSource, boolean> = {
    notes: input.options.notes && allowedSources.has("notes"),
    tasks: input.options.tasks && allowedSources.has("tasks"),
    calendar: input.options.calendar && allowedSources.has("calendar"),
    proactive: input.options.proactive && allowedSources.has("proactive"),
    document: Boolean(input.selectedDocumentId),
  };

  if (input.selectedIdeaId) {
    const { data, error } = await context.supabase.from("ideas").select("id")
      .eq("id", input.selectedIdeaId).eq("workspace_id", context.workspace.id).maybeSingle();
    if (error) {
      reportFailure("selected_idea", error);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "The selected Note or Idea could not be verified.");
    }
    if (!data) throw new AIWorkspaceContextError("missing_reference", 404, "The selected Note or Idea is no longer available in this Workspace.");
  }

  for (const id of input.selectedDocumentIds ?? (input.selectedDocumentId ? [input.selectedDocumentId] : [])) {
    const { data, error } = await context.supabase.from("documents")
      .select("id,title,classification,created_at")
      .eq("id", id).eq("user_id", context.userId).maybeSingle();
    if (error) {
      reportFailure("selected_document", error);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "The selected document reference could not be verified.");
    }
    if (!data) throw new AIWorkspaceContextError("missing_reference", 404, "The selected document is no longer available to this account.");
    sources.document = { status: "ready", records: [...sources.document.records, {
      source: "document",
      recordId: data.id,
      evidence: "selected_reference",
      updatedAt: data.created_at,
      text: `Selected document reference: ${data.title}${data.classification ? ` (${data.classification})` : ""}. Only metadata is included; document contents and storage details are excluded.`,
      relevanceText: `${data.title} ${data.classification ?? ""}`,
    }] };
  }

  if (requestedByRole.notes) {
    const noteQuery = await context.supabase.from("ideas")
      .select("id,workspace_id,body,status,next_step,note_type,progress_updated_at,created_at,updated_at")
      .eq("workspace_id", context.workspace.id).order("updated_at", { ascending: false }).limit(MAX_SOURCE_ROWS + 1);
    let noteRows: unknown[] = noteQuery.data ?? [];
    let noteError = noteQuery.error;
    if (noteError && ["42703", "PGRST204"].includes(noteError.code ?? "") && noteError.message?.includes("note_type")) {
      const fallbackQuery = await context.supabase.from("ideas")
        .select("id,workspace_id,body,status,next_step,progress_updated_at,created_at,updated_at")
        .eq("workspace_id", context.workspace.id).order("updated_at", { ascending: false }).limit(MAX_SOURCE_ROWS + 1);
      noteRows = fallbackQuery.data ?? [];
      noteError = fallbackQuery.error;
    }
    if (noteError) {
      reportFailure("notes", noteError);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "Selected Notes & Ideas context could not be loaded, so no AI request was sent.");
    }
    const rows = noteRows as {
      id: string;
      workspace_id: string;
      body: string;
      status: string;
      note_type?: string | null;
      next_step: string | null;
      progress_updated_at: string | null;
      created_at: string;
      updated_at: string;
    }[];
    if (rows.some(row => row.workspace_id !== context.workspace.id)) throw new AIWorkspaceContextError("workspace_unavailable", 503, "Workspace context could not be verified.");
    const records: AIContextCandidate[] = rows.slice(0, MAX_SOURCE_ROWS).map(row => ({
      source: "notes",
      recordId: row.id,
      evidence: "user_record",
      updatedAt: row.updated_at ?? row.created_at,
      text: `Saved ${row.note_type ?? "Note"} (${row.status}): ${row.body}${row.next_step ? ` Next step: ${row.next_step}` : ""}`,
      relevanceText: `${row.body} ${row.next_step ?? ""} ${row.status}`,
    }));
    sources.notes = sourceData(records, rows.length > MAX_SOURCE_ROWS);
  }

  if (requestedByRole.tasks) {
    const result = await context.supabase.from("tasks")
      .select("id,workspace_id,title,description,status,priority,due_date,due_at,completed_at,remind_at,updated_at,created_at")
      .eq("workspace_id", context.workspace.id).order("updated_at", { ascending: false }).limit(MAX_SOURCE_ROWS + 1);
    if (result.error) {
      reportFailure("tasks", result.error);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "Selected To-do context could not be loaded, so no AI request was sent.");
    }
    const rows = result.data ?? [];
    if (rows.some(row => row.workspace_id !== context.workspace.id)) throw new AIWorkspaceContextError("workspace_unavailable", 503, "Workspace context could not be verified.");
    const records: AIContextCandidate[] = rows.slice(0, MAX_SOURCE_ROWS).map(row => ({
      source: "tasks",
      recordId: row.id,
      evidence: "user_record",
      updatedAt: row.updated_at ?? row.created_at,
      text: `Task: ${row.title}; status ${row.status}; priority ${row.priority}${row.due_date ? `; date-only due date ${row.due_date}` : row.due_at ? `; legacy due time ${row.due_at}` : ""}${row.completed_at ? `; completed ${row.completed_at}` : ""}${row.remind_at ? `; reminder ${row.remind_at}` : ""}${row.description ? `; details: ${row.description}` : ""}`,
      relevanceText: `${row.title} ${row.description ?? ""} ${row.status} ${row.priority} ${row.due_date ?? ""} ${row.due_at ?? ""}`,
    }));
    sources.tasks = sourceData(records, rows.length > MAX_SOURCE_ROWS);
  }

  if (requestedByRole.calendar) {
    const result = await context.supabase.from("calendar_events")
      .select("id,workspace_id,title,starts_at,notes,priority,source_local_date,source_local_time,timezone_name,schedule_resolution_status,updated_at,created_at")
      .eq("workspace_id", context.workspace.id).order("updated_at", { ascending: false }).limit(MAX_SOURCE_ROWS + 1);
    if (result.error) {
      reportFailure("calendar", result.error);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "Selected Calendar context could not be loaded, so no AI request was sent.");
    }
    const rows = result.data ?? [];
    if (rows.some(row => row.workspace_id !== context.workspace.id)) throw new AIWorkspaceContextError("workspace_unavailable", 503, "Workspace context could not be verified.");
    const records: AIContextCandidate[] = rows.slice(0, MAX_SOURCE_ROWS).map(row => {
      const localSchedule = [row.source_local_date, row.source_local_time].filter(Boolean).join(" ");
      return {
        source: "calendar",
        recordId: row.id,
        evidence: "user_record",
        updatedAt: row.updated_at ?? row.created_at,
        text: `Calendar event: ${row.title}${localSchedule ? `; saved local schedule ${localSchedule}` : row.starts_at ? `; saved timestamp ${row.starts_at}` : "; date/time unresolved"}${row.timezone_name ? `; timezone ${row.timezone_name}` : ""}${row.schedule_resolution_status === "needs_review" ? "; schedule needs review" : ""}${row.priority ? `; priority ${row.priority}` : ""}${row.notes ? `; notes: ${row.notes}` : ""}`,
        relevanceText: `${row.title} ${row.notes ?? ""} ${localSchedule} ${row.starts_at ?? ""}`,
      };
    });
    sources.calendar = sourceData(records, rows.length > MAX_SOURCE_ROWS);
  }

  let proactiveEnabled: boolean | undefined;
  if (requestedByRole.proactive) {
    const result = await context.supabase.from("proactive_workspace_state")
      .select("state").eq("workspace_id", context.workspace.id).maybeSingle();
    if (result.error) {
      reportFailure("proactive", result.error);
      throw new AIWorkspaceContextError("workspace_unavailable", 503, "Selected proactive context could not be loaded, so no AI request was sent.");
    }
    if (!result.data) sources.proactive = { status: "empty", records: [] };
    else {
      try {
        const extracted = activeWorkflowRecords(result.data.state, context.userId, input.role);
        proactiveEnabled = extracted.proactiveEnabled;
        sources.proactive = sourceData(extracted.records, extracted.incomplete);
      } catch {
        reportFailure("proactive", { code: "invalid_state" });
        throw new AIWorkspaceContextError("workspace_unavailable", 503, "Saved proactive context could not be verified, so no AI request was sent.");
      }
    }
  }

  const built = buildAIWorkspaceContext({
    role: input.role,
    userRequest: input.userRequest,
    options: input.options,
    sources,
    ...(input.selectedIdeaId ? { excludeRecordIds: [input.selectedIdeaId] } : {}),
  });
  return { ...built, proactiveEnabled };
}
