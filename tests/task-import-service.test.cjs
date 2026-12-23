const assert = require("node:assert/strict");
const Module = require("node:module");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const previousTsLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, filename) => {
  const source = readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};

let resolver = async () => { throw new Error("No synthetic Workspace configured."); };
class TaskServiceError extends Error {
  constructor(code, status, message) { super(message); this.code = code; this.status = status; }
}
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  if (request === "../workspace/server" && parent?.filename.endsWith(`${path.sep}tasks${path.sep}import-service.ts`)) {
    return { getCurrentPersonalWorkspace: () => resolver() };
  }
  if (request === "./server-service" && parent?.filename.endsWith(`${path.sep}tasks${path.sep}import-service.ts`)) {
    return { TaskServiceError };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const service = require("../src/lib/tasks/import-service.ts");
Module._load = originalLoad;
if (previousTsLoader) require.extensions[".ts"] = previousTsLoader;
else delete require.extensions[".ts"];

const userId = "123e4567-e89b-42d3-a456-426614174000";
const otherUserId = "123e4567-e89b-42d3-b456-426614174001";
const workspaceId = "223e4567-e89b-42d3-a456-426614174000";
const batchId = "323e4567-e89b-42d3-a456-426614174000";
const targetId = "423e4567-e89b-42d3-a456-426614174000";

function legacyTask(overrides = {}) {
  return {
    id: "synthetic-local-01", title: "Synthetic task", description: "Fixture only", dueDate: "2026-12-08",
    status: "Open", priority: "attention", createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z", completedAt: null, remindAt: "2026-12-08T09:00:00.000Z",
    remindedAt: null, reminderPending: true, ownerId: userId, ...overrides,
  };
}

function rowFromCanonical(id, payload, version = 1) {
  return {
    id, workspace_id: workspaceId, due_at: null, title: payload.title, description: payload.description,
    status: payload.status, priority: payload.priority, due_date: payload.dueDate,
    remind_at: payload.remindAt, reminded_at: payload.remindedAt, reminder_pending: payload.reminderPending,
    completed_at: payload.completedAt, idea_id: payload.ideaId, source_document_id: payload.sourceDocumentId,
    origin_conversation_id: payload.originConversationId, created_at: payload.createdAt,
    updated_at: payload.updatedAt, version,
  };
}

function fakeContext({ ledger = [], tasks = [], rpc = {} } = {}) {
  const calls = [];
  const taskRows = tasks.slice();
  const supabase = {
    from(table) {
      const filters = [];
      const query = {
        select(columns) { calls.push({ type: "select", table, columns }); return query; },
        eq(column, value) { filters.push([column, value]); calls.push({ type: "eq", table, column, value }); return query; },
        in(column, values) { filters.push([column, values]); calls.push({ type: "in", table, column, values }); return query; },
        then(resolve, reject) {
          const source = table === "workspace_import_items" ? ledger : taskRows;
          const data = source.filter(row => filters.every(([key, value]) => Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push({ type: "rpc", name, args });
      if (rpc[name]) return rpc[name](args, taskRows, calls);
      if (name === "start_task_import_batch") return { data: batchId, error: null };
      if (name === "import_local_task") {
        const payload = JSON.parse(args.p_canonical_payload);
        taskRows.push(rowFromCanonical(targetId, payload));
        return { data: [{ target_id: targetId, already_imported: false, needs_review: false, error_code: null }], error: null };
      }
      if (name === "finish_task_import_batch") return { data: "completed", error: null };
      return { data: null, error: null };
    },
  };
  return {
    calls,
    context: { supabase, userId, userEmail: "synthetic@example.test", workspace: { id: workspaceId, name: "Synthetic", kind: "personal", ownerId: userId, membershipRole: "owner" } },
  };
}

test("import preview is read-only, scoped to the signed-in Workspace, and classifies ledger state", async () => {
  const target = { id: targetId, version: 3, workspace_id: workspaceId };
  const fake = fakeContext({
    ledger: [
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "done", status: "imported", target_id: targetId, target_version: 3, payload_hash: "a".repeat(64), last_error_code: null },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "changed", status: "imported", target_id: targetId, target_version: 2, payload_hash: "b".repeat(64), last_error_code: null },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "retry", status: "failed", target_id: null, target_version: null, payload_hash: "c".repeat(64), last_error_code: "import_failed" },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "review", status: "needs_review", target_id: null, target_version: null, payload_hash: "d".repeat(64), last_error_code: "source_payload_changed" },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "verification", status: "needs_review", target_id: null, target_version: null, payload_hash: "f".repeat(64), last_error_code: "verification_failed" },
    ],
    tasks: [target],
  });
  resolver = async () => fake.context;
  const entries = [
    { sourceRecordId: "new", payloadHash: "e".repeat(64) },
    { sourceRecordId: "done", payloadHash: "a".repeat(64) },
    { sourceRecordId: "changed", payloadHash: "b".repeat(64) },
    { sourceRecordId: "retry", payloadHash: "c".repeat(64) },
    { sourceRecordId: "review", payloadHash: "d".repeat(64) },
    { sourceRecordId: "verification", payloadHash: "f".repeat(64) },
  ];
  const result = await service.previewLocalTaskImport(entries, userId);
  assert.equal(result.statuses.new.status, "ready");
  assert.equal(result.statuses.done.status, "already_imported");
  assert.equal(result.statuses.changed.status, "conflict");
  assert.equal(result.statuses.retry.status, "retry");
  assert.equal(result.statuses.review.status, "needs_review");
  assert.equal(result.statuses.verification.status, "needs_review");
  assert.equal(result.statuses.verification.issueCode, "verification_failed");
  assert.ok(fake.calls.some(call => call.type === "eq" && call.table === "workspace_import_items" && call.value === workspaceId));
  assert.ok(fake.calls.some(call => call.type === "eq" && call.table === "tasks" && call.value === workspaceId));
  assert.equal(fake.calls.some(call => call.type === "rpc"), false);
  assert.equal(JSON.stringify(result).includes(targetId), false);
});

