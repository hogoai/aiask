const assert = require("node:assert/strict");
// Exercise the experimental implementation explicitly; stable builds keep it off.
process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = "true";
process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS = "true";
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const XLSX = require("xlsx");
const { NextRequest } = require("next/server");

const load = Module._load;
const loader = require.extensions[".ts"];
const owner = crypto.randomUUID();
const originalConversation = crypto.randomUUID();
const originalRequest = crypto.randomUUID();
const documentId = crypto.randomUUID();
let account = owner;
let access = true;
let failNextWrite = false;
let clock = Date.parse("2026-12-20T12:00:00Z");
const db = {
  documents: [{ id: documentId, user_id: owner, title: "Synthetic receipt" }],
  ai_conversations: [{ id: originalConversation, user_id: owner, partner_role: "guide" }],
  ai_conversation_messages: [],
  generated_files: [],
};
const storedFiles = new Map();
const client = {
  auth: { getUser: async () => ({ data: { user: { id: account, user_metadata: { aiask_workspace_access_v1: access } } } }) },
  storage: { from: () => ({ upload: async (path, bytes) => { storedFiles.set(path, Buffer.from(bytes)); return { error: null }; } }) },
  from(table) {
    const filters = [];
    let change, ordering, count;
    const commit = () => {
      let rows = db[table].filter(row => row.user_id === account && filters.every(check => check(row)));
      if (change) {
        const { method, record } = change;
        if (method === "update") rows.forEach(row => Object.assign(row, structuredClone(record)));
        else {
          if (method === "upsert" && failNextWrite) {
            failNextWrite = false;
            return { data: null, error: { code: "synthetic_write_failure" } };
          }
          const existing = method === "upsert" && db[table].find(row => row.reply_to_message_id === record.reply_to_message_id);
          const created = { id: crypto.randomUUID(), created_at: new Date(clock += 1000).toISOString(), ...structuredClone(record) };
          if (existing) Object.assign(existing, { ...created, id: existing.id });
          else db[table].push(created);
          rows = [existing || created];
        }
      }
      if (ordering) rows.sort((a, b) => String(a[ordering.key]).localeCompare(String(b[ordering.key])) * ordering.direction);
      return { data: structuredClone(rows.slice(0, count)), error: null };
    };
    return {
      select() { return this; },
      insert(record) { change = { method: "insert", record }; return this; },
      upsert(record) { change = { method: "upsert", record }; return this; },
      update(record) { change = { method: "update", record }; return this; },
      eq(key, value) { filters.push(row => row[key] === value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      not(key, operator, value) {
        assert.equal(operator, "is");
        assert.equal(value, null);
        const [column, field] = key.split(/->>?/);
        filters.push(row => (field ? row[column]?.[field] : row[column]) != null);
        return this;
      },
      order(key, { ascending }) { ordering = { key, direction: ascending ? 1 : -1 }; return this; },
      limit(size) { count = size; return this; },
      then(resolve) { return Promise.resolve(commit()).then(resolve); },
      maybeSingle() { const outcome = commit(); return { ...outcome, data: outcome.data?.[0] ?? null }; },
      single() { return this.maybeSingle(); },
    };
  },
};
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  if (request.endsWith("/supabase/config")) return { isSupabaseConfigured: () => true };
  if (request.endsWith("/supabase/server")) return { createClient: async () => client };
  return load.call(this, request, ...args);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
const { GET: download } = require("../src/app/api/ai/conversations/[id]/spreadsheet/route.ts");
const { GET: restore } = require("../src/app/api/ai/conversations/[id]/route.ts");
const { buildInvoiceExport, previewInvoiceExport, generateSpreadsheetFile, buildDailyExpenseTemplate } = require("../src/lib/documents/invoice-export.ts");
const { attachSpreadsheetArtifact } = require("../src/lib/documents/spreadsheet-artifact.ts");
const { executeSpreadsheetEdits } = require("../src/lib/documents/spreadsheet-edit.ts");
const { decodeSpreadsheetOperations } = require("../src/lib/documents/spreadsheet-generation.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

function send(userMessage, conversationId, requestId = crypto.randomUUID()) {
  const request = new NextRequest("https://example.invalid/api/ai/run", {
    method: "POST", headers: { "content-type": "application/json", "X-AIASK-Home": "1" },
    body: JSON.stringify({ requestId, userMessage, partnerRole: "guide", expectedUserId: account,
      ...(conversationId ? { conversationId, mode: "follow_up", originalIdea: "Synthetic receipt", perspectiveContext: "",
        history: [{ role: "user", content: userMessage }] } : {}) }),
  });
  return POST(request);
}

function getFile(preview, conversationId, version = preview.artifactVersion) {
  const query = new URLSearchParams({ message: preview.requestMessageId, artifact: preview.artifactId, version: String(version) });
  return download(new NextRequest(`https://example.invalid/spreadsheet?${query}`), { params: Promise.resolve({ id: conversationId }) });
}

test("stable configuration blocks workbook creation and downloads at the API boundary", async () => {
  process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = "false";
  try {
    const creation = await send("Create a blank Excel workbook");
    assert.equal(creation.status, 403);
    assert.equal((await creation.json()).error.code, "feature_unavailable");
    const file = await download(new NextRequest("https://example.invalid/spreadsheet"),
      { params: Promise.resolve({ id: originalConversation }) });
    assert.equal(file.status, 403);
    assert.equal((await file.json()).error.code, "feature_unavailable");
  } finally {
    process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = "true";
  }
});

async function seedInvoice(withCodes = false) {
  const date = new Date(clock);
  const snapshot = attachSpreadsheetArtifact(buildInvoiceExport([{
    id: documentId, title: "Synthetic receipt", fileName: "synthetic.png",
    createdAt: date.toISOString(), exists: true, fields: { "document type": "receipt", "gross amount": "28.50 EUR", "currency": "EUR" },
    lineItems: [{ description: withCodes ? "Winkel WX-20" : "Winkel", quantity: "2", unitPrice: "3.00", amount: "6.00" },
      { description: "Schraube", quantity: "1", unitPrice: "12.50", amount: "12.50" },
      { description: "Schelle", quantity: "5", unitPrice: "2.00", amount: "10.00" }],
    summary: "Synthetic hardware", risks: [], coverage: "Photo",
  }], date, "en"), { id: originalRequest, ownerId: owner, conversationId: originalConversation, createdAt: date.toISOString() });
  const originalPreview = previewInvoiceExport(snapshot, originalRequest, await generateSpreadsheetFile(snapshot));
  db.ai_conversation_messages.push({ id: crypto.randomUUID(), user_id: owner, conversation_id: originalConversation,
    role: "assistant", kind: "follow_up", status: "completed", reply_to_message_id: originalRequest, created_at: date.toISOString(),
    content: "Synthetic workbook", metadata: { spreadsheetExport: snapshot, spreadsheetPreview: originalPreview } });

  return { snapshot, originalPreview };
}

test("actual run, restore and download handlers edit the same saved invoice and reopen the new XLSX", async t => {
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  let calls = 0;
  t.mock.method(global, "fetch", async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    const input = JSON.parse(request.messages[1].content);
    let response;
    if (input.rows) {
      assert.deepEqual(input.rows, [{ id: "row_2", text: "Winkel" }, { id: "row_3", text: "Schraube" }, { id: "row_4", text: "Schelle" }]);
      response = { translations: [{ id: "row_4", text: "管夹" }, { id: "row_2", text: "角码" }, { id: "row_3", text: "螺丝" }] };
    } else {
      assert.equal(input.worksheet.name, "Line items");
      assert.doesNotMatch(JSON.stringify(input.worksheet), /Winkel|Schraube/);
      response = { operations: input.request.includes("第五行") ? [
        { op: "insert_row", position: "before", row: 5, cells: [{ column: "Description", value: "备用件" }, { column: "Quantity", value: 2 }] },
      ] : [{ op: "update_cells", row: 2, cells: [{ column: "Chinese product name", value: "中文备注" }] }] };
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(response) } }] });
  });

  const { originalPreview } = await seedInvoice();

  const recoveredResponse = await send("Find the Excel you generated just now");
  const recovered = await recoveredResponse.json();
  assert.equal(recoveredResponse.status, 200, JSON.stringify(recovered.error));
  assert.equal(recovered.saved, true, JSON.stringify(recovered.error));
  assert.equal(recovered.spreadsheetPreview.artifactId, originalRequest);
  const thread = recovered.conversationId;
  assert.notEqual(thread, originalConversation);

  const order = "Add a Chinese product-name column, insert a blank row before the total, and sort products by line-item amount in descending order";
  const requestId = crypto.randomUUID();
  const editedResponse = await send(order, thread, requestId);
  const edited = await editedResponse.json();
  assert.equal(editedResponse.status, 200, JSON.stringify(edited.error));
  assert.equal(edited.saved, true);
  assert.equal(edited.spreadsheetPreview.artifactVersion, 2);
  assert.equal(edited.spreadsheetExport.artifact.parentArtifactId, originalRequest);
  assert.equal(edited.spreadsheetPreview.details.totalRows, 4);
  const readFile = async (preview, id) => {
    const response = await getFile(preview, id);
    assert.equal(response.status, 200);
    return XLSX.read(Buffer.from(await response.arrayBuffer()), { type: "buffer", cellFormula: true });
  };
  const workbook = await readFile(edited.spreadsheetPreview, thread);
  assert.deepEqual(workbook.SheetNames, ["Invoice summary", "Line items", "Field review"]);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets["Line items"], { header: 1, defval: null });
  const description = rows[0].indexOf("Description");
  const translated = rows[0].indexOf("Chinese product name");
  const printed = rows[0].indexOf("Printed amount");
  assert.deepEqual(rows.slice(1, 4).map(row => [row[description], row[translated], row[printed]]),
    [["Schraube", "螺丝", 12.5], ["Schelle", "管夹", 10], ["Winkel", "角码", 6]]);
  assert.equal(rows[4][description], "");
  assert.equal(rows[5][printed], 28.5);
  const parent = await readFile(originalPreview, originalConversation);
  for (const sheet of ["Invoice summary", "Field review"])
    assert.deepEqual(XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { header: 1 }), XLSX.utils.sheet_to_json(parent.Sheets[sheet], { header: 1 }));
  assert.equal(parent.Sheets["Line items"].C2.v, "Winkel");

  assert.equal((await (await send(order, thread, requestId)).json()).spreadsheetPreview.artifactId, requestId);
  assert.equal(db.ai_conversation_messages.filter(row => row.reply_to_message_id === requestId).length, 1);
  assert.equal(calls, 1);

  const inserted = await (await send("在第五行前插入一行，说明填写备用件，数量填写2", thread)).json();
  assert.equal(inserted.saved, true, JSON.stringify(inserted.error));
  assert.equal(inserted.spreadsheetPreview.artifactVersion, 3);

  failNextWrite = true;
  const textRequest = "Schreibe den Text 中文备注 in die Zelle für den chinesischen Namen in Zeile 2";
  const textId = crypto.randomUUID();
  const writeFailure = await send(textRequest, thread, textId);
  const failed = await writeFailure.json();
  assert.equal(writeFailure.status, 503);
  assert.equal(failed.error.code, "spreadsheet_save_failed");
  assert.equal(failed.userMessageId, textId);
  assert.equal(failed.historySaved, true);
  assert.equal(failed.spreadsheetPreview, undefined);
  const written = await (await send(textRequest, thread, textId)).json();
  assert.equal(written.saved, true, JSON.stringify(written.error));
  assert.equal(written.spreadsheetPreview.artifactVersion, 4);
  assert.equal((await getFile(written.spreadsheetPreview, thread, 3)).status, 409);

  const details = await restore(new NextRequest(`https://example.invalid/ai/conversations/${thread}`), { params: Promise.resolve({ id: thread }) });
  assert.equal(details.status, 200);
  assert.match(JSON.stringify(await details.json()), new RegExp(written.spreadsheetPreview.artifactId));
  const result = await readFile(written.spreadsheetPreview, thread);
  const actual = XLSX.utils.sheet_to_json(result.Sheets["Line items"], { header: 1 });
  assert.equal(actual[1][description], "Schraube");
  assert.equal(actual[1][translated], "中文备注");
  assert.equal(actual[4][description], "备用件");
  assert.equal(actual[6][printed], 28.5);

  access = false;
  assert.equal((await getFile(written.spreadsheetPreview, thread)).status, 403);
  access = true;
  account = crypto.randomUUID();
  assert.equal((await getFile(written.spreadsheetPreview, thread)).status, 404);
  account = owner;
});

