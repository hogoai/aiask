"use client";

import { clockTimeKey } from "./clock-time";
import { localParts } from "./query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CalendarEventChanges, CalendarEventRecord, CalendarEventWrite } from "./contracts";
import type { PlannerEvent } from "../workspace/browser-records";

export type ClientCalendarEvent = CalendarEventRecord;
export class CalendarClientError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null = null) {
    super(message);
    this.name = "CalendarClientError";
  }
}

type CalendarState = {
  ownerId: string | null;
  events: ClientCalendarEvent[];
  loading: boolean;
  mutating: boolean;
  error: string;
};

function emptyState(ownerId: string | null, loading = false): CalendarState {
  return { ownerId, events: [], loading, mutating: false, error: "" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEvent(value: unknown): ClientCalendarEvent {
  if (!isRecord(value)
    || typeof value.id !== "string"
    || typeof value.workspaceId !== "string"
    || typeof value.title !== "string"
    || typeof value.description !== "string"
    || typeof value.scheduledDate !== "string"
    || !(typeof value.scheduledTime === "string" || value.scheduledTime === null)
    || (value.priority !== "urgent" && value.priority !== "attention" && value.priority !== "onTrack")
    || !(typeof value.timezoneName === "string" || value.timezoneName === null)
    || !(typeof value.taskId === "string" || value.taskId === null)
    || !(typeof value.sourceDocumentId === "string" || value.sourceDocumentId === null)
    || !(typeof value.ideaId === "string" || value.ideaId === null)
    || typeof value.createdAt !== "string"
    || typeof value.updatedAt !== "string"
    || !(typeof value.startsAt === "string" || value.startsAt === null)
    || !(typeof value.sourceLocalDate === "string" || value.sourceLocalDate === null)
    || !(typeof value.sourceLocalTime === "string" || value.sourceLocalTime === null)
    || (value.scheduleResolutionStatus !== "resolved" && value.scheduleResolutionStatus !== "needs_review")
    || typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1) {
    throw new CalendarClientError("The Calendar service returned an invalid event. Reload and try again.", 502);
  }
  return value as unknown as ClientCalendarEvent;
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch {
    throw new CalendarClientError("Calendar could not be reached. Your changes have not been confirmed.", 0);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    throw new CalendarClientError(
      error && typeof error.message === "string" ? error.message : "Calendar could not be saved. Your changes have not been confirmed.",
      response.status,
      error && typeof error.code === "string" ? error.code : null,
    );
  }
  return payload;
}

export async function listClientCalendarEvents(signal?: AbortSignal, expectedUserId?: string): Promise<ClientCalendarEvent[]> {
  const payload = await requestJson("/api/workspace/calendar", { method: "GET", signal,
    headers: expectedUserId ? { "X-AIASK-Account": expectedUserId } : undefined });
  if (!isRecord(payload) || !Array.isArray(payload.events)) {
    throw new CalendarClientError("The Calendar service returned an invalid response.", 502);
  }
  return payload.events.map(parseEvent);
}

export async function createClientCalendarEvent(
  id: string,
  expectedUserId: string,
  event: CalendarEventWrite,
  signal?: AbortSignal,
): Promise<ClientCalendarEvent> {
  const payload = await requestJson("/api/workspace/calendar", {
    method: "POST",
    signal,
    body: JSON.stringify({ expectedUserId, event: { id, ...event } }),
  });
  if (!isRecord(payload) || !("event" in payload)) throw new CalendarClientError("The Calendar service returned an invalid response.", 502);
  return parseEvent(payload.event);
}

export async function updateClientCalendarEvent(
  id: string,
  expectedVersion: number,
  expectedUserId: string,
  changes: CalendarEventChanges,
  signal?: AbortSignal,
): Promise<ClientCalendarEvent> {
  const payload = await requestJson("/api/workspace/calendar/" + encodeURIComponent(id), {
    method: "PATCH",
    signal,
    body: JSON.stringify({ expectedUserId, expectedVersion, changes }),
  });
  if (!isRecord(payload) || !("event" in payload)) throw new CalendarClientError("The Calendar service returned an invalid response.", 502);
  return parseEvent(payload.event);
}

export async function deleteClientCalendarEvent(
  id: string,
  expectedVersion: number,
  expectedUserId: string,
  signal?: AbortSignal,
): Promise<void> {
  await requestJson("/api/workspace/calendar/" + encodeURIComponent(id), {
    method: "DELETE",
    signal,
    body: JSON.stringify({ expectedUserId, expectedVersion }),
  });
}

export function calendarEventForPlanner(event: ClientCalendarEvent): PlannerEvent {
  let scheduledDate = event.scheduledDate;
  let scheduledTime = event.scheduledTime;
  if (!event.sourceLocalDate && event.startsAt) {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    let local: ReturnType<typeof localParts>;
    // Stored zone names are not validated; one unknown zone must not take down the page.
    try { local = localParts(event.startsAt, event.timezoneName || browserZone); }
    catch { local = localParts(event.startsAt, browserZone); }
    scheduledDate = local.date;
    scheduledTime = local.time;
  }
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    scheduledDate,
    scheduledTime: scheduledTime && clockTimeKey(scheduledTime),
    priority: event.priority,
    ideaId: event.ideaId,
    todoId: event.taskId,
    cloudTaskId: event.taskId ?? undefined,
    cloudBacked: true,
    version: event.version,
    updatedAt: event.updatedAt,
    timezoneName: event.timezoneName,
    scheduleResolutionStatus: event.scheduleResolutionStatus,
    createdAt: event.createdAt,
    origin: "calendar",
  } as PlannerEvent;
}

/** Calendar state is scoped to the verified account; old responses cannot repopulate a new account. */
export function useCloudCalendarEvents(ownerId: string | null, enabled: boolean) {
  const scopeId = enabled ? ownerId : null;
  const scopeRef = useRef<string | null>(scopeId);
  scopeRef.current = scopeId;
  const generation = useRef(0);
  const pendingMutation = useRef(false);
  const pendingOwner = useRef<string | null>(null);
  const [state, setState] = useState<CalendarState>(() => emptyState(scopeId, Boolean(scopeId)));

  const reload = useCallback(async () => {
    const requestedOwner = scopeRef.current;
    if (!requestedOwner || (pendingMutation.current && pendingOwner.current === requestedOwner)) return;
    const requestId = ++generation.current;
    setState(current => current.ownerId === requestedOwner
      ? { ...current, loading: true, error: "" }
      : emptyState(requestedOwner, true));
    try {
      const events = await listClientCalendarEvents(undefined, requestedOwner);
      if (requestId === generation.current && scopeRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, events, loading: false, mutating: false, error: "" });
      }
    } catch (error) {
      if (requestId === generation.current && scopeRef.current === requestedOwner) {
        setState({ ...emptyState(requestedOwner), error: error instanceof Error ? error.message : "Cloud Calendar could not be loaded." });
      }
    }
  }, []);

  useEffect(() => {
    const requestedOwner = scopeId;
    const requestId = ++generation.current;
    if (!requestedOwner) {
      setState(emptyState(null));
      return;
    }
    const controller = new AbortController();
    setState(emptyState(requestedOwner, true));
    void listClientCalendarEvents(controller.signal, requestedOwner).then(events => {
      if (requestId === generation.current && scopeRef.current === requestedOwner) {
        setState({ ownerId: requestedOwner, events, loading: false, mutating: false, error: "" });
      }
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (requestId === generation.current && scopeRef.current === requestedOwner) {
        setState({ ...emptyState(requestedOwner), error: error instanceof Error ? error.message : "Cloud Calendar could not be loaded." });
      }
    });
    return () => controller.abort();
  }, [scopeId]);

  const mutate = useCallback(async <T,>(
    action: (accountId: string, signal: AbortSignal) => Promise<T>,
    apply: (events: ClientCalendarEvent[], result: T) => ClientCalendarEvent[],
  ) => {
    const requestedOwner = scopeRef.current;
    if (!requestedOwner) throw new CalendarClientError("Sign in to manage cloud Calendar events.", 401, "sign_in_required");
    if (pendingMutation.current && pendingOwner.current === requestedOwner) {
      throw new CalendarClientError("Another Calendar change is still being saved.", 409, "calendar_busy");
    }
    pendingMutation.current = true;
    pendingOwner.current = requestedOwner;
    const requestId = ++generation.current;
    const controller = new AbortController();
    setState(current => current.ownerId === requestedOwner
      ? { ...current, loading: false, mutating: true, error: "" }
      : current);
    try {
      const result = await action(requestedOwner, controller.signal);
      if (scopeRef.current !== requestedOwner || generation.current !== requestId) {
        throw new CalendarClientError("The signed-in account changed. Reload Calendar before continuing.", 401, "account_changed");
      }
      setState(current => current.ownerId === requestedOwner
        ? { ...current, events: apply(current.events, result), mutating: false, error: "" }
        : current);
      return result;
    } catch (error) {
      if (scopeRef.current === requestedOwner && generation.current === requestId) {
        setState(current => current.ownerId === requestedOwner
          ? { ...current, mutating: false, error: error instanceof Error ? error.message : "The Calendar change could not be confirmed." }
          : current);
      }
      throw error;
    } finally {
      if (pendingOwner.current === requestedOwner) {
        pendingMutation.current = false;
        pendingOwner.current = null;
      }
    }
  }, []);

  const create = useCallback((id: string, event: CalendarEventWrite) => mutate(
    (accountId, signal) => createClientCalendarEvent(id, accountId, event, signal),
    (events, result) => [result as ClientCalendarEvent, ...events.filter(item => item.id !== (result as ClientCalendarEvent).id)],
  ), [mutate]);

  const update = useCallback((id: string, version: number, changes: CalendarEventChanges) => mutate(
    (accountId, signal) => updateClientCalendarEvent(id, version, accountId, changes, signal),
    (events, result) => events.map(item => item.id === id ? result as ClientCalendarEvent : item),
  ), [mutate]);

  const remove = useCallback((id: string, version: number) => mutate(
    async (accountId, signal) => {
      await deleteClientCalendarEvent(id, version, accountId, signal);
      return id;
    },
    (events, result) => events.filter(item => item.id !== result),
  ), [mutate]);

  const visibleState = state.ownerId === scopeId ? state : emptyState(scopeId, Boolean(scopeId));
  return { ...visibleState, reload, create, update, remove };
}