test("calendar import links survive cloud task edits while import verification remains versioned", async () => {
  const secondTargetId = "523e4567-e89b-42d3-a456-426614174000";
  const fake = fakeContext({
    ledger: [
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "verified", status: "imported", target_id: targetId, target_version: 3, payload_hash: "a".repeat(64), last_error_code: null },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "review", status: "needs_review", target_id: secondTargetId, target_version: 2, payload_hash: "b".repeat(64), last_error_code: "verification_failed" },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "stale", status: "imported", target_id: "623e4567-e89b-42d3-a456-426614174000", target_version: 1, payload_hash: "c".repeat(64), last_error_code: null },
      { workspace_id: workspaceId, source_key: "aiask-planner", record_type: "task", source_record_id: "conflict", status: "needs_review", target_id: "723e4567-e89b-42d3-a456-426614174000", target_version: 1, payload_hash: "d".repeat(64), last_error_code: "import_target_changed" },
    ],
    tasks: [
      { id: targetId, workspace_id: workspaceId, version: 3 },
      { id: secondTargetId, workspace_id: workspaceId, version: 3 },
      { id: "623e4567-e89b-42d3-a456-426614174000", workspace_id: workspaceId, version: 2 },
      { id: "723e4567-e89b-42d3-a456-426614174000", workspace_id: workspaceId, version: 1 },
    ],
  });
  resolver = async () => fake.context;
  const result = await service.loadLocalTaskImportTargets(["verified", "review", "stale", "conflict"], userId);
  assert.deepEqual(result, { userId, targets: { verified: targetId, review: secondTargetId, stale: "623e4567-e89b-42d3-a456-426614174000" } });
  assert.ok(fake.calls.some(call => call.type === "eq" && call.table === "workspace_import_items" && call.value === workspaceId));
  assert.ok(fake.calls.some(call => call.type === "eq" && call.table === "tasks" && call.value === workspaceId));
});

