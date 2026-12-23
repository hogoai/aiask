import { createClient } from "../supabase/client";
import { hasValidSignature } from "./signature";
import { DOCUMENT_BUCKET, DOCUMENT_MIME_TYPES, MAX_DOCUMENT_BYTES, type DocumentClassification, type DocumentMimeType, type DocumentRecord } from "./types";

const allowedTypes = new Set<string>(DOCUMENT_MIME_TYPES);
const officeMimeTypesByExtension: Record<string, DocumentMimeType> = {
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const fileExtensionsByMimeType: Record<DocumentMimeType, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
const documentSelect = "id,user_id,title,classification,note_text,file_name,mime_type,byte_size,storage_path,created_at";
function fileExtension(type: DocumentMimeType) {
  return fileExtensionsByMimeType[type];
}

function matchesCapture(existing: DocumentRecord, record: Omit<DocumentRecord, "created_at">) {
  return existing.id === record.id && existing.user_id === record.user_id && existing.title === record.title &&
    existing.classification === record.classification && existing.note_text === record.note_text &&
    existing.file_name === record.file_name && existing.mime_type === record.mime_type &&
    existing.byte_size === record.byte_size && existing.storage_path === record.storage_path;
}

export function documentMimeType(file: File): DocumentMimeType | null {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  const officeMimeType = officeMimeTypesByExtension[extension];
  if (officeMimeType) {
    const zipOfficeFile = extension === "docx" || extension === "xlsx";
    const acceptedBrowserTypes = ["", officeMimeType, "application/octet-stream", ...(zipOfficeFile ? ["application/zip"] : [])];
    return acceptedBrowserTypes.includes(file.type) ? officeMimeType : null;
  }
  return allowedTypes.has(file.type) ? file.type as DocumentMimeType : null;
}

export function safeFileName(name: string) {
  return name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 240) || "document";
}

export async function savePrivateCapture(
  userId: string,
  file: File | null,
  classification: DocumentClassification = "Document",
  title = "",
  noteText = "",
  captureId = crypto.randomUUID(),
) {
  if (!file && (classification !== "Note & Idea" || !noteText.trim())) {
    throw new Error("Choose a photo or file. Text-only captures must be saved as Note & Idea.");
  }
  const mimeType = file ? documentMimeType(file) : null;
  if (file && (!mimeType || file.size < 1 || file.size > MAX_DOCUMENT_BYTES || !await hasValidSignature(file, mimeType))) {
    throw new Error("Choose a valid image, PDF or Office document up to 10 MB.");
  }
  const client = createClient();
  const id = captureId;
  const originalName = file ? safeFileName(file.name) : null;
  const displayTitle = (title.trim() || (originalName ? originalName.replace(/\.[^.]+$/, "") : noteText.trim().split(/\r?\n/).find(line => line.trim())) || "Untitled Note")
    .replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 180);
  const storagePath = file && mimeType ? `${userId}/${id}.${fileExtension(mimeType)}` : null;
  const record = {
    id,
    user_id: userId,
    title: displayTitle,
    classification,
    note_text: noteText.trim() || null,
    file_name: originalName,
    mime_type: mimeType,
    byte_size: file?.size ?? null,
    storage_path: storagePath,
  };
  const { data: existing, error: lookupError } = await client.from("documents").select(documentSelect)
    .eq("id", id).eq("user_id", userId).maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) {
    if (matchesCapture(existing as DocumentRecord, record)) return existing as DocumentRecord;
    throw new Error("A document with these capture details already exists. Open it from your library or start a new capture.");
  }
  let uploaded = false;
  let uploadAttempted = false;
  try {
    if (file && mimeType && storagePath) {
      const storage = client.storage.from(DOCUMENT_BUCKET);
      // The request id is stable across retries. Remove only this same-account,
      // unreferenced path so a lost upload acknowledgement cannot block retry.
      const { error: cleanupError } = await storage.remove([storagePath]);
      if (cleanupError) throw cleanupError;
      uploadAttempted = true;
      const { error: uploadError } = await storage.upload(storagePath, file, {
        contentType: mimeType,
        cacheControl: "3600",
        upsert: false,
      });
      if (uploadError) throw uploadError;
      uploaded = true;
    }
    const { data, error: insertError } = await client.from("documents")
      .insert(record)
      .select(documentSelect)
      .single();
    if (insertError) throw insertError;
    return data as DocumentRecord;
  } catch (error) {
    if (uploaded && storagePath) {
      // A transport error can arrive after Postgres committed. Confirm before
      // cleanup; otherwise a successful row could be left without its file.
      try {
        const { data, error: readError } = await client.from("documents").select(documentSelect)
          .eq("id", id).eq("user_id", userId).maybeSingle();
        if (!readError && data) {
          if (matchesCapture(data as DocumentRecord, record)) return data as DocumentRecord;
          throw new Error("A document with these capture details already exists. Open it from your library or start a new capture.");
        }
        if (!readError) await client.storage.from(DOCUMENT_BUCKET).remove([storagePath]).catch(() => undefined);
      } catch (verificationError) {
        if (verificationError instanceof Error && verificationError.message.startsWith("A document with these capture details")) throw verificationError;
        // Keep the private file if the row could not be checked; an identical
        // retry uses the same id and will resolve the row before touching it.
      }
    } else if (uploadAttempted && storagePath) {
      await client.storage.from(DOCUMENT_BUCKET).remove([storagePath]).catch(() => undefined);
    }
    throw error;
  }
}
