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

let contextResolver = async () => {
  throw new Error("A test context has not been configured.");
};
class WorkspaceResolutionError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  if (request === "../workspace/server" && parent?.filename.endsWith(path.sep + "tasks" + path.sep + "server-service.ts")) {
    return { getCurrentPersonalWorkspace: () => contextResolver(), WorkspaceResolutionError };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const service = require("../src/lib/tasks/server-service.ts");
Module._load = originalLoad;
if (previousTsLoader) require.extensions[".ts"] = previousTsLoader;
else delete require.extensions[".ts"];

const userId = "123e4567-e89b-42d3-a456-426614174000";
const otherUserId = "123e4567-e89b-42d3-b456-426614174001";
const workspaceId = "223e4567-e89b-42d3-a456-426614174000";
const taskId = "323e4567-e89b-42d3-a456-426614174000";
const requestId = "423e4567-e89b-42d3-a456-426614174000";

function taskRow(overrides = {}) {
  return {
    id: taskId,
    workspace_id: workspaceId,
    title: "Test task",
    description: "Synthetic fixture",
    due_at: null,
    due_date: "2026-12-08",
    status: "open",
    priority: "attention",
    remind_at: "2026-12-07T12:00:00.000Z",
    reminded_at: null,
    reminder_pending: true,
    completed_at: null,
    idea_id: null,
    source_document_id: null,
    origin_conversation_id: null,
    created_at: "2026-12-07T10:00:00.000Z",
    updated_at: "2026-12-07T10:00:00.000Z",
    version: 3,
    ...overrides,
  };
}

function createContext({ rows = [], rpc = {} } = {}) {
  const calls = [];
  const supabase = {
    from(table) {
      const filters = [];
      const query = {
        select(columns) {
          calls.push({ type: "select", table, columns });
          return query;
        },
        eq(column, value) {
          filters.push([column, value]);
          calls.push({ type: "eq", table, column, value });
          return query;
        },
        order(column, options) {
          calls.push({ type: "order", table, column, options });
          return query;
        },
        maybeSingle() {
          calls.push({ type: "maybeSingle", table });
          return Promise.resolve({
            data: rows.find(row => filters.every(([key, value]) => row[key] === value)) ?? null,
            error: null,
          });
        },
        then(resolve, reject) {
          const result = rows.filter(row => filters.every(([key, value]) => row[key] === value));
          return Promise.resolve({ data: result, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push({ type: "rpc", name, args });
      const response = rpc[name] ?? { data: null, error: null };
      return typeof response === "function" ? response(args, calls) : response;
    },
  };
  return {
    calls,
    context: {
      supabase,
      userId,
      userEmail: "synthetic@example.test",
      workspace: { id: workspaceId, name: "Synthetic", kind: "personal", ownerId: userId, membershipRole: "owner" },
    },
  };
}

test("Task Server Service authenticates from server context and scopes RLS reads to the personal Workspace", async t => {
  await t.test("list returns only rows from the server-resolved Workspace and preserves date/reminder values", async () => {
    const fake = createContext({ rows: [taskRow()] });
    contextResolver = async () => fake.context;

    const tasks = await service.listPersonalTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].dueDate, "2026-12-08");
    assert.equal(tasks[0].remindAt, "2026-12-07T12:00:00.000Z");
    assert.equal(tasks[0].reminderPending, true);
    assert.ok(fake.calls.some(call => call.type === "eq" && call.column === "workspace_id" && call.value === workspaceId));
  });

  await t.test("a task hidden by Workspace/RLS filtering is returned as the same 404", async () => {
    const fake = createContext({ rows: [] });
    contextResolver = async () => fake.context;

    await assert.rejects(
      service.getPersonalTask(taskId),
      error => error.code === "task_not_found" && error.status === 404,
    );
    assert.ok(fake.calls.some(call => call.type === "eq" && call.column === "id" && call.value === taskId));
    assert.ok(fake.calls.some(call => call.type === "eq" && call.column === "workspace_id" && call.value === workspaceId));
  });

  await t.test("missing authentication is mapped to HTTP 401", async () => {
    contextResolver = async () => {
      throw new WorkspaceResolutionError("sign_in_required", "Sign in.");
    };
    await assert.rejects(
      service.listPersonalTasks(),
      error => error.code === "sign_in_required" && error.status === 401,
    );
  });

  await t.test("an account-change guard rejects stale clients without trusting their ID", async () => {
    const fake = createContext();
    contextResolver = async () => fake.context;
    await assert.rejects(
      service.listPersonalTasks(otherUserId),
      error => error.code === "account_changed" && error.status === 401,
    );
    assert.equal(fake.calls.length, 0);
  });
});

test("Task writes call only authorized RPCs, preserve fields, and map conflicts safely", async t => {
  const input = {
    title: "Create fixture",
    description: "Synthetic fixture",
    status: "open",
    priority: "attention",
    dueDate: "2026-12-08",
    remindAt: "2026-12-07T12:00:00.000Z",
    remindedAt: null,
    reminderPending: true,
    completedAt: null,
    ideaId: null,
    sourceDocumentId: null,
    originConversationId: null,
  };

  await t.test("a stale proposal cannot create a task under a switched account", async () => {
    const fake = createContext();
    contextResolver = async () => fake.context;
    await assert.rejects(service.createPersonalTask(requestId, input, otherUserId), error => error.code === "account_changed");
    assert.equal(fake.calls.length, 0);
  });

  await t.test("creation uses the request ID RPC and preserves date-only/reminder values", async () => {
    const fake = createContext({ rpc: { create_personal_task: { data: [taskRow()], error: null } } });
    contextResolver = async () => fake.context;
    const created = await service.createPersonalTask(requestId, input);

    const call = fake.calls.find(entry => entry.type === "rpc");
    assert.equal(call.name, "create_personal_task");
    assert.equal(call.args.p_request_id, requestId);
    assert.equal(call.args.p_task.due_date, "2026-12-08");
    assert.equal(call.args.p_task.remind_at, input.remindAt);
    assert.equal(call.args.p_task.reminder_pending, true);
    assert.equal(Object.hasOwn(call.args.p_task, "workspace_id"), false);
    assert.equal(created.version, 3);
    assert.equal(fake.calls.some(entry => entry.type === "insert"), false);
  });

  await t.test("invalid input fails before making an RPC", async () => {
    const fake = createContext();
    contextResolver = async () => fake.context;
    await assert.rejects(
      service.createPersonalTask("invalid-id", input),
      error => error.code === "task_invalid_input" && error.status === 400,
    );
    assert.equal(fake.calls.length, 0);
  });

  await t.test("completion timestamps are generated on completion and cleared on reopening", async t => {
    await t.test("completed creation requires a stable timestamp in its idempotent payload", async () => {
      const timestamp = "2026-12-07T10:30:00.000Z";
      const fake = createContext({
        rpc: {
          create_personal_task: args => ({
            data: [taskRow({ status: args.p_task.status, completed_at: args.p_task.completed_at })],
            error: null,
          }),
        },
      });
      contextResolver = async () => fake.context;
      const created = await service.createPersonalTask(requestId, { ...input, status: "done", completedAt: timestamp });
      const call = fake.calls.find(entry => entry.type === "rpc");
      assert.equal(call.args.p_task.status, "done");
      assert.equal(call.args.p_task.completed_at, timestamp);
      assert.equal(created.completedAt, call.args.p_task.completed_at);

      await assert.rejects(
        service.createPersonalTask(requestId, { ...input, status: "done", completedAt: null }),
        error => error.code === "task_invalid_input" && error.status === 400,
      );
      assert.equal(fake.calls.filter(entry => entry.type === "rpc").length, 1);
    });

    await t.test("status changes synchronize completed_at, and timestamp-only changes are rejected", async () => {
      const fake = createContext({
        rpc: {
          update_personal_task: args => ({
            data: [taskRow({ status: args.p_changes.status, completed_at: args.p_changes.completed_at })],
            error: null,
          }),
        },
      });
      contextResolver = async () => fake.context;

      const completed = await service.updatePersonalTask(taskId, 3, { status: "done" });
      const completionCall = fake.calls.find(entry => entry.type === "rpc");
      assert.equal(completed.status, "done");
      assert.ok(Number.isFinite(Date.parse(completionCall.args.p_changes.completed_at)));

      const reopened = await service.updatePersonalTask(taskId, 4, {
        status: "open",
        completedAt: "2026-12-07T10:30:00.000Z",
      });
      const updateCalls = fake.calls.filter(entry => entry.type === "rpc");
      assert.equal(reopened.status, "open");
      assert.equal(updateCalls[1].args.p_changes.completed_at, null);

      await assert.rejects(
        service.updatePersonalTask(taskId, 5, { completedAt: null }),
        error => error.code === "task_invalid_input" && error.status === 400,
      );
      assert.equal(fake.calls.filter(entry => entry.type === "rpc").length, 2);
    });
  });

  await t.test("stale-version conflicts are not retried and map to HTTP 409", async () => {
    const fake = createContext({
      rpc: {
        update_personal_task: {
          data: null,
          error: { code: "40001", message: "task_not_found_or_version_conflict", details: "private database detail" },
        },
      },
    });
    contextResolver = async () => fake.context;
    const logged = [];
    const originalError = console.error;
    console.error = (...values) => logged.push(values);
    try {
      await assert.rejects(
        service.updatePersonalTask(taskId, 3, { title: "Changed" }),
        error => error.code === "task_not_found_or_version_conflict" && error.status === 409,
      );
    } finally {
      console.error = originalError;
    }
    assert.equal(fake.calls.filter(entry => entry.type === "rpc").length, 1);
    assert.equal(fake.calls.find(entry => entry.type === "rpc").args.p_expected_version, 3);
    assert.equal(JSON.stringify(logged).includes("private database detail"), false);
  });

  await t.test("unauthorized source references map to a bounded 403 error", async () => {
    const fake = createContext({
      rpc: {
        update_personal_task: {
          data: null,
          error: { code: "42501", message: "task_reference_not_authorized" },
        },
      },
    });
    contextResolver = async () => fake.context;
    await assert.rejects(
      service.updatePersonalTask(taskId, 3, { sourceDocumentId: otherUserId }),
      error => error.code === "task_reference_not_authorized" && error.status === 403,
    );
  });

  await t.test("delete returns the RPC-confirmed deleted version", async () => {
    const fake = createContext({
      rpc: {
        delete_personal_task: {
          data: [{ task_id: taskId, deleted: true, deleted_version: 3 }],
          error: null,
        },
      },
    });
    contextResolver = async () => fake.context;
    const result = await service.deletePersonalTask(taskId.toUpperCase(), 3);
    assert.deepEqual(result, { task_id: taskId, deleted: true, deleted_version: 3 });
    assert.equal(fake.calls.find(entry => entry.type === "rpc").name, "delete_personal_task");
  });
});
