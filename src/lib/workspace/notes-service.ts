import { removePhoto } from "./note-photo";
import { createHash } from "node:crypto";
import { getCurrentPersonalWorkspace, WorkspaceResolutionError } from "./server";
import { getAuthorizedWorkspaceIdeas } from "./authorized-ideas";
import type { IdeaRecord, IdeaStatus, NoteType } from "./browser-records";

const NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type NoteWrite = {
  id: string;
  text: string;
  createdAt: string;
  updatedAt?: string;
  status?: IdeaStatus;
  nextStep?: string;
  progressUpdatedAt?: string;
  type?: NoteType;
};

export class NotesServiceError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "NotesServiceError";
  }
}

function requireNoteId(id: string) {
  if (!NOTE_ID.test(id)) throw new NotesServiceError("invalid_note_id", 400, "Choose a valid note.");
}

function storedStatus(status?: IdeaStatus) {
  return status === "In progress" ? "in_progress" : status === "Done" ? "done" : "saved";
}

function storedType(type?: NoteType) {
  return type === "Quick Note" || type === "Reflection" || type === "Action Item" ? type : "Idea";
}

function toIdea(row: {
  id: string;
  body: string;
  status: string;
  note_type?: string | null;
  next_step: string | null;
  progress_updated_at: string | null;
  created_at: string;
  updated_at: string;
}): IdeaRecord {
  return {
    id: row.id,
    text: row.body,
    type: storedType(row.note_type as NoteType | undefined),
    status: row.status === "in_progress" ? "In progress" : row.status === "done" ? "Done" : "Saved",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.next_step ? { nextStep: row.next_step } : {}),
    ...(row.progress_updated_at ? { progressUpdatedAt: row.progress_updated_at } : {}),
  };
}

function missingNotesSchema(error: { code?: string; message?: string } | null) {
  return Boolean(error && (
    error.code === "42P01" || error.code === "PGRST205" || error.code === "42703"
    || error.message?.includes("note_type") || error.message?.includes("progress_updated_at")
  ));
}

async function verifyExpectedUser(expectedUserId: string) {
  const context = await getCurrentPersonalWorkspace();
  if (context.userId !== expectedUserId) {
    throw new NotesServiceError("account_changed", 401, "Your signed-in account changed. Reload Notes & Ideas and try again.");
  }
  return context;
}

export async function listCloudIdeas() {
  const result = await getAuthorizedWorkspaceIdeas();
  return {
    userId: result.userId,
    accountEmail: result.userEmail,
    workspace: result.workspace,
    notes: result.notes,
    totalCount: result.totalCount,
    complete: result.complete,
  };
}

export async function createCloudIdea(input: NoteWrite, expectedUserId: string) {
  requireNoteId(input.id);
  const { supabase, workspace } = await verifyExpectedUser(expectedUserId);
  const { data, error } = await supabase.from("ideas").insert({
    id: input.id,
    workspace_id: workspace.id,
    body: input.text,
    status: storedStatus(input.status),
    next_step: input.nextStep ?? null,
    note_type: storedType(input.type),
    progress_updated_at: input.progressUpdatedAt ?? null,
    created_at: input.createdAt,
    updated_at: input.updatedAt ?? input.createdAt,
  }).select("id,body,status,note_type,next_step,progress_updated_at,created_at,updated_at").single();
  if (error) {
    if (error.code === "23505") {
      const existing = await supabase.from("ideas")
        .select("id,workspace_id,body,status,note_type,next_step,progress_updated_at,created_at,updated_at")
        .eq("id", input.id).eq("workspace_id", workspace.id).maybeSingle();
      if (existing.data && existing.data.body === input.text
        && existing.data.status === storedStatus(input.status)
        && existing.data.note_type === storedType(input.type)
        && existing.data.next_step === (input.nextStep ?? null)) return toIdea(existing.data);
    }
    throw error;
  }
  return toIdea(data);
}

