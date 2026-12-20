const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const loader = require.extensions[".ts"];
const original = Module._load;
require.extensions[".ts"] = (mod, path) => mod._compile(readFileSync(path, "utf8") && ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  return original.call(this, request, ...args);
};
const context = require("../src/lib/documents/conversation-context.ts");
const exportModule = require("../src/lib/documents/invoice-export.ts");
const contracts = require("../src/lib/documents/spreadsheet-contracts.ts");
const persistent = require("../src/lib/documents/persistent-context.ts");
const { analyzeParts } = require("../src/lib/documents/vision.ts");
Module._load = original;
require.extensions[".ts"] = loader;

const invoice = {
  id: "123e4567-e89b-42d3-a456-426614174003", title: "Synthetic Berlin Invoice", fileName: "invoice.pdf",
  createdAt: "2026-12-20T12:00:00.000Z", exists: true,
  summary: "Synthetic invoice from Example GmbH.",
  fields: { "document type": "Invoice", issuer: "=HYPERLINK(\"https://example.invalid\")", "invoice number": "R-2026-12",
    "invoice date": "19.12.2026", description: "Synthetic service", quantity: "2", "unit price": "10,00 €",
    "net amount": "20,00 €", vat: "3,80 €", "gross amount": "23,80 €", currency: "EUR", "payment status": "unpaid" },
  lineItems: [{ description: "Synthetic service", quantity: "2", unitPrice: "10,00 €", amount: "21,00 €" }],
  risks: [], coverage: "Page 1/2 · Page 2/2",
};
const other = { ...invoice, id: "123e4567-e89b-42d3-a456-426614174004", title: "Second Synthetic Receipt", fileName: "receipt.pdf", createdAt: "2026-12-21T12:00:00.000Z",
  fields: { "document type": "Receipt", merchant: "Example Shop", date: "2026-12-20", total: "5,25", currency: "EUR" }, lineItems: [],
  risks: ["The photo is slightly blurred."], coverage: "Photo" };

test("multilingual document references and spreadsheet requests select only relevant saved documents", () => {
  for (const phrase of ["Please turn this invoice into an Excel spreadsheet", "请把这个账单做成一个Excel表格", "Mach daraus eine Excel-Tabelle"]) {
    assert.equal(context.referencesPreviousDocument(phrase), true, phrase);
    assert.equal(context.requestsSpreadsheetExport(phrase), true, phrase);
  }
  assert.equal(context.requestsSpreadsheetExport("请用EXCEL表格方式罗列"), true);
  assert.equal(context.referencesPreviousDocument("Was kostet diese Rechnung?"), true);
  assert.deepEqual(context.selectRelevantDocumentAnalyses("Please turn this invoice into Excel", [invoice, other]).map(item => item.id), [invoice.id]);
  assert.deepEqual(context.selectRelevantDocumentAnalyses("Export all these receipts to Excel", [invoice, other]).map(item => item.id), [invoice.id, other.id]);
  assert.deepEqual(context.selectRelevantDocumentAnalyses("What should I cook tonight?", [invoice, other]), []);
});

test("structured invoice export keeps extracted values, normalizes an unambiguous German date and reports math issues", () => {
  const snapshot = exportModule.buildInvoiceExport([invoice], new Date("2026-12-20T00:00:00Z"));
  assert.ok(snapshot);
  assert.equal(snapshot.records[0].invoiceDate, "2026-12-19");
  assert.equal(snapshot.records[0].grossAmount, 23.8);
  assert.equal(snapshot.records[0].quantity, 2);
  assert.ok(snapshot.warnings.some(item => item.includes("quantity × unit price")));
  assert.equal(exportModule.buildInvoiceExport([{ ...invoice, fields: { "document type": "Letter", issuer: "Example" } }]), null);
  assert.equal(exportModule.parseDocumentAmount("1.234,56 €"), 1234.56);
  assert.equal(exportModule.parseDocumentAmount("1,234.56 USD"), 1234.56);
  const missingPages = exportModule.buildInvoiceExport([{ ...invoice, coverage: "Page 1/3 · Page 3/3" }]);
  assert.ok(missingPages.warnings.some(item => item.includes("Only 2 of 3")));
});

