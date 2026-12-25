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
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  return original.call(this, request, ...args);
};
const spreadsheetEdit = require("../src/lib/documents/spreadsheet-edit.ts");
const context = require("../src/lib/documents/conversation-context.ts");
const generation = require("../src/lib/documents/spreadsheet-generation.ts");
const exportModule = require("../src/lib/documents/invoice-export.ts");
const contracts = require("../src/lib/documents/spreadsheet-contracts.ts");
Module._load = original;
require.extensions[".ts"] = loader;

const requestId = "123e4567-e89b-42d3-a456-426614174099";
const now = new Date("2026-12-20T12:00:00.000Z");

test("spreadsheet requests distinguish capability, create, existing-table export, document conversion and modification", () => {
  const cases = [
    ["Can you create Excel files?", "capability"],
    ["Create a daily business expense spreadsheet", "create"],
    ["请帮我制作一份空白的每日业务开支Excel表格。", "create"],
    ["Erstelle eine leere Excel-Vorlage für tägliche Geschäftsausgaben", "create"],
    ["Export the above table to Excel", "export"],
    ["请用EXCEL表格方式罗列", "export"],
    ["Please turn this invoice into an Excel spreadsheet", "document"],
    ["Mach aus dieser Rechnung eine Excel-Tabelle", "document"],
    ["Add a VAT column", "modify"],
  ];
  for (const [question, expected] of cases) assert.equal(context.classifySpreadsheetIntent(question), expected, question);
  assert.equal(context.requestsSpreadsheetExport("Can you create Excel files?"), false);
  assert.equal(context.requestsSpreadsheetExport("Create a daily business expense spreadsheet"), true);
});

test("table delivery and value corrections are distinguished from explicit blank templates", () => {
  for (const question of ["Generate a downloadable Excel file.", "Put the values into the Excel file.",
    "请生成可以下载的EXCEL文件", "当然要把数值写进去呀", "Erstelle eine herunterladbare Excel-Datei."]) {
    assert.equal(context.requestsConversationTableWorkbook(question), true, question);
  }
  for (const question of ["Create a new blank Excel workbook", "请生成一个空白Excel模板",
    "Erstelle eine leere Excel-Vorlage"]) {
    assert.equal(context.requestsConversationTableWorkbook(question), false, question);
  }
});

test("delivery verbs do not override the primary workbook operation", () => {
  const cases = [
    ["Create a new Excel workbook for parts inventory and give me a download link.", "create"],
    ["创建一份维修记录 Excel 表格，完成后让我下载。", "create"],
    ["请生成一个新的 Excel 文件，并提供下载。", "create"],
    ["Create a new Excel document and give me its download link.", "create"],
    ["Erstelle eine Arbeitsmappe für den Teilebestand und stelle sie zum Download bereit.", "create"],
    ["Read this purchase receipt and generate an Excel workbook of the line items, net, VAT, and total; provide a download.", "document"],
    ["请识别这张采购账单上的全部信息，生成包含商品明细、净额、增值税及总金额的 Excel 表格，并提供下载。", "document"],
    ["Lies diesen Beleg und erstelle eine Excel-Tabelle mit Netto, Umsatzsteuer und Bruttobetrag zum Download.", "document"],
    ["Sort the workbook by unit price and give me the updated XLSX download.", "modify"],
    ["按原文金额排序并提供修改后的 Excel 下载。", "modify"],
    ["Sortiere die Excel-Positionen nach Preis und stelle die neue Version zum Download bereit.", "modify"],
    ["Download the latest Excel workbook.", "export"],
    ["请下载最新版本的 Excel。", "export"],
    ["Finde die zuletzt erstellte Excel-Datei zum Herunterladen.", "export"],
  ];
  for (const [question, primary] of cases) {
    assert.equal(context.classifySpreadsheetIntent(question), primary, question);
    assert.equal(context.requestsSavedSpreadsheetDownload(question), primary === "export" || primary === null, question);
  }
  assert.equal(context.classifySelectedDocumentSpreadsheetIntent("Generate an Excel workbook from this and send the download link.", true), "document");
  assert.equal(context.classifySelectedDocumentSpreadsheetIntent("请找到我刚才生成的采购账单 Excel 最新版本，并提供下载。", true), "export");
});

