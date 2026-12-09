"use client";

import type { CalendarImportManifestEntry, InspectedLegacyCalendarEvent } from "./import-contracts";
import { calendarImportPayloadHash } from "./import-contracts";

export type CalendarImportStatus = "ready" | "retry" | "already_imported" | "needs_review" | "conflict";
export type CalendarImportPreview = {
  userId: string;
  accountEmail: string | null;
  workspaceName: string;
  statuses: Record<string, { status: CalendarImportStatus; issueCode: string | null }>;
};
export type CalendarImportResult = {
  userId: string;
  importedCount: number;
  alreadyImportedCount: number;
  needsReviewCount: number;
  failedCount: number;
  results: { sourceRecordId: string; status: "imported" | "already_imported" | "needs_review" | "failed"; errorCode: string | null }[];
};

/** Send only the fields needed for ownership checks and the canonical Calendar payload. */
export function calendarImportRecordForServer(record: InspectedLegacyCalendarEvent) {
  const raw = record.raw;
  return {
    id: record.sourceRecordId,
    ownerId: raw.ownerId,
    origin: raw.origin,
    cloudBacked: raw.cloudBacked,
    completed: raw.completed,
    title: raw.title,
    description: raw.description,
    scheduledDate: raw.scheduledDate,
    scheduledTime: raw.scheduledTime,
    priority: raw.priority,
    timezoneName: raw.timezoneName,
    ideaId: raw.ideaId,
    todoId: raw.todoId,
    sourceDocumentId: raw.sourceDocumentId,
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...init?.headers },
  }).catch(() => { throw new Error("Calendar import could not reach the server. Browser events remain unchanged; retry when connected."); });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = result && typeof result === "object" ? (result as { error?: { message?: string } }).error : null;
    throw new Error(error?.message || "Calendar import could not be verified. Browser events remain unchanged.");
  }
  return result as T;
}

export async function previewLocalCalendar(records: InspectedLegacyCalendarEvent[], expectedUserId: string, signal?: AbortSignal) {
  const entries: CalendarImportManifestEntry[] = await Promise.all(records.filter(item => item.status === "ready")
    .map(async item => ({ sourceRecordId: item.sourceRecordId, payloadHash: await calendarImportPayloadHash(item) })));
  const result = await requestJson<CalendarImportPreview>("/api/workspace/calendar/import/preview", {
    method: "POST", signal, body: JSON.stringify({ expectedUserId, manifestEntries: entries }),
  });
  if (result.userId !== expectedUserId || !result.statuses) throw new Error("The signed-in account changed. Review local Calendar events again.");
  return result;
}

export async function importCalendarEvents(records: InspectedLegacyCalendarEvent[], expectedUserId: string) {
  const result = await requestJson<CalendarImportResult>("/api/workspace/calendar/import", {
    method: "POST",
    body: JSON.stringify({ expectedUserId, confirmed: true, records: records.map(calendarImportRecordForServer) }),
  });
  if (result.userId !== expectedUserId || !Array.isArray(result.results)) throw new Error("The signed-in account changed during Calendar import. Review local events again.");
  return result;
}
