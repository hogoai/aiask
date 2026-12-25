const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

const owner = "00000000-0000-4000-8000-000000000001";
const conversationId = "00000000-0000-4000-8000-000000000003";
let user = { id: owner };
let steps, keepFails, databaseError, existing;

const supabase = {
  auth: { getUser: async () => ({ data: { user }, error: null }) },
  from(table) {
    const filters = {};
    return {
      delete() { return this; },
      eq(key, value) { filters[key] = value; return this; },
      async select() {
        assert.equal(table, "ai_conversations");
        steps.push(["delete", { ...filters }]);
        return databaseError ? { data: null, error: { code: "synthetic" } } : { data: existing ? [{ id: filters.id }] : [], error: null };
      },
    };
  },
};
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  if (request.endsWith("/supabase/server")) return { createClient: async () => supabase };
  if (request.endsWith("/supabase/config")) return { isSupabaseConfigured: () => true };
  if (request.endsWith("/documents/generated-files")) return { keepConversationFiles: async (_client, userId, id) => {
    steps.push(["keep", { userId, id }]);
    if (keepFails) throw Object.assign(new Error("storage"), { code: "synthetic" });
  } };
  return load.call(this, request, ...args);
};
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const { DELETE } = require("../src/app/api/ai/conversations/[id]/route.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

async function remove(id = conversationId) {
  const response = await DELETE(new Request("http://localhost/", { method: "DELETE" }), { params: Promise.resolve({ id }) });
  return [response.status, await response.json()];
}
test.beforeEach(() => { user = { id: owner }; steps = []; keepFails = databaseError = false; existing = true; });

test("a conversation is deleted for its owner only after its workbooks are kept", async () => {
  assert.deepEqual(await remove(), [200, { deleted: true }]);
  assert.deepEqual(steps, [["keep", { userId: owner, id: conversationId }], ["delete", { id: conversationId, user_id: owner }]]);
});

test("nothing is deleted when a workbook cannot be kept", async t => {
  t.mock.method(console, "error", () => {});
  keepFails = true;
  const [status, body] = await remove();
  assert.equal(status, 503);
  assert.equal(body.error.code, "conversation_files_not_kept");
  assert.deepEqual(steps.map(step => step[0]), ["keep"]);
});

test("invalid, missing, failed and signed-out deletions are reported", async t => {
  t.mock.method(console, "error", () => {});
  assert.equal((await remove("not-an-id"))[0], 400);
  assert.deepEqual(steps, []);
  existing = false;
  assert.equal((await remove())[0], 404);
  databaseError = true;
  assert.equal((await remove())[0], 503);
  user = null;
  steps = [];
  assert.equal((await remove())[0], 401);
  assert.deepEqual(steps, []);
});

test("deleting closes the open conversation and the Planner forgets it", () => {
  const workspace = readFileSync("src/app/workspace/page.tsx", "utf8");
  assert.match(workspace, /window\.confirm\(tx\("workspace\.confirmDelete"/);
  assert.match(workspace, /homeChat\.forget\(conversation\.id\)/);
  assert.match(readFileSync("src/app/PlannerAIChat.tsx", "utf8"), /response\.status === 404[\s\S]{0,140}sessionStorage\.removeItem\(storageKey\)/);
});
