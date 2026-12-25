const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const load = Module._load, loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, path);
Module._load = function (request, ...args) { return request === "server-only" ? {} : load.call(this, request, ...args); };
const { withoutFileClaims } = require("../src/lib/documents/file-claims.ts");
const { parseCurrencyAmount, formatDecimal } = require("../src/lib/tools/calculator.ts");
const { settleQuantity, validateDocumentLineItems } = require("../src/lib/documents/financial-consistency.ts");
const { acceptsSpreadsheetOffer, classifySpreadsheetIntent, requestsConversationTableWorkbook } = require("../src/lib/documents/conversation-context.ts");
const { financialDocumentSummary } = require("../src/lib/documents/vision.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader; else delete require.extensions[".ts"];

test("a chat reply never claims a file that does not exist", () => {
  for (const [answer, language] of [
    ["已经按上表内容生成 XLSX 文件。\n\n文件名：Muster_Rechnung.xlsx", "zh"], ["Excel 文件已生成，可以下载。", "zh"],
    ["I have created the Excel file for you.", "en"], ["Your PDF is ready.", "en"],
    ["Ich habe die Excel-Datei erstellt.", "de"], ["Die Excel-Datei wurde erstellt.", "de"]]) {
    const result = withoutFileClaims(answer, language);
    assert.doesNotMatch(result, /已经按|已生成|have created|is ready|habe die|wurde erstellt|Muster_Rechnung/, answer);
    assert.match(result, /没有生成文件|No file was made|keine Datei erstellt/);
  }
  for (const answer of ["你上传的 PDF 已经保存在文件里。", "发票金额已经付清。", "If the PDF is ready, send it to the tax adviser.",
    "Excel kann Tabellen sortieren.", "| A | B |\n| --- | --- |\n| 1,20 | 3.40 |", "The Word document was not created."])
    assert.equal(withoutFileClaims(answer, "en"), answer);
});

test("digits of a unit are not part of a number, and quantities with three decimals are settled by the amount", () => {
  const read = raw => formatDecimal(parseCurrencyAmount(raw));
  for (const [raw, value] of [["4,16 EUR/1 M2", "4.16"], ["312,5 m²", "312.5"], ["12,50 € pro 100 Stück", "12.50"], ["1.300,00 EUR", "1300.00"],
    ["EUR 12.50", "12.50"], ["CHF5", "5"], ["1,234.56", "1234.56"], ["19 %", "19"], ["-3,20 €", "-3.20"]]) assert.equal(read(raw), value, raw);
  assert.equal(Number(settleQuantity("312,500 M2", "4,16", "1.300,00")), 312.5);
  assert.equal(Number(settleQuantity("312,500 M2")), 312.5);
  assert.equal(settleQuantity("1,000 pcs", "0.02", "20.00"), "1,000 pcs");
  assert.equal(settleQuantity("1.000 Stück"), "1.000 Stück");
  assert.equal(validateDocumentLineItems([{ description: "Platte", quantity: "312,500 M2", unitPrice: "4,16 EUR/1 M2", amount: "1.300,00" }])[0].status, "matches");
});

test("table wishes are told apart from questions and edits", () => {
  assert.equal(classifySpreadsheetIntent("把这个账单的内容摘录进EXCEL表格"), "document");
  assert.equal(classifySpreadsheetIntent("请在表格里添加一列中文名称"), "modify");
  assert.equal(requestsConversationTableWorkbook("请把这些内容整理成一张EXCEL表格"), true);
  assert.equal(requestsConversationTableWorkbook("新建一个空白EXCEL表格"), false);
  assert.equal(requestsConversationTableWorkbook("这个Excel表格里的总额是多少？"), false);
  assert.equal(acceptsSpreadsheetOffer("需要", "如果你需要，我可以继续生成 XLSX 文件。"), true);
  assert.equal(acceptsSpreadsheetOffer("Ja, bitte.", "Soll ich daraus eine Excel-Datei machen?"), true);
  assert.equal(acceptsSpreadsheetOffer("需要", "需要我帮你写一封回信吗？"), false);
  assert.equal(acceptsSpreadsheetOffer("需要带什么材料？", "需要 Excel 吗？"), false);
});

test("a Chinese or German invoice summary holds no English remarks", () => {
  const lines = [{ description: "Platte", quantity: "2", unitPrice: "3,00", amount: "7,00" }];
  const fields = { "net amount": "7,00", vat: "1,33", "gross amount": "8,33" };
  assert.doesNotMatch(financialDocumentSummary(fields, lines, "这张账单多少钱"), /printed|amount|sum/i);
  assert.doesNotMatch(financialDocumentSummary(fields, lines, "Was steht auf der Rechnung?"), /printed|matches|amount/i);
});
