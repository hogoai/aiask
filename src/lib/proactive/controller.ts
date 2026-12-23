import type { WorkflowSession, WorkflowSessionToken, WorkflowStorageResult, SessionOptions } from "./storage";
import { createWorkflowSession, workflowStorageKey } from "./storage";
import { advanceWorkflows, applyWorkflowCommand, createWorkflowState, holdQuestionsForSourceReview, requestTaskCheckIn, setWorkflowSettings } from "./engine";
import type { OwnedSourceObservation, WorkflowCommand, WorkflowSettings, WorkflowState } from "./contracts";
import { isObject, PLANNER_KEY, readWorkspaceRecords, type PlannerEvent, type PlannerTodo } from "../workspace/browser-records";
import { buildWorkspaceCoachHandoff, selectProactiveInsights } from "./interfaces";
import { adoptPlannerItem, approveTaskSnapshot, connectTeamSource as applyTeamSource, inspectTaskSources, ownedTaskObservation, plannerObservations, readBrowserTasksForReview, teamSourceFromConversation, transferTeamCasesToTasks, type TaskReview } from "./sources";
import type { AIConversation } from "../ai/conversations";
import { isInstant, taskSnapshot, WorkflowError } from "./rules";
import type { UnifiedWorkspaceData } from "../workspace/unified-data";
import { isWorkflowState } from "./validation";

type StorageAccess = Pick<Storage, "getItem" | "setItem">;
type Options = SessionOptions & { now?: () => Date; session?: WorkflowSession; preserveLegacyPreferences?: boolean };
export type LegacyWorkflowReview =
  | { status: "ready"; state: WorkflowState; caseCount: number; answerCount: number; enabled: boolean }
  | { status: "missing" | "corrupt" };