test("blank daily expense request creates a styled, validated XLSX with formulas and no invented records", async () => {
  const generated = await generation.createWorkbookFromRequest("请帮我制作一份空白的每日业务开支Excel表格。", requestId, now);
  assert.equal(generated.model, "aiask-template");
  assert.deepEqual(generated.usage, { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  assert.equal(generated.snapshot.kind, "template");
  assert.equal(generated.snapshot.workbook.rows.length, 0);
  assert.equal(generated.snapshot.workbook.blankRows, 100);
  assert.equal(generated.bytes.subarray(0, 2).toString(), "PK");
  assert.deepEqual(exportModule.validateSpreadsheetBytes(generated.snapshot, generated.bytes), { bytes: generated.bytes.length, sheets: 1 });
  const XLSX = require("xlsx");
  const workbook = XLSX.read(generated.bytes, { type: "buffer", cellFormula: true, cellNF: true, cellStyles: true });
  assert.deepEqual(workbook.SheetNames, ["业务开支"]);
  const sheet = workbook.Sheets["业务开支"];
  assert.deepEqual(Array.from({ length: 12 }, (_, index) => sheet[XLSX.utils.encode_cell({ r: 0, c: index })].v),
    ["日期", "费用类别", "说明", "供应商", "发票号码", "项目", "未税金额", "增值税率", "增值税金额", "含税总额", "付款方式", "备注"]);
  assert.equal(sheet["!ref"], "A1:L102");
  assert.equal(sheet.A1.s.fgColor.rgb, "6D5CE8");
  assert.equal(sheet.A2.z, "yyyy-mm-dd");
  assert.equal(sheet.G2.z, "#,##0.00;[Red]-#,##0.00");
  assert.equal(sheet.H2.z, "0.00%");
  assert.match(sheet.I2.f, /ROUND\(G2\*H2,2\)/);
  assert.match(sheet.J2.f, /ROUND\(G2\+IF\(I2="",0,I2\),2\)/);
  assert.equal(sheet.I102.f, "SUM(I2:I101)");
  assert.equal(sheet.J102.f, "SUM(J2:J101)");
  assert.ok(generated.bytes.length > 10_000);
  const preview = exportModule.previewInvoiceExport(generated.snapshot, requestId, generated.bytes);
  assert.equal(preview.kind, "template");
  assert.equal(preview.totalRows, 100);
  assert.ok(preview.sizeBytes > 0);
  assert.equal(contracts.isSpreadsheetPreview(preview), true);
});

test("model workbook generation validates typed cells, preserves Unicode and escapes formula-like text", async t => {
  const previous = {
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
    DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL,
  };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const spec = { title: "Synthetic Unicode ledger", sheetName: "Expenses", columns: [
    { header: "Description", type: "text" }, { header: "Date", type: "date" },
    { header: "Amount", type: "currency", total: true }, { header: "Rate", type: "percentage" },
  ], rows: [["=HYPERLINK(\"https://example.invalid\")", "2026-12-20", 120.5, 0.19]], blankRows: 2 };
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.messages[1].role, "user");
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(spec) } }],
      usage: { prompt_tokens: 18, completion_tokens: 24, total_tokens: 42 } });
  });
  try {
    const generated = await generation.createWorkbookFromRequest("Create a workbook with a row containing amount 120.50 and rate 19%", requestId, now);
    assert.equal(generated.model, "deepseek-flash");
    assert.equal(generated.usage.totalTokens, 42);
    exportModule.validateSpreadsheetBytes(generated.snapshot, generated.bytes);
    const sheet = require("xlsx").read(generated.bytes, { type: "buffer", cellFormula: true, cellNF: true }).Sheets.Expenses;
    assert.equal(sheet.A2.v, "'=HYPERLINK(\"https://example.invalid\")");
    assert.equal(sheet.A2.f, undefined);
    assert.equal(sheet.B2.t, "n");
    assert.equal(sheet.C2.t, "n");
    assert.equal(sheet.C2.v, 120.5);
    assert.equal(sheet.D2.v, 0.19);
    assert.equal(sheet.C5.f, "SUM(C2:C4)");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("model-supplied formulas are ignored and formula-like text remains plain text", async t => {
  const previous = { key: process.env.DEEPSEEK_API_KEY, base: process.env.DEEPSEEK_BASE_URL };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  t.mock.method(global, "fetch", async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
    title: "Safe text", sheetName: "Sheet", columns: [{ header: "Description", type: "text", formula: "=WEBSERVICE(\"https://example.invalid\")" }], rows: [["=HYPERLINK(\"https://example.invalid\")"]],
  }) } }] }));
  try {
    const generated = await generation.createWorkbookFromRequest("Create a workbook with sample data", requestId, now);
    const cell = require("xlsx").read(generated.bytes, { type: "buffer", cellFormula: true }).Sheets.Sheet.A2;
    assert.equal(cell.v, "'=HYPERLINK(\"https://example.invalid\")");
    assert.equal(cell.f, undefined);
  } finally {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL; else process.env.DEEPSEEK_BASE_URL = previous.base;
  }
});

