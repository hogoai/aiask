import type { IdeaRecord } from "./browser-records";

type ApiErrorPayload = { error?: { code?: string; message?: string } };

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store" });
  } catch {
    throw new Error("A network error stopped this Notes & Ideas request. Your changes are still here; check your connection and retry.");
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload && typeof payload === "object" ? (payload as ApiErrorPayload).error : undefined;
    throw new Error(error?.message || "Notes & Ideas could not be saved. Check your connection and try again.");
  }
  return payload as T;
}

export async function loadCloudIdeas(expectedUserId: string) {
  const result = await requestJson<{ userId: string; accountEmail: string | null; notes: IdeaRecord[]; complete: boolean; totalCount: number }>("/api/workspace/ideas");
  if (result.userId !== expectedUserId || !Array.isArray(result.notes)) throw new Error("The signed-in account changed while Notes & Ideas was loading. Reload and try again.");
  if (!result.complete) throw new Error(`This Workspace has more than 500 notes. The complete Notes & Ideas list could not be loaded.`);
  return result;
}

export async function createCloudIdea(note: IdeaRecord, expectedUserId: string) {
  const result = await requestJson<{ note: IdeaRecord }>("/api/workspace/ideas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUserId, note }),
  });
  return result.note;
}

export async function updateCloudIdea(note: IdeaRecord, expectedUserId: string, expectedUpdatedAt: string) {
  const result = await requestJson<{ note: IdeaRecord }>(`/api/workspace/ideas/${encodeURIComponent(note.id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUserId, expectedUpdatedAt, note }),
  });
  return result.note;
}

export async function deleteCloudIdea(id: string, expectedUserId: string) {
  const response = await fetch(`/api/workspace/ideas/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUserId }),
    cache: "no-store",
  });
  if (response.ok) return;
  const payload: unknown = await response.json().catch(() => null);
  const error = payload && typeof payload === "object" ? (payload as ApiErrorPayload).error : undefined;
  throw new Error(error?.message || "The note could not be deleted. Check your connection and try again.");
}

export async function previewLocalIdeaImport(sourceRecordIds: string[], expectedUserId: string) {
  return requestJson<{
    userId: string;
    accountEmail: string | null;
    workspaceName: string;
    statuses: Record<string, { status: string; targetId: string | null }>;
  }>("/api/workspace/ideas/import/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUserId, sourceRecordIds }),
  });
}

export async function importConfirmedLocalIdeas(records: IdeaRecord[], expectedUserId: string) {
  return requestJson<{
    userId: string;
    status: "completed" | "partial";
    importedCount: number;
    alreadyImportedCount: number;
    failedCount: number;
    results: { sourceId: string; targetId: string | null; alreadyImported: boolean; error?: string }[];
  }>("/api/workspace/ideas/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUserId, records }),
  });
}
