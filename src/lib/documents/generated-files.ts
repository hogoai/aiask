import type { createClient } from "../supabase/server";
import { generateSpreadsheetFile, validateSpreadsheetBytes } from "./invoice-export";
import { isSpreadsheetExportSnapshot, type SpreadsheetExportSnapshot } from "./spreadsheet-contracts";
import { GENERATED_FILE_BUCKET, GENERATED_FILE_MIME_TYPES, type GeneratedFile, type GeneratedFileKind } from "./generated-file-types";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type StoredRow = {
  id: string; parent_id: string | null; version: number; kind: GeneratedFileKind; title: string; source_label: string | null;
  file_name: string; byte_size: number; storage_path: string; conversation_id: string | null; created_at: string; deleted_at: string | null;
};
const columns = "id,parent_id,version,kind,title,source_label,file_name,byte_size,storage_path,conversation_id,created_at,deleted_at";

function spreadsheetLabels(snapshot: SpreadsheetExportSnapshot) {
  const documents = [...new Set(snapshot.records.map(item => item.document.trim()).filter(Boolean))].join(", ");
  const title = documents || snapshot.workbook?.title.trim() || snapshot.table?.name.trim() || "Excel workbook";
  return { title: title.slice(0, 180), source: documents.slice(0, 400) || null };
}

/** Save one workbook version as an independent private file. Saving it again changes nothing. */
export async function saveGeneratedSpreadsheet(supabase: Supabase, userId: string, input: {
  id: string; snapshot: SpreadsheetExportSnapshot; bytes: Uint8Array; conversationId: string; createdAt: string;
}) {
  const { data: existing, error: lookupError } = await supabase.from("generated_files").select("id")
    .eq("user_id", userId).eq("id", input.id).maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) return;
  const { snapshot, bytes } = input;
  const storagePath = `${userId}/${input.id}.xlsx`;
  const { error: uploadError } = await supabase.storage.from(GENERATED_FILE_BUCKET)
    .upload(storagePath, bytes, { contentType: GENERATED_FILE_MIME_TYPES.xlsx, upsert: false });
  // An earlier attempt may have stored the same file and then failed to add its record.
  if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;
  const labels = spreadsheetLabels(snapshot);
  const parentId = snapshot.artifact?.parentArtifactId ?? null;
  if (parentId) {
    // A new version keeps the name the user gave the previous one.
    const { data: parent, error: parentError } = await supabase.from("generated_files").select("title,deleted_at")
      .eq("user_id", userId).eq("id", parentId).maybeSingle();
    if (parentError) throw parentError;
    if (parent && !parent.deleted_at) labels.title = parent.title;
  }
  const { error } = await supabase.from("generated_files").insert({
    id: input.id, user_id: userId, parent_id: parentId, version: snapshot.artifact?.version ?? 1,
    kind: "xlsx", title: labels.title, source_label: labels.source, file_name: snapshot.fileName, byte_size: bytes.byteLength,
    storage_path: storagePath, conversation_id: input.conversationId, created_at: input.createdAt,
  });
  if (error && error.code !== "23505") throw error;
}

async function storedRows(supabase: Supabase, userId: string) {
  const { data, error } = await supabase.from("generated_files").select(columns)
    .eq("user_id", userId).order("created_at", { ascending: false }).limit(1000);
  if (error) throw error;
  return (data ?? []) as unknown as StoredRow[];
}

function visibleFiles(rows: StoredRow[]): GeneratedFile[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const root = (row: StoredRow) => {
    const seen = new Set<string>();
    let id = row.id;
    let parent = row.parent_id;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      id = parent;
      parent = byId.get(parent)?.parent_id ?? null;
    }
    return id;
  };
  return rows.filter(row => !row.deleted_at).map(row => ({
    id: row.id, familyId: root(row), version: row.version, kind: row.kind, title: row.title, sourceLabel: row.source_label,
    fileName: row.file_name, byteSize: row.byte_size, storagePath: row.storage_path, conversationId: row.conversation_id, createdAt: row.created_at,
  }));
}