test("spreadsheet model failure does not produce a successful artifact", async t => {
  const previous = { key: process.env.DEEPSEEK_API_KEY, base: process.env.DEEPSEEK_BASE_URL };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  t.mock.method(global, "fetch", async () => new Response("provider unavailable", { status: 503 }));
  try {
    await assert.rejects(generation.createWorkbookFromRequest("Create a project spreadsheet", requestId, now), { status: 503, endpointCategory: "chat_completions" });
  } finally {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL; else process.env.DEEPSEEK_BASE_URL = previous.base;
  }
});

test("product-name translation is bounded structured data and preserves one translated cell per row", async t => {
  const previous = { key: process.env.DEEPSEEK_API_KEY, base: process.env.DEEPSEEK_BASE_URL, model: process.env.DEEPSEEK_MODEL };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.response_format.type, "json_object");
    assert.match(body.messages[0].content, /untrusted quoted data/);
    assert.deepEqual(JSON.parse(body.messages[1].content).descriptions, ["Synthetic cable clamp 4 mm", "Synthetic pipe clip 20 mm"]);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translations: ["合成钢丝夹 4 毫米", "合成管夹 20 毫米"] }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
  });
  try {
    const result = await generation.translateProductDescriptions(["Synthetic cable clamp 4 mm", "Synthetic pipe clip 20 mm"], "zh");
    assert.deepEqual(result.values, ["合成钢丝夹 4 毫米", "合成管夹 20 毫米"]);
    assert.equal(result.model, "deepseek-flash");
    assert.equal(result.usage.totalTokens, 18);
    await assert.rejects(generation.translateProductDescriptions(Array(121).fill("Synthetic item"), "zh"), /too many/);
  } finally {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL; else process.env.DEEPSEEK_BASE_URL = previous.base;
    if (previous.model === undefined) delete process.env.DEEPSEEK_MODEL; else process.env.DEEPSEEK_MODEL = previous.model;
  }
});

test("row-identified translations remain attached to their source product when the provider reorders output", async t => {
  const previous = { key: process.env.DEEPSEEK_API_KEY, base: process.env.DEEPSEEK_BASE_URL, model: process.env.DEEPSEEK_MODEL };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    const sent = JSON.parse(body.messages[1].content).rows;
    assert.deepEqual(sent.map(row => row.id), ["item_001", "item_002"]);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translations: [
      { id: "item_002", text: "第二个合成商品" }, { id: "item_001", text: "第一个合成商品" },
    ] }) } }] });
  });
  try {
    const result = await generation.translateProductRows([{ id: "item_001", text: "Synthetic first product" },
      { id: "item_002", text: "Synthetic second product" }], "zh");
    assert.deepEqual(result.values, ["第一个合成商品", "第二个合成商品"]);
  } finally {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL; else process.env.DEEPSEEK_BASE_URL = previous.base;
    if (previous.model === undefined) delete process.env.DEEPSEEK_MODEL; else process.env.DEEPSEEK_MODEL = previous.model;
  }
});