/** Framework-independent UI controller; source approvals and Cases share one atomic workflow envelope. */
export function createProactiveController(storage: StorageAccess, options: Options = {}) {
  const session: WorkflowSession = options.session ?? createWorkflowSession(storage, options);
  const cloudBackedSession = options.session !== undefined;
  const preserveLegacyPreferences = options.preserveLegacyPreferences ?? !options.session;
  const now = options.now ?? (() => new Date());
  let workspaceData: UnifiedWorkspaceData | null = null;
  const reviewedCloudTaskIds = (state: WorkflowState) => new Set((state.taskSources ?? [])
    .filter(source => source.sourceOrigin === "authenticated_cloud").map(source => source.record.id));
  const readPlannerRecords = () => readWorkspaceRecords({
    getItem: key => key === PLANNER_KEY ? storage.getItem(key) : null,
  });
  const calendarObservations = (state: WorkflowState): OwnedSourceObservation[] => {
    const trackedIds = new Set(state.cases.filter(item => item.sourceType === "calendar").map(item => item.sourceId));
    const snapshot = workspaceData;
    if (snapshot?.mode === "cloud") {
      if (snapshot.ownerId !== state.ownerId) throw new WorkflowError("planner_unavailable");
      const current: OwnedSourceObservation[] = [];
      const calendar = snapshot.collections.calendarEvents;
      if (calendar.ownerId === state.ownerId && calendar.status === "ready") current.push(...calendar.records
        .filter(event => event.ownerId === state.ownerId)
        .map(event => ({
        ownerId: state.ownerId,
        ownership: "verified_owner" as const,
        source: { type: "calendar" as const, record: { ...event, completed: event.completed === true } },
      })));
      const tasks = snapshot.collections.tasks;
      if (tasks.ownerId === state.ownerId && tasks.status === "ready") current.push(...tasks.records
        .filter(task => task.ownerId === state.ownerId)
        .map(task => ({ ownerId: state.ownerId, ownership: "verified_owner" as const, source: { type: "task" as const, record: { ...task } } })));
      const ideas = snapshot.collections.ideas;
      if (ideas.ownerId === state.ownerId && ideas.status === "ready") current.push(...ideas.records
        .map(idea => ({
          ownerId: state.ownerId,
          ownership: "verified_owner" as const,
          source: { type: "idea" as const, record: { ...idea } },
        })));
      return current;
    }
    if (snapshot?.mode === "signed_out") return [];
    if (cloudBackedSession && trackedIds.size) throw new WorkflowError("planner_unavailable");
    return trackedIds.size ? plannerObservations(state.ownerId, readPlannerRecords(), trackedIds) : [];
  };

  function initialPreferences(state: WorkflowState): WorkflowState {
    if (!preserveLegacyPreferences) return state;
    try {
      if (storage.getItem(workflowStorageKey(state.ownerId)) !== null) return state;
      const raw = storage.getItem("aiask-daily-check-in:v1:user:" + state.ownerId);
      const legacy: unknown = raw === null ? null : JSON.parse(raw);
      // Carry only a previous global opt-out. Never import answers, topics, task ownership or AI context.
      return isObject(legacy) && legacy.version === 1 && legacy.enabled === false ? setWorkflowSettings(state, { enabled: false }) : state;
    } catch { return state; }
  }
  const transact = (token: WorkflowSessionToken, reduce: (state: WorkflowState) => WorkflowState) => session.update(token, state => reduce(initialPreferences(state)));

  function assertToken(token: WorkflowSessionToken) {
    const result = session.read();
    if (result.status !== "ready" || result.token.ownerId !== token.ownerId || result.token.generation !== token.generation) throw new WorkflowError("account_changed");
    return result;
  }
  function load(): Promise<WorkflowStorageResult> {
    return session.load ? session.load() : Promise.resolve(session.read());
  }
  function canImportLocalWorkflow(token: WorkflowSessionToken) {
    // Called during render, where a stale token means "nothing to import" rather than an error.
    const result = session.read();
    if (result.status !== "ready" || result.token.ownerId !== token.ownerId || result.token.generation !== token.generation) return false;
    return session.canImportInitial?.(token) ?? false;
  }
  function reviewLocalWorkflow(token: WorkflowSessionToken): LegacyWorkflowReview {
    assertToken(token);
    if (!session.canImportInitial?.(token)) return { status: "missing" };
    try {
      const rawWorkflow = storage.getItem(workflowStorageKey(token.ownerId));
      if (rawWorkflow !== null) {
        const parsed: unknown = JSON.parse(rawWorkflow);
        if (!isWorkflowState(parsed, token.ownerId)) return { status: "corrupt" };
        return { status: "ready", state: parsed, caseCount: parsed.cases.length,
          answerCount: parsed.cases.reduce((count, item) => count + item.memory.answers.length, 0), enabled: parsed.settings.enabled };
      }
      const rawDaily = storage.getItem("aiask-daily-check-in:v1:user:" + token.ownerId);
      if (rawDaily === null) return { status: "missing" };
      const legacy: unknown = JSON.parse(rawDaily);
      if (!isObject(legacy) || legacy.version !== 1 || legacy.enabled !== false) return { status: "corrupt" };
      const state = setWorkflowSettings(createWorkflowState(token.ownerId, options.timeZone), { enabled: false });
      return { status: "ready", state, caseCount: 0, answerCount: 0, enabled: false };
    } catch { return { status: "corrupt" }; }
  }
  async function importLocalWorkflow(token: WorkflowSessionToken, state: WorkflowState, confirmed: boolean) {
    assertToken(token);
    if (confirmed !== true) throw new WorkflowError("workflow_import_confirmation_required");
    if (!isWorkflowState(state, token.ownerId)) return { status: "corrupt", state: null } as WorkflowStorageResult;
    if (!session.importInitial) return { status: "invalid_update", state: null } as WorkflowStorageResult;
    return session.importInitial(token, state);
  }
  function snapshot() {
    const result = session.read();
    if (result.status !== "ready") return result;
    const state = initialPreferences(result.state);
    const inspected = inspectTaskSources(state, storage, workspaceData);
    const views = [...inspected.views];
    let observations = inspected.observations;
    try {
      const currentSources = calendarObservations(state);
      const reviewedIds = reviewedCloudTaskIds(state);
      const unreviewedSources = currentSources.filter(entry => entry.source.type !== "task" || !reviewedIds.has(entry.source.record.id));
      observations = [...observations, ...unreviewedSources, ...(state.teamSources ?? []).map(source => ({ ownerId: state.ownerId, ownership: "verified_owner" as const, source }))];
      views.push(...unreviewedSources.map(entry => ({
        sourceId: entry.source.record.id,
        title: entry.source.type === "idea" ? entry.source.record.text : entry.source.record.title,
        status: entry.source.type === "task" ? (entry.source.record.status === "Done" ? "completed" as const : "current" as const)
          : entry.source.type === "calendar" && entry.source.record.completed ? "completed" as const : "current" as const,
        type: entry.source.type,
      })));
      views.push(...(state.teamSources ?? []).map(source => ({ sourceId: source.record.id, title: source.record.title, status: "current" as const, type: "conversation" as const })));
    } catch {
      // The refresh path reports storage failures; keep cached source labels visible but unusable.
      views.push(...state.cases.filter(item => item.sourceType !== "task").map(item => ({ sourceId: item.sourceId, title: item.sourceSnapshot.title, status: "unavailable" as const, type: item.sourceType })));
    }
    for (const item of state.cases) {
      if (!views.some(view => view.type === item.sourceType && view.sourceId === item.sourceId)) {
        const collectionReady = workspaceData?.mode === "cloud" && workspaceData.ownerId === state.ownerId &&
          (item.sourceType === "calendar" ? workspaceData.collections.calendarEvents.status === "ready" && workspaceData.collections.calendarEvents.ownerId === state.ownerId
            : item.sourceType === "task" ? workspaceData.collections.tasks.status === "ready" && workspaceData.collections.tasks.ownerId === state.ownerId
              : item.sourceType === "idea" ? workspaceData.collections.ideas.status === "ready" && workspaceData.collections.ideas.ownerId === state.ownerId : true);
        views.push({ sourceId: item.sourceId, title: item.sourceSnapshot.title,
          status: cloudBackedSession && !collectionReady ? "unavailable" : "missing", type: item.sourceType });
      }
    }
    const currentIds = new Set(observations.map(entry => JSON.stringify([entry.source.type, entry.source.record.id])));
    const completedIds = new Set(views.filter(view => view.status === "completed").map(view => JSON.stringify([view.type ?? "task", view.sourceId])));
    return { ...result, state, sourceViews: views,
      insights: selectProactiveInsights(state, now()).filter(insight =>
        currentIds.has(JSON.stringify([insight.sourceType, insight.sourceId])) &&
        !completedIds.has(JSON.stringify([insight.sourceType, insight.sourceId]))),
    };
  }
  function reconcile(state: WorkflowState) {
    const inspected = inspectTaskSources(state, storage, workspaceData);
    // Missing cloud collections are not evidence that a source was deleted. Keep the
    // last accepted workflow intact until the authenticated Workspace snapshot is ready.
    if (cloudBackedSession && inspected.views.some(view => view.status === "unavailable")) return state;
    const data = workspaceData;
    if (data?.mode === "cloud" && data.ownerId === state.ownerId) {
      const unavailableForExistingCase = state.cases.some(item => !["resolved", "dismissed"].includes(item.workflowStatus) &&
        (item.sourceType === "calendar" ? data.collections.calendarEvents.status !== "ready" || data.collections.calendarEvents.ownerId !== state.ownerId
          : item.sourceType === "task" ? data.collections.tasks.status !== "ready" || data.collections.tasks.ownerId !== state.ownerId
            : item.sourceType === "idea" ? data.collections.ideas.status !== "ready" || data.collections.ideas.ownerId !== state.ownerId : false));
      if (unavailableForExistingCase) return state;
    }
    let currentSources: ReturnType<typeof plannerObservations>;
    try { currentSources = calendarObservations(state); }
    catch (error) {
      if (cloudBackedSession && error instanceof WorkflowError && error.code === "planner_unavailable") return state;
      throw error;
    }
    const reviewedIds = reviewedCloudTaskIds(state);
    const unreviewedSources = currentSources.filter(entry => entry.source.type !== "task" || !reviewedIds.has(entry.source.record.id));
    const observations = [...inspected.observations, ...unreviewedSources,
      ...(state.teamSources ?? []).map(source => ({ ownerId: state.ownerId, ownership: "verified_owner" as const, source }))];
    const usableIds = new Set(observations.map(observation => JSON.stringify([observation.source.type, observation.source.record.id])));
    const heldIds = state.cases.filter(item => !usableIds.has(JSON.stringify([item.sourceType, item.sourceId]))).map(item => item.id);
    const transferred = transferTeamCasesToTasks(holdQuestionsForSourceReview(state, heldIds, now()), observations);
    return advanceWorkflows(transferred, observations, now());
  }
  async function refresh(token: WorkflowSessionToken) { return transact(token, reconcile); }

  /** Only call following an explicit UI request and acknowledgement of shared browser storage. */
  function reviewTasks(token: WorkflowSessionToken, acknowledgedSharedBrowserData: boolean): TaskReview[] {
    assertToken(token);
    if (acknowledgedSharedBrowserData !== true) throw new WorkflowError("source_review_consent_required");
    const records = readBrowserTasksForReview(storage);
    assertToken(token);
    return records.map(record => ({ record: { ...record }, revision: taskSnapshot(record).revision, sourceOrigin: "legacy_browser" as const }));
  }
  function reviewCloudTasks(token: WorkflowSessionToken): TaskReview[] {
    const { state } = assertToken(token);
    const snapshot = workspaceData;
    if (snapshot?.mode !== "cloud" || snapshot.ownerId !== state.ownerId
      || snapshot.collections.tasks.ownerId !== state.ownerId || snapshot.collections.tasks.status !== "ready") return [];
    return snapshot.collections.tasks.records.map(record => ({
      record: { ...record }, revision: taskSnapshot(record).revision, sourceOrigin: "authenticated_cloud" as const,
    }));
  }
  async function connectTask(token: WorkflowSessionToken, review: TaskReview, ownershipConfirmed: boolean, restart = false): Promise<WorkflowStorageResult> {
    if (ownershipConfirmed !== true) throw new WorkflowError("source_ownership_confirmation_required");
    return transact(token, state => {
      const current = review.sourceOrigin === "authenticated_cloud"
        ? workspaceData?.mode === "cloud" && workspaceData.ownerId === state.ownerId
          && workspaceData.collections.tasks.ownerId === state.ownerId && workspaceData.collections.tasks.status === "ready"
          ? workspaceData.collections.tasks.records.find(task => task.id === review.record.id)
          : undefined
        : readBrowserTasksForReview(storage).find(task => task.id === review.record.id);
      if (!current || taskSnapshot(current).revision !== review.revision) throw new WorkflowError("source_changed_during_review");
      const source = approveTaskSnapshot(state.ownerId, { ...review, record: current, revision: review.revision }, now());
      const sources = state.taskSources ?? [];
      const next = { ...state, taskSources: [...sources.filter(entry => entry.record.id !== current.id), source] };
      return reconcile(requestTaskCheckIn(next, ownedTaskObservation(source), now(), restart));
    });
  }
  async function connectCalendar(token: WorkflowSessionToken, eventId: string, ownershipConfirmed: boolean): Promise<WorkflowStorageResult> {
    if (ownershipConfirmed !== true) throw new WorkflowError("source_ownership_confirmation_required");
    assertToken(token);
    return transact(token, state => {
      let event: PlannerEvent | undefined;
      let task: PlannerTodo | undefined;
      const snapshot = workspaceData;
      if (snapshot?.mode === "cloud") {
        if (snapshot.ownerId !== state.ownerId || snapshot.collections.calendarEvents.ownerId !== state.ownerId
          || snapshot.collections.calendarEvents.status !== "ready"
          || snapshot.collections.tasks.ownerId !== state.ownerId || snapshot.collections.tasks.status !== "ready") {
          throw new WorkflowError("source_unavailable");
        }
        event = snapshot.collections.calendarEvents.records.find(entry => entry.id === eventId && entry.ownerId === state.ownerId);
        task = event?.todoId ? snapshot.collections.tasks.records.find(entry => entry.id === event?.todoId) : undefined;
      } else {
        if (cloudBackedSession) throw new WorkflowError("source_unavailable");
        adoptPlannerItem(storage, token.ownerId, "calendar", eventId);
        const records = readPlannerRecords();
        event = records.planner.data.events.find(entry => entry.id === eventId && entry.ownerId === state.ownerId);
        task = event ? records.planner.data.todos.find(entry => entry.id === event?.todoId && entry.ownerId === state.ownerId) : undefined;
        if (records.planner.incomplete) throw new WorkflowError("source_unavailable");
      }
      if (!event) throw new WorkflowError("source_unavailable");
      const observation = { ownerId: state.ownerId, ownership: "verified_owner" as const, trackingRequested: true,
        source: { type: "calendar" as const, record: { ...event, completed: task?.status === "Done" } } };
      return reconcile(advanceWorkflows(state, [observation], now()));
    });
  }
  async function connectConversation(token: WorkflowSessionToken, conversation: AIConversation): Promise<WorkflowStorageResult> {
    assertToken(token);
    return transact(token, state => applyTeamSource(state, teamSourceFromConversation(conversation), now()));
  }
  async function dispatch(token: WorkflowSessionToken, command: WorkflowCommand) {
    return transact(token, state => {
      if (command.type === "ask") throw new WorkflowError("manual_question_not_supported");
      if (command.type === "link_conversation") return applyWorkflowCommand(state, command, now());
      const item = state.cases.find(entry => entry.id === command.caseId);
      if (!item) throw new WorkflowError("case_unavailable");
      const currentSources = calendarObservations(state);
      const reviewedIds = reviewedCloudTaskIds(state);
      const observations = [...inspectTaskSources(state, storage, workspaceData).observations,
        ...currentSources.filter(entry => entry.source.type !== "task" || !reviewedIds.has(entry.source.record.id)),
        ...(state.teamSources ?? []).map(source => ({ ownerId: state.ownerId, ownership: "verified_owner" as const, source }))];
      const current = observations.some(entry => entry.source.type === item.sourceType && entry.source.record.id === item.sourceId);
      if (command.type !== "dismiss" && command.type !== "resolve" && !current) {
        // Reject rather than report a save for an answer that was not accepted. The UI retains the draft.
        throw new WorkflowError("source_review_required");
      }
      return reconcile(applyWorkflowCommand(state, command, now()));
    });
  }
  /** Only the post-save To-do creation bridge calls this, after fresh account re-verification. Never scan old rows. */
  async function captureCreatedTask(token: WorkflowSessionToken, event: { record: PlannerTodo; createdAt: string }) {
    return transact(token, state => {
      if (!isInstant(event.createdAt) || Math.abs(now().getTime() - Date.parse(event.createdAt)) > 120_000) throw new WorkflowError("stale_creation_event");
      const current = readBrowserTasksForReview(storage).find(task => task.id === event.record.id);
      const revision = taskSnapshot(event.record).revision;
      if (!current || current.status !== "Open" || taskSnapshot(current).revision !== revision) throw new WorkflowError("creation_source_changed");
      const existing = state.taskSources?.find(source => source.record.id === current.id);
      if (existing) {
        if (existing.revision !== revision) throw new WorkflowError("creation_event_is_not_an_edit_approval");
        return reconcile(state);
      }
      const source = { ...approveTaskSnapshot(state.ownerId, { record: current, revision }, now()), provenance: "user_created" as const };
      return reconcile({ ...state, taskSources: [...(state.taskSources ?? []), source] });
    });
  }
  async function settings(token: WorkflowSessionToken, changes: Partial<WorkflowSettings>) {
    return transact(token, state => reconcile(setWorkflowSettings(state, changes)));
  }
  function coachHandoff(token: WorkflowSessionToken, caseId: string) {
    const { state } = assertToken(token);
    const item = state.cases.find(entry => entry.id === caseId);
    const currentSources = calendarObservations(state);
    const reviewedIds = reviewedCloudTaskIds(state);
    const observations = [...inspectTaskSources(state, storage, workspaceData).observations,
      ...currentSources.filter(entry => entry.source.type !== "task" || !reviewedIds.has(entry.source.record.id)),
      ...(state.teamSources ?? []).map(source => ({ ownerId: state.ownerId, ownership: "verified_owner" as const, source }))];
    if (!item || !observations.some(entry => entry.source.type === item.sourceType && entry.source.record.id === item.sourceId)) throw new WorkflowError("source_review_required");
    const handoff = buildWorkspaceCoachHandoff(item);
    const teamSource = state.teamSources?.find(source => source.record.id === (item.sourceType === "conversation" ? item.sourceId : item.conversationId));
    return teamSource ? { ...handoff, teamSource } : handoff;
  }
  return { setAccount: session.setAccount, setWorkspaceData: (data: UnifiedWorkspaceData | null) => { workspaceData = data; }, load,
    canImportLocalWorkflow, reviewLocalWorkflow, importLocalWorkflow, snapshot, refresh, reviewTasks, reviewCloudTasks, connectTask, connectCalendar,
    connectConversation, captureCreatedTask, dispatch, settings, coachHandoff };
}
export type ProactiveController = ReturnType<typeof createProactiveController>;
export type ProactiveSnapshot = ReturnType<ProactiveController["snapshot"]>;
