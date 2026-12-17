const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { createCanvas } = require("@napi-rs/canvas");
const loader = require.extensions[".ts"];
const original = Module._load;
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const owner = "123e4567-e89b-42d3-a456-426614174003";
const note = "123e4567-e89b-42d3-a456-426614174004";
const requestId = "123e4567-e89b-42d3-a456-426614174005";
const conversationId = "123e4567-e89b-42d3-a456-426614174006";
const workspace = { id: crypto.randomUUID() };
const png = createCanvas(200, 320).toBuffer("image/png");
const file = new File([png], "private.png", { type: "image/png" });
let userId = owner;
const db = { ideas: [{ id: note, workspace_id: workspace.id, body: "Fresh note" }],
  ai_conversations: [], ai_conversation_messages: [] };
const files = new Map();
const bucket = {
  upload(path, data) {
    if (files.has(path)) return { error: "conflict" };
    files.set(path, data);
    return {};
  },
  list(prefix) { return { data: [...files.keys()].filter(k => k.startsWith(prefix + "/")).map(k => ({ name: k.split("/").pop() })) }; },
  download(path) { return { data: files.get(path) }; },
  remove(paths) { paths.forEach(k => files.delete(k)); return {}; },
};
const client = {
  storage: { from: () => bucket },
  auth: { getUser: () => ({ data: { user: { id: owner } } }) },
  from(table) {
    let rows = db[table], patch;
    return {
      insert(record) {
        const row = { id: conversationId, ...record };
        db[table].push(row);
        rows = [row];
        return this;
      },
      upsert(record) { return this.insert(record); },
      update(values) { patch = values; return this; },
      eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
      in(key, values) { rows = rows.filter(row => values.includes(row[key])); return this; },
      select() { return this; }, order() { return this; }, limit(n) { rows = rows.slice(0, n); return this; },
      then(resolve) { if (patch) rows.forEach(row => Object.assign(row, patch)); resolve({ data: rows }); },
      single() { return this.maybeSingle(); },
      maybeSingle() { if (patch && rows[0]) Object.assign(rows[0], patch); return { data: rows[0] }; },
    };
  },
};
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  if (request.endsWith("/workspace/server") || request === "./server" && args[0].filename.endsWith("note-vision.ts"))
    return { getCurrentPersonalWorkspace: async () => ({ supabase: client, userId, workspace }), WorkspaceResolutionError: class extends Error {} };
  if (request.endsWith("/supabase/config")) return { isSupabaseConfigured: () => true };
  if (request.endsWith("/supabase/server")) return { createClient: () => Promise.resolve(client) };
  if (request.endsWith("/ai/workspace-context")) return { buildAuthenticatedAIWorkspaceContext: async () => ({}) };
  return original.call(this, request, ...args);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
const { analyzeParts } = require("../src/lib/documents/vision.ts");
const { photoPath, checkPhoto, uploadPhoto, listPhotoIds, removePhoto } = require("../src/lib/workspace/note-photo.ts");
Module._load = original;
require.extensions[".ts"] = loader;
process.env.DEEPSEEK_API_KEY = "mock-only";
process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const reply = (content, finish_reason = "stop") => Response.json({ choices: [{ finish_reason, message: { content } }] });

test("private photo paths, type checks, retry after lost acknowledgement, cross-device listing and removal", async () => {
  assert.throws(() => photoPath(owner, "../wrong"));
  await assert.rejects(checkPhoto(new File(["wrong"], "fake.png", { type: "image/png" })));
  await assert.rejects(checkPhoto(new File([png], "fake.jpg", { type: "image/jpeg" })));
  await uploadPhoto(client, owner, note, file);
  await uploadPhoto(client, owner, note, file);
  assert.equal(files.size, 1);
  assert.deepEqual([...await listPhotoIds(client, owner)], [note]);
  assert.equal((await listPhotoIds(client, note)).size, 0);
  await removePhoto(client, owner, note);
  assert.equal(files.size, 0);
});

test("mock selected note sends fresh text and pixels only with authorization, retries and replays once", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return calls.length === 1 ? reply("") : calls.length === 2 ? reply("partial", "length") : reply("写真中的想法可以这样实现。");
  });
  const send = async (overrides = {}) => {
    const message = "How does this relate?";
    const response = await POST(new Request("https://example.invalid/api/ai/run", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, mode: "follow_up", notesChat: true, expectedUserId: owner,
        partnerRole: "guide", userMessage: message, originalIdea: "Note", notesContextKey: "selected-note-" + note,
        context: { ideaId: note, includeNotePhoto: true }, history: [{ role: "user", content: message }],
        perspectiveContext: JSON.stringify({ scope: "Selected Note", records: [{ id: note, text: "Stale" }], recordCount: 1 }),
        ...overrides }),
    }));
    return response.json();
  };
  await uploadPhoto(client, owner, note, file);
  assert.ok((await send({ expectedUserId: note })).error);
  assert.ok((await send({ notesContextKey: "current-view-1-test" })).error);
  assert.equal(calls.length, 0);
  const failed = await send();
  assert.equal(failed.userMessageId, requestId, JSON.stringify(failed.error));
  assert.match(failed.error.message, /empty answer/);
  const stored = db.ai_conversation_messages.find(row => row.id === requestId);
  assert.equal(stored.status, "failed");
  db.ideas[0].body = "Latest text";
  const result = await send({ conversationId, retryMessageId: requestId });
  assert.equal(result.saved, true, JSON.stringify(result.error));
  assert.equal(stored.status, "completed");
  assert.equal((await send()).answer, result.answer);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].response_format, undefined);
  assert.deepEqual(calls[1].messages[1], calls[2].messages[1]);
  assert.equal(db.ai_conversation_messages.filter(row => row.reply_to_message_id === requestId).length, 1);
  const content = calls[1].messages.at(-1).content;
  assert.ok(content.some(item => item.type === "image_url"));
  assert.match(JSON.stringify(content), /Latest text/);
  assert.doesNotMatch(JSON.stringify(content), /Stale|private\.png/);
  assert.equal(db.ai_conversation_messages.filter(row => row.id === requestId).length, 1);
  userId = note;
  assert.ok((await send({ requestId: crypto.randomUUID() })).error);
  assert.equal(calls.length, 3);
});

test("medical period, filtered fields, photo descriptions and distinct completion failures", async t => {
  let answer = JSON.stringify({ kind: "document", summary: "Example", fields: {
    documentType: "Medical certificate", applicablePeriod: "Example period", deadline: "Example period", currency: "EUR", amount: "unknown",
  }, uncertain: ["Unclear", "Unclear"] });
  let reason = "stop";
  t.mock.method(global, "fetch", () => reply(answer, reason));
  const run = (chat = false) => analyzeParts([{ label: "Example", jpeg: png }], "Test", undefined, [], chat);
  const { result } = await run();
  assert.deepEqual(result.fields, { "document type": "Medical certificate", "applicable period": "Example period" });
  assert.deepEqual(result.risks, ["Unclear"]);
  answer = JSON.stringify({ kind: "photo", summary: "A stamp", fields: { amount: "10" } });
  assert.deepEqual((await run()).result.fields, {});
  answer = "A plain answer";
  assert.equal((await run(true)).answer, answer);
  await assert.rejects(run(), /fields were incomplete/);
  reason = "length";
  assert.match((await run(true)).answer, /truncated/);
  await assert.rejects(run(), /output limit/);
  reason = "content_filter";
  await assert.rejects(run(true), /declined/);
});
