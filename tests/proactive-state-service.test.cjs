const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};
const workspaceServerPath = require.resolve("../src/lib/workspace/server.ts");
let activeUserId = "00000000-0000-4000-8000-00000000a001";
let activeWorkspaceId = "00000000-0000-4000-8000-00000000b001";
let selectCalls = [];
let rpcCalls = [];
let rpcError = null;
class WorkspaceResolutionError extends Error { constructor(code) { super(code); this.code = code; } }
require.cache[workspaceServerPath] = {
  id: workspaceServerPath, filename: workspaceServerPath, loaded: true,
  exports: {
    WorkspaceResolutionError,
    getCurrentPersonalWorkspace: async () => ({
      userId: activeUserId,
      workspace: { id: activeWorkspaceId, ownerId: activeUserId, kind: "personal" },
      supabase: {
        from(table) {
          assert.equal(table, "proactive_workspace_state");
          const query = { filters: [] };
          query.select = columns => { query.columns = columns; return query; };
          query.eq = (column, value) => { query.filters.push([column, value]); return query; };
          query.maybeSingle = async () => {
            selectCalls.push({ columns: query.columns, filters: query.filters });
            return { data: { version: 1, state: require("../src/lib/proactive/engine.ts").createWorkflowState(activeUserId, "UTC") }, error: null };
          };
          return query;
        },
        rpc: async (name, args) => {
          rpcCalls.push({ name, args });
          return rpcError
            ? { data: null, error: rpcError }
            : { data: [{ saved_version: 2, saved_state: args.p_state, idempotent: false }], error: null };
        },
      },
    }),
  },
};
const service = require("../src/lib/proactive/server-service.ts");
const { createWorkflowState } = require("../src/lib/proactive/engine.ts");
Module._load = originalLoad;
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

test("state reads resolve and filter by the authenticated personal Workspace", async () => {
  activeUserId = "00000000-0000-4000-8000-00000000a001";
  activeWorkspaceId = "00000000-0000-4000-8000-00000000b001";
  selectCalls = [];
  const result = await service.readPersonalProactiveState(activeUserId);
  assert.equal(result.version, 1);
  assert.equal(result.state.ownerId, activeUserId);
  assert.deepEqual(selectCalls, [{ columns: "state,version", filters: [["workspace_id", activeWorkspaceId]] }]);
});

test("saving uses only the authenticated RPC and rejects stale client account scope", async () => {
  activeUserId = "00000000-0000-4000-8000-00000000a001";
  activeWorkspaceId = "00000000-0000-4000-8000-00000000b001";
  rpcCalls = [];
  const state = createWorkflowState(activeUserId, "UTC");
  const result = await service.savePersonalProactiveState(1, "00000000-0000-4000-8000-000000001001", state, activeUserId);
  assert.equal(result.version, 2);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, "save_personal_proactive_state");
  assert.equal(rpcCalls[0].args.p_expected_version, 1);
  assert.equal(rpcCalls[0].args.p_state.ownerId, activeUserId);
  assert.equal(rpcCalls[0].args.p_preserve_legacy_question_history, false);
  await assert.rejects(() => service.savePersonalProactiveState(1, "00000000-0000-4000-8000-000000001002", state, "00000000-0000-4000-8000-00000000a002"), error => {
    assert.equal(error.code, "account_changed");
    assert.equal(error.status, 409);
    return true;
  });
  assert.equal(rpcCalls.length, 1);
});

test("only an initial explicit import enables legacy history preservation", async () => {
  rpcCalls = [];
  const state = createWorkflowState(activeUserId, "UTC");
  await service.savePersonalProactiveState(0, "00000000-0000-4000-8000-000000001003", state, activeUserId, true);
  assert.equal(rpcCalls[0].args.p_preserve_legacy_question_history, true);
  await assert.rejects(() => service.savePersonalProactiveState(
    1, "00000000-0000-4000-8000-000000001004", state, activeUserId, true),
    error => error.code === "invalid_input" && error.status === 400);
  assert.equal(rpcCalls.length, 1);
});

test("database capacity rejections become explicit HTTP-sized service errors", async () => {
  rpcCalls = [];
  rpcError = { code: "22023", message: "proactive_state_capacity_reached" };
  const state = createWorkflowState(activeUserId, "UTC");
  await assert.rejects(() => service.savePersonalProactiveState(
    1, "00000000-0000-4000-8000-000000001005", state, activeUserId),
    error => error.code === "size_limit" && error.status === 413 &&
      error.message.includes("latest change was not confirmed"));
  rpcError = null;
});


test("oversized but otherwise valid cloud state is reported as a capacity error before RPC", async () => {
  rpcCalls = [];
  const state = createWorkflowState(activeUserId, "UTC");
  state.teamSources = Array.from({ length: 40 }, (_, index) => ({
    type: "conversation",
    record: { id: `capacity-conversation-${index}`, title: "Synthetic capacity source", partnerRole: "guide",
      nextStep: "n".repeat(4_000), perspective: "p".repeat(5_000) },
  }));
  await assert.rejects(() => service.savePersonalProactiveState(
    1, "00000000-0000-4000-8000-000000001006", state, activeUserId),
    error => error.code === "size_limit" && error.status === 413 &&
      error.message.includes("latest change was not confirmed"));
  assert.equal(rpcCalls.length, 0);
});
