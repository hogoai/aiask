const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const read = relativePath => readFileSync(path.join(root, relativePath), "utf8");
const collection = read("src/app/api/workspace/tasks/route.ts");
const item = read("src/app/api/workspace/tasks/[id]/route.ts");
const service = read("src/lib/tasks/server-service.ts");
const api = read("src/lib/tasks/api-response.ts");
const contracts = read("src/lib/tasks/contracts.ts");

test("Task API exposes only the five authorized CRUD operations", () => {
  assert.match(collection, /export async function GET\(request: Request\)/);
  assert.ok(collection.includes('taskServerService.list(request.headers.get("X-AIASK-Account") ?? undefined)'));
  assert.match(collection, /export async function POST\(request: Request\)/);
  assert.match(item, /export async function GET\(/);
  assert.match(item, /export async function PATCH\(/);
  assert.match(item, /export async function DELETE\(/);
  assert.match(collection + item, /runtime = "nodejs"/);
  assert.match(collection + item, /Cache-Control/);
  assert.doesNotMatch(collection + item, /expectedUserId|workspaceId|ownerId|service_role/i);
});

test("Task reads resolve the server session, scope to its personal Workspace, and use RLS", () => {
  assert.match(service, /getCurrentPersonalWorkspace\(\)/);
  assert.match(service, /\.from\("tasks"\)\.select\(TASK_COLUMNS\)/);
  assert.match(service, /\.eq\("workspace_id", context\.workspace\.id\)/);
  assert.match(service, /\.eq\("id", taskId\)/);
  assert.match(service, /\.maybeSingle\(\)/);
  assert.match(service, /task_not_found", 404/);
});

test("every task mutation uses only its reviewed RPC and expected-version contract", () => {
  assert.match(service, /\.rpc\("create_personal_task"/);
  assert.match(service, /\.rpc\("update_personal_task"/);
  assert.match(service, /\.rpc\("delete_personal_task"/);
  assert.doesNotMatch(service, /\.from\("tasks"\)\.(insert|update|delete)/);
  assert.match(item, /expectedVersion/);
  assert.match(contracts, /buildTaskRpcCreateArgs/);
  assert.match(contracts, /buildTaskRpcUpdateArgs/);
  assert.match(contracts, /buildTaskRpcDeleteArgs/);
});

test("request allowlists exclude client-controlled identity and permit completion, date, and reminder fields", () => {
  for (const field of ["status", "completedAt", "dueDate", "remindAt", "remindedAt", "reminderPending"]) {
    assert.match(api, new RegExp('"' + field + '"'));
  }
  assert.match(collection, /hasOnlyKeys\(payload\.task, TASK_API_WRITE_FIELDS\)/);
  assert.match(item, /hasOnlyKeys\(payload\.changes, TASK_API_WRITE_FIELDS\)/);
  assert.match(item, /TASK_API_WRITE_FIELDS/);
});

test("database conflicts have bounded HTTP status mapping and do not expose SQL details", () => {
  assert.match(service, /task_reference_not_authorized/);
  assert.match(service, /code === "40001".*task_not_found_or_version_conflict/s);
  assert.match(service, /task_idempotency_conflict/);
  assert.match(api, /error\.status/);
  assert.match(api, /status: 503/);
  assert.doesNotMatch(api, /detail\.message/);
});