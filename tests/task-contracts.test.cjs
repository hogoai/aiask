const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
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
const contracts = require("../src/lib/tasks/contracts.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

const uuidA = "123e4567-e89b-42d3-a456-426614174000";
const uuidB = "123e4567-e89b-42d3-b456-426614174001";

function legacyTask(overrides = {}) {
  return {
    id: "local-task:01",
    title: "Prepare the review",
    description: "Bring the latest draft.",
    dueDate: "2026-03-29",
    status: "Open",
    priority: "attention",
    createdAt: "2026-03-20T10:00:00.000Z",
    updatedAt: "2026-03-21T11:00:00.000Z",
    completedAt: null,
    remindAt: "2026-03-29T08:30:00.000Z",
    remindedAt: null,
    reminderPending: false,
    ideaId: uuidA,
    sourceDocumentId: uuidB,
    sourceDocumentTitle: "Review notes.docx",
    originConversationId: uuidA,
    eventId: "local-calendar-event-01",
    ownerId: "untrusted-local-owner",
    ...overrides,
  };
}

test("date-only values validate as calendar dates without UTC conversion", () => {
  assert.equal(contracts.isDateOnly("2024-02-29"), true);
  assert.equal(contracts.isDateOnly("2026-02-29"), false);
  assert.equal(contracts.validateTaskWriteInput({
    title: "Task", description: "", status: "open", priority: "onTrack", dueDate: null,
    remindAt: "2026-03-20T10:00:00.1234567Z",
  }).ok, false);
  assert.equal(contracts.isDateOnly("2026-03-29T00:00:00Z"), false);
  assert.equal(contracts.taskStatusToDatabase("Open"), "open");
  assert.equal(contracts.taskStatusToDatabase("Done"), "done");
  assert.equal(contracts.taskStatusFromDatabase("done"), "Done");
});

test("database write mapping excludes client-controlled account, Workspace, identity, and version fields", () => {
  const parsed = contracts.validateTaskWriteInput({
    title: "Prepare review", description: "Details", status: "done", priority: "urgent",
    dueDate: "2026-03-29", remindAt: null, remindedAt: null, reminderPending: false,
    completedAt: "2026-03-20T10:00:00Z", ideaId: uuidA, sourceDocumentId: uuidB,
    originConversationId: uuidA, workspaceId: uuidA, ownerId: uuidB, version: 99,
  });
  assert.equal(parsed.ok, true);
  const row = contracts.toTaskDatabaseWrite(parsed.value);
  assert.equal(row.status, "done");
  assert.equal(row.due_date, "2026-03-29");
  assert.equal(row.source_document_id, uuidB);
  assert.equal(Object.hasOwn(row, "workspace_id"), false);
  assert.equal(Object.hasOwn(row, "owner_id"), false);
  assert.equal(Object.hasOwn(row, "version"), false);
});

test("database task rows require valid IDs, timestamps, and a database-safe version", () => {
  const row = {
    id: uuidA, workspace_id: uuidB, title: "Task", description: "", status: "open", priority: "onTrack",
    due_date: null, remind_at: null, reminded_at: null, reminder_pending: null, completed_at: null,
    idea_id: null, source_document_id: null, origin_conversation_id: null,
    created_at: "2026-03-20T10:00:00.000Z", updated_at: "2026-03-20T10:00:00.000Z", version: 1,
  };
  assert.equal(contracts.mapTaskFromDatabase(row).ok, true);
  assert.equal(contracts.mapTaskFromDatabase({ ...row, version: 2_147_483_648 }).ok, false);
});
test("legacy due_at stays explicit and is never converted into date-only dueDate", () => {
  const row = {
    id: uuidA, workspace_id: uuidB, title: "Task", description: "", status: "open", priority: "onTrack",
    due_date: null, due_at: "2026-03-29T08:30:00+02:00", remind_at: null, reminded_at: null,
    reminder_pending: null, completed_at: null, idea_id: null, source_document_id: null,
    origin_conversation_id: null, created_at: "2026-03-20T10:00:00Z",
    updated_at: "2026-03-20T10:00:00Z", version: 1,
  };
  const mapped = contracts.mapTaskFromDatabase(row);
  assert.equal(mapped.ok, true);
  assert.equal(mapped.value.dueDate, null);
  assert.equal(mapped.value.legacyDueAt, row.due_at);
  assert.equal(contracts.toTaskDatabaseWrite(mapped.value).due_date, null);
  assert.equal(Object.hasOwn(contracts.toTaskDatabaseWrite(mapped.value), "due_at"), false);
});
test("legacy IDs may be arbitrary and known local-only fields are not imported", () => {
  const result = contracts.inspectLegacyPlannerTask(legacyTask());
  assert.equal(result.status, "ready");
  assert.equal(result.value.sourceRecordId, "local-task:01");
  const payload = contracts.canonicalTaskImportPayload(result.value);
  assert.equal(payload.sourceKey, "aiask-planner");
  assert.equal(payload.status, "open");
  assert.equal(payload.dueDate, "2026-03-29");
  const serialized = contracts.serializeCanonicalTaskImportPayload(result.value);
  assert.equal(serialized.includes("untrusted-local-owner"), false);
  assert.equal(serialized.includes("local-calendar-event-01"), false);
  assert.equal(serialized.includes("Review notes.docx"), false);
});

test("unsupported or over-limit legacy records are preserved intact for manual review", () => {
  const original = legacyTask({ description: "😀".repeat(4001), futureField: "preserve me" });
  const result = contracts.inspectLegacyPlannerTask(original);
  assert.equal(result.status, "needs_review");
  assert.equal(result.original, original);
  assert.ok(result.issues.includes("description_exceeds_limit"));
  assert.ok(result.issues.includes("unsupported_legacy_fields"));
  assert.equal(original.description.length > 4000, true);
});

test("local planner import review is read-only and excludes other-account and duplicate tasks", () => {
  const first = legacyTask({ ownerId: null });
  const otherAccount = legacyTask({ id: "local-task:02", ownerId: uuidB });
  const duplicate = legacyTask({ id: "local-task:03", ownerId: uuidA });
  const before = JSON.stringify({ todos: [first, otherAccount, duplicate, { ...duplicate }] });
  const snapshot = contracts.inspectLocalPlannerTasksSnapshot(before, uuidA);

  assert.equal(snapshot.totalCount, 4);
  assert.equal(snapshot.records[0].status, "ready");
  assert.equal(snapshot.records[0].ownership, "unowned");
  assert.equal(snapshot.records[1].status, "needs_review");
  assert.equal(snapshot.records[1].ownership, "other_account");
  assert.equal(snapshot.records[2].status, "needs_review");
  assert.ok(snapshot.records[2].issues.includes("duplicate_source_record_id"));
  assert.equal(snapshot.records[3].task, null);
  assert.equal(snapshot.invalidCount, 3);
  assert.equal(snapshot.conflictCount, 3);
  assert.equal(JSON.stringify({ todos: [first, otherAccount, duplicate, { ...duplicate }] }), before);
});

test("unreadable planner snapshots are reported without changing their source", () => {
  const raw = "not-json";
  const snapshot = contracts.inspectLocalPlannerTasksSnapshot(raw, uuidA);
  assert.equal(snapshot.plannerUnreadable, true);
  assert.equal(snapshot.invalidCount, 1);
  assert.equal(raw, "not-json");
});

test("contracts use one Unicode code-point limit for titles and descriptions", () => {
  const titleAtLimit = "😀".repeat(contracts.TASK_TITLE_MAX_CHARS);
  const titleOverLimit = "😀".repeat(contracts.TASK_TITLE_MAX_CHARS + 1);
  const base = { title: titleAtLimit, description: "😀".repeat(contracts.TASK_DESCRIPTION_MAX_CHARS), status: "open", priority: "onTrack" };
  assert.equal(contracts.validateTaskWriteInput(base).ok, true);
  assert.equal(contracts.validateTaskWriteInput({ ...base, title: titleOverLimit }).ok, false);
  assert.equal(contracts.validateTaskWriteInput({ ...base, title: "\u2003\u00a0\ufeff" }).ok, false);
  assert.equal(contracts.validateTaskWriteInput({ ...base, description: base.description + "😀" }).ok, false);
  assert.equal(contracts.validateTaskWriteInput({ ...base, title: "bad\u0000title" }).ok, false);
});

test("optimistic updates require a positive expected version and only editable fields", () => {
  const valid = contracts.validateVersionedTaskUpdate({ expectedVersion: 4, changes: { status: "done", completedAt: "2026-03-20T10:00:00Z" } });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.expectedVersion, 4);
  assert.deepEqual(contracts.toTaskDatabasePatch(valid.value.changes), { status: "done", completed_at: "2026-03-20T10:00:00Z" });
  assert.equal(contracts.validateVersionedTaskUpdate({ expectedVersion: 0, changes: { title: "x" } }).ok, false);
  assert.equal(contracts.validateVersionedTaskUpdate({ expectedVersion: 2_147_483_648, changes: { title: "x" } }).ok, false);
  assert.equal(contracts.validateVersionedTaskUpdate({ expectedVersion: 1, changes: { workspaceId: uuidA } }).ok, false);
});

