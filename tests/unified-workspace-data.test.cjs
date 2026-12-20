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
const { buildWorkspaceBriefing } = require("../src/lib/workspace/daily-check-in.ts");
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

function briefingFixture(events, tasks, now = new Date(2026, 11, 20, 12), changes = {}) {
  const collection = records => ({ ownerId: "account-a", records, loading: false });
  return buildWorkspaceBriefing(compose({
    calendarEvents: collection(events), tasks: collection(tasks), ...changes,
  }), now);
}

test("Daily Briefing lists real cloud events and open deadlines across the next three civil days", () => {
  const berlin = cloudEvent("Berlin trip", null, "2026-12-22");
  const events = [
    cloudEvent("Prague trip", null, "2026-12-26"),
    cloudEvent("Today", null, "2026-12-20"),
    berlin,
  ];
  const tasks = [
    cloudTask("Store payment", { dueDate: "2026-12-21", priority: "onTrack" }),
    cloudTask("Done", { dueDate: "2026-12-22", status: "done" }),
  ];
  const read = () => briefingFixture(events, tasks);
  assert.deepEqual(read().dueSoon.map(item => [item.title, item.source]), [
    ["cloud Store payment", "todos"], ["event Berlin trip", "calendar"],
  ]);
  assert.deepEqual(read().scheduled.map(item => item.title), ["event Today"]);
  assert.equal(read().dueToday.length, 0);
  assert.equal(read().candidates.some(item => item.title === berlin.title), false);
  events.push({ ...cloudEvent("New", null, "2026-12-23"), priority: "urgent" });
  assert.equal(read().dueSoon.at(-1).title, "event New");
  events[3] = { ...cloudEvent("New", null, "2026-12-21"), title: "Edited", scheduledTime: "14:00" };
  assert.deepEqual(read().dueSoon.map(i => i.title), ["cloud Store payment", "Edited", "event Berlin trip"]);
  events.pop();
  assert.equal(read().dueSoon.length, 2);
  tasks[0].status = "done";
  assert.deepEqual(read().dueSoon.map(i => i.title), ["event Berlin trip"]);
});

test("Daily Briefing ignores task mirrors and collapses same-day linked deadlines without losing other dates", () => {
  const event = cloudEvent("All day", "linked", "2026-12-22");
  const tasks = [cloudTask("linked", { dueDate: "2026-12-22" })];
  const events = [event, event, ...["17:00", "09:00", "11:00"].map(time =>
    ({ ...cloudEvent(time, null, "2026-12-22"), scheduledTime: time }))];
  assert.deepEqual(briefingFixture(events, tasks).dueSoon.map(i => i.time), [undefined, "09:00", "11:00", "17:00"]);
  tasks[0].dueDate = "2026-12-23";
  assert.equal(briefingFixture(events, tasks).dueSoon.length, 5);
});

test("Daily Briefing uses local midnight, including DST and year boundaries", t => {
  const old = process.env.TZ;
  t.after(() => { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  process.env.TZ = "Europe/Berlin";
  const now = new Date("2026-12-19T23:30:00Z");
  const events = [cloudEvent("Local", null, "2026-12-23")];
  assert.equal(briefingFixture(events, [], now).dueSoon.length, 1);
  for (const [start, last, outside] of [
    ["2026-12-30", "2027-01-02", "2027-01-03"],
    ["2026-03-27", "2026-03-30", "2026-03-31"],
    ["2026-10-23", "2026-10-26", "2026-10-27"],
  ]) {
    const rows = [cloudEvent("in", null, last), cloudEvent("out", null, outside)];
    assert.deepEqual(briefingFixture(rows, [], new Date(start + "T23:45:00")).dueSoon.map(i => i.date), [last]);
  }
  process.env.TZ = "America/New_York";
  assert.equal(briefingFixture(events, [], now).dueSoon.length, 0);
  assert.equal(briefingFixture(events, [], now).today, "2026-12-19");
});

test("Daily Briefing rejects failed and mismatched collections even with retained rows", () => {
  const tasks = [cloudTask("Payment", { dueDate: "2026-12-21" })];
  const events = [cloudEvent("Travel", null, "2026-12-22")];
  for (const options of [{ error: "offline" }, { loading: true }, { ownerId: "account-b" }]) {
    const collection = { ownerId: "account-a", loading: false, ...options };
    const failed = briefingFixture(events, tasks, undefined, { calendarEvents: { ...collection, records: events } });
    assert.deepEqual(failed.dueSoon.map(item => item.source), ["todos"]);
    const partial = briefingFixture(events, tasks, undefined, { tasks: { ...collection, records: tasks } });
    assert.deepEqual(partial.dueSoon.map(item => item.source), ["calendar"]);
  }
  assert.deepEqual(briefingFixture(events, tasks, undefined, { ownerId: "account-b" }).dueSoon, []);
  assert.deepEqual(briefingFixture([], []).dueSoon, []);
});