test("typed input contracts reject invented values and Excel formulas retain the inserted row range", async () => {
  assert.throws(() => decodeSpreadsheetOperations({ operations: [
    { op: "insert_row", position: "before-total", cells: [{ column: "Amount", value: 999 }] },
  ] }, "Insert a blank row"), /resolve every/);
  const before = buildDailyExpenseTemplate(new Date(clock), "en", originalRequest);
  const after = await executeSpreadsheetEdits(before, [{ kind: "insert-row", position: "before-total", cells: [] }],
    () => assert.fail("This edit needs no model"));
  const file = XLSX.read(await generateSpreadsheetFile(after), { type: "buffer", cellFormula: true });
  const sheet = file.Sheets[file.SheetNames[0]];
  assert.match(sheet.J102.f, /G102/);
  assert.equal(sheet.J103.f, "SUM(J2:J102)");
  assert.equal(before.workbook.blankRows, 100);
  assert.equal(after.workbook.blankRows, 101);
});

test("production Chinese commands sort and translate through the API, then retrieve the newest saved XLSX", async t => {
  db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
  db.ai_conversation_messages.length = 0;
  const { originalPreview } = await seedInvoice(true);
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args));
  const requests = [];
  t.mock.method(global, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.match(url, /\/chat\/completions$/);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.thinking, undefined);
    const data = JSON.parse(body.messages[1].content);
    assert.deepEqual(data, { rows: [{ id: "row_2", text: "Schraube" }, { id: "row_3", text: "Schelle" }, { id: "row_4", text: "Winkel WX-20" }] });
    requests.push(data);
    if (requests.length === 1) return Response.json({ error: {
      code: "unsupported_parameter", message: "private raw detail must not be logged",
    } }, { status: 400 });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translations: [
      { id: "row_4", text: "角码 WX-20" }, { id: "row_2", text: "螺丝" }, { id: "row_3", text: "管夹" },
    ] }) } }] });
  });

  const sortQuestion = "请将刚才生成的 Excel 中的商品明细按照商品行总金额从高到低排序，合计行保持在底部，并提供修改后的 Excel 下载。";
  const sortedResponse = await send(sortQuestion, originalConversation);
  const sorted = await sortedResponse.json();
  assert.equal(sortedResponse.status, 200, JSON.stringify(sorted.error));
  assert.equal(sorted.spreadsheetPreview.artifactVersion, 2);
  assert.equal(requests.length, 0);

  const translateQuestion = "请在最新版本 Excel 的商品原文名称旁边增加一列商品中文名称，翻译所有商品名称，保留原始数据，并提供下载。";
  const requestId = crypto.randomUUID();
  const failedResponse = await send(translateQuestion, originalConversation, requestId);
  const failed = await failedResponse.json();
  assert.equal(failedResponse.status, 502);
  assert.equal(failed.error.code, "spreadsheet_provider_response_invalid");
  assert.doesNotMatch(failed.error.message, /Responses API|private raw detail/);
  assert.equal(failed.spreadsheetPreview, undefined);
  const diag = logs.find(([event, fields]) => event === "ai.spreadsheet.lifecycle" && fields?.providerCode === "unsupported_parameter");
  assert.equal(diag[1].requestId, requestId);
  assert.equal(diag[1].failureStage, "translation");
  assert.equal(diag[1].httpStatus, 400);
  assert.equal(diag[1].endpointCategory, "chat_completions");
  assert.doesNotMatch(JSON.stringify(logs), /private raw detail|Schraube/);

  const translatedResponse = await send(translateQuestion, originalConversation, requestId);
  const translated = await translatedResponse.json();
  assert.equal(translatedResponse.status, 200, JSON.stringify(translated.error));
  assert.equal(translated.spreadsheetPreview.artifactVersion, 3);
  assert.equal(translated.spreadsheetExport.artifact.parentArtifactId, sorted.spreadsheetPreview.artifactId);
  assert.equal((await (await send(translateQuestion, originalConversation, requestId)).json()).spreadsheetPreview.artifactId, requestId);
  assert.equal(db.ai_conversation_messages.filter(row => row.reply_to_message_id === requestId).length, 1);

  const retrievedResponse = await send("请下载最新版本的 Excel");
  const retrieved = await retrievedResponse.json();
  assert.equal(retrievedResponse.status, 200, JSON.stringify(retrieved.error));
  assert.match(retrieved.answer, /保存的 Excel 工作簿（版本 3）/u);
  assert.equal(retrieved.spreadsheetExport, undefined);
  assert.equal(retrieved.spreadsheetPreview.artifactId, requestId);
  assert.equal(retrieved.spreadsheetConversationId, originalConversation);
  assert.equal(requests.length, 2);

  const result = await getFile(retrieved.spreadsheetPreview, retrieved.spreadsheetConversationId);
  assert.equal(result.status, 200);
  const editedFile = XLSX.read(Buffer.from(await result.arrayBuffer()), { type: "buffer" });
  const parentResult = await getFile(originalPreview, originalConversation);
  const parentFile = XLSX.read(Buffer.from(await parentResult.arrayBuffer()), { type: "buffer" });
  const lines = XLSX.utils.sheet_to_json(editedFile.Sheets["Line items"], { header: 1 });
  const source = lines[0].indexOf("Description");
  const column = lines[0].indexOf("商品中文名称");
  const amount = lines[0].indexOf("Printed amount");
  assert.equal(column, source + 1);
  assert.deepEqual(lines.slice(1, 4).map(row => [row[source], row[column], row[amount]]),
    [["Schraube", "螺丝", 12.5], ["Schelle", "管夹", 10], ["Winkel WX-20", "角码 WX-20", 6]]);
  assert.equal(lines[4][amount], 28.5);
  for (const sheet of ["Invoice summary", "Field review"]) {
    assert.deepEqual(XLSX.utils.sheet_to_json(editedFile.Sheets[sheet], { header: 1 }),
      XLSX.utils.sheet_to_json(parentFile.Sheets[sheet], { header: 1 }));
  }
});