test("RPC builders validate exact create, versioned update, and delete contracts", () => {
  const write = {
    title: "Task", description: "", status: "open", priority: "onTrack", dueDate: null,
    remindAt: null, remindedAt: null, reminderPending: null, completedAt: null,
    ideaId: null, sourceDocumentId: null, originConversationId: null,
  };
  const create = contracts.buildTaskRpcCreateArgs(uuidA, { ...write, workspaceId: uuidB, ownerId: uuidB });
  assert.equal(create.ok, true);
  assert.deepEqual(create.value, {
    p_request_id: uuidA,
    p_task: {
      title: "Task", description: "", status: "open", priority: "onTrack", due_date: null,
      remind_at: null, reminded_at: null, reminder_pending: null, completed_at: null,
      idea_id: null, source_document_id: null, origin_conversation_id: null,
    },
  });
  assert.equal(contracts.buildTaskRpcCreateArgs("bad-id", write).ok, false);

  const update = contracts.buildTaskRpcUpdateArgs(uuidA, 4, { title: "Updated" });
  assert.equal(update.ok, true);
  assert.deepEqual(update.value, { p_task_id: uuidA, p_expected_version: 4, p_changes: { title: "Updated" } });
  assert.equal(contracts.buildTaskRpcUpdateArgs(uuidA, 4, { title: "Updated", workspaceId: uuidB }).ok, false);
  assert.equal(contracts.buildTaskRpcUpdateArgs(uuidA, 2_147_483_648, { title: "Updated" }).ok, false);
  assert.equal(contracts.buildTaskRpcUpdateArgs("bad-id", 1, { title: "Updated" }).ok, false);

  assert.deepEqual(contracts.buildTaskRpcDeleteArgs(uuidA, 4), {
    ok: true, value: { p_task_id: uuidA, p_expected_version: 4 },
  });
  assert.equal(contracts.buildTaskRpcDeleteArgs(uuidA, 2_147_483_648).ok, false);
  assert.equal(contracts.buildTaskRpcDeleteArgs("bad-id", 1).ok, false);
});
test("canonical payload hashes and manifests are stable and match the exact UTF-8 bytes", async () => {
  const inspected = contracts.inspectLegacyPlannerTask(legacyTask());
  assert.equal(inspected.status, "ready");
  const canonical = contracts.serializeCanonicalTaskImportPayload(inspected.value);
  const expected = createHash("sha256").update(canonical, "utf8").digest("hex");
  assert.equal(await contracts.taskImportPayloadHash(inspected.value), expected);

  const one = await contracts.taskImportManifestHash([
    { sourceRecordId: "b-local", payloadHash: "b".repeat(64) },
    { sourceRecordId: "a-local", payloadHash: "a".repeat(64) },
  ]);
  const two = await contracts.taskImportManifestHash([
    { sourceRecordId: "a-local", payloadHash: "a".repeat(64) },
    { sourceRecordId: "b-local", payloadHash: "b".repeat(64) },
  ]);
  assert.equal(one, two);
  assert.equal(one.length, 64);
});