export async function updateCloudIdea(id: string, input: NoteWrite, expectedUserId: string, expectedUpdatedAt: string) {
  requireNoteId(id);
  if (input.id !== id) throw new NotesServiceError("invalid_note_id", 400, "The note identifier did not match.");
  if (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
    throw new NotesServiceError("invalid_note_version", 400, "Reload this note before saving changes.");
  }
  const { supabase, workspace } = await verifyExpectedUser(expectedUserId);
  const { data, error } = await supabase.from("ideas").update({
    body: input.text,
    status: storedStatus(input.status),
    next_step: input.nextStep ?? null,
    note_type: storedType(input.type),
    progress_updated_at: input.progressUpdatedAt ?? null,
    updated_at: input.updatedAt ?? new Date().toISOString(),
  }).eq("id", id).eq("workspace_id", workspace.id).eq("updated_at", expectedUpdatedAt)
    .select("id,body,status,note_type,next_step,progress_updated_at,created_at,updated_at").maybeSingle();
  if (error) throw error;
  if (!data) throw new NotesServiceError("note_conflict", 409, "This note changed on another device or was deleted. Reload Notes & Ideas and review the latest copy before trying again.");
  return toIdea(data);
}

export async function deleteCloudIdea(id: string, expectedUserId: string) {
  requireNoteId(id);
  const { supabase, workspace } = await verifyExpectedUser(expectedUserId);
  const { data, error } = await supabase.from("ideas").delete().eq("id", id).eq("workspace_id", workspace.id).select("id");
  if (error) throw error;
  if (data?.length) {
    try { await removePhoto(supabase, expectedUserId, id); }
    catch { throw new NotesServiceError("photo_cleanup_failed", 503, "The note was deleted but private photo cleanup could not be verified."); }
  }
}