test("compound Chinese edit reuses existing translations, sorts the XLSX, and retrieves the saved version", async t => {
  db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
  db.ai_conversation_messages.length = 0;
  await seedInvoice();
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  let translationCalls = 0;
  t.mock.method(global, "fetch", async (_url, init) => {
    translationCalls++;
    const data = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.deepEqual(data.rows.map(row => row.id), ["row_2", "row_3", "row_4"]);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translations: [
      { id: "row_2", text: "角码" }, { id: "row_3", text: "螺丝" }, { id: "row_4", text: "管夹" },
    ] }) } }] });
  });
  const request = "请在刚才生成的 Excel 中增加一列商品中文名称，并按照商品总金额从高到低排序，提供修改后的文件下载。";
  const response = await send(request, originalConversation);
  const first = await response.json();
  assert.equal(response.status, 200, JSON.stringify(first.error));
  assert.equal(first.spreadsheetPreview.artifactVersion, 2);
  const firstFile = await getFile(first.spreadsheetPreview, originalConversation);
  assert.equal(firstFile.status, 200);
  const firstBytes = Buffer.from(await firstFile.arrayBuffer());
  const sheet = XLSX.read(firstBytes, { type: "buffer" }).Sheets["Line items"];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  const name = rows[0].indexOf("商品中文名称"), amount = rows[0].indexOf("Printed amount");
  assert.ok(name >= 0 && amount >= 0);
  assert.deepEqual(rows.slice(1, 4).map(row => [row[name], row[amount]]), [["螺丝", 12.5], ["管夹", 10], ["角码", 6]]);
  assert.deepEqual(first.spreadsheetPreview.details.rows.slice(0, 3).map(row => row[amount]), ["12.50", "10.00", "6.00"]);

  const repeatedResponse = await send(request, originalConversation);
  const repeated = await repeatedResponse.json();
  assert.equal(repeatedResponse.status, 200, JSON.stringify(repeated.error));
  assert.equal(repeated.spreadsheetPreview.artifactId, first.spreadsheetPreview.artifactId);
  assert.equal(repeated.spreadsheetPreview.artifactVersion, 2);
  assert.equal(repeated.spreadsheetExport, undefined);
  assert.equal(translationCalls, 1);
  assert.equal(db.ai_conversation_messages.filter(row => row.metadata?.spreadsheetExport?.artifact?.version === 2).length, 1);

  const lookup = await send("请找到我刚才生成的采购账单 Excel 最新版本，并提供下载。");
  const retrieved = await lookup.json();
  assert.equal(lookup.status, 200, JSON.stringify(retrieved.error));
  assert.equal(retrieved.spreadsheetPreview.artifactId, first.spreadsheetPreview.artifactId);
  assert.equal(retrieved.spreadsheetExport, undefined);
  assert.equal(translationCalls, 1);
  const retrievedFile = await getFile(retrieved.spreadsheetPreview, retrieved.spreadsheetConversationId);
  assert.equal(retrievedFile.status, 200);
  assert.equal(Buffer.compare(Buffer.from(await retrievedFile.arrayBuffer()), firstBytes), 0);
});