test("task manifest serialization matches the SQL UTF-8 byte-sorted protocol", async () => {
  const entries = [
    { sourceRecordId: "𐀀", payloadHash: "b".repeat(64) },
    { sourceRecordId: "\uE000", payloadHash: "a".repeat(64) },
  ];
  const canonical = contracts.serializeTaskImportManifest(entries);
  assert.equal(canonical, "aiask-planner\n1\n3:\uE000:" + "a".repeat(64) + "\n4:𐀀:" + "b".repeat(64) + "\n");
  assert.equal(await contracts.taskImportManifestHash(entries), createHash("sha256").update(canonical, "utf8").digest("hex"));
  assert.equal(
    await contracts.taskImportManifestHash(entries),
    await contracts.taskImportManifestHash([...entries].reverse()),
  );
  assert.throws(() => contracts.serializeTaskImportManifest([
    { sourceRecordId: "duplicate", payloadHash: "a".repeat(64) },
    { sourceRecordId: "duplicate", payloadHash: "b".repeat(64) },
  ]), /duplicate source IDs/);
});

test("task deadline projection remains date-only across DST boundary dates", () => {
  for (const date of ["2026-03-29", "2026-10-25"]) {
    const projection = contracts.projectTaskToLocalCalendar({ id: uuidA, title: "Deadline", dueDate: date });
    assert.equal(projection.scheduledDate, date);
    assert.equal(projection.scheduledTime, null);
    assert.equal(projection.id, "task-deadline:" + uuidA);
    assert.equal(projection.origin, "task-deadline");
  }
  assert.equal(contracts.projectTaskToLocalCalendar({ id: uuidA, title: "No date", dueDate: null }), null);
});

test("invalid references remain in a review record instead of being silently dropped", () => {
  const original = legacyTask({ sourceDocumentId: "not-a-uuid" });
  const result = contracts.inspectLegacyPlannerTask(original);
  assert.equal(result.status, "needs_review");
  assert.equal(result.original, original);
  assert.ok(result.issues.includes("invalid_source_document_id"));
});
