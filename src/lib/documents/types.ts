export const DOCUMENT_BUCKET = "aiask-private-documents";
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_CHARACTERS = 24_000;

export const DOCUMENT_CLASSIFICATIONS = ["Letter", "Document", "Note & Idea"] as const;
export type DocumentClassification = typeof DOCUMENT_CLASSIFICATIONS[number];

export const DOCUMENT_OFFICE_MIME_TYPES = [
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;

export const DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  ...DOCUMENT_OFFICE_MIME_TYPES,
] as const;
export type DocumentMimeType = typeof DOCUMENT_MIME_TYPES[number];

export function isOfficeDocumentMimeType(mimeType: DocumentMimeType | null | undefined) {
  return DOCUMENT_OFFICE_MIME_TYPES.some(type => type === mimeType);
}

export function isLegacyWordDocument(mimeType: DocumentMimeType | null | undefined, fileName?: string | null) {
  return mimeType === "application/msword" || fileName?.toLowerCase().endsWith(".doc") === true;
}

export function supportsDocumentTextExtraction(mimeType: DocumentMimeType | null | undefined, fileName?: string | null) {
  if (isLegacyWordDocument(mimeType, fileName)) return false;
  if (mimeType === "application/pdf" || mimeType?.startsWith("image/") === true) return true;
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    || mimeType === "application/vnd.ms-excel"
    || mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return true;
  const extension = fileName?.toLowerCase().split(".").pop();
  return extension === "docx" || extension === "xls" || extension === "xlsx";
}

export type DocumentRecord = {
  id: string;
  user_id: string;
  title: string;
  classification: DocumentClassification;
  note_text: string | null;
  file_name: string | null;
  mime_type: DocumentMimeType | null;
  byte_size: number | null;
  storage_path: string | null;
  created_at: string;
};
