const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const contracts = readFileSync("src/lib/tasks/contracts.ts", "utf8");
const service = readFileSync("src/lib/tasks/server-service.ts", "utf8");

test("server service reads with RLS and sends all writes only to the scoped RPCs", () => {
  assert.match(service, /getCurrentPersonalWorkspace/);
  assert.doesNotMatch(service, /service_role|SUPABASE_SERVICE_ROLE_KEY/i);
  assert.match(service, /message === "task_idempotency_conflict"/);
  assert.doesNotMatch(service, /code === "23505"/);
  assert.match(service, /\.from\("tasks"\)\.select/);
  assert.match(service, /\.rpc\("create_personal_task"/);
  assert.match(service, /\.rpc\("update_personal_task"/);
  assert.match(service, /\.rpc\("delete_personal_task"/);
  assert.doesNotMatch(service, /\.from\("tasks"\)\.(insert|update|delete)/);
  assert.match(contracts, /TaskRpcCreateArgs/);
  assert.match(contracts, /TaskRpcUpdateArgs/);
  assert.match(contracts, /TaskRpcDeleteResponse/);
  assert.match(contracts, /TASK_IMPORT_MANIFEST_PROTOCOL/);
});