test("stale account IDs and non-confirmed imports fail before any database write", async () => {
  const fake = fakeContext();
  resolver = async () => fake.context;
  await assert.rejects(service.previewLocalTaskImport([], otherUserId), error => error.code === "account_changed");
  await assert.rejects(service.importConfirmedLocalTasks([legacyTask()], userId, false), error => error.code === "task_access_denied");
  await assert.rejects(service.importConfirmedLocalTasks([legacyTask({ ownerId: otherUserId })], userId, true), error => error.code === "task_invalid_input");
  await assert.rejects(service.importConfirmedLocalTasks([legacyTask({ futureField: "preserve locally" })], userId, true), error => error.code === "task_invalid_input");
  assert.equal(fake.calls.some(call => call.type === "rpc"), false);
});

test("confirmed imports use only the authorized RPCs and verify the resulting task fields", async () => {
  const fake = fakeContext();
  resolver = async () => fake.context;
  const result = await service.importConfirmedLocalTasks([legacyTask()], userId, true);
  assert.equal(result.importedCount, 1);
  assert.equal(result.failedCount, 0);
  assert.deepEqual(fake.calls.filter(call => call.type === "rpc").map(call => call.name), [
    "start_task_import_batch", "import_local_task", "finish_task_import_batch",
  ]);
  const start = fake.calls.find(call => call.name === "start_task_import_batch");
  assert.equal(start.args.p_confirmed, true);
  assert.equal(start.args.p_manifest_entries[0].sourceRecordId, "synthetic-local-01");
  assert.equal(fake.calls.some(call => call.type === "insert" || call.type === "update" || call.type === "delete"), false);
  assert.ok(fake.calls.some(call => call.type === "eq" && call.table === "tasks" && call.value === workspaceId));
});

test("post-import verification compares timestamp instants, not equivalent timestamp strings", async () => {
  const fake = fakeContext({ rpc: {
    import_local_task: async (args, taskRows) => {
      const payload = JSON.parse(args.p_canonical_payload);
      const row = rowFromCanonical(targetId, payload);
      row.remind_at = "2026-12-08T09:00:00+00:00";
      row.reminded_at = "2026-12-07T11:00:00+00:00";
      row.completed_at = "2026-12-07T08:30:00+00:00";
      taskRows.push(row);
      return { data: [{ target_id: targetId, already_imported: false, needs_review: false, error_code: null }], error: null };
    },
  } });
  resolver = async () => fake.context;
  const result = await service.importConfirmedLocalTasks([legacyTask({
    status: "Done",
    remindAt: "2026-12-08T09:00:00.000Z",
    remindedAt: "2026-12-07T11:00:00.000Z",
    completedAt: "2026-12-07T08:30:00.000Z",
    reminderPending: false,
  })], userId, true);
  assert.equal(result.importedCount, 1);
  assert.equal(result.needsReviewCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(fake.calls.some(call => call.name === "mark_local_task_import_failed"), false);
});

test("failed RPCs are marked for retry and an import target mismatch is marked for review", async t => {
  await t.test("record RPC error", async () => {
    const fake = fakeContext({ rpc: { import_local_task: async () => ({ data: null, error: { code: "08006", message: "private detail" } }) } });
    resolver = async () => fake.context;
    const result = await service.importConfirmedLocalTasks([legacyTask()], userId, true);
    assert.equal(result.failedCount, 1);
    assert.ok(fake.calls.some(call => call.name === "mark_local_task_import_failed" && call.args.p_error_code === "import_failed"));
    assert.equal(result.results[0].errorCode, "import_failed");
  });

  await t.test("target verification mismatch", async () => {
    const fake = fakeContext({ rpc: { import_local_task: async () => ({ data: [{ target_id: targetId, already_imported: false, needs_review: false, error_code: null }], error: null }) } });
    resolver = async () => fake.context;
    const result = await service.importConfirmedLocalTasks([legacyTask()], userId, true);
    assert.equal(result.needsReviewCount, 1);
    assert.ok(fake.calls.some(call => call.name === "mark_local_task_import_failed" && call.args.p_error_code === "verification_failed"));
  });
});