/** Workbooks that exist in a conversation but have no file record, including those made before this feature. */
async function unsavedWorkbooks(supabase: Supabase, userId: string, rows: Array<{ id: string }>, conversationId?: string) {
  let query = supabase.from("ai_conversation_messages")
    .select("id,artifact_id:metadata->spreadsheetExport->artifact->>id")
    .eq("user_id", userId).eq("role", "assistant").not("metadata->spreadsheetExport", "is", null);
  if (conversationId) query = query.eq("conversation_id", conversationId);
  const { data, error } = await query.order("created_at", { ascending: true }).limit(1000);
  if (error) throw error;
  const known = new Set(rows.map(row => row.id));
  return ((data ?? []) as unknown as Array<{ id: string; artifact_id: string | null }>)
    .filter(message => !known.has(message.artifact_id ?? message.id)).map(message => message.id);
}

export async function listGeneratedFiles(supabase: Supabase, userId: string) {
  const rows = await storedRows(supabase, userId);
  return { files: visibleFiles(rows), pending: (await unsavedWorkbooks(supabase, userId, rows)).length };
}

/** Save a small batch of older workbooks so one request stays short. */
export async function syncGeneratedFiles(supabase: Supabase, userId: string, batch = 5) {
  const missing = await unsavedWorkbooks(supabase, userId, await storedRows(supabase, userId));
  let saved = 0;
  if (missing.length) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("id,conversation_id,created_at,metadata")
      .eq("user_id", userId).in("id", missing.slice(0, batch * 3)).order("created_at", { ascending: true });
    if (error) throw error;
    for (const message of data ?? []) {
      if (saved >= batch) break;
      const snapshot: unknown = message.metadata?.spreadsheetExport;
      if (!isSpreadsheetExportSnapshot(snapshot) || (snapshot.artifact && snapshot.artifact.ownerId !== userId)) continue;
      try {
        const bytes = await generateSpreadsheetFile(snapshot);
        validateSpreadsheetBytes(snapshot, bytes);
        await saveGeneratedSpreadsheet(supabase, userId, { id: snapshot.artifact?.id ?? message.id, snapshot, bytes,
          conversationId: message.conversation_id, createdAt: message.created_at });
        saved += 1;
      } catch (reason) {
        // One unreadable workbook must not block the others.
        console.warn("generated_files.sync_failed", { code: (reason as { code?: string })?.code ?? null });
      }
    }
  }
  return { ...await listGeneratedFiles(supabase, userId), saved };
}

/** Before a conversation is deleted, keep its workbooks that are not in Files yet. A storage failure stops the deletion. */
export async function keepConversationWorkbooks(supabase: Supabase, userId: string, conversationId: string) {
  const missing = await unsavedWorkbooks(supabase, userId, await storedRows(supabase, userId), conversationId);
  if (!missing.length) return;
  const { data, error } = await supabase.from("ai_conversation_messages").select("id,conversation_id,created_at,metadata")
    .eq("user_id", userId).in("id", missing).order("created_at", { ascending: true });
  if (error) throw error;
  for (const message of data ?? []) {
    const snapshot: unknown = message.metadata?.spreadsheetExport;
    if (!isSpreadsheetExportSnapshot(snapshot) || (snapshot.artifact && snapshot.artifact.ownerId !== userId)) continue;
    let bytes: Awaited<ReturnType<typeof generateSpreadsheetFile>>;
    try {
      bytes = await generateSpreadsheetFile(snapshot);
      validateSpreadsheetBytes(snapshot, bytes);
    } catch {
      // This workbook cannot be downloaded from its conversation either.
      continue;
    }
    await saveGeneratedSpreadsheet(supabase, userId, { id: snapshot.artifact?.id ?? message.id, snapshot, bytes,
      conversationId, createdAt: message.created_at });
  }
}

export async function renameGeneratedFiles(supabase: Supabase, userId: string, ids: string[], title: string) {
  const { data, error } = await supabase.from("generated_files").update({ title })
    .eq("user_id", userId).in("id", ids).is("deleted_at", null).select("id");
  if (error) throw error;
  return (data ?? []).length;
}

export async function deleteGeneratedFiles(supabase: Supabase, userId: string, ids: string[]) {
  const { data, error } = await supabase.from("generated_files").select("id,storage_path").eq("user_id", userId).in("id", ids);
  if (error) throw error;
  if (!data?.length) return;
  const { error: removeError } = await supabase.storage.from(GENERATED_FILE_BUCKET).remove(data.map(row => row.storage_path));
  if (removeError) throw removeError;
  const { error: markError } = await supabase.from("generated_files")
    .update({ deleted_at: new Date().toISOString(), title: "Deleted file", source_label: null })
    .eq("user_id", userId).in("id", data.map(row => row.id));
  if (markError) throw markError;
}