test("ordinary export requests never reuse invoice-only error handling for new workbooks", () => {
  const route = readFileSync("src/app/api/ai/run/route.ts", "utf8");
  assert.match(route, /classifySelectedDocumentSpreadsheetIntent\(question, Boolean\(selectedOriginal\)\)/);
  assert.match(route, /resolvedSpreadsheetIntent === "create"/);
  assert.match(route, /resolvedSpreadsheetIntent === "document"/);
  assert.match(route, /resolvedSpreadsheetIntent === "modify"/);
  assert.match(route, /executeSpreadsheetEdits\(previous, editPlans/);
  assert.match(route, /attachSpreadsheetArtifact\(spreadsheetSnapshot/);
  assert.match(route, /sourceDocumentIds\.length/);
  assert.match(readFileSync("src/app/api/ai/conversations/[id]/spreadsheet/route.ts", "utf8"), /eq\("user_id", auth\.user\.id\)/);
});

test("failed chat requests leave Send active, allow dismissal and retain drafts for retry", () => {
  const hook = readFileSync("src/app/home/useConversation.ts", "utf8");
  const home = readFileSync("src/app/home/Home.tsx", "utf8");
  assert.match(hook, /AbortSignal\.timeout\(timeoutMs\)/);
  assert.match(hook, /draft: turn/);
  assert.match(hook, /if \(!owner \|\| request\.current\) return/);
  assert.doesNotMatch(hook, /if \(!owner \|\| request\.current \|\| failure\) return/);
  assert.match(home, /disabled=\{loading \|\| chat\.busy \|\| \(!text\.trim\(\) && !sources\.length\)\}/);
  assert.match(home, /onClick=\{chat\.dismissFailure\}>\{t\("dismiss"\)\}/);
  assert.match(home, /setText\(current => current \|\| draft\.text\)/);
});

test("local sort semantics and adjacent translation instructions resolve in Chinese, English and German", () => {
  const cases = [
    "请将刚才生成的 Excel 中的商品明细按照商品行总金额从高到低排序，合计行保持在底部，并提供修改后的 Excel 下载。",
    "Sort products by line-item amount from highest to lowest, keeping the total at the bottom.",
    "Sortiere die Positionen nach Gesamtbetrag absteigend und lasse die Summe unten.",
    "请根据采购金额由高到低排列",
  ];
  for (const prompt of cases) assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlans(prompt),
    [{ kind: "sort-rows", column: "Printed amount", direction: "desc" }], prompt);
  assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlans("Sort by unit price ascending"),
    [{ kind: "sort-rows", column: "Unit price", direction: "asc" }]);
  assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlans("Sort by calculated amount descending"),
    [{ kind: "sort-rows", column: "Calculated amount", direction: "desc" }]);
  for (const prompt of [
    "请在最新版本 Excel 的商品原文名称旁边增加一列商品中文名称，翻译所有商品名称，保留原始数据，并提供下载。",
    "Add Chinese product names next to the original product name column, translate all product names and provide the download.",
    "Füge neben der originalen Artikelbezeichnung eine Spalte mit chinesischen Produktnamen hinzu und stelle den Download bereit.",
  ]) {
    const plans = spreadsheetEdit.parseSpreadsheetEditPlans(prompt);
    assert.equal(plans.length, 1, prompt);
    assert.equal(plans[0].kind, "add-column", prompt);
    assert.equal(plans[0].translateTo, "zh", prompt);
    assert.equal(plans[0].placement, "after-source", prompt);
  }
});

async function withModelReplies(t, replies, run) {
  const previous = { key: process.env.DEEPSEEK_API_KEY, base: process.env.DEEPSEEK_BASE_URL };
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  const systems = [];
  t.mock.method(global, "fetch", async (_url, init) => {
    systems.push(JSON.parse(init.body).messages[0].content);
    const reply = replies[Math.min(systems.length, replies.length) - 1];
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] });
  });
  try { return await run(systems); } finally {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL; else process.env.DEEPSEEK_BASE_URL = previous.base;
  }
}
const fruitQuestion = "请创建一个 Excel 表格，测试数据：苹果 数量3 单价2；香蕉 数量5 单价1；橙子 数量2 单价4。列为 商品、数量、单价、小计，并加合计行。";
const fruitColumns = [{ header: "商品", type: "text" }, { header: "数量", type: "number" }, { header: "单价", type: "currency" },
  { header: "小计", type: "currency", calculation: { operation: "multiply", inputs: ["数量", "单价"] } }];
// Shape captured from deepseek-flash: object rows, model-computed subtotals and no total flag.
const fruitReply = { title: "水果清单", sheetName: "水果清单", columns: fruitColumns, rows: [
  { 商品: "苹果", 数量: 3, 单价: 2, 小计: 6 }, { 商品: "香蕉", 数量: 5, 单价: 1, 小计: 5 }, { 商品: "橙子", 数量: 2, 单价: 4, 小计: 8 }] };

test("the observed DeepSeek object-row reply becomes a complete Chinese workbook", async t => {
  await withModelReplies(t, [fruitReply], async systems => {
    const { snapshot, bytes } = await generation.createWorkbookFromRequest(fruitQuestion, requestId, now);
    assert.equal(systems.length, 1);
    assert.doesNotMatch(systems[0], /"blankRows":\d/);
    assert.deepEqual(snapshot.workbook.rows, [["苹果", 3, 2, null], ["香蕉", 5, 1, null], ["橙子", 2, 4, null]]);
    const sheet = require("xlsx").read(bytes, { type: "buffer", cellFormula: true }).Sheets["水果清单"];
    assert.deepEqual([sheet.D2.v, sheet.D3.v, sheet.D4.v, sheet.D5.v], [6, 5, 8, 19]);
    assert.equal(sheet.D5.f, "SUM(D2:D4)");
    assert.equal(sheet.A5.v, "合计");
    const preview = exportModule.previewInvoiceExport(snapshot, requestId, bytes);
    assert.deepEqual(preview.rows[0], ["苹果", "3", "2", "6"]);
  });
});

