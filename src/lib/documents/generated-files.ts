import type { createClient } from "../supabase/server";
import { generateSpreadsheetFile, validateSpreadsheetBytes } from "./invoice-export";
import { isSpreadsheetExportSnapshot, type SpreadsheetExportSnapshot } from "./spreadsheet-contracts";
import { generateDocumentFile } from "./document-file";
import { isWordSnapshot, wordFormat, type WordSnapshot } from "./word-contracts";
import { generateSlidesFile, validateSlidesBytes } from "./slides-file";
import { isSlideSnapshot, type SlideSnapshot } from "./slides-contracts";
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

/** Save one version as an independent private file. Saving it again changes nothing. */
async function saveGeneratedFile(supabase: Supabase, userId: string, input: {
  id: string; kind: GeneratedFileKind; title: string; source: string | null; fileName: string; parentId: string | null; version: number;
  bytes: Uint8Array; conversationId: string; createdAt: string;
}) {
  const { data: existing, error: lookupError } = await supabase.from("generated_files").select("id")
    .eq("user_id", userId).eq("id", input.id).maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) return;
  const { bytes, kind, parentId } = input;
  const storagePath = `${userId}/${input.id}.${kind}`;
  const { error: uploadError } = await supabase.storage.from(GENERATED_FILE_BUCKET)
    .upload(storagePath, bytes, { contentType: GENERATED_FILE_MIME_TYPES[kind], upsert: false });
  // An earlier attempt may have stored the same file and then failed to add its record.
  if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;
  let { title } = input;
  if (parentId) {
    // A new version keeps the name the user gave the previous one.
    const { data: parent, error: parentError } = await supabase.from("generated_files").select("title,deleted_at")
      .eq("user_id", userId).eq("id", parentId).maybeSingle();
    if (parentError) throw parentError;
    if (parent && !parent.deleted_at) title = parent.title;
  }
  const { error } = await supabase.from("generated_files").insert({
    id: input.id, user_id: userId, parent_id: parentId, version: input.version,
    kind, title, source_label: input.source, file_name: input.fileName, byte_size: bytes.byteLength,
    storage_path: storagePath, conversation_id: input.conversationId, created_at: input.createdAt,
  });
  if (error && error.code !== "23505") throw error;
}

export async function saveGeneratedSpreadsheet(supabase: Supabase, userId: string, input: {
  id: string; snapshot: SpreadsheetExportSnapshot; bytes: Uint8Array; conversationId: string; createdAt: string;
}) {
  const { snapshot, ...file } = input;
  await saveGeneratedFile(supabase, userId, { ...file, ...spreadsheetLabels(snapshot), kind: "xlsx", fileName: snapshot.fileName,
    parentId: snapshot.artifact?.parentArtifactId ?? null, version: snapshot.artifact?.version ?? 1 });
}

export async function saveGeneratedWord(supabase: Supabase, userId: string, snapshot: WordSnapshot, bytes: Uint8Array) {
  const { id, version, parentArtifactId, conversationId, createdAt } = snapshot.artifact;
  await saveGeneratedFile(supabase, userId, { id, version, conversationId, createdAt, bytes, kind: wordFormat(snapshot), source: null,
    title: snapshot.content.title, fileName: snapshot.fileName, parentId: parentArtifactId ?? null });
}

export async function saveGeneratedSlides(supabase: Supabase, userId: string, snapshot: SlideSnapshot, bytes: Uint8Array) {
  const { id, version, parentArtifactId, conversationId, createdAt } = snapshot.artifact;
  await saveGeneratedFile(supabase, userId, { id, version, conversationId, createdAt, bytes, kind: "pptx", source: null,
    title: snapshot.content.title, fileName: snapshot.fileName, parentId: parentArtifactId ?? null });
}

type SavedMessage = { id: string; conversation_id: string; created_at: string; metadata: Record<string, unknown> | null };

