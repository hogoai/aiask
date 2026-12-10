const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");

const previousTsLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const {
  buildUnifiedWorkspaceAIContext,
  composeUnifiedWorkspaceData,
} = require("../src/lib/workspace/unified-data.ts");
if (previousTsLoader) require.extensions[".ts"] = previousTsLoader;
else delete require.extensions[".ts"];

const local = {
  ideas: { data: [{ id: "local-idea", text: "legacy note", createdAt: "2026-12-01T10:00:00.000Z" }], incomplete: false },
  planner: { data: {
    todos: [{ id: "local-task", title: "legacy task", dueDate: "2026-12-20", status: "Open", ideaId: null, eventId: null }],
    events: [{ id: "local-event", title: "legacy event", scheduledDate: "2026-12-20", scheduledTime: null, ideaId: null, todoId: null }],
  }, incomplete: false },
};

function cloudTask(id, changes = {}) {
  return {
    id, workspaceId: "workspace-a", title: `cloud ${id}`, description: "cloud description", status: "open", priority: "urgent",
    dueDate: "2026-12-20", remindAt: null, remindedAt: null, reminderPending: null, completedAt: null,
    ideaId: null, sourceDocumentId: null, originConversationId: null,
    createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z", version: 1,
    ...changes,
  };
}

function cloudEvent(id, taskId, date) {
  return {
    id, workspaceId: "workspace-a", taskId, ideaId: null, sourceDocumentId: null,
    title: `event ${id}`, description: "", startsAt: null, scheduledDate: date, scheduledTime: null, sourceLocalDate: date, sourceLocalTime: null,
    timezoneName: null, priority: "onTrack", createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z", version: 1, scheduleResolutionStatus: "resolved",
  };
}

function compose(overrides = {}) {
  return composeUnifiedWorkspaceData({
    ownerId: "account-a", cloudEnabled: true, localRecords: local,
    tasks: { ownerId: "account-a", records: [cloudTask("task-a"), cloudTask("task-b")], loading: false },
    calendarEvents: { ownerId: "account-a", records: [cloudEvent("event-a", "task-a", "2026-12-20")], loading: false },
    ideas: { ownerId: "account-a", records: [{ id: "idea-a", text: "cloud idea", createdAt: "2026-12-03T10:00:00.000Z" }], loading: false },
    ...overrides,
  });
}

test("cloud Workspace view keeps browser legacy records separate and does not fall back on cloud errors", () => {
  const data = compose({ tasks: { ownerId: "account-a", records: [], loading: false, error: "offline" } });
  assert.equal(data.mode, "cloud");
  assert.equal(data.collections.tasks.status, "error");
  assert.deepEqual(data.records.planner.data.todos, []);
  assert.deepEqual(data.records.ideas.data.map(item => item.id), ["idea-a"]);
  assert.deepEqual(data.collections.legacyBrowser.records[0].planner.data.todos.map(item => item.id), ["local-task"]);
  assert.equal(data.collections.legacyBrowser.ownerId, null);
});

test("account mismatch and signed-out scope never expose another account's cloud or browser records", () => {
  const mismatched = compose({ tasks: { ownerId: "account-b", records: [cloudTask("other-account-task")], loading: false } });
  assert.deepEqual(mismatched.records.planner.data.todos, []);
  assert.equal(mismatched.collections.tasks.status, "loading");
  const signedOut = composeUnifiedWorkspaceData({ ownerId: null, cloudEnabled: true, localRecords: local });
  assert.equal(signedOut.mode, "signed_out");
  assert.deepEqual(signedOut.records.planner.data.todos, []);
  assert.deepEqual(signedOut.records.ideas.data, []);
});

test("task deadline projection is deduplicated against an actual event and keeps identity across task versions", () => {
  const first = compose();
  assert.deepEqual(first.collections.taskDeadlineProjections.records.map(event => event.id), ["cloud-task-deadline:task-b"]);
  const second = compose({ tasks: { ownerId: "account-a", records: [cloudTask("task-a"), cloudTask("task-b", { version: 2, updatedAt: "2026-12-03T10:00:00.000Z" })], loading: false } });
  assert.equal(second.collections.taskDeadlineProjections.records[0].id, first.collections.taskDeadlineProjections.records[0].id);
  assert.equal(second.records.planner.data.events.filter(event => event.id === "event-a").length, 1);
  assert.equal(second.records.planner.data.events.filter(event => event.id === "cloud-task-deadline:task-a").length, 0);
});

test("Workspace AI context is bounded and contains selected business summaries, never document bodies or transcripts", () => {
  const data = compose();
  const context = buildUnifiedWorkspaceAIContext(data.records.ideas.data, data.records.planner.data, new Date("2026-12-10T12:00:00.000Z"));
  assert.match(context.relevantNotes[0], /cloud idea/);
  assert.ok(context.relevantTasks.some(item => item.includes("cloud task-a")));
  assert.ok(context.relevantCalendarItems.some(item => item.includes("event event-a")));
  assert.deepEqual(Object.keys(context).sort(), ["relevantCalendarItems", "relevantDecisions", "relevantNotes", "relevantTasks"]);
  assert.ok(context.relevantTasks.every(item => item.length < 500));
});
