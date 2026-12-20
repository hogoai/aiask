"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type ClientTaskStatus = "open" | "done";
export type ClientTaskPriority = "urgent" | "attention" | "onTrack";

export type ClientTask = {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: ClientTaskStatus;
  priority: ClientTaskPriority;
  dueDate: string | null;
  remindAt: string | null;
  remindedAt: string | null;
  reminderPending: boolean | null;
  completedAt: string | null;
  ideaId: string | null;
  sourceDocumentId: string | null;
  originConversationId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type ClientTaskWrite = Omit<ClientTask, "id" | "workspaceId" | "createdAt" | "updatedAt" | "version">;
export type ClientTaskChanges = Partial<ClientTaskWrite>;

export class TaskClientError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null = null) {
    super(message);
    this.name = "TaskClientError";
  }
}

type TaskState = { ownerId: string | null; tasks: ClientTask[]; loading: boolean; mutating: boolean; error: string };
type TaskImportLinkState = { ownerId: string | null; targets: Record<string, string>; ready: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTask(value: unknown): ClientTask {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.workspaceId !== "string"
    || typeof value.title !== "string" || typeof value.description !== "string"
    || (value.status !== "open" && value.status !== "done")
    || (value.priority !== "urgent" && value.priority !== "attention" && value.priority !== "onTrack")
    || typeof value.createdAt !== "string" || typeof value.updatedAt !== "string"
    || typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1) {
    throw new TaskClientError("The task service returned an invalid task. Reload and try again.", 502);
  }
  const nullableText = (key: string) => typeof value[key] === "string" ? value[key] as string : null;
  return {
    id: value.id, workspaceId: value.workspaceId, title: value.title, description: value.description,
    status: value.status, priority: value.priority, dueDate: nullableText("dueDate"),
    remindAt: nullableText("remindAt"), remindedAt: nullableText("remindedAt"),
    reminderPending: typeof value.reminderPending === "boolean" ? value.reminderPending : null,
    completedAt: nullableText("completedAt"), ideaId: nullableText("ideaId"),
    sourceDocumentId: nullableText("sourceDocumentId"), originConversationId: nullableText("originConversationId"),
    createdAt: value.createdAt, updatedAt: value.updatedAt, version: value.version,
  };
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", ...init?.headers } });
  } catch {
    throw new TaskClientError("Tasks could not be reached. Your changes have not been confirmed.", 0);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = error && typeof error.message === "string" ? error.message : "Tasks could not be saved. Your changes have not been confirmed.";
    const code = error && typeof error.code === "string" ? error.code : null;
    throw new TaskClientError(message, response.status, code);
  }
  return payload;
}

export async function listClientTasks(signal?: AbortSignal, expectedUserId?: string): Promise<ClientTask[]> {
  const payload = await requestJson("/api/workspace/tasks", { method: "GET", signal,
    headers: expectedUserId ? { "X-AIASK-Account": expectedUserId } : undefined });
  if (!isRecord(payload) || !Array.isArray(payload.tasks)) throw new TaskClientError("The task service returned an invalid response.", 502);
  return payload.tasks.map(parseTask);
}

async function listClientTaskImportTargets(expectedUserId: string, sourceRecordIds: string[], signal?: AbortSignal) {
  const payload = await requestJson("/api/workspace/tasks/import/links", {
    method: "POST", signal, body: JSON.stringify({ expectedUserId, sourceRecordIds }),
  });
  if (!isRecord(payload) || payload.userId !== expectedUserId || !isRecord(payload.targets)) {
    throw new TaskClientError("The local task links could not be verified.", 502);
  }
  const allowed = new Set(sourceRecordIds);
  const targets: Record<string, string> = {};
  for (const [sourceRecordId, targetId] of Object.entries(payload.targets)) {
    if (allowed.has(sourceRecordId) && typeof targetId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)) {
      targets[sourceRecordId] = targetId;
    }
  }
  return targets;
}

export async function createClientTask(requestId: string, task: ClientTaskWrite, account?: string): Promise<ClientTask> {
  const payload = await requestJson("/api/workspace/tasks", { method: "POST", headers: account ? { "X-AIASK-Account": account } : {}, body: JSON.stringify({ requestId, task }) });
  if (!isRecord(payload) || !("task" in payload)) throw new TaskClientError("The task service returned an invalid response.", 502);
  return parseTask(payload.task);
}

export async function updateClientTask(id: string, expectedVersion: number, changes: ClientTaskChanges): Promise<ClientTask> {
  const payload = await requestJson(`/api/workspace/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ expectedVersion, changes }) });
  if (!isRecord(payload) || !("task" in payload)) throw new TaskClientError("The task service returned an invalid response.", 502);
  return parseTask(payload.task);
}

export async function deleteClientTask(id: string, expectedVersion: number): Promise<void> {
  await requestJson(`/api/workspace/tasks/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ expectedVersion }) });
}

const emptyState = (ownerId: string | null, loading = false): TaskState => ({ ownerId, tasks: [], loading, mutating: false, error: "" });