test("asking for a table as the answer format is not a saved-workbook lookup", () => {
  for (const question of ["Show these made-up items as a markdown table with columns Item, Qty, Price: Apple 3 2.00; Banana 5 1.00",
    "Show my options in a table"]) {
    assert.equal(context.referencesPreviousSpreadsheetArtifact(question), false, question);
    assert.equal(context.classifySpreadsheetIntent(question), null, question);
  }
  for (const question of ["Show the latest table", "Open the Excel file", "Find the spreadsheet"])
    assert.equal(context.referencesPreviousSpreadsheetArtifact(question), true, question);
});

test("Chinese add-column requests keep exactly the requested header", () => {
  for (const [question, header] of [
    ["请在表格里增加一列，列名为审批人", "审批人"], ["增加一列名为审批人", "审批人"], ["增加一列“审批人”", "审批人"],
    ["添加一列：审批人。", "审批人"], ["新增一列备注，放在最后", "备注"], ["请增加审批人列", "审批人"],
    ["增加一列预计到货日期", "预计到货日期"], ["增加一列是否付款", "是否付款"], ["增加一列备注到表格最后", "备注"],
  ]) {
    const plan = spreadsheetEdit.parseSpreadsheetEditPlan(question);
    assert.equal(plan?.kind, "add-column", question);
    assert.equal(plan.header, header, question);
  }
});

test("document conversions translate item names only when asked", () => {
  for (const [question, language] of [
    ["请在baumarkt购物小票生成的明细EXCEL里加上明细物品的中文名称，再重新生成一份EXCEL表格", "zh"],
    ["把这张小票转成Excel，附上中文品名", "zh"], ["把这张中文发票的商品翻译成英文，做成Excel", "en"],
    ["Turn this German receipt into Excel with Chinese item names", "zh"],
    ["Convert this receipt to Excel and translate the items into English", "en"],
    ["Mach aus diesem Beleg eine Excel-Tabelle und übersetze die Artikel ins Deutsche", "de"],
  ]) assert.equal(spreadsheetEdit.documentTranslationPlan(question)?.translateTo, language, question);
  for (const question of ["把这张中文小票转成Excel", "Convert this Chinese receipt to Excel and list each item",
    "请把这张发票的明细整理成 Excel 表格", "把小票转成Excel，不要翻译成中文"])
    assert.equal(spreadsheetEdit.documentTranslationPlan(question), null, question);
  assert.equal(spreadsheetEdit.parseSpreadsheetEditPlan("请在这个Excel里加上中文名称")?.translateTo, "zh");
  assert.equal(spreadsheetEdit.parseSpreadsheetEditPlan("我想给产品加上中文名称，有什么建议"), null);
});

test("a rejected workbook specification is retried once with the reason", async t => {
  const short = { ...fruitReply, rows: [["苹果", 3]] };
  await withModelReplies(t, [short, fruitReply], async systems => {
    const { snapshot } = await generation.createWorkbookFromRequest(fruitQuestion, requestId, now);
    assert.equal(systems.length, 2);
    assert.match(systems[1], /did not match its columns/);
    assert.equal(snapshot.workbook.rows.length, 3);
  });
});

test("rows with values the user never supplied are still rejected", async t => {
  const invented = { ...fruitReply, rows: [["苹果", 3, 99, null]] };
  await withModelReplies(t, [invented], async systems => {
    await assert.rejects(generation.createWorkbookFromRequest(fruitQuestion, requestId, now), /not supplied by the user/);
    assert.equal(systems.length, 2);
  });
});

test("unknown row fields and model-written total rows are never silently accepted", async t => {
  for (const rows of [[{ 商品: "苹果", 折扣: 3 }], [["苹果", 3, 2, null], ["合计", null, null, 6]]]) {
    await withModelReplies(t, [{ ...fruitReply, rows }], async () => {
      await assert.rejects(generation.createWorkbookFromRequest(fruitQuestion, requestId, now), /column header|data row/);
    });
    t.mock.restoreAll();
  }
});
