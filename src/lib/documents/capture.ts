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
function fileExtension(type: DocumentMimeType) {
  return fileExtensionsByMimeType[type];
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

export async function savePrivateCapture(userId: string, file: File | null, classification: DocumentClassification, title = "", noteText = "") {
  const mimeType = file ? documentMimeType(file) : null;
  if (file && (!mimeType || file.size < 1 || file.size > MAX_DOCUMENT_BYTES || !await hasValidSignature(file, mimeType))) {
    throw new Error("Choose a valid image, PDF or Office document up to 10 MB.");
  }
  const client = createClient();
  const id = crypto.randomUUID();
  const originalName = file ? safeFileName(file.name) : null;
  const displayTitle = (title.trim() || (originalName ? originalName.replace(/\.[^.]+$/, "") : noteText.trim().split(/\r?\n/).find(line => line.trim())) || "Untitled Note")
    .replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 180);
  const storagePath = file && mimeType ? `${userId}/${id}.${fileExtension(mimeType)}` : null;
  let uploaded = false;
  try {
    if (file && mimeType && storagePath) {
      const { error: uploadError } = await client.storage.from(DOCUMENT_BUCKET).upload(storagePath, file, {
        contentType: mimeType,
        cacheControl: "3600",
        upsert: false,
      });
      if (uploadError) throw uploadError;
      uploaded = true;
    }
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
    const { data, error: insertError } = await client.from("documents")
      .insert(record)
      .select("id,user_id,title,classification,note_text,file_name,mime_type,byte_size,storage_path,created_at")
      .single();
    if (insertError) throw insertError;
    return data as DocumentRecord;
  } catch (error) {
    if (uploaded && storagePath) await client.storage.from(DOCUMENT_BUCKET).remove([storagePath]).catch(() => undefined);
    throw error;
  }
}
