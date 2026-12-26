import { createClient } from "../supabase/client";
import { DOCUMENT_BUCKET, MAX_DOCUMENT_BYTES, isOfficeDocumentMimeType, type DocumentRecord } from "./types";

export type DocumentSummary = Pick<DocumentRecord, "id" | "title" | "classification" | "created_at">;

const libraryColumns = "id,user_id,title,classification,note_text,file_name,mime_type,byte_size,storage_path,created_at";
const summaryColumns = "id,title,classification,created_at";

async function assertOwner(client: ReturnType<typeof createClient>, expectedUserId: string) {
  const { data: { user }, error } = await client.auth.getUser();
  if (error) throw error;
  if (!user || user.id !== expectedUserId) {
    throw new Error("Your signed-in session could not be verified. Refresh the page and sign in again.");
  }
}

/** Load only the signed-in user's private records; Supabase RLS remains the final access check. */
export async function listPrivateDocuments(expectedUserId: string): Promise<DocumentRecord[]> {
  const client = createClient();
  await assertOwner(client, expectedUserId);
  const { data, error } = await client.from("documents")
    .select(libraryColumns)
    .eq("user_id", expectedUserId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as DocumentRecord[];
}

/** Only the title of an upload can change. The database refuses everything else. */
export async function renamePrivateDocument(expectedUserId: string, id: string, title: string) {
  const client = createClient();
  await assertOwner(client, expectedUserId);
  const { data, error } = await client.from("documents").update({ title }).eq("user_id", expectedUserId).eq("id", id).select("title").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("No file was renamed.");
  return data.title as string;
}

/** Workspace gets safe, useful metadata only; note text and storage paths stay in the library. */
export async function listPrivateDocumentSummaries(expectedUserId: string): Promise<DocumentSummary[]> {
  const client = createClient();
  await assertOwner(client, expectedUserId);
  const { data, error } = await client.from("documents")
    .select(summaryColumns)
    .eq("user_id", expectedUserId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as DocumentSummary[];
}

/** Re-open only the selected Office source. Never persist its text in the handoff. */
export async function selectedOfficeText(expectedUserId: string, id: string) {
  const client = createClient();
  await assertOwner(client, expectedUserId);
  const { data: row, error } = await client.from("documents")
    .select("mime_type,storage_path,file_name").eq("user_id", expectedUserId).eq("id", id).maybeSingle();
  if (error || !row || !isOfficeDocumentMimeType(row.mime_type) || !row.storage_path?.startsWith(expectedUserId + "/" + id + "."))
    throw new Error("The selected Office file is unavailable.");
  const { data, error: downloadError } = await client.storage.from(DOCUMENT_BUCKET).download(row.storage_path);
  if (downloadError || !data || !data.size || data.size > MAX_DOCUMENT_BYTES) throw new Error("Unable to read the Office file.");
  const file = new File([data], row.file_name ?? "document", { type: row.mime_type });
  const { hasValidSignature } = await import("./signature");
  if (!(await hasValidSignature(file, row.mime_type))) throw new Error("The file type could not be verified.");
  const { extractDocumentText } = await import("./extract");
  return (await extractDocumentText(file)).text;
}
