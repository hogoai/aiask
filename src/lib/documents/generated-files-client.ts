import { createClient } from "../supabase/client";
import { hasValidSignature } from "./signature";
import { GENERATED_FILE_BUCKET, GENERATED_FILE_MIME_TYPES, generatedFileDownloadName, type GeneratedFile } from "./generated-file-types";

type ListResult = { userId: string; files: GeneratedFile[]; pending: number; saved?: number };
const url = "/api/workspace/generated-files";

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, { ...init, cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof payload?.error?.message === "string" ? payload.error.message : "Files created by AIASK are unavailable right now.");
  return payload as T;
}

function send<T>(method: "POST" | "PATCH" | "DELETE", body: Record<string, unknown>) {
  return requestJson<T>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function loadGeneratedFiles(expectedUserId: string) {
  return requestJson<ListResult>(`${url}?expectedUserId=${encodeURIComponent(expectedUserId)}`);
}

export function syncGeneratedFiles(expectedUserId: string) {
  return send<ListResult>("POST", { expectedUserId });
}

export async function renameGeneratedFiles(expectedUserId: string, ids: string[], title: string) {
  return (await send<{ title: string }>("PATCH", { expectedUserId, ids, title })).title;
}

export async function deleteGeneratedFiles(expectedUserId: string, ids: string[]) {
  await send("DELETE", { expectedUserId, ids });
}

/** The private file goes straight to this browser; Supabase checks that the signed-in user owns it. */
export async function openGeneratedFile(file: GeneratedFile) {
  const { data, error } = await createClient().storage.from(GENERATED_FILE_BUCKET).download(file.storagePath);
  if (error || !data) throw new Error("This file could not be opened. Try again.");
  const type = GENERATED_FILE_MIME_TYPES[file.kind];
  const opened = new File([data], generatedFileDownloadName(file), { type });
  if (!(await hasValidSignature(opened, type))) throw new Error("The downloaded file was incomplete. Try again.");
  return opened;
}
