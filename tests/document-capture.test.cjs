const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

const loader = require.extensions[".ts"];
const original = Module._load;
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
let state;
const client = {
  from(table) {
    let mode = "";
    let record;
    const filters = {};
    const builder = {
      select() { if (mode !== "insert") mode = "select"; return this; },
      insert(value) { mode = "insert"; record = value; return this; },
      eq(key, value) { filters[key] = value; return this; },
      maybeSingle() {
        const row = state.rows.find(item => Object.entries(filters).every(([key, value]) => item[key] === value)) ?? null;
        return Promise.resolve({ data: row, error: null });
      },
      single() {
        assert.equal(table, "documents");
        assert.equal(mode, "insert");
        if (state.insertFailure === "before") {
          state.insertFailure = "";
          return Promise.resolve({ data: null, error: new Error("synthetic database write failed") });
        }
        let row = state.rows.find(item => item.id === record.id);
        if (row && row.user_id !== record.user_id) {
          return Promise.resolve({ data: null, error: new Error("duplicate key value violates documents primary key") });
        }
        if (!row) {
          row = { ...record, created_at: "2026-12-20T12:00:00.000Z" };
          state.rows.push(row);
        }
        if (state.insertFailure === "after") {
          state.insertFailure = "";
          return Promise.resolve({ data: null, error: new Error("synthetic response lost after commit") });
        }
        return Promise.resolve({ data: row, error: null });
      },
    };
    return builder;
  },
  storage: { from() {
    return {
      remove(paths) {
        for (const path of paths) state.objects.delete(path);
        return Promise.resolve({ error: null });
      },
      upload(path, file) {
        if (state.uploadFailure === "after") {
          state.uploadFailure = "";
          state.objects.set(path, file);
          return Promise.resolve({ error: new Error("synthetic upload acknowledgement lost") });
        }
        state.objects.set(path, file);
        return Promise.resolve({ error: null });
      },
    };
  } },
};
Module._load = function (request, ...args) {
  if (request.endsWith("/supabase/client")) return { createClient: () => client };
  return original.call(this, request, ...args);
};
const { savePrivateCapture } = require("../src/lib/documents/capture.ts");
Module._load = original;
require.extensions[".ts"] = loader;

const owner = "123e4567-e89b-42d3-a456-426614174003";
const imageBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 7]);
const imageFile = () => new File([imageBytes], "letter.png", { type: "image/png", lastModified: 1 });

function reset() {
  state = { rows: [], objects: new Map(), insertFailure: "", uploadFailure: "" };
}

test("document capture defaults to Files classification and title, and stable retries do not duplicate data", async () => {
  reset();
  const requestId = "123e4567-e89b-42d3-a456-426614174111";
  const first = await savePrivateCapture(owner, imageFile(), undefined, "", "", requestId);
  const retry = await savePrivateCapture(owner, imageFile(), undefined, "", "", requestId);
  assert.equal(first.id, retry.id);
  assert.equal(first.classification, "Document");
  assert.equal(first.title, "letter");
  assert.equal(state.rows.length, 1);
  assert.equal(state.objects.size, 1);
});

test("a failed database write removes the unreferenced private file and a retry saves once", async () => {
  reset();
  state.insertFailure = "before";
  const requestId = "123e4567-e89b-42d3-a456-426614174112";
  await assert.rejects(savePrivateCapture(owner, imageFile(), "Letter", "Letter", "", requestId), /database write failed/);
  assert.equal(state.rows.length, 0);
  assert.equal(state.objects.size, 0);
  const saved = await savePrivateCapture(owner, imageFile(), "Letter", "Letter", "", requestId);
  assert.equal(saved.classification, "Letter");
  assert.equal(state.rows.length, 1);
  assert.equal(state.objects.size, 1);
});

test("a lost database acknowledgement is recovered by the same account-scoped capture id", async () => {
  reset();
  state.insertFailure = "after";
  const requestId = "123e4567-e89b-42d3-a456-426614174113";
  const saved = await savePrivateCapture(owner, imageFile(), "Document", "Letter", "", requestId);
  const retry = await savePrivateCapture(owner, imageFile(), "Document", "Letter", "", requestId);
  assert.equal(saved.id, retry.id);
  assert.equal(state.rows.length, 1);
  assert.equal(state.objects.size, 1);
});

test("an upload acknowledgement failure cleans up its object and can be safely retried", async () => {
  reset();
  state.uploadFailure = "after";
  const requestId = "123e4567-e89b-42d3-a456-426614174114";
  await assert.rejects(savePrivateCapture(owner, imageFile(), "Document", "Letter", "", requestId), /upload acknowledgement lost/);
  assert.equal(state.rows.length, 0);
  assert.equal(state.objects.size, 0);
  const saved = await savePrivateCapture(owner, imageFile(), "Document", "Letter", "", requestId);
  assert.equal(saved.id, requestId);
  assert.equal(state.rows.length, 1);
  assert.equal(state.objects.size, 1);
});

test("invalid image signatures are rejected before Storage or database writes", async () => {
  reset();
  const invalid = new File(["not a PNG"], "letter.png", { type: "image/png" });
  await assert.rejects(savePrivateCapture(owner, invalid), /valid image/);
  assert.equal(state.rows.length, 0);
  assert.equal(state.objects.size, 0);
});

test("cross-account ID conflicts never read, overwrite, or remove the other account's file", async () => {
  reset();
  const requestId = "123e4567-e89b-42d3-a456-426614174115";
  const otherOwner = "123e4567-e89b-42d3-a456-426614174099";
  const otherPath = `${otherOwner}/${requestId}.png`;
  state.rows.push({ id: requestId, user_id: otherOwner, title: "Private other-account file", classification: "Document",
    note_text: null, file_name: "private.png", mime_type: "image/png", byte_size: imageBytes.length,
    storage_path: otherPath, created_at: "2026-12-20T12:00:00.000Z" });
  state.objects.set(otherPath, new File([imageBytes], "private.png", { type: "image/png" }));
  await assert.rejects(savePrivateCapture(owner, imageFile(), "Document", "Letter", "", requestId), /duplicate key/);
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].user_id, otherOwner);
  assert.equal(state.objects.has(otherPath), true);
  assert.equal(state.objects.has(`${owner}/${requestId}.png`), false);
});