/** Rebuild the file held in a message. Returns the step that saves it, or null when there is nothing valid to save. */
async function fileInMessage(supabase: Supabase, userId: string, message: SavedMessage) {
  const word = message.metadata?.wordDocument;
  if (word !== undefined) {
    if (!isWordSnapshot(word) || word.artifact.ownerId !== userId) return null;
    const { bytes } = await generateDocumentFile(word);
    return () => saveGeneratedWord(supabase, userId, word, bytes);
  }
  const slides = message.metadata?.slideDeck;
  if (slides !== undefined) {
    if (!isSlideSnapshot(slides) || slides.artifact.ownerId !== userId) return null;
    const bytes = await generateSlidesFile(slides.content, slides.artifact.createdAt);
    await validateSlidesBytes(slides.content, bytes);
    return () => saveGeneratedSlides(supabase, userId, slides, bytes);
  }
  const snapshot = message.metadata?.spreadsheetExport;
  if (!isSpreadsheetExportSnapshot(snapshot) || (snapshot.artifact && snapshot.artifact.ownerId !== userId)) return null;
  const bytes = await generateSpreadsheetFile(snapshot);
  validateSpreadsheetBytes(snapshot, bytes);
  return () => saveGeneratedSpreadsheet(supabase, userId, { id: snapshot.artifact?.id ?? message.id, snapshot, bytes,
    conversationId: message.conversation_id, createdAt: message.created_at });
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

/** Messages whose file has no record yet, including workbooks made before this feature. */
async function unsavedFiles(supabase: Supabase, userId: string, rows: Array<{ id: string }>, conversationId?: string) {
  const known = new Set(rows.map(row => row.id));
  const found = await Promise.all((["spreadsheetExport", "wordDocument", "slideDeck"] as const).map(async key => {
    let query = supabase.from("ai_conversation_messages")
      .select(`id,created_at,artifact_id:metadata->${key}->artifact->>id`)
      .eq("user_id", userId).eq("role", "assistant").not(`metadata->${key}`, "is", null);
    if (conversationId) query = query.eq("conversation_id", conversationId);
    const { data, error } = await query.order("created_at", { ascending: true }).limit(1000);
    if (error) throw error;
    return (data ?? []) as unknown as Array<{ id: string; created_at: string; artifact_id: string | null }>;
  }));
  return found.flat().sort((a, b) => a.created_at.localeCompare(b.created_at)).filter(message => {
    const id = message.artifact_id ?? message.id;
    if (known.has(id)) return false;
    // A reply that only shows an existing document again is not another file.
    known.add(id);
    return true;
  }).map(message => message.id);
}

export async function listGeneratedFiles(supabase: Supabase, userId: string) {
  const rows = await storedRows(supabase, userId);
  return { files: visibleFiles(rows), pending: (await unsavedFiles(supabase, userId, rows)).length };
}

/** Save a small batch of older files so one request stays short. */
export async function syncGeneratedFiles(supabase: Supabase, userId: string, batch = 5) {
  const missing = await unsavedFiles(supabase, userId, await storedRows(supabase, userId));
  let saved = 0;
  if (missing.length) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("id,conversation_id,created_at,metadata")
      .eq("user_id", userId).in("id", missing.slice(0, batch * 3)).order("created_at", { ascending: true });
    if (error) throw error;
    for (const message of data ?? []) {
      if (saved >= batch) break;
      try {
        const save = await fileInMessage(supabase, userId, message);
        if (!save) continue;
        await save();
        saved += 1;
      } catch (reason) {
        // One unreadable file must not block the others.
        console.warn("generated_files.sync_failed", { code: (reason as { code?: string })?.code ?? null });
      }
    }
  }
  return { ...await listGeneratedFiles(supabase, userId), saved };
}

/** Before a conversation is deleted, keep its files that are not in Files yet. A storage failure stops the deletion. */
export async function keepConversationFiles(supabase: Supabase, userId: string, conversationId: string) {
  const missing = await unsavedFiles(supabase, userId, await storedRows(supabase, userId), conversationId);
  if (!missing.length) return;
  const { data, error } = await supabase.from("ai_conversation_messages").select("id,conversation_id,created_at,metadata")
    .eq("user_id", userId).in("id", missing).order("created_at", { ascending: true });
  if (error) throw error;
  for (const message of data ?? []) {
    let save: Awaited<ReturnType<typeof fileInMessage>>;
    try { save = await fileInMessage(supabase, userId, message); }
    // This file cannot be downloaded from its conversation either.
    catch { continue; }
    await save?.();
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