test("the first document conversion creates a downloadable workbook when the user requests delivery", async t => {
  t.mock.method(global, "fetch", () => assert.fail("This conversion uses the already authorized, complete receipt analysis."));
  const requests = [
    "请识别这张采购账单上的全部信息，生成包含商品明细、净额、增值税及总金额的 Excel 表格，并提供下载。",
    "Read this purchase receipt, generate an Excel workbook of line items, net amount, VAT and gross total, and give me a download link.",
    "Lies diesen Beleg und erstelle eine Excel-Tabelle mit Artikelpositionen, Nettowert, Umsatzsteuer und Bruttobetrag zum Download.",
  ];
  for (const question of requests) {
    db.ai_conversation_messages.length = 0;
    db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
      created_at: new Date(clock += 1000).toISOString(), role: "assistant", kind: "follow_up", status: "completed", content: "Receipt read.",
      metadata: { sourceDocumentId: documentId, structuredResponse: { perspective: "Receipt read.",
        fields: { "document type": "receipt", merchant: "Synthetic Example Merchant", product: "Winkel",
          "net amount": "23.95 EUR", vat: "4.55 EUR", "gross amount": "28.50 EUR", currency: "EUR", "vat rate": "19%" },
        lineItems: [{ description: "Winkel", quantity: "3", unitPrice: "9.50", amount: "28.50" }] },
      } });
    const result = await send(question, originalConversation);
    const payload = await result.json();
    assert.equal(result.status, 200, JSON.stringify(payload.error));
    assert.equal(payload.spreadsheetPreview.artifactVersion, 1);
    assert.deepEqual(payload.spreadsheetExport.sourceDocumentIds, [documentId]);
    assert.equal(payload.spreadsheetArtifactReference, undefined);
    const file = await getFile(payload.spreadsheetPreview, originalConversation);
    assert.equal(file.status, 200);
    const workbook = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
    assert.equal(workbook.Sheets["Invoice summary"].I2.v, 23.95);
    assert.equal(workbook.Sheets["Invoice summary"].K2.v, 4.55);
    assert.equal(workbook.Sheets["Invoice summary"].L2.v, 28.5);
    assert.equal(workbook.Sheets["Line items"].C2.v, "Winkel");
  }
});

