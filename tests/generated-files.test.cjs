const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const XLSX = require("xlsx");

const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...args) { return request === "server-only" ? {} : load.call(this, request, ...args); };
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const files = require("../src/lib/documents/generated-files.ts");
const { groupGeneratedFiles, cleanGeneratedFileTitle, generatedFileDownloadName } = require("../src/lib/documents/generated-file-types.ts");
const { attachSpreadsheetArtifact } = require("../src/lib/documents/spreadsheet-artifact.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const conversationId = "00000000-0000-4000-8000-000000000003";
const id = number => `00000000-0000-4000-8000-0000000001${String(number).padStart(2, "0")}`;

function fakeSupabase() {
  const tables = { generated_files: [], ai_conversation_messages: [] };
  const stored = new Map();
  const state = { failInsert: false, uploads: 0 };
  const client = {
    storage: { from: bucket => ({
      upload: async (path, bytes) => {
        assert.equal(bucket, "aiask-generated-files");
        if (stored.has(path)) return { error: { message: "The resource already exists" } };
        state.uploads++;
        stored.set(path, Buffer.from(bytes));
        return { error: null };
      },
      remove: async paths => { paths.forEach(path => stored.delete(path)); return { error: null }; },
    }) },
    from(table) {
      const filters = [];
      let change, order, count, selected = "";
      const run = () => {
        if (change?.insert) {
          if (state.failInsert) { state.failInsert = false; return { data: null, error: { code: "synthetic" } }; }
          if (tables[table].some(row => row.id === change.insert.id)) return { data: null, error: { code: "23505" } };
          tables[table].push({ deleted_at: null, ...change.insert });
          return { data: null, error: null };
        }
        let rows = tables[table].filter(row => filters.every(check => check(row)));
        if (change?.update) { rows.forEach(row => Object.assign(row, change.update)); return { data: rows.map(row => ({ id: row.id })), error: null }; }
        if (order) rows = [...rows].sort((a, b) => a[order.key].localeCompare(b[order.key]) * (order.ascending ? 1 : -1));
        rows = structuredClone(rows.slice(0, count));
        if (selected.includes("artifact_id:")) rows = rows.map(row => ({ id: row.id, created_at: row.created_at, artifact_id: row.metadata[/metadata->(\w+)->/.exec(selected)[1]].artifact?.id ?? null }));
        return { data: rows, error: null };
      };
      return {
        select(value) { selected = value; return this; },
        insert(value) { change = { insert: value }; return this; },
        update(value) { change = { update: value }; return this; },
        eq(key, value) { filters.push(row => row[key] === value); return this; },
        is(key, value) { filters.push(row => (row[key] ?? null) === value); return this; },
        in(key, values) { filters.push(row => values.includes(row[key])); return this; },
        not(key) { filters.push(row => row.metadata?.[key.split("->")[1]]); return this; },
        order(key, { ascending }) { order = { key, ascending }; return this; },
        limit(value) { count = value; return this; },
        async maybeSingle() { const result = run(); return { ...result, data: result.data?.[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
    },
  };
  return { client, tables, stored, state };
}

const table = { version: 1, kind: "table", fileName: "AIASK-table-20261223.xlsx", language: "en", sourceDocumentIds: [], records: [], lineItems: [],
  fields: [], warnings: [], table: { name: "Costs", columns: ["Item", "Cost"], rows: [["Rent", "700"]] } };
function message(number, parent, user = owner) {
  const createdAt = `2026-12-23T10:${String(number).padStart(2, "0")}:00.000Z`;
  const snapshot = attachSpreadsheetArtifact(structuredClone(table), { id: id(number), conversationId, ownerId: user, createdAt, parent });
  return { id: id(number + 50), user_id: user, conversation_id: conversationId, role: "assistant", created_at: createdAt, metadata: { spreadsheetExport: snapshot } };
}

test("older conversation workbooks are saved once, in batches, and grouped by version", async () => {
  const { client, tables, stored, state } = fakeSupabase();
  const first = message(1);
  const second = message(2, first.metadata.spreadsheetExport.artifact);
  const third = message(3, second.metadata.spreadsheetExport.artifact);
  const legacy = message(4);
  delete legacy.metadata.spreadsheetExport.artifact;
  tables.ai_conversation_messages.push(first, second, third, legacy, message(5, undefined, other));

  assert.equal((await files.listGeneratedFiles(client, owner)).pending, 4);
  const partial = await files.syncGeneratedFiles(client, owner, 2);
  assert.deepEqual([partial.saved, partial.pending], [2, 2]);
  const complete = await files.syncGeneratedFiles(client, owner, 2);
  assert.deepEqual([complete.saved, complete.pending], [2, 0]);
  await files.syncGeneratedFiles(client, owner);
  assert.equal(state.uploads, 4);

  const groups = groupGeneratedFiles(complete.files);
  assert.deepEqual(groups.map(group => group.versions.map(file => file.version)), [[1], [3, 2, 1]]);
  assert.equal(groups[1].latest.fileName, "AIASK-table-20261223-v3.xlsx");
  assert.ok(tables.generated_files.every(row => row.user_id === owner && row.storage_path === `${owner}/${row.id}.xlsx`));
  const sheet = Object.values(XLSX.read(stored.get(`${owner}/${id(3)}.xlsx`), { type: "buffer" }).Sheets)[0];
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1 })[1], ["Rent", "700"]);
});

test("deleting a file removes its contents and keeps it from coming back", async () => {
  const { client, tables, stored } = fakeSupabase();
  const first = message(1);
  const second = message(2, first.metadata.spreadsheetExport.artifact);
  const third = message(3, second.metadata.spreadsheetExport.artifact);
  tables.ai_conversation_messages.push(first, second, third);
  await files.syncGeneratedFiles(client, owner);

  await files.deleteGeneratedFiles(client, other, [id(1)]);
  assert.equal(stored.size, 3, "another account cannot delete the file");

  await files.deleteGeneratedFiles(client, owner, [id(2)]);
  const result = await files.syncGeneratedFiles(client, owner);
  assert.deepEqual(result.files.map(file => file.id), [id(3), id(1)]);
  assert.equal(groupGeneratedFiles(result.files).length, 1, "the versions stay together without the deleted one");
  assert.equal(stored.has(`${owner}/${id(2)}.xlsx`), false);
  assert.equal(tables.generated_files.find(row => row.id === id(2)).title, "Deleted file");
});

test("a failed record is completed on the next attempt, and an unreadable workbook does not block others", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const { client, tables, state } = fakeSupabase();
  const broken = message(1);
  broken.metadata.spreadsheetExport.table.columns = ["only one"];
  tables.ai_conversation_messages.push(broken, message(2));
  state.failInsert = true;
  assert.deepEqual((await files.syncGeneratedFiles(client, owner)).files, []);
  assert.equal(warn.mock.callCount(), 1);
  const retried = await files.syncGeneratedFiles(client, owner);
  assert.deepEqual(retried.files.map(file => file.id), [id(2)]);
  assert.equal(state.uploads, 1);
  assert.equal((await files.syncGeneratedFiles(client, owner)).saved, 0);
});

test("a conversation keeps its unsaved workbooks before it is deleted", async () => {
  const { client, tables, stored, state } = fakeSupabase();
  const broken = message(3);
  broken.metadata.spreadsheetExport.table.columns = ["only one"];
  const elsewhere = { ...message(4), conversation_id: "00000000-0000-4000-8000-000000000009" };
  tables.ai_conversation_messages.push(message(1), message(2), broken, elsewhere);
  state.failInsert = true;
  await assert.rejects(files.keepConversationFiles(client, owner, conversationId), error => error.code === "synthetic");
  await files.keepConversationFiles(client, owner, conversationId);
  assert.deepEqual(tables.generated_files.map(row => row.id), [id(1), id(2)]);
  assert.equal(stored.size, 2);
});

test("a new name applies to every version and is kept by later versions", async () => {
  const { client, tables } = fakeSupabase();
  const first = message(1);
  const second = message(2, first.metadata.spreadsheetExport.artifact);
  const third = message(3, second.metadata.spreadsheetExport.artifact);
  tables.ai_conversation_messages.push(first, second);
  await files.syncGeneratedFiles(client, owner);

  assert.equal(await files.renameGeneratedFiles(client, other, [id(1), id(2)], "Not mine"), 0);
  assert.equal(await files.renameGeneratedFiles(client, owner, [id(1), id(2)], "五金采购 12月"), 2);
  tables.ai_conversation_messages.push(third);
  const result = await files.syncGeneratedFiles(client, owner);
  assert.deepEqual(result.files.map(file => file.title), Array(3).fill("五金采购 12月"));

  await files.deleteGeneratedFiles(client, owner, [id(3)]);
  assert.equal(await files.renameGeneratedFiles(client, owner, [id(3)], "Back again"), 0);
  tables.ai_conversation_messages.push(message(4, third.metadata.spreadsheetExport.artifact));
  const later = await files.syncGeneratedFiles(client, owner);
  assert.equal(later.files.find(file => file.id === id(4)).title, "Costs", "the placeholder of a deleted version is not a name");
});

test("names are cleaned and downloads use them safely", () => {
  assert.equal(cleanGeneratedFileTitle("  Baumarkt\n  Dezember "), "Baumarkt Dezember");
  for (const value of ["", "   ", null, 5, "x".repeat(181)]) assert.equal(cleanGeneratedFileTitle(value), null);
  assert.equal(cleanGeneratedFileTitle("收".repeat(180)).length, 180);
  assert.equal(generatedFileDownloadName({ title: "五金采购", version: 1, kind: "xlsx" }), "五金采购.xlsx");
  assert.equal(generatedFileDownloadName({ title: "a/b: c?", version: 3, kind: "xlsx" }), "a-b- c- v3.xlsx");
  assert.equal(generatedFileDownloadName({ title: "...", version: 1, kind: "pdf" }), "AIASK file.pdf");
});

test("Files and Workspace expose created files", () => {
  const library = readFileSync("src/app/documents/DocumentLibrary.tsx", "utf8");
  assert.match(library, /created: "Created by AIASK"/);
  assert.match(library, /<GeneratedFileItem/);
  assert.match(readFileSync("src/app/workspace/page.tsx", "utf8"), /view=documents&files=created/);
  assert.match(readFileSync("src/app/home/Home.tsx", "utf8"), /chat\.resume\(conversationId\)/);
});

test("Files has one way to the AI, and rare actions are in a menu", () => {
  const library = readFileSync("src/app/documents/DocumentLibrary.tsx", "utf8");
  const item = readFileSync("src/app/documents/GeneratedFileItem.tsx", "utf8");
  // The answer belongs to the conversation on Home, where the user confirms what is shared.
  assert.doesNotMatch(library, /api\/documents\/explain|extractDocumentText|viewOriginal/);
  assert.equal(library.match(/askAboutFile\(document\)/g).length, 1);
  for (const source of [library, item]) assert.match(source, /<FileMenu[\s\S]*document-delete[\s\S]*<\/FileMenu>/);
});
