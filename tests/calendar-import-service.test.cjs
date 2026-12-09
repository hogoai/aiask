const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const originalLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, filename) => {
  const source = readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};
const originalLoad = Module._load;
let activeContext;
class CalendarServiceError extends Error {
  constructor(code, status, message) { super(message); this.code = code; this.status = status; }
}
Module._load = function(request, parent, isMain) {
  if (request === "server-only") return {};
  if (request.endsWith("/workspace/server")) return { getCurrentPersonalWorkspace: async () => activeContext };
  if (request === "./server-service") return { CalendarServiceError };
  return originalLoad.call(this, request, parent, isMain);
};
const { importConfirmedLocalCalendarEvents } = require("../src/lib/calendar/import-service.ts");
if (originalLoader) require.extensions[".ts"] = originalLoader;
else delete require.extensions[".ts"];
Module._load = originalLoad;

const userId = "123e4567-e89b-42d3-a456-426614174003";
const workspaceId = "123e4567-e89b-42d3-a456-426614174000";
const batchId = "123e4567-e89b-42d3-a456-426614174010";
const targetId = "123e4567-e89b-42d3-a456-426614174011";

function makeContext({ mismatch = false, ownerId = userId, withLinks = false } = {}) {
  const rpcCalls = [];
  const localEvent = {
    id: "local-calendar-001", title: "Synthetic local meeting", description: "Synthetic only",
    scheduledDate: "2026-12-11", scheduledTime: null, priority: "attention", timezoneName: null,
    ...(withLinks ? { todoId: "local-task-source", ideaId: "local-idea-source" } : {}),
  };
  const row = {
    id: targetId, workspace_id: workspaceId,
    task_id: withLinks ? "123e4567-e89b-42d3-a456-426614174020" : null,
    source_document_id: null,
    idea_id: withLinks ? "123e4567-e89b-42d3-a456-426614174021" : null,
    title: mismatch ? "Unexpected cloud title" : localEvent.title,
    starts_at: null, notes: localEvent.description, created_at: "2026-12-09T10:00:00.000Z",
    updated_at: "2026-12-09T10:00:00.000Z", version: 1, priority: localEvent.priority,
    source_local_date: localEvent.scheduledDate, source_local_time: localEvent.scheduledTime,
    timezone_name: localEvent.timezoneName, schedule_resolution_status: "needs_review",
  };
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === "start_calendar_import_batch") return { data: batchId, error: null };
      if (name === "import_local_calendar_event") return { data: [{ target_id: targetId, target_version: 1, status: "imported", error_code: null }], error: null };
      return { data: null, error: null };
    },
    from(table) {
      const filters = [];
      const query = {
        select() { return this; },
        eq(column, value) { filters.push([column, value]); return this; },
        in(column, values) { filters.push([column, values]); return this; },
        async maybeSingle() {
          if (table === "calendar_events") return { data: row, error: null };
          if (table === "workspace_import_items") {
            const values = Object.fromEntries(filters);
            const target = values.record_type === "task" ? row.task_id : row.idea_id;
            return { data: target ? { status: "imported", target_id: target } : null, error: null };
          }
          if ((table === "tasks" || table === "ideas") && filters.some(([column, value]) => column === "id" && value === (table === "tasks" ? row.task_id : row.idea_id))) {
            return { data: { id: table === "tasks" ? row.task_id : row.idea_id }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve, reject) {
          const rows = table === "workspace_import_items" ? [] : [];
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const ctx = { userId: ownerId, userEmail: "calendar-test@example.invalid", workspace: { id: workspaceId, name: "Personal" }, supabase: client };
  return { ctx, rpcCalls, raw: { ...localEvent } };
}

test("Calendar import requires confirmation and rejects account changes before database writes", async () => {
  const state = makeContext({ ownerId: "123e4567-e89b-42d3-a456-426614174099" });
  activeContext = state.ctx;
  await assert.rejects(importConfirmedLocalCalendarEvents([state.raw], userId, false), /Confirm the Calendar import/);
  await assert.rejects(importConfirmedLocalCalendarEvents([state.raw], userId, true), /signed-in account changed/i);
  assert.equal(state.rpcCalls.length, 0);
});

test("Task deadline projections and foreign-owner events never enter Calendar import RPCs", async () => {
  const state = makeContext();
  activeContext = state.ctx;
  await assert.rejects(importConfirmedLocalCalendarEvents([{ ...state.raw, origin: "task-deadline" }], userId, true), /need review/i);
  await assert.rejects(importConfirmedLocalCalendarEvents([{ ...state.raw, ownerId: "another-account" }], userId, true), /need review/i);
  assert.equal(state.rpcCalls.length, 0);
});

test("confirmed Calendar import invokes manifest, record, and finish RPCs and keeps input unchanged", async () => {
  const state = makeContext();
  activeContext = state.ctx;
  const original = JSON.stringify(state.raw);
  const result = await importConfirmedLocalCalendarEvents([state.raw], userId, true);
  assert.deepEqual(state.rpcCalls.map(call => call.name), [
    "start_calendar_import_batch", "import_local_calendar_event", "finish_calendar_import_batch",
  ]);
  assert.equal(state.rpcCalls[0].args.p_confirmed, true);
  assert.equal(state.rpcCalls[0].args.p_manifest_entries[0].sourceRecordId, state.raw.id);
  assert.equal(result.importedCount, 1);
  assert.equal(result.failedCount, 0);
  assert.equal(JSON.stringify(state.raw), original);
});

test("Calendar import verifies exact same-account Task and Idea links resolved through the ledger", async () => {
  const state = makeContext({ withLinks: true });
  activeContext = state.ctx;
  const result = await importConfirmedLocalCalendarEvents([state.raw], userId, true);
  assert.equal(result.importedCount, 1);
  assert.equal(result.failedCount, 0);
  const payload = JSON.parse(state.rpcCalls.find(call => call.name === "import_local_calendar_event").args.p_canonical_payload);
  assert.equal(payload.taskSourceRecordId, "local-task-source");
  assert.equal(payload.ideaSourceRecordId, "local-idea-source");
});

test("Calendar import marks a cloud readback mismatch for review instead of reporting success", async () => {
  const state = makeContext({ mismatch: true });
  activeContext = state.ctx;
  const result = await importConfirmedLocalCalendarEvents([state.raw], userId, true);
  assert.equal(result.importedCount, 0);
  assert.equal(result.failedCount, 1);
  assert.equal(result.results[0].errorCode, "verification_failed");
  assert.equal(state.rpcCalls.some(call => call.name === "mark_local_calendar_import_failed"
    && call.args.p_error_code === "verification_failed"), true);
});