test("a receipt conversion adds the requested Chinese names or reports the failure", async t => {
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  let fail = false, calls = 0;
  t.mock.method(global, "fetch", async (_url, init) => {
    calls++;
    if (fail) return Response.json({ error: { code: "server_error" } }, { status: 500 });
    const { rows } = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.deepEqual(rows.map(row => row.text), ["Seilklemme 5 mm", "Rohrschelle 40x61 mm"]);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translations: [
      { id: rows[1].id, text: "管夹 40x61 mm" }, { id: rows[0].id, text: "钢丝绳夹 5 mm" }] }) } }] });
  });
  const seed = () => {
    db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
    db.ai_conversation_messages.length = 0;
    db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
      created_at: new Date(clock += 1000).toISOString(), role: "assistant", kind: "follow_up", status: "completed", content: "Receipt read.",
      metadata: { sourceDocumentId: documentId, structuredResponse: { perspective: "Receipt read.",
        fields: { "document type": "receipt", merchant: "Synthetic Example Merchant", product: "Seilklemme",
          "net amount": "14.11 EUR", vat: "2.68 EUR", "gross amount": "16.79 EUR", currency: "EUR", "vat rate": "19%" },
        lineItems: [{ description: "Seilklemme 5 mm", quantity: "10", unitPrice: "1.29", amount: "12.90" },
          { description: "Rohrschelle 40x61 mm", quantity: "1", unitPrice: "3.89", amount: "3.89" }] } } });
  };
  const question = "请在baumarkt购物小票生成的明细EXCEL里加上明细物品的中文名称，再重新生成一份EXCEL表格";
  seed();
  const response = await send(question, originalConversation);
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload.error));
  assert.equal(calls, 1);
  assert.match(payload.answer, /商品中文名称/);
  const file = await getFile(payload.spreadsheetPreview, originalConversation);
  const sheet = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer", cellNF: true }).Sheets["Line items"];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  const source = rows[0].indexOf("说明");
  assert.equal(rows[0][source + 1], "商品中文名称");
  assert.deepEqual(rows.slice(1, 3).map(row => [row[source], row[source + 1], row[source + 2]]),
    [["Seilklemme 5 mm", "钢丝绳夹 5 mm", 10], ["Rohrschelle 40x61 mm", "管夹 40x61 mm", 1]]);
  assert.equal(sheet[XLSX.utils.encode_cell({ r: 1, c: source + 2 })].w, "10");
  const savedFile = db.generated_files.find(row => row.id === payload.spreadsheetPreview.artifactId);
  assert.deepEqual([savedFile.user_id, savedFile.version, savedFile.file_name, savedFile.conversation_id],
    [owner, 1, payload.spreadsheetPreview.fileName, originalConversation]);
  const independent = XLSX.read(storedFiles.get(savedFile.storage_path), { type: "buffer" }).Sheets["Line items"];
  assert.deepEqual(XLSX.utils.sheet_to_json(independent, { header: 1 }), rows);

  seed();
  fail = true;
  const failed = await send(question, originalConversation);
  assert.notEqual(failed.status, 200);
  assert.equal((await failed.json()).spreadsheetPreview, undefined);
});