/** Account-scoped cloud task state. Old-account responses are ignored after a scope change. */
export function useCloudTasks(ownerId: string | null, enabled: boolean, localSourceRecordIds: string[] = []) {
  const scopeId = enabled ? ownerId : null;
  const scopeRef = useRef<string | null>(scopeId);
  scopeRef.current = scopeId;
  const generation = useRef(0);
  const linksGeneration = useRef(0);
  const pendingMutation = useRef(false);
  const pendingMutationOwner = useRef<string | null>(null);
  const [state, setState] = useState<TaskState>(() => emptyState(scopeId, enabled));
  const [linksState, setLinksState] = useState<TaskImportLinkState>(() => ({ ownerId: scopeId, targets: {}, ready: !scopeId }));
  const sourceIdsKey = JSON.stringify([...new Set(localSourceRecordIds)].sort());

  const reload = useCallback(async () => {
    const requestedOwner = scopeRef.current;
    if (!requestedOwner || (pendingMutation.current && pendingMutationOwner.current === requestedOwner)) return;
    const requestId = ++generation.current;
    setState(current => current.ownerId === requestedOwner ? { ...current, loading: true, error: "" } : emptyState(requestedOwner, true));
    try {
      const tasks = await listClientTasks(undefined, requestedOwner);
      if (requestId === generation.current && scopeRef.current === requestedOwner) setState({ ownerId: requestedOwner, tasks, loading: false, mutating: false, error: "" });
    } catch (error) {
      if (requestId === generation.current && scopeRef.current === requestedOwner) setState(current => ({ ...emptyState(requestedOwner), tasks: current.ownerId === requestedOwner ? current.tasks : [], error: error instanceof Error ? error.message : "Cloud tasks could not be loaded." }));
    }
  }, []);

  useEffect(() => {
    const requestedOwner = scopeId;
    const requestId = ++generation.current;
    if (!requestedOwner) { setState(emptyState(null)); return; }
    const controller = new AbortController();
    setState(emptyState(requestedOwner, true));
    void listClientTasks(controller.signal, requestedOwner).then(tasks => {
      if (requestId === generation.current && scopeRef.current === requestedOwner) setState({ ownerId: requestedOwner, tasks, loading: false, mutating: false, error: "" });
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (requestId === generation.current && scopeRef.current === requestedOwner) setState({ ...emptyState(requestedOwner), error: error instanceof Error ? error.message : "Cloud tasks could not be loaded." });
    });
    return () => { controller.abort(); };
  }, [scopeId]);

  useEffect(() => {
    const requestedOwner = scopeId;
    const requestId = ++linksGeneration.current;
    if (!requestedOwner) { setLinksState({ ownerId: null, targets: {}, ready: true }); return; }
    const sourceRecordIds = JSON.parse(sourceIdsKey) as string[];
    if (!sourceRecordIds.length) { setLinksState({ ownerId: requestedOwner, targets: {}, ready: true }); return; }
    const controller = new AbortController();
    setLinksState({ ownerId: requestedOwner, targets: {}, ready: false });
    void listClientTaskImportTargets(requestedOwner, sourceRecordIds, controller.signal).then(targets => {
      if (requestId === linksGeneration.current && scopeRef.current === requestedOwner) setLinksState({ ownerId: requestedOwner, targets, ready: true });
    }).catch(() => {
      if (!controller.signal.aborted && requestId === linksGeneration.current && scopeRef.current === requestedOwner) {
        setLinksState({ ownerId: requestedOwner, targets: {}, ready: true });
      }
    });
    return () => { controller.abort(); };
  }, [scopeId, sourceIdsKey]);

  const mutate = useCallback(async <T,>(action: () => Promise<T>, apply: (tasks: ClientTask[], result: T) => ClientTask[]) => {
    const requestedOwner = scopeRef.current;
    if (!requestedOwner) throw new TaskClientError("Sign in to manage cloud tasks.", 401, "sign_in_required");
    if (pendingMutation.current && pendingMutationOwner.current === requestedOwner) throw new TaskClientError("Another task change is still being saved.", 409);
    pendingMutation.current = true;
    pendingMutationOwner.current = requestedOwner;
    const requestId = ++generation.current;
    setState(current => current.ownerId === requestedOwner ? { ...current, loading: false, mutating: true, error: "" } : current);
    try {
      const result = await action();
      if (scopeRef.current !== requestedOwner || generation.current !== requestId) throw new TaskClientError("The signed-in account changed. Reload your tasks before continuing.", 401, "account_changed");
      setState(current => current.ownerId === requestedOwner ? { ...current, tasks: apply(current.tasks, result), mutating: false, error: "" } : current);
      return result;
    } catch (error) {
      if (scopeRef.current === requestedOwner && generation.current === requestId) setState(current => current.ownerId === requestedOwner ? { ...current, mutating: false, error: error instanceof Error ? error.message : "The task change could not be confirmed." } : current);
      throw error;
    } finally {
      if (pendingMutationOwner.current === requestedOwner) {
        pendingMutation.current = false;
        pendingMutationOwner.current = null;
      }
    }
  }, []);

  const create = useCallback((requestId: string, task: ClientTaskWrite) => mutate(() => createClientTask(requestId, task, scopeId ?? undefined), (tasks, result) => [result as ClientTask, ...tasks.filter(item => item.id !== (result as ClientTask).id)]), [mutate, scopeId]);
  const update = useCallback((id: string, expectedVersion: number, changes: ClientTaskChanges) => mutate(() => updateClientTask(id, expectedVersion, changes), (tasks, result) => tasks.map(item => item.id === id ? result as ClientTask : item)), [mutate]);
  const remove = useCallback((id: string, expectedVersion: number) => mutate(async () => { await deleteClientTask(id, expectedVersion); return id; }, (tasks, result) => tasks.filter(item => item.id !== result)), [mutate]);

  const visibleState = state.ownerId === scopeId ? state : emptyState(scopeId, Boolean(scopeId));
  const visibleLinks = linksState.ownerId === scopeId ? linksState : { ownerId: scopeId, targets: {}, ready: !scopeId };
  return { ...visibleState, ...{ importedLocalTaskTargets: visibleLinks.targets, importLinksReady: visibleLinks.ready }, reload, create, update, remove };
}
