const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => {
  const source = readFileSync(path, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, path);
};
const contracts = require("../src/lib/calendar/contracts.ts");
const imports = require("../src/lib/calendar/import-contracts.ts");
const importClient = require("../src/lib/calendar/import-client.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

const workspaceId = "123e4567-e89b-42d3-a456-426614174000";
const taskId = "123e4567-e89b-42d3-a456-426614174001";
const ideaId = "123e4567-e89b-42d3-a456-426614174002";
const userId = "123e4567-e89b-42d3-a456-426614174003";
const write = overrides => ({
  title: "Gallery appointment", description: "Discuss the next steps", scheduledDate: "2026-12-01",
  scheduledTime: "11:15", priority: "attention", timezoneName: "Europe/Berlin", ideaId, taskId,
  ...overrides,
});

test("Calendar writes validate editable fields and reject ownership or unsupported fields", () => {
  assert.equal(contracts.parseCalendarEventWrite(write()).ok, true);
  assert.equal(contracts.parseCalendarEventWrite(write({ ownerId: workspaceId })).ok, false);
  assert.equal(contracts.parseCalendarEventWrite(write({ workspaceId })).ok, false);
  assert.equal(contracts.parseCalendarEventWrite(write({ title: "  " })).ok, false);
  assert.equal(contracts.parseCalendarEventWrite(write({ scheduledDate: "2026-02-29" })).ok, false);
  assert.equal(contracts.parseCalendarEventWrite(write({ scheduledTime: "25:00" })).ok, false);
  assert.equal(contracts.parseCalendarEventWrite(write({ timezoneName: "Not/A_Zone" })).ok, true);
  assert.deepEqual(contracts.resolveCalendarSchedule("2026-12-01", "11:15", "Not/A_Zone"), { startsAt: null, status: "needs_review" });
  assert.equal(contracts.parseCalendarEventWrite(write({ sourceDocumentId: ideaId })).ok, true);
  assert.equal(contracts.parseCalendarEventWrite(write({ sourceDocumentId: "bad-id" })).ok, false);
});

test("unambiguous local wall time resolves to its exact zone offset", () => {
  const result = contracts.resolveCalendarSchedule("2026-12-01", "11:15", "Europe/Berlin");
  assert.equal(result.status, "resolved");
  assert.equal(result.startsAt, "2026-12-01T10:15:00.000Z");
});


test("calendar persistence helpers preserve descriptions exactly", () => {
  const value = contracts.calendarEventDbValues(write({ description: "  Keep these spaces  " }));
  assert.equal(value.notes, "  Keep these spaces  ");
});
test("DST gaps, repeated wall times, and all-day dates remain local and unresolved", () => {
  for (const [date, time] of [["2026-03-29", "02:30"], ["2026-10-25", "02:30"], ["2026-12-01", null], ["2026-12-01", "11:15:30"]]) {
    assert.deepEqual(contracts.resolveCalendarSchedule(date, time, "Europe/Berlin"), { startsAt: null, status: "needs_review" });
  }
});

test("database values preserve local date and time when no timezone is known", () => {
  const allDay = contracts.calendarEventDbValues(write({ scheduledTime: null, timezoneName: null, taskId: null }));
  assert.equal(allDay.starts_at, null);
  assert.equal(allDay.schedule_resolution_status, "needs_review");
  assert.equal(allDay.source_local_date, "2026-12-01");
  assert.equal(allDay.source_local_time, null);
  assert.equal(allDay.timezone_name, null);
  assert.equal(allDay.task_id, null);
});

test("database mapping retains links, source document, wall-clock values, and numeric CAS version", () => {
  const row = {
    id: taskId, workspace_id: workspaceId, task_id: ideaId, source_document_id: userId, idea_id: null,
    title: "Gallery appointment", starts_at: "2026-12-01T10:15:00.000Z", notes: "Discuss the next steps",
    created_at: "2026-11-30T12:00:00.000Z", updated_at: "2026-11-30T12:00:00.000Z", version: 4,
    priority: "attention", source_local_date: "2026-12-01", source_local_time: "11:15:00",
    timezone_name: "Europe/Berlin", schedule_resolution_status: "resolved",
  };
  const result = contracts.mapCalendarEventRow(row);
  assert.ok(result);
  assert.equal(result.scheduledDate, "2026-12-01");
  assert.equal(result.scheduledTime, "11:15:00");
  assert.equal(result.taskId, ideaId);
  assert.equal(result.sourceDocumentId, userId);
  assert.equal(result.version, 4);
  assert.equal(contracts.mapCalendarEventRow({ ...row, version: "4" }), null);
  assert.equal(contracts.mapCalendarEventRow({ ...row, schedule_resolution_status: "invented" }), null);
});

test("legacy Calendar import excludes Task projections and keeps unsafe or foreign records local", () => {
  const local = imports.inspectLocalCalendarSnapshot(JSON.stringify({ events: [
    { id: "local-event-1", title: "Local appointment", scheduledDate: "2026-12-01", scheduledTime: null, description: "", priority: "onTrack" },
    { id: "task-event-1", origin: "task-deadline", title: "Task due date" },
    { id: "foreign-event", ownerId: "other-user", title: "Private event", scheduledDate: "2026-12-02", scheduledTime: null, description: "", priority: "onTrack" },
    { id: "no-zone-event", title: "Local time retained", scheduledDate: "2026-12-03", scheduledTime: "09:15", timezoneName: null, description: "", priority: "onTrack" },
  ] }), userId);
  assert.equal(local.totalCount, 3);
  assert.equal(local.records[0].status, "ready");
  assert.equal(local.records[1].status, "needs_review");
  assert.equal(local.records[1].reason, "owner_mismatch");
  assert.equal(local.records[2].status, "ready");
  assert.equal(local.records[2].payload.scheduledDate, "2026-12-03");
  assert.equal(local.records[2].payload.scheduledTime, "09:15");
  assert.equal(local.records[2].payload.timezoneName, null);
});


test("legacy Calendar import keeps unknown priorities for review", () => {
  const record = imports.inspectLegacyCalendarEvent({
    id: "unknown-priority", title: "Synthetic event", scheduledDate: "2026-12-10",
    scheduledTime: null, description: "Synthetic only", priority: "critical",
  }, userId);
  assert.equal(record.status, "needs_review");
  assert.equal(record.reason, "invalid_priority");
  assert.equal(record.payload, null);
});
test("duplicate local identities require review and snapshots are never modified", () => {
  const raw = JSON.stringify({ events: [
    { id: "duplicate", title: "First", scheduledDate: "2026-12-01", scheduledTime: null, description: "", priority: "onTrack" },
    { id: "duplicate", title: "Second", scheduledDate: "2026-12-02", scheduledTime: null, description: "", priority: "onTrack" },
  ], calendarEvents: [{ id: "local-calendar" }] });
  const snapshot = imports.inspectLocalCalendarSnapshot(raw, userId);
  assert.equal(snapshot.invalidCount, 2);
  assert.ok(snapshot.records.every(record => record.reason === "duplicate_source_record_id"));
  assert.equal(raw.includes("local-calendar"), true);
});

test("manifest serialization is stable, unique, and excludes private event contents", () => {
  const entries = [
    { sourceRecordId: "z-event", payloadHash: "a".repeat(64) },
    { sourceRecordId: "a-event", payloadHash: "b".repeat(64) },
  ];
  const serialized = imports.serializeCalendarImportManifest(entries);
  assert.ok(serialized.startsWith("aiask-calendar\n1\n7:a-event:"));
  assert.equal(serialized.includes("Gallery appointment"), false);
  assert.throws(() => imports.serializeCalendarImportManifest([entries[0], entries[0]]));
});

test("Calendar import sends only the allowlisted fields and omits local document labels and extras", () => {
  const record = imports.inspectLegacyCalendarEvent({
    id: "local-event-safe", title: "Synthetic appointment", description: "Synthetic only",
    scheduledDate: "2026-12-10", scheduledTime: null, priority: "onTrack",
    sourceDocumentId: ideaId, sourceDocumentTitle: "Private local label", privateExtra: "must not leave the browser",
  }, userId);
  const payload = importClient.calendarImportRecordForServer(record);
  assert.equal(payload.id, "local-event-safe");
  assert.equal(payload.sourceDocumentId, ideaId);
  assert.equal("sourceDocumentTitle" in payload, false);
  assert.equal("privateExtra" in payload, false);
});