test("creating and downloading a new workbook stays independent of a prior edit", async t => {
  db.ai_conversation_messages.length = 0;
  t.mock.method(global, "fetch", () => assert.fail("Blank expense templates are generated locally."));
  await seedInvoice();
  db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
    created_at: new Date(clock += 1000).toISOString(), role: "user", kind: "follow_up", status: "completed", content: "Sort by unit price descending" });
  const result = await send("Create a new blank daily business expense Excel workbook and provide a download link.", originalConversation);
  const payload = await result.json();
  assert.equal(result.status, 200, JSON.stringify(payload.error));
  assert.equal(payload.spreadsheetPreview.kind, "template");
  assert.equal(payload.spreadsheetPreview.artifactVersion, 1);
  assert.notEqual(payload.spreadsheetPreview.artifactId, originalRequest);
  assert.deepEqual(payload.spreadsheetExport.sourceDocumentIds, []);
  assert.equal((await getFile(payload.spreadsheetPreview, originalConversation)).status, 200);
});

test("conversation table becomes the downloaded XLSX and a later values request keeps the populated artifact", async t => {
  db.ai_conversation_messages.length = 0;
  db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
  const table = "| 商品 | 数量 | 单价 | 行总金额 |\n| --- | ---: | ---: | ---: |\n| 角码 | 2 | 4.25 | 8.50 |\n| 螺丝 | 3 | 1.20 | 3.60 |";
  db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
    created_at: new Date(clock += 1000).toISOString(), role: "assistant", kind: "follow_up", status: "completed",
    content: `采购单明细：\n${table}`, metadata: { workspaceContextReceipt: { sources: {} }, sourceDocumentId: documentId } });
  t.mock.method(global, "fetch", () => assert.fail("Exporting the conversation table must not call the model."));

  const response = await send("请生成可以下载的EXCEL文件", originalConversation);
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload.error));
  assert.equal(payload.spreadsheetPreview.kind, "table");
  assert.equal(payload.spreadsheetPreview.totalRows, 2);
  assert.deepEqual(payload.spreadsheetExport.sourceDocumentIds, [documentId]);
  assert.equal(payload.spreadsheetExport.artifact.version, 1);
  const downloaded = await getFile(payload.spreadsheetPreview, originalConversation);
  assert.equal(downloaded.status, 200);
  const workbook = XLSX.read(Buffer.from(await downloaded.arrayBuffer()), { type: "buffer" });
  assert.deepEqual(XLSX.utils.sheet_to_json(workbook.Sheets["Conversation data"], { header: 1 }),
    [["商品", "数量", "单价", "行总金额"], ["角码", "2", "4.25", "8.50"], ["螺丝", "3", "1.20", "3.60"]]);
  const again = await send("当然要把数值写进去呀", originalConversation);
  const repeated = await again.json();
  assert.equal(again.status, 200, JSON.stringify(repeated.error));
  assert.equal(repeated.spreadsheetPreview.artifactId, payload.spreadsheetPreview.artifactId);
  assert.equal(db.ai_conversation_messages.filter(row => row.metadata?.spreadsheetExport).length, 1);
  const lookup = await send("Find and download the latest Excel file");
  const retrieved = await lookup.json();
  assert.equal(lookup.status, 200, JSON.stringify(retrieved.error));
  assert.equal(retrieved.spreadsheetPreview.artifactId, payload.spreadsheetPreview.artifactId);
  access = false;
  assert.equal((await getFile(payload.spreadsheetPreview, originalConversation)).status, 403);
  access = true;
});