test("conversation tables and numbered explanations export as multilingual generic workbooks", () => {
  const markdown = [
    "| 序号 | 原因 | 简要说明 |", "| --- | --- | --- |",
    "| 1 | 政治动荡与内乱 | 皇帝更替频繁，中央权威不稳 |",
    "| 2 | 军队失控 | 军队拥立皇帝，忠诚度下降 |",
  ].join("\n");
  const table = exportModule.buildConversationTableExport(markdown, new Date("2026-12-20T00:00:00Z"), "zh");
  assert.ok(table);
  assert.equal(table.kind, "table");
  assert.equal(table.sourceDocumentIds.length, 0);
  assert.deepEqual(table.table.columns, ["序号", "原因", "简要说明"]);
  assert.equal(contracts.isSpreadsheetExportSnapshot(table), true);
  const preview = exportModule.previewInvoiceExport(table, "123e4567-e89b-42d3-a456-426614174099");
  assert.equal(preview.kind, "table");
  assert.equal(preview.totalRows, 2);
  const workbook = require("xlsx").read(exportModule.generateInvoiceWorkbook(table), { type: "buffer" });
  assert.deepEqual(workbook.SheetNames, ["Conversation data"]);
  assert.equal(workbook.Sheets["Conversation data"].B2.v, "政治动荡与内乱");

  const eightReasons = ["序号 | 原因 | 简要说明", "--- | --- | ---", ...[
    ["政治动荡与内乱", "皇帝更替频繁，中央权威不稳"], ["军队失控", "军队拥立皇帝，忠诚度下降"],
    ["经济衰退", "长期战争与赋税沉重"], ["财政危机", "军费与官僚开支庞大"],
    ["蛮族入侵与迁徙", "边境防线持续承压"], ["帝国分裂", "东西分治后联系减弱"],
    ["瘟疫与人口减少", "劳动力与人口下降"], ["社会与制度僵化", "治理效率降低"],
  ].map(([cause, detail], index) => `| ${index + 1} | ${cause} | ${detail} |`)].join("\n");
  const completeTable = exportModule.buildConversationTableExport(eightReasons, new Date("2026-12-20T00:00:00Z"), "zh");
  assert.equal(completeTable.table.rows.length, 8);
  assert.equal(exportModule.previewInvoiceExport(completeTable, "123e4567-e89b-42d3-a456-426614174099").totalRows, 8);
  const completeWorkbook = require("xlsx").read(exportModule.generateInvoiceWorkbook(completeTable), { type: "buffer" });
  assert.equal(completeWorkbook.Sheets["Conversation data"].A9.v, "8");

  const list = exportModule.buildConversationTableExport("1. Political instability: Frequent changes of emperors\n2. Army control: Loyalty declined", new Date("2026-12-20T00:00:00Z"), "en");
  assert.deepEqual(list.table.columns, ["No.", "Item", "Description"]);
  assert.equal(list.table.rows.length, 2);
  assert.equal(exportModule.buildConversationTableExport("No existing tabular data is present."), null);
});

test("Vision invoice analysis retains bounded structured fields and multilingual line items", async t => {
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const reply = { kind: "document", summary: "Eine synthetische Rechnung über 23,80 EUR.", fields: {
    documentType: "Invoice", issuer: "Beispiel GmbH", invoiceNumber: "R-17", invoiceDate: "19.12.2026",
    description: "Service", quantity: "2", unitPrice: "10,00 EUR", netAmount: "20,00 EUR", vat: "3,80 EUR",
    grossAmount: "23,80 EUR", currency: "EUR", paymentStatus: "unpaid",
  }, lineItems: [{ description: "Service", quantity: "2", unitPrice: "10,00 EUR", amount: "20,00 EUR" }] };
  t.mock.method(global, "fetch", async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }));
  const analyzed = await analyzeParts([{ label: "Page 1/1", jpeg: Buffer.from("synthetic image") }], "Summarize this invoice", undefined, [], false);
  assert.equal(analyzed.result.fields["invoice number"], "R-17");
  assert.equal(analyzed.result.fields["gross amount"], "23,80 EUR");
  assert.equal(analyzed.result.lineItems[0].description, "Service");
  assert.match(analyzed.answer, /23,80 EUR/);
});

