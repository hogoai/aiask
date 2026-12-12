import { isObject } from "../workspace/browser-records";
import type { WorkflowState } from "./contracts";
import { createWorkflowState } from "./engine";
import {
  WORKFLOW_UPDATED,
  type WorkflowAccountScope,
  type WorkflowSession,
  type WorkflowSessionToken,
  type WorkflowStorageResult,
} from "./storage";
import { isCloudWorkflowState, isWorkflowState } from "./validation";

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Options = {
  timeZone?: string;
  fetcher?: typeof fetch;
  createRequestId?: () => string;
};

type WorkflowErrorStatus = Exclude<WorkflowStorageResult["status"], "ready">;

function resultError(status: WorkflowErrorStatus): WorkflowStorageResult {
  return { status, state: null };
}

/** Cloud-only session for authenticated workflow state. It never consults browser storage. */
export function createCloudWorkflowSession(options: Options = {}): WorkflowSession {
  const fetcher = options.fetcher ?? fetch;
  const createRequestId = options.createRequestId ?? (() => crypto.randomUUID());
  let ownerId: string | null = null;
  let generation = 0;
  let loaded = false;
  let cloudVersion = 0;
  let savedState: WorkflowState | null = null;
  let loadSequence = 0;

  const matches = (token: WorkflowSessionToken) => ownerId !== null && token.ownerId === ownerId && token.generation === generation;
  const activeToken = (): WorkflowSessionToken | null => ownerId ? { ownerId, generation } : null;

  function setAccount(scope: WorkflowAccountScope) {
    const next = scope.status === "ready" && typeof scope.userId === "string" && scope.userId.trim() ? scope.userId : null;
    if (next === ownerId) return;
    ownerId = next;
    generation++;
    loaded = false;
    cloudVersion = 0;
    savedState = null;
    loadSequence++;
  }

  function read(): WorkflowStorageResult {
    if (!ownerId) return resultError("scope_unavailable");
    if (!loaded) return resultError("loading");
    const token = { ownerId, generation };
    return { status: "ready", state: savedState ?? createWorkflowState(ownerId, options.timeZone), token, changed: false };
  }

  async function load(token = activeToken()): Promise<WorkflowStorageResult> {
    if (!token || !matches(token)) return resultError("scope_unavailable");
    const sequence = ++loadSequence;
    let response: Response;
    try {
      response = await fetcher(`/api/workspace/proactive-state?expectedUserId=${encodeURIComponent(token.ownerId)}`, {
        method: "GET", cache: "no-store", headers: { Accept: "application/json" },
      });
    } catch { return matches(token) ? resultError("read_failed") : resultError("account_changed"); }
    if (!matches(token)) return resultError("account_changed");
    if (!response.ok) {
      if (response.status === 401) return resultError("scope_unavailable");
      if (response.status === 409) return resultError("account_changed");
      return resultError("read_failed");
    }
    let payload: unknown;
    try { payload = await response.json(); } catch { return resultError("read_failed"); }
    if (!matches(token)) return resultError("account_changed");
    if (sequence !== loadSequence) return read();
    if (!isObject(payload) || !Number.isSafeInteger(payload.version) || (payload.version as number) < 0 ||
      !(payload.state === null || isCloudWorkflowState(payload.state, token.ownerId)) ||
      ((payload.version as number) === 0) !== (payload.state === null)) return resultError("corrupt");
    const state = payload.state as WorkflowState | null;
    if (loaded && (payload.version as number) < cloudVersion) return read();
    cloudVersion = payload.version as number;
    savedState = state;
    loaded = true;
    return read();
  }

  async function save(token: WorkflowSessionToken, expectedVersion: number, state: WorkflowState, preserveLegacyQuestionHistory = false): Promise<WorkflowStorageResult> {
    if (!matches(token)) return resultError("account_changed");
    if (!loaded) return resultError("loading");
    if (!isWorkflowState(state, token.ownerId)) return resultError("invalid_update");
    if (!isCloudWorkflowState(state, token.ownerId)) return resultError("size_limit");
    const requestId = createRequestId();
    if (!REQUEST_ID.test(requestId)) return resultError("invalid_update");
    const body = JSON.stringify({ expectedUserId: token.ownerId, expectedVersion, requestId, preserveLegacyQuestionHistory, state });
    let response: Response | null = null;
    // A network retry reuses the same request ID and payload, so an uncertain response cannot duplicate a save.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetcher("/api/workspace/proactive-state", {
          method: "PUT", cache: "no-store", headers: { "Content-Type": "application/json", Accept: "application/json" }, body,
        });
        break;
      } catch {
        if (attempt === 1) return matches(token) ? resultError("write_failed") : resultError("account_changed");
      }
    }
    if (!matches(token)) return resultError("account_changed");
    if (!response) return resultError("write_failed");
    if (response.status === 409) {
      let payload: unknown = null;
      try { payload = await response.json(); } catch { /* use the stable status code */ }
      if (isObject(payload) && isObject(payload.error) && payload.error.code === "workflow_account_changed") return resultError("account_changed");
      await load(token);
      return resultError("version_conflict");
    }
    if (response.status === 413) return resultError("size_limit");
    if (response.status === 401) return resultError("scope_unavailable");
    if (!response.ok) return response.status === 400 ? resultError("invalid_update") : resultError("write_failed");
    let payload: unknown;
    try { payload = await response.json(); } catch { return resultError("write_failed"); }
    if (!matches(token)) return resultError("account_changed");
    if (!isObject(payload) || !Number.isSafeInteger(payload.version) || (payload.version as number) < 1 ||
      !isCloudWorkflowState(payload.state, token.ownerId)) return resultError("corrupt");
    if ((payload.version as number) < cloudVersion) return read();
    cloudVersion = payload.version as number;
    savedState = payload.state;
    loaded = true;
    if (typeof window !== "undefined") window.dispatchEvent(new Event(WORKFLOW_UPDATED));
    return { status: "ready", state: savedState, token, changed: true };
  }

  async function update(token: WorkflowSessionToken, reduce: (latest: WorkflowState) => WorkflowState): Promise<WorkflowStorageResult> {
    if (!matches(token)) return resultError("account_changed");
    const before = read();
    if (before.status !== "ready") return before;
    let after: WorkflowState;
    try { after = reduce(before.state); } catch { return resultError("invalid_update"); }
    if (!isWorkflowState(after, token.ownerId)) return resultError("corrupt");
    if (JSON.stringify(after) === JSON.stringify(before.state)) return { ...before, changed: false };
    return save(token, cloudVersion, after);
  }

  function canImportInitial(token: WorkflowSessionToken) {
    return matches(token) && loaded && cloudVersion === 0 && savedState === null;
  }

  async function importInitial(token: WorkflowSessionToken, state: WorkflowState): Promise<WorkflowStorageResult> {
    if (!matches(token)) return resultError("account_changed");
    if (!loaded) return resultError("loading");
    if (!canImportInitial(token)) return resultError("version_conflict");
    return save(token, 0, state, true);
  }

  return { setAccount, read, load: () => load(), update, canImportInitial, importInitial };
}