test("a values correction replaces a blank template with a populated child version", async t => {
  db.ai_conversation_messages.length = 0;
  db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
  db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
    created_at: new Date(clock += 1000).toISOString(), role: "assistant", kind: "follow_up", status: "completed",
    content: "| Item | Amount |\n| --- | ---: |\n| Synthetic part | 14.75 |", metadata: {} });
  t.mock.method(global, "fetch", () => assert.fail("Blank template and conversation table export are local operations."));
  const blank = await (await send("Create a new blank daily business expense Excel workbook", originalConversation)).json();
  assert.equal(blank.spreadsheetPreview.kind, "template");
  const correctionResponse = await send("当然要把数值写进去呀", originalConversation);
  const corrected = await correctionResponse.json();
  assert.equal(correctionResponse.status, 200, JSON.stringify(corrected.error));
  assert.equal(corrected.spreadsheetPreview.kind, "table");
  assert.equal(corrected.spreadsheetPreview.artifactVersion, 2);
  assert.equal(corrected.spreadsheetExport.artifact.parentArtifactId, blank.spreadsheetPreview.artifactId);
  const file = await getFile(corrected.spreadsheetPreview, originalConversation);
  assert.equal(file.status, 200);
  const workbook = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
  assert.equal(workbook.Sheets["Conversation data"].B2.v, "14.75");
  assert.equal((await getFile(blank.spreadsheetPreview, originalConversation)).status, 200);
});

test("historical workbook conversations remain readable while experimental downloads are disabled", async () => {
  process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = "false";
  try {
    const response = await restore(new NextRequest(`https://example.invalid/ai/conversations/${originalConversation}`),
      { params: Promise.resolve({ id: originalConversation }) });
    assert.equal(response.status, 200);
    const { conversation } = await response.json();
    const saved = conversation.messages.find(message => message.metadata?.spreadsheetExport?.artifact?.version === 2);
    assert.ok(saved, "A saved historical artifact should survive the feature gate");
    assert.equal((await getFile(saved.metadata.spreadsheetPreview, originalConversation)).status, 403);
  } finally {
    process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = "true";
  }
});

const offerFields = { "document type": "Angebot", merchant: "Beispiel Baustoffe", "net amount": "1.300,00 EUR", vat: "247,00 EUR",
  "gross amount": "1.547,00 EUR", currency: "EUR", "vat rate": "19%" };
