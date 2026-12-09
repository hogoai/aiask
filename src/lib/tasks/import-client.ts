"use client";

import { taskImportPayloadHash, type InspectedLegacyTask, type TaskImportManifestEntry } from "./contracts";

type ApiErrorPayload = { error?: { code?: string; message?: string } };
export type TaskImportStatus = "ready" | "retry" | "already_imported" | "needs_review" | "conflict";
export type TaskImportPreview = {
  userId: string;
  accountEmail: string | null;
  workspaceName: string;
  statuses: Record<string, { status: TaskImportStatus; issueCode: string | null }>;
};
export type TaskImportResult = {
  userId: string;
  importedCount: number;
  alreadyImportedCount: number;
  needsReviewCount: number;
  failedCount: number;
  results: { sourceRecordId: string; status: "imported" | "already_imported" | "needs_review" | "failed"; errorCode: string | null }[];
};

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch {
    throw new Error("Local tasks could not be checked online. Your browser records are unchanged; check the connection and retry.");
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload && typeof payload === "object" ? (payload as ApiErrorPayload).error : undefined;
    throw new Error(error?.message || "Local tasks could not be imported. Your browser records are unchanged.");
  }
  return payload as T;
}

export async function previewLocalTasks(records: InspectedLegacyTask[], expectedUserId: string): Promise<TaskImportPreview> {
  const manifestEntries: TaskImportManifestEntry[] = await Promise.all(records.map(async record => ({
    sourceRecordId: record.sourceRecordId,
    payloadHash: await taskImportPayloadHash(record),
  })));
  const result = await requestJson<TaskImportPreview>("/api/workspace/tasks/import/preview", {
    method: "POST",
    body: JSON.stringify({ expectedUserId, manifestEntries }),
  });
  if (result.userId !== expectedUserId || !result.statuses || typeof result.statuses !== "object") {
    throw new Error("The signed-in account changed while local tasks were being reviewed. Review again before continuing.");
  }
  return result;
}

export async function importConfirmedTasks(records: unknown[], expectedUserId: string): Promise<TaskImportResult> {
  const result = await requestJson<TaskImportResult>("/api/workspace/tasks/import", {
    method: "POST",
    body: JSON.stringify({ expectedUserId, confirmed: true, records }),
  });
  if (result.userId !== expectedUserId || !Array.isArray(result.results)) {
    throw new Error("The signed-in account changed during import. Reload and review the local tasks again.");
  }
  return result;
}