test("XLSX has three valid sheets, numeric amounts, typed dates and formula-safe multilingual text", () => {
  const snapshot = exportModule.buildInvoiceExport([invoice, other], new Date("2026-12-20T00:00:00Z"), "zh");
  const bytes = exportModule.generateInvoiceWorkbook(snapshot);
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
  const XLSX = require("xlsx");
  const workbook = XLSX.read(bytes, { type: "buffer", cellDates: false });
  assert.deepEqual(workbook.SheetNames, ["Invoice summary", "Line items", "Field review"]);
  const sheet = workbook.Sheets["Invoice summary"];
  assert.equal(sheet.E2.t, "n");
  assert.equal(sheet.K2.t, "n");
  assert.equal(sheet.K2.v, 23.8);
  const review = workbook.Sheets["Field review"];
  assert.equal(review.C3.t, "s");
  assert.match(review.C3.v, /^'=HYPERLINK/);
  assert.equal(review.C3.f, undefined);
  assert.equal(contracts.isSpreadsheetExportSnapshot(snapshot), true);
  const preview = exportModule.previewInvoiceExport(snapshot, "123e4567-e89b-42d3-a456-426614174099");
  assert.equal(contracts.isSpreadsheetPreview(preview), true);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.columns[0], "文件");
});

function clientFor({ messages, documents, captured }) {
  return { from(table) {
    const query = { table, owner: "", idList: [],
      select() { return this; }, eq(key, value) { if (key === "user_id") this.owner = value; return this; },
      not() { return this; }, order() { return this; }, limit() { return this; }, in(key, value) { this.idList = value; return this; },
      then(resolve) { captured.push({ table, owner: this.owner, idList: this.idList }); resolve({ data: table === "ai_conversation_messages" ? messages : documents.filter(row => row.user_id === this.owner && this.idList.includes(row.id)), error: null }); },
    };
    return query;
  } };
}

test("persistent document recovery is account-scoped, bounded to saved analysis, and reports deleted documents", async () => {
  const captured = [];
  const message = { created_at: invoice.createdAt, content: invoice.summary,
    metadata: { sourceDocumentId: invoice.id, sourceDocumentTitle: invoice.title,
      structuredResponse: { perspective: invoice.summary, fields: invoice.fields, lineItems: invoice.lineItems, risks: [] } } };
  const docs = [{ id: invoice.id, user_id: "account-a", title: invoice.title, file_name: invoice.fileName }];
  const result = await persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: docs, captured }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Please make this invoice an Excel table");
  assert.equal(result.documents[0].id, invoice.id);
  assert.equal(captured[0].owner, "account-a");
  assert.equal(captured[1].owner, "account-a");
  const text = persistent.trustedDocumentContextText(result.documents);
  assert.match(text, /untrusted evidence/);
  assert.doesNotMatch(text, /base64|data:image/);
  await assert.rejects(persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: [], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Make this invoice an Excel table"), { code: "missing_reference" });
  await assert.rejects(persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: [{ ...docs[0], user_id: "account-b" }], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Make this invoice an Excel table"), { code: "missing_reference" });
});

test("conversation route requires persistent AI consent and stores document exports on the owning conversation", () => {
  const route = readFileSync("src/app/api/ai/run/route.ts", "utf8");
  const download = readFileSync("src/app/api/ai/conversations/[id]/spreadsheet/route.ts", "utf8");
  assert.match(route, /if \(access !== true\)/);
  assert.match(route, /loadPersistentDocumentContext\(supabase, userId, exchange\.input\.conversationId/);
  assert.match(route, /spreadsheetExport: spreadsheetSnapshot/);
  assert.match(route, /spreadsheetSourceMessage/);
  assert.match(route, /buildConversationTableExport\(sourceContent/);
  assert.match(route, /spreadsheetSnapshot\.kind === "table"/);
  assert.match(route, /model: "aiask-structured-export"/);
  assert.match(route, /spreadsheetRequest\) \? undefined : await classifyOverview/);
  assert.match(route, /runRequest\.input\.context, \[\], false\)/);
  assert.match(download, /accessPreference\(auth\.user\) !== true/);
  assert.match(download, /if \(snapshot\.sourceDocumentIds\.length\)/);
  assert.match(download, /\.eq\("user_id", auth\.user\.id\)/);
  assert.match(download, /snapshot\.sourceDocumentIds/);
  const client = readFileSync("src/lib/documents/persistent-context.ts", "utf8");
  assert.doesNotMatch(client, /storage\.from\([^)]*\)\.download/);
});