const offerLines = [{ description: "Dämmplatte Muster 80 mm", quantity: "312,500 M2", unitPrice: "4,16 EUR/1 M2", amount: "1.300,00" }];
function startConversation(...messages) {
  // The original exists, but reading it again fails for the moment: the saved reading must be enough.
  Object.assign(db.documents[0], { mime_type: "image/png", byte_size: 100, storage_path: owner + "/original.png", file_name: "beispiel.png" });
  db.ai_conversation_messages.length = 0;
  db.ai_conversations.splice(0, db.ai_conversations.length, { id: originalConversation, user_id: owner, partner_role: "guide" });
  for (const message of messages) addAnswer(message);
}
function addAnswer({ content, ...metadata }) {
  db.ai_conversation_messages.push({ id: crypto.randomUUID(), conversation_id: originalConversation, user_id: owner,
    created_at: new Date(clock += 1000).toISOString(), role: "assistant", kind: "follow_up", status: "completed", content, metadata });
}
const offerRead = { content: "已读取报价单。", sourceDocumentId: documentId,
  structuredResponse: { perspective: "已读取报价单。", fields: offerFields, lineItems: offerLines } };

test("a priced offer reaches Excel with every wording from a real conversation", async t => {
  t.mock.method(global, "fetch", () => assert.fail("The saved analysis is complete."));
  for (const question of ["把这个账单的内容摘录进EXCEL表格", "请把这些内容整理成一张EXCEL表格", "请生成可以下载的EXCEL表格", "生成excel表格",
    "请把这个BEISPIEL BAUSTOFFE文件内容生产一个EXCEL表格 可以下载", "你没懂，我要的是这个BEISPIEL BAUSTOFFE的账单内容转换成可以下载的EXCEL表格",
    "Put this into an Excel file", "Mach das bitte als Excel-Datei"]) {
    startConversation(offerRead);
    const response = await send(question, originalConversation);
    const payload = await response.json();
    assert.equal(response.status, 200, question + JSON.stringify(payload.error));
    assert.equal(payload.spreadsheetPreview?.kind, "invoice", question);
    const [line] = payload.spreadsheetExport.lineItems;
    assert.deepEqual([line.quantity, line.unitPrice, line.amount, line.calculatedAmount, line.validationStatus], [312.5, 4.16, 1300, 1300, "matches"], question);
    assert.equal((await getFile(payload.spreadsheetPreview, originalConversation)).status, 200);
  }
});

test("a yes to the offered Excel file exports the table, and an empty saved workbook is never returned again", async t => {
  t.mock.method(global, "fetch", () => assert.fail("The table is already in the conversation."));
  const table = "| 项目 | 金额 |\n| --- | ---: |\n| Dämmplatte | 1.300,00 |\n\n需要我继续为你生成 XLSX 文件吗？";
  startConversation(offerRead, { content: table });
  const accepted = await (await send("需要", originalConversation)).json();
  assert.equal(accepted.spreadsheetPreview?.kind, "table", JSON.stringify(accepted.error));

  startConversation(offerRead);
  const blank = await (await send("Create a new blank daily business expense Excel workbook", originalConversation)).json();
  assert.equal(blank.spreadsheetPreview.kind, "template");
  const filled = await (await send("请生成可以下载的EXCEL表格", originalConversation)).json();
  assert.equal(filled.spreadsheetPreview?.kind, "invoice", JSON.stringify(filled.error));
  assert.equal(filled.spreadsheetExport.lineItems.length, 1);
});

test("a letter or plain answer becomes a table with its own content, and nothing to export is said plainly", async t => {
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  const answers = [];
  t.mock.method(global, "fetch", async (_url, init) => {
    assert.match(JSON.parse(JSON.parse(init.body).messages[1].content).sourceText, /Musterstadt/);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answers.shift()) } }] });
  });
  const spec = rows => ({ title: "信件内容", sheetName: "内容", columns: [{ header: "字段", type: "text" }, { header: "内容", type: "text" }], rows });
  const good = spec([["发件人", "Stadt Musterstadt"]]);
  // The first answer is empty and is refused.
  answers.push(spec([]), good);
  startConversation({ content: "已读取信件。", sourceDocumentId: documentId, structuredResponse: { perspective: "已读取信件。", fields: { "document type": "Letter", issuer: "Stadt Musterstadt" }, lineItems: [] } });
  const letter = await (await send("请把这些内容整理成一张EXCEL表格", originalConversation)).json();
  assert.equal(letter.spreadsheetPreview?.kind, "custom", JSON.stringify(letter.error));
  assert.deepEqual(letter.spreadsheetExport.workbook.rows, [["发件人", "Stadt Musterstadt"]]);
  assert.deepEqual(letter.spreadsheetExport.sourceDocumentIds, [documentId]);

  answers.push(good);
  startConversation({ content: "这封信由 Stadt Musterstadt 寄出，内容是关于垃圾桶更换时间的通知，请在一月底前把旧垃圾桶放到门口，并准备好客户号码。" });
  const text = await (await send("请把这些内容整理成一张EXCEL表格", originalConversation)).json();
  assert.equal(text.spreadsheetPreview?.kind, "custom", JSON.stringify(text.error));

  startConversation();
  const nothing = await send("请生成可以下载的EXCEL表格", originalConversation);
  assert.equal(nothing.status, 422);
  assert.match((await nothing.json()).error.message, /请上传文件/);
});