export async function previewLocalIdeaImport(sourceRecordIds: string[], expectedUserId: string) {
  const { supabase, userId, userEmail, workspace } = await verifyExpectedUser(expectedUserId);
  const uniqueIds = [...new Set(sourceRecordIds)];
  const statuses = new Map<string, { status: string; targetId: string | null }>();
  for (let index = 0; index < uniqueIds.length; index += 100) {
    const batch = uniqueIds.slice(index, index + 100);
    if (batch.length === 0) continue;
    const { data, error } = await supabase.from("workspace_import_items")
      .select("source_record_id,status,target_id")
      .eq("workspace_id", workspace.id)
      .eq("source_key", "aiask-idea-box")
      .eq("record_type", "idea")
      .in("source_record_id", batch);
    if (error) throw error;
    for (const row of data ?? []) statuses.set(row.source_record_id, { status: row.status, targetId: row.target_id });
  }
  return {
    userId,
    accountEmail: userEmail,
    workspaceName: workspace.name,
    statuses: Object.fromEntries(statuses),
  };
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function stableIdeaPayload(record: IdeaRecord) {
  return JSON.stringify({
    id: record.id,
    text: record.text,
    type: storedType(record.type),
    status: storedStatus(record.status),
    nextStep: record.nextStep ?? null,
    progressUpdatedAt: record.progressUpdatedAt ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt ?? record.createdAt,
  });
}

export async function importConfirmedLocalIdeas(records: IdeaRecord[], expectedUserId: string) {
  const { supabase, userId } = await verifyExpectedUser(expectedUserId);
  const manifestHash = sha256([...new Set(records.map(record => record.id))].sort().join("\n"));
  const { data: batchId, error: batchError } = await supabase.rpc("start_idea_import_batch", {
    p_manifest_hash: manifestHash,
    p_source_schema_version: 1,
  });
  if (batchError || typeof batchId !== "string") {
    throw batchError ?? new Error("The confirmed local note import could not be started.");
  }

  const results: { sourceId: string; targetId: string | null; alreadyImported: boolean; error?: string }[] = [];
  for (const record of records) {
    const payloadHash = sha256(stableIdeaPayload(record));
    const args = {
      p_batch_id: batchId,
      p_source_record_id: record.id,
      p_payload_hash: payloadHash,
      p_preferred_idea_id: NOTE_ID.test(record.id) ? record.id : null,
      p_body: record.text,
      p_status: storedStatus(record.status),
      p_next_step: record.nextStep ?? null,
      p_note_type: storedType(record.type),
      p_progress_updated_at: record.progressUpdatedAt ?? null,
      p_created_at: record.createdAt,
      p_updated_at: record.updatedAt ?? record.createdAt,
    };
    const { data, error } = await supabase.rpc("import_local_idea", args);
    if (error) {
      const { error: ledgerError } = await supabase.rpc("mark_local_idea_import_failed", {
        p_batch_id: batchId,
        p_source_record_id: record.id,
        p_payload_hash: payloadHash,
        p_error_code: "import_failed",
      });
      if (ledgerError) throw ledgerError;
      results.push({ sourceId: record.id, targetId: null, alreadyImported: false, error: "This note could not be imported. It is still saved in this browser." });
      continue;
    }
    const row = Array.isArray(data) ? data[0] : null;
    if (!row || typeof row.target_id !== "string") {
      const { error: ledgerError } = await supabase.rpc("mark_local_idea_import_failed", {
        p_batch_id: batchId,
        p_source_record_id: record.id,
        p_payload_hash: payloadHash,
        p_error_code: "verification_failed",
      });
      if (ledgerError) throw ledgerError;
      results.push({ sourceId: record.id, targetId: null, alreadyImported: false, error: "The import result could not be verified. The browser copy was kept." });
      continue;
    }
    results.push({ sourceId: record.id, targetId: row.target_id, alreadyImported: row.already_imported === true });
  }

  const targetIds = [...new Set(results.flatMap(result => result.targetId ? [result.targetId] : []))];
  const verifiedRows = new Map<string, {
    id: string;
    body: string;
    status: string;
    note_type: string | null;
    next_step: string | null;
    progress_updated_at: string | null;
    created_at: string;
    updated_at: string;
  }>();
  const failedVerificationQueries = new Set<string>();
  for (let index = 0; index < targetIds.length; index += 100) {
    const batch = targetIds.slice(index, index + 100);
    const { data, error } = await supabase.from("ideas")
      .select("id,body,status,note_type,next_step,progress_updated_at,created_at,updated_at")
      .eq("workspace_id", (await getCurrentPersonalWorkspace()).workspace.id)
      .in("id", batch);
    if (error) for (const id of batch) failedVerificationQueries.add(id);
    else for (const row of data ?? []) verifiedRows.set(row.id, row);
  }
  const recordsById = new Map(records.map(record => [record.id, record]));
  const verifiedResults: typeof results = [];
  for (const result of results) {
    if (!result.targetId || result.error) {
      verifiedResults.push(result);
      continue;
    }
    const source = recordsById.get(result.sourceId);
    if (!source) throw new Error("The imported note could not be matched to its reviewed browser record.");
    const row = verifiedRows.get(result.targetId);
    const timestampsMatch = (stored: string | null, expected?: string) => {
      if (!expected) return stored === null;
      return Boolean(stored && Date.parse(stored) === Date.parse(expected));
    };
    const matches = source && row
      && !failedVerificationQueries.has(result.targetId)
      && row.body === source.text
      && row.status === storedStatus(source.status)
      && row.note_type === storedType(source.type)
      && row.next_step === (source.nextStep ?? null)
      && timestampsMatch(row.progress_updated_at, source.progressUpdatedAt)
      && timestampsMatch(row.created_at, source.createdAt)
      && timestampsMatch(row.updated_at, source.updatedAt ?? source.createdAt);
    if (matches) {
      verifiedResults.push(result);
      continue;
    }

    const payloadHash = sha256(stableIdeaPayload(source));
    const { error: ledgerError } = await supabase.rpc("mark_local_idea_import_failed", {
      p_batch_id: batchId,
      p_source_record_id: result.sourceId,
      p_payload_hash: payloadHash,
      p_error_code: "verification_failed",
    });
    if (ledgerError) throw ledgerError;
    verifiedResults.push({
      ...result,
      targetId: null,
      error: row ? "This note was saved but did not match its browser copy during verification. The browser copy was kept."
        : "This note could not be verified in the Workspace. The browser copy was kept.",
    });
  }

  const { data: batchStatus, error: finishError } = await supabase.rpc("finish_idea_import_batch", { p_batch_id: batchId });
  if (finishError) throw finishError;
  return {
    userId,
    batchId,
    status: typeof batchStatus === "string" ? batchStatus : "partial",
    results: verifiedResults,
    importedCount: verifiedResults.filter(result => result.targetId && !result.alreadyImported).length,
    alreadyImportedCount: verifiedResults.filter(result => result.targetId && result.alreadyImported).length,
    failedCount: verifiedResults.filter(result => result.error).length,
  };
}

export function isMissingNotesSchemaError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: string; message?: string };
  return missingNotesSchema(value) || value.code === "PGRST202" || Boolean(value.message?.includes("start_idea_import_batch"));
}

export function isWorkspaceResolutionError(error: unknown): error is WorkspaceResolutionError {
  return error instanceof WorkspaceResolutionError;
}
