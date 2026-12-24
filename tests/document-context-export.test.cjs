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
const vision = require("../src/lib/documents/vision.ts");
const directSource = require("../src/lib/documents/direct-spreadsheet-source.ts");
const verification = require("../src/lib/documents/document-verification.ts");
const financial = require("../src/lib/documents/financial-consistency.ts");
const spreadsheetEdit = require("../src/lib/documents/spreadsheet-edit.ts");
const spreadsheetArtifact = require("../src/lib/documents/spreadsheet-artifact.ts");
const spreadsheetGeneration = require("../src/lib/documents/spreadsheet-generation.ts");
const calculator = require("../src/lib/tools/calculator.ts");
const visual = require("../src/lib/documents/visual-source.ts");
const { extractPrivateOfficeText } = require("../src/lib/documents/extract-private.ts");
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
  for (const phrase of ["How should I account for the computer purchase?", "What VAT and total are on this receipt?",
    "请问这笔电脑采购如何记账，增值税是多少？", "这张收据还有哪些信息？", "刚才的账单总额是多少？", "以上数据是什么？",
    "Diese Rechnung: wie hoch ist der Gesamtbetrag?", "Der vorherige Beleg, was habe ich dafür bezahlt?",
    "Was muss ich für diesen Kauf verbuchen?", "Are these documents for the same purchase?"]) {
    assert.equal(context.referencesPreviousDocument(phrase), true, phrase);
  }
  assert.deepEqual(context.selectRelevantDocumentAnalyses("Please turn this invoice into Excel", [invoice, other]).map(item => item.id), [invoice.id]);
  assert.deepEqual(context.selectRelevantDocumentAnalyses("Export all these receipts to Excel", [invoice, other]).map(item => item.id), [invoice.id, other.id]);
  assert.deepEqual(context.selectRelevantDocumentAnalyses("What should I cook tonight?", [invoice, other]), []);
  assert.deepEqual(context.documentFieldsMissing("What VAT and total are on this receipt?", other), ["vat"]);
  assert.deepEqual(context.documentFieldsMissing("What VAT and total are on this receipt?", { ...other, reviewedFields: ["vat"] }), ["vat"]);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt?", { ...other, fieldStates: { vat: "NOT_PRESENT" } }), []);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt? The original clearly shows it.", { ...other, fieldStates: { vat: "NOT_PRESENT" } }), ["vat"]);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt?", { ...other, fieldStates: { vat: "ACCESS_DENIED" } }), []);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt?", { ...other, fieldStates: { vat: "UNREADABLE" }, reanalysisAttempts: { vat: 2 } }), ["vat"]);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt?", { ...other, fieldStates: { vat: "UNREADABLE" }, reanalysisAttempts: { vat: 3 } }), []);
  assert.deepEqual(context.documentFieldsMissing("Please recheck the VAT on this receipt", { ...other, fieldStates: { vat: "NOT_PRESENT" } }), ["vat"]);
  assert.deepEqual(context.documentFieldsMissing("How did I pay for this receipt?", other), ["payment method"]);
  assert.deepEqual(context.documentFieldsMissing("这张收据上的分期付款方式是什么？", other), ["payment method"]);
  assert.deepEqual(context.documentFieldsMissing("Wie hoch war der Restbetrag auf diesem Beleg?", other), ["outstanding amount"]);
  for (const phrase of ["刚才那台电脑的净价是多少？", "我买的那台MSI电脑是多少钱？", "What was the net amount of my computer?",
    "Wie hoch war der Nettopreis des Computers?"]) assert.equal(context.referencesPreviousDocument(phrase), true, phrase);
  assert.deepEqual(context.requestedDocumentFields("刚才那台电脑的净价是多少？"), ["net amount"]);
  assert.equal(context.classifySelectedDocumentSpreadsheetIntent("请用EXCEL表格形式把这个账单抄录下来", true), "document");
  assert.equal(context.classifySelectedDocumentSpreadsheetIntent("Convert this to an Excel sheet", true), "document");
  assert.equal(context.classifySelectedDocumentSpreadsheetIntent("Can you create Excel files?", true), "capability");
  assert.equal(context.referencesPreviousSpreadsheetArtifact("把刚才生成的工作簿加上付款方式"), true);
  assert.equal(context.referencesPreviousSpreadsheetArtifact("Add payment method to the previous workbook"), true);
});

test("document evidence merge supplements omitted fields, preserves conflicts and bounds rereads", () => {
  const prior = { ...other, fields: { ...other.fields, "net amount": "100.00 EUR", "gross amount": "119.00 EUR" },
    fieldStates: { "net amount": "VERIFIED", "gross amount": "VERIFIED", vat: "NOT_EXTRACTED" },
    reanalysisAttempts: { vat: 0 } };
  const merged = context.mergeDocumentEvidence(prior, { summary: "Reread source", fields: { vat: "19.00 EUR", "net amount": "101.00 EUR" },
    lineItems: [], risks: [], coverage: "Page 1/1", fieldStates: { vat: "VERIFIED", "net amount": "VERIFIED" },
    fieldReferences: { vat: "Page 1, totals section" } }, ["vat", "net amount"]);
  assert.equal(merged.fields.vat, "19.00 EUR");
  assert.equal(merged.fields["net amount"], "100.00 EUR");
  assert.equal(merged.fieldStates.vat, "VERIFIED");
  assert.equal(merged.fieldStates["net amount"], "UNCERTAIN");
  assert.equal(merged.fieldReferences.vat, "Page 1, totals section");
  assert.equal(merged.reanalysisAttempts.vat, 1);
  const bounded = context.mergeDocumentEvidence({ ...merged, reanalysisAttempts: { vat: 2 } },
    { summary: "Another check", fields: {}, lineItems: [], risks: [], coverage: "Page 1/1", fieldStates: { vat: "NOT_EXTRACTED" } }, ["vat"]);
  assert.equal(bounded.reanalysisAttempts.vat, 3);
  assert.deepEqual(context.documentFieldsMissing("What VAT is on this receipt?", bounded), []);
});

test("document evidence retains source-version conflicts and does not treat an omitted newer field as current evidence", () => {
  const prior = { ...other, sourceVersion: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", fields: { merchant: "Older Synthetic Shop", total: "12.00 EUR" },
    lineItems: [{ description: "Synthetic cable", quantity: "2", unitPrice: "5.00 EUR", amount: "10.00 EUR" }],
    fieldStates: { merchant: "VERIFIED", total: "VERIFIED" }, lineItemsState: "VERIFIED" };
  const newer = context.mergeDocumentEvidence(prior, { summary: "New source version", fields: { merchant: "New Synthetic Shop" }, lineItems: [],
    risks: [], coverage: "Page 1/1", fieldStates: { merchant: "VERIFIED", total: "NOT_EXTRACTED" },
    sourceVersion: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
  assert.equal(newer.fields.merchant, "New Synthetic Shop");
  assert.equal(newer.fields.total, undefined);
  assert.deepEqual(newer.lineItems, []);
  assert.equal(newer.lineItemsState, "NOT_EXTRACTED");
  assert.equal(newer.sourceVersion, "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  assert.equal(newer.fieldObservations.merchant[0].value, "Older Synthetic Shop");
  assert.equal(newer.fieldObservations.merchant[0].sourceVersion, prior.sourceVersion);
  assert.equal(newer.lineItemObservations[0].items[0].description, "Synthetic cable");
});

test("targeted numerical self-check rereads the original and uses one validated evidence set for AI, preview and XLSX", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174097";
  const versions = [
    { unitPrice: "2.30 EUR", amount: "9.60 EUR" },
    { unitPrice: "2.40 EUR", amount: "9.60 EUR" },
  ];
  const calls = [];
  const analyze = async (...args) => {
    calls.push(args);
    const row = versions[Math.min(calls.length - 1, 1)];
    return { result: { perspective: "Synthetic receipt extraction.", fields: { "document type": "Receipt", merchant: "Example Supply",
      "invoice number": "SIM-77", total: "9.60 EUR", currency: "EUR" },
      fieldStates: { total: "VERIFIED" }, fieldReferences: { total: "Page 1, totals section" },
      lineItems: [{ description: "Synthetic cable pack", quantity: "4", unitPrice: row.unitPrice, amount: row.amount }], risks: [], uncertainty: [] },
      model: "synthetic-test-model", sourceVersion: "sha256:cccccccccccccccccccccccccccccccc",
      usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 } };
  };
  const checked = await verification.analyzeDocumentWithVerification({}, "account-a", id, "Convert this selected synthetic receipt to Excel", undefined, [], false, true,
    { analyze, title: "Synthetic receipt", fileName: "synthetic.pdf", now: new Date("2026-12-20T12:00:00Z") });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][7], true);
  assert.equal(calls[1][7], true);
  assert.match(calls[1][3], /high detail/i);
  assert.match(calls[1][3], /quantity, unit price and printed line amount/i);
  assert.equal(checked.document.lineItems[0].unitPrice, "2.40 EUR");
  assert.equal(checked.document.lineItemsState, "VERIFIED");
  assert.deepEqual(checked.document.reanalysisAttempts, { "line items": 1 });
  assert.equal(checked.document.lineItemObservations.length, 2);
  assert.equal(checked.document.lineItemObservations[0].items[0].unitPrice, "2.30 EUR");
  assert.match(checked.analysis.result.perspective, /9\.60 EUR/);
  assert.equal(checked.analysis.usage.totalTokens, 36);

  const snapshot = exportModule.buildInvoiceExport([checked.document], new Date("2026-12-20T12:00:00Z"), "en");
  assert.equal(snapshot.lineItems[0].unitPrice, 2.4);
  assert.equal(snapshot.lineItems[0].amount, 9.6);
  assert.equal(snapshot.lineItems[0].calculatedAmount, 9.6);
  assert.equal(snapshot.lineItems[0].difference, 0);
  assert.equal(snapshot.lineItems[0].validationStatus, "matches");
  const preview = exportModule.previewInvoiceExport(snapshot, "123e4567-e89b-42d3-a456-426614174098");
  assert.equal(contracts.isSpreadsheetPreview(preview), true);
  assert.equal(preview.details.totalRows, 1);
  assert.match(preview.details.rows[0][8], /Matches/);
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  exportModule.validateSpreadsheetBytes(snapshot, bytes);
  const workbook = require("xlsx").read(bytes, { type: "buffer", cellNF: true, cellStyles: true });
  const lineItems = workbook.Sheets["Line items"];
  assert.deepEqual([lineItems.D2.v, lineItems.E2.v, lineItems.F2.v, lineItems.G2.v, lineItems.H2.v], [4, 2.4, 9.6, 9.6, 0]);
  assert.equal(lineItems.D2.z, "General");
  assert.equal(lineItems.I2.v, "Matches");
});

test("line discrepancy validation separates arithmetic, rounding and possible adjustments", () => {
  const values = financial.validateDocumentLineItems([
    { description: "Synthetic cable", quantity: "4", unitPrice: "2.30", amount: "9.60" },
    { description: "Synthetic rounded item", quantity: "3", unitPrice: "0.34", amount: "1.01" },
    { description: "Synthetic bottle deposit", quantity: "1", unitPrice: "1.00", amount: "1.25" },
  ]);
  assert.deepEqual(values.map(item => item.status), ["discrepancy", "rounding", "possible-adjustment"]);
  assert.deepEqual(values[0].conflictingFields, ["quantity", "unit price", "printed amount"]);
  assert.equal(financial.documentLineItemsNeedReanalysis([{ description: "Synthetic cable", quantity: "3", unitPrice: "2.14", amount: "6.42 7" }]), false);
  assert.match(vision.financialDocumentSummary({ "document type": "Receipt", currency: "EUR" },
    [{ description: "Synthetic cable", quantity: "3", unitPrice: "2.14 EUR", amount: "6.42 7" }], "Summarize this receipt"), /6\.42 EUR/);
});

test("invoice XLSX preserves printed values, exposes signed differences, and highlights conflicting rows without losing numeric formats", async () => {
  const mismatch = { ...other, title: "Synthetic Parts Receipt", fields: { "document type": "Receipt", merchant: "Example Supply",
    total: "9.60 EUR", currency: "EUR" }, lineItemsState: "UNCERTAIN", lineItems: [
    { description: "Synthetic cable pack", quantity: "4", unitPrice: "2.30 EUR", amount: "9.60 EUR" },
  ] };
  const snapshot = exportModule.buildInvoiceExport([mismatch], new Date("2026-12-20T12:00:00Z"), "en");
  assert.equal(snapshot.lineItems[0].amount, 9.6);
  assert.equal(snapshot.lineItems[0].calculatedAmount, 9.2);
  assert.equal(snapshot.lineItems[0].difference, -0.4);
  assert.equal(snapshot.lineItems[0].validationStatus, "discrepancy");
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  exportModule.validateSpreadsheetBytes(snapshot, bytes);
  const XLSX = require("xlsx");
  const workbook = XLSX.read(bytes, { type: "buffer", cellNF: true, cellStyles: true });
  const sheet = workbook.Sheets["Line items"];
  assert.deepEqual([sheet.D2.v, sheet.E2.v, sheet.F2.v, sheet.G2.v, sheet.H2.v], [4, 2.3, 9.6, 9.2, -0.4]);
  assert.equal(sheet.D2.z, "General");
  assert.equal(sheet.E2.z, "#,##0.00;[Red]-#,##0.00");
  assert.equal(sheet.I2.v, "Review");
  assert.equal(sheet.J2.v.includes("differs"), true);
  assert.equal(sheet.D2.s.fgColor.rgb, "FFF3D6");
});

test("direct one-request Excel conversion performs a targeted reread when first extraction conflicts", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174099";
  const calls = [];
  const client = { from(table) { return { select() { return this; }, eq() { return this; }, async maybeSingle() {
    return { data: { id, user_id: "account-a", title: "Synthetic Receipt", file_name: "receipt.pdf" }, error: null };
  } }; } };
  const analyze = async (...args) => {
    calls.push(args);
    return { result: { perspective: "Synthetic receipt.", fields: { "document type": "Receipt", merchant: "Example Supply", total: "9.60 EUR", currency: "EUR" },
      fieldStates: { total: "VERIFIED" }, lineItems: [{ description: "Synthetic cable pack", quantity: "4",
        unitPrice: calls.length === 1 ? "2.30 EUR" : "2.40 EUR", amount: "9.60 EUR" }], risks: [], uncertainty: [] },
      model: "synthetic-test-model", sourceVersion: "sha256:dddddddddddddddddddddddddddddddd",
      usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } };
  };
  const result = await directSource.prepareDirectSpreadsheetSource(client, "account-a", id, "Convert this receipt to Excel", undefined, undefined,
    { analyze, now: new Date("2026-12-20T12:00:00Z") });
  assert.equal(calls.length, 2);
  assert.equal(result.document.lineItems[0].unitPrice, "2.40 EUR");
  assert.equal(result.document.lineItemsState, "VERIFIED");
  assert.equal(result.reanalyzed, true);
  assert.equal(contracts.isSpreadsheetExportSnapshot(exportModule.buildInvoiceExport([result.document])), true);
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

test("a gross-total conflict triggers bounded visual review before invoice preview and XLSX", async () => {
  const firstRows = [{ description: "Synthetic fixing", quantity: "1", unitPrice: "3922", amount: "3922" },
    { description: "Synthetic bracket", quantity: "1", unitPrice: "4.90", amount: "4.90" }];
  const correctedRows = [{ ...firstRows[0], unitPrice: "3.92", amount: "3.92" }, firstRows[1]];
  const fields = { "document type": "Receipt", "gross amount": "8.82 EUR", currency: "EUR" };
  assert.equal(financial.documentLineItemsNeedReanalysis(firstRows, fields), true);
  let calls = 0;
  const analyze = async () => {
    calls++;
    return { result: { perspective: "Synthetic receipt.", fields,
      lineItems: calls === 1 ? firstRows : correctedRows, risks: [], uncertainty: [] },
      sourceVersion: "sha256:dddddddddddddddddddddddddddddddd", model: "synthetic-test-model",
      usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 } };
  };
  const checked = await verification.analyzeDocumentWithVerification({}, "account-a", "123e4567-e89b-42d3-a456-426614174098",
    "Turn this receipt into Excel", undefined, [], false, true,
    { analyze, title: "Synthetic receipt", now: new Date("2026-12-20T12:00:00Z") });
  assert.equal(calls, 2);
  assert.equal(checked.document.lineItemsState, "VERIFIED");
  assert.equal(checked.document.lineItems[0].amount, "3.92");
  assert.equal(checked.document.lineItemObservations[0].items[0].amount, "3922");
  const snapshot = exportModule.buildInvoiceExport([checked.document], new Date("2026-12-20T12:00:00Z"), "en");
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  exportModule.validateSpreadsheetBytes(snapshot, bytes);
  const preview = exportModule.previewInvoiceExport(snapshot, "123e4567-e89b-42d3-a456-426614174099", bytes);
  const sheet = require("xlsx").read(bytes, { type: "buffer" }).Sheets["Line items"];
  assert.equal(snapshot.lineItems[0].amount, 3.92);
  assert.ok(JSON.stringify(preview.details).includes("3.92"));
  assert.equal(sheet.F2.v, 3.92);
});

test("conflicting receipt dates stay traceable rather than replacing saved evidence", () => {
  const prior = { ...invoice, fields: { ...invoice.fields, "invoice date": "19.12.2026" },
    fieldStates: { "invoice date": "VERIFIED" }, sourceVersion: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" };
  const merged = context.mergeDocumentEvidence(prior, { summary: "Synthetic reread", fields: { "invoice date": "18.12.2026" },
    lineItems: [], risks: [], coverage: "Page 1/1", sourceVersion: prior.sourceVersion }, ["invoice date"]);
  assert.equal(merged.fields["invoice date"], "19.12.2026");
  assert.equal(merged.fieldStates["invoice date"], "UNCERTAIN");
  assert.equal(merged.fieldObservations["invoice date"][1].value, "18.12.2026");
});

test("receipt line amounts with an arithmetic-matching trailing marker do not become thousands values", async () => {
  assert.deepEqual(exportModule.parseDocumentLineAmount("9.403", "4", "2.35"),
    { amount: 9.4, ambiguousSourceText: "9.403" });
  assert.deepEqual(exportModule.parseDocumentLineAmount("9.40³", "4", "2.35"),
    { amount: 9.4, ambiguousSourceText: "9.40³" });
  assert.deepEqual(exportModule.parseDocumentLineAmount("9.403", "4", "2.36"), { amount: 9403 });

  const amounts = ["9.403", "12.542", "1.523", "7.433", "7.364"];
  const rows = [
    { description: "Synthetic fastener kit", quantity: "4", unitPrice: "2.35", amount: amounts[0] },
    { description: "Synthetic sealant tube", quantity: "3", unitPrice: "4.18", amount: amounts[1] },
    { description: "Synthetic washer set", quantity: "2", unitPrice: "0.76", amount: amounts[2] },
    { description: "Synthetic safety glasses", quantity: "1", unitPrice: "7.43", amount: amounts[3] },
    { description: "Synthetic utility knife", quantity: "2", unitPrice: "3.68", amount: amounts[4] },
  ];
  const source = { ...other, title: "Synthetic hardware receipt", fields: {
    "document type": "Receipt", merchant: "Synthetic Hardware Store", currency: "EUR", total: "38.25 EUR",
  }, lineItems: rows };
  const snapshot = exportModule.buildInvoiceExport([source], new Date("2026-12-20T00:00:00Z"), "en");
  assert.deepEqual(snapshot.lineItems.map(item => item.amount), [9.4, 12.54, 1.52, 7.43, 7.36]);
  assert.deepEqual(snapshot.lineItems.map(item => item.calculatedAmount), [9.4, 12.54, 1.52, 7.43, 7.36]);
  assert.equal(snapshot.fields.filter(item => item.field.startsWith("Source amount text ")).length, 5);
  assert.ok(snapshot.warnings.some(item => item.includes("38.25 EUR")));

  const XLSX = require("xlsx");
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  assert.deepEqual(exportModule.validateSpreadsheetBytes(snapshot, bytes).sheets, 3);
  const workbook = XLSX.read(bytes, { type: "buffer", cellNF: true });
  const lineItems = workbook.Sheets["Line items"];
  assert.deepEqual([lineItems.F2.v, lineItems.F3.v, lineItems.F4.v, lineItems.F5.v, lineItems.F6.v], [9.4, 12.54, 1.52, 7.43, 7.36]);
  assert.equal(lineItems.F7.v, 38.25);
  assert.equal(lineItems.G7.v, 38.25);
  assert.equal(lineItems.F2.z, "#,##0.00;[Red]-#,##0.00");
  const review = workbook.Sheets["Field review"];
  assert.ok(Object.values(review).some(cell => cell && cell.v === "9.403"));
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
    vatRate: "19%", grossAmount: "23,80 EUR", currency: "EUR", paymentStatus: "unpaid",
  }, fieldEvidence: { vat: { status: "VERIFIED", sourceReference: "Page 1, totals block" }, vatRate: { status: "VERIFIED", value: "19%", sourceReference: "Page 1, totals block" },
    netAmount: { status: "UNCERTAIN", value: "20,00 EUR" },
    paymentStatus: { status: "NOT_PRESENT" }, outstandingAmount: { status: "UNREADABLE" } },
    lineItems: [{ description: "Service", quantity: "2", unitPrice: "10,00 EUR", amount: "20,00 EUR" }] };
  t.mock.method(global, "fetch", async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }));
  const analyzed = await vision.analyzeParts([{ label: "Page 1/1", jpeg: Buffer.from("synthetic image") }], "Summarize this invoice", undefined, [], false);
  assert.equal(analyzed.result.fields["invoice number"], "R-17");
  assert.equal(analyzed.result.fields["gross amount"], "23,80 EUR");
  assert.equal(analyzed.result.fields["vat rate"], "19%");
  assert.equal(analyzed.result.fieldStates.vat, "VERIFIED");
  assert.equal(analyzed.result.fieldStates["net amount"], "UNCERTAIN");
  assert.equal(analyzed.result.fieldStates["payment status"], "NOT_PRESENT");
  assert.equal(analyzed.result.fieldStates["outstanding amount"], "UNREADABLE");
  assert.equal(analyzed.result.fieldStates["payment method"], "NOT_EXTRACTED");
  assert.equal(analyzed.result.fieldReferences.vat, "Page 1, totals block");
  assert.equal(analyzed.result.lineItems[0].description, "Service");
  assert.match(analyzed.answer, /23\.80 EUR/);
});

test("financial document responses replace an incorrect model-generated total with deterministic evidence", async t => {
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const reply = { kind: "document", summary: "Printed line items add to EUR 44.01.", fields: {
    documentType: "Receipt", merchant: "Synthetic Hardware Shop", netAmount: "38.13 EUR", vatRate: "19%", vat: "7.25 EUR",
    grossAmount: "45.38 EUR", currency: "EUR",
  }, lineItems: [
    { description: "Cable", quantity: "1", unitPrice: "9.47 EUR", amount: "9.47 EUR" },
    { description: "Adapter", quantity: "2", unitPrice: "6.04 EUR", amount: "12.08 EUR" },
    { description: "Fasteners", quantity: "1", unitPrice: "3.64 EUR", amount: "3.64 EUR" },
    { description: "Tape", quantity: "1", unitPrice: "5.19 EUR", amount: "5.19 EUR" },
    { description: "Tool", quantity: "1", unitPrice: "15.00 EUR", amount: "15.00 EUR" },
  ] };
  t.mock.method(global, "fetch", async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }));
  const analyzed = await vision.analyzeParts([{ label: "Page 1/1", jpeg: Buffer.from("synthetic image") }], "Please review this receipt", undefined, [], false);
  assert.match(analyzed.result.perspective, /45\.38 EUR/);
  assert.doesNotMatch(analyzed.result.perspective, /44\.01/);
  assert.match(analyzed.result.perspective, /38\.13 EUR \+ VAT 7\.25 EUR = 45\.38 EUR/);
  assert.equal(analyzed.result.fields["gross amount"], "45.38 EUR");
  assert.equal(analyzed.result.lineItems.length, 5);
});

test("targeted visual reread keeps a bounded high-detail crop for small printed fields", async () => {
  const sharp = require("sharp");
  const image = await sharp({ create: { width: 5000, height: 3200, channels: 3, background: "white" } }).jpeg({ quality: 85 }).toBuffer();
  const ordinary = await visual.visualSource(image, "image/jpeg", "Summarize this document");
  const targeted = await visual.visualSource(image, "image/jpeg", "Recheck the printed VAT amount", { highDetail: true });
  assert.equal(ordinary.length, 1);
  assert.equal(targeted.length, 2);
  const ordinarySize = await sharp(ordinary[0].jpeg).metadata();
  const targetedSize = await sharp(targeted[0].jpeg).metadata();
  assert.ok(Math.max(targetedSize.width, targetedSize.height) > Math.max(ordinarySize.width, ordinarySize.height));
  assert.equal(targeted[0].label, "Overlapping region 1/2");
});

test("Vision keeps financing and official notice fields source-scoped without adding unseen facts", async t => {
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const reply = { kind: "document", summary: "Synthetic financing agreement. The next payment date is not visible.", fields: {
    documentType: "Financing Agreement", issuer: "Example Finance", agreementNumber: "F-26", principalAmount: "899.00 EUR",
    installmentAmount: "89.90 EUR", installmentCount: "10", nextPaymentDate: "unknown",
  } };
  t.mock.method(global, "fetch", async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }));
  const analyzed = await vision.analyzeParts([{ label: "Page 1/1", jpeg: Buffer.from("synthetic image") }], "Explain this financing document", undefined, [], false);
  assert.equal(analyzed.result.fields["agreement number"], "F-26");
  assert.equal(analyzed.result.fields["principal amount"], "899.00 EUR");
  assert.equal(analyzed.result.fields["installment count"], "10");
  assert.equal(analyzed.result.fields["next payment date"], undefined);
});

test("XLSX has three valid sheets, numeric amounts, typed dates and formula-safe multilingual text", () => {
  const financiallyComplete = { ...invoice, fields: { ...invoice.fields, "vat rate": "19%" }, fieldReferences: { vat: "Page 1, totals section" } };
  const snapshot = exportModule.buildInvoiceExport([financiallyComplete, other], new Date("2026-12-20T00:00:00Z"), "zh");
  const bytes = exportModule.generateInvoiceWorkbook(snapshot);
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
  const XLSX = require("xlsx");
  const workbook = XLSX.read(bytes, { type: "buffer", cellDates: false });
  assert.deepEqual(workbook.SheetNames, ["Invoice summary", "Line items", "Field review"]);
  const sheet = workbook.Sheets["Invoice summary"];
  assert.equal(sheet.E2.t, "n");
  assert.equal(sheet.J2.t, "n");
  assert.equal(sheet.J2.v, 0.19);
  assert.equal(sheet.K2.t, "n");
  assert.equal(sheet.K2.v, 3.8);
  assert.equal(sheet.L2.t, "n");
  assert.equal(sheet.L2.v, 23.8);
  const review = workbook.Sheets["Field review"];
  assert.equal(review.C3.t, "s");
  assert.match(review.C3.v, /^'=HYPERLINK/);
  assert.equal(review.C3.f, undefined);
  assert.equal(review.F10.v, "Page 1, totals section");
  assert.equal(contracts.isSpreadsheetExportSnapshot(snapshot), true);
  const preview = exportModule.previewInvoiceExport(snapshot, "123e4567-e89b-42d3-a456-426614174099");
  assert.equal(contracts.isSpreadsheetPreview(preview), true);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.columns[0], "文件");
});

function clientFor({ messages, documents, captured }) {
  return { from(table) {
    const query = { table, owner: "", conversationId: null, role: null, idList: [], orderAscending: true, maximum: Infinity,
      select() { return this; }, eq(key, value) { if (key === "user_id") this.owner = value; if (key === "conversation_id") this.conversationId = value; if (key === "role") this.role = value; return this; },
      not() { return this; }, order(_key, options) { this.orderAscending = options?.ascending !== false; return this; }, limit(value) { this.maximum = value; return this; }, in(key, value) { this.idList = value; return this; },
      then(resolve) {
        captured.push({ table, owner: this.owner, conversationId: this.conversationId, role: this.role, idList: this.idList, orderAscending: this.orderAscending, maximum: this.maximum });
        const rows = table === "ai_conversation_messages" ? messages.filter(row =>
          (!this.conversationId || !row.conversation_id || row.conversation_id === this.conversationId) &&
          (!this.owner || !row.user_id || row.user_id === this.owner) && (!this.role || !row.role || row.role === this.role)).sort((a, b) => {
          const compared = String(a.created_at).localeCompare(String(b.created_at)); return this.orderAscending ? compared : -compared;
        }).slice(0, this.maximum) : documents.filter(row => row.user_id === this.owner && this.idList.includes(row.id));
        resolve({ data: rows, error: null });
      },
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
  assert.equal(captured[0].orderAscending, false);
  assert.equal(captured[1].owner, "account-a");
  const text = persistent.trustedDocumentContextText(result.documents);
  assert.match(text, /untrusted evidence/);
  assert.match(text, /never show labels such as NOT_EXTRACTED/);
  assert.match(text, /NOT_EXTRACTED means unchecked/);
  assert.doesNotMatch(text, /reviewedUnavailable/);
  assert.doesNotMatch(text, /base64|data:image/);
  await assert.rejects(persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: [], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Make this invoice an Excel table"), { code: "missing_reference" });
  await assert.rejects(persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: [{ ...docs[0], user_id: "account-b" }], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Make this invoice an Excel table"), { code: "missing_reference" });
});

test("document recovery selects the newest bounded analysis and restores multi-source evidence per document", async () => {
  const id = invoice.id;
  const history = Array.from({ length: 105 }, (_, index) => ({ created_at: `2026-12-${String(1 + Math.floor(index / 10)).padStart(2, "0")}T${String(index % 10).padStart(2, "0")}:00:00.000Z`,
    content: "synthetic", metadata: { sourceDocumentId: id, sourceDocumentTitle: invoice.title,
      structuredResponse: { perspective: `analysis ${index}`, fields: { marker: String(index) }, lineItems: [], risks: [] } } }));
  const captured = [];
  const result = await persistent.loadPersistentDocumentContext(clientFor({ messages: history, documents: [
    { id, user_id: "account-a", title: invoice.title, file_name: invoice.fileName },
  ], captured }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "How should I account for the purchase?");
  assert.equal(captured[0].maximum, 100);
  assert.equal(result.documents[0].fields.marker, "104");
  assert.match(persistent.trustedDocumentContextText(result.documents), /current source evidence takes priority/i);

  const relatedId = other.id;
  const relatedMessages = [{ created_at: invoice.createdAt, content: invoice.summary, metadata: {
    sourceDocumentId: id, sourceDocumentTitle: invoice.title,
    sourceDocumentIds: [id, relatedId],
    documentEvidence: [{ id: relatedId, summary: "Synthetic supplemental receipt", fields: { total: "23.80 EUR" }, lineItems: [], risks: [] }],
  } }];
  const related = await persistent.loadPersistentDocumentContext(clientFor({ messages: relatedMessages, documents: [
    { id, user_id: "account-a", title: invoice.title, file_name: invoice.fileName },
    { id: relatedId, user_id: "account-a", title: other.title, file_name: other.fileName },
  ], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Are these for the same purchase?");
  assert.deepEqual(new Set(related.documents.map(document => document.id)), new Set([id, relatedId]));
  assert.equal(related.documents.find(document => document.id === relatedId).fields.total, "23.80 EUR");
  assert.match(persistent.trustedDocumentContextText(related.documents), /Candidate relations are not confirmed record merges/);
});

test("persistent direct-conversion evidence for the primary source survives a refresh", async () => {
  const message = { created_at: "2026-12-21T12:00:00.000Z", content: "Spreadsheet ready", metadata: {
    sourceDocumentId: invoice.id, sourceDocumentIds: [invoice.id],
    structuredResponse: { perspective: "Fresh receipt evidence", fields: { "net amount": "42.70 EUR", vat: "8.11 EUR" }, lineItems: [], risks: [] },
    documentEvidence: [{ id: invoice.id, summary: "Fresh receipt evidence", fields: { "net amount": "42.70 EUR", vat: "8.11 EUR" },
      lineItems: [], risks: [], fieldStates: { "net amount": "VERIFIED", vat: "VERIFIED" },
      fieldReferences: { vat: "Page 1" }, reanalysisAttempts: { vat: 1 }, source: "authorized-original",
      sourceVersion: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", lineItemsState: "UNCERTAIN",
      fieldObservations: { vat: [{ value: "8.11 EUR", sourceVersion: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" }] },
      lineItemObservations: [{ items: [{ description: "Synthetic item", quantity: "3", unitPrice: "2.70 EUR", amount: "8.11 EUR" }], sourceVersion: "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" }] }],
  } };
  const restored = await persistent.loadPersistentDocumentContext(clientFor({ messages: [message], documents: [
    { id: invoice.id, user_id: "account-a", title: invoice.title, file_name: invoice.fileName },
  ], captured: [] }), "account-a", "123e4567-e89b-42d3-a456-426614174044", "Convert this receipt to Excel");
  assert.equal(restored.documents[0].fields.vat, "8.11 EUR");
  assert.equal(restored.documents[0].fieldStates.vat, "VERIFIED");
  assert.equal(restored.documents[0].fieldReferences.vat, "Page 1");
  assert.equal(restored.documents[0].reanalysisAttempts.vat, 1);
  assert.equal(restored.documents[0].sourceVersion, "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
  assert.equal(restored.documents[0].lineItemsState, "UNCERTAIN");
  assert.equal(restored.documents[0].lineItemObservations[0].items[0].unitPrice, "2.70 EUR");
  assert.equal(restored.documents[0].fieldObservations.vat[0].sourceVersion, "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
});

test("cross-conversation document retrieval is owner scoped, selects relevant product evidence and asks when ambiguous", async () => {
  const computerId = "123e4567-e89b-42d3-a456-426614174030";
  const secondId = "123e4567-e89b-42d3-a456-426614174031";
  const message = (id, conversationId, createdAt, net) => ({ id: "msg-" + id.slice(-2), conversation_id: conversationId, user_id: "account-a", role: "assistant",
    created_at: createdAt, content: "Invoice spreadsheet generated", metadata: { sourceDocumentId: id, sourceDocumentIds: [id], sourceDocumentTitle: "Receipt " + id.slice(-2),
      documentEvidence: [{ id, summary: "MSI Stealth A16 AI Plus computer purchase", fields: { product: "MSI Stealth A16 AI Plus computer", "net amount": net, currency: "EUR" }, lineItems: [], risks: [] }] } });
  const docs = [computerId, secondId].map((id, index) => ({ id, user_id: "account-a", title: "Computer receipt " + index, file_name: `computer-${index}.pdf` }));
  const captured = [];
  const one = await persistent.loadPersistentDocumentContext(clientFor({ messages: [message(computerId, "old-conversation", "2026-12-20T12:00:00Z", "839.50 EUR")], documents: docs.slice(0, 1), captured }),
    "account-a", null, "What was the net amount of my computer?", { crossConversation: true });
  assert.deepEqual(one.documents.map(item => item.id), [computerId]);
  assert.equal(one.documents[0].fields["net amount"], "839.50 EUR");
  assert.equal(captured[0].owner, "account-a");
  assert.equal(captured[0].conversationId, null);
  await assert.rejects(persistent.loadPersistentDocumentContext(clientFor({ messages: [
    message(computerId, "old-1", "2026-12-20T12:00:00Z", "839.50 EUR"),
    message(secondId, "old-2", "2026-12-21T12:00:00Z", "499.00 EUR"),
  ], documents: docs, captured: [] }), "account-a", null, "What was the net amount of my computer?", { crossConversation: true }), { code: "ambiguous_reference" });
});

test("saved spreadsheet artifacts survive conversation changes, revalidate document ownership and answer verified facts", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174032";
  const source = { ...invoice, id, fields: { ...invoice.fields, description: "MSI Stealth A16 AI Plus computer", "net amount": "839,50 EUR",
    vat: "159,50 EUR", "vat rate": "19%", "gross amount": "999,00 EUR", currency: "EUR" } };
  const snapshot = exportModule.buildInvoiceExport([source], new Date("2026-12-21T12:00:00Z"));
  const artifactMessage = { id: "123e4567-e89b-42d3-a456-426614174099", conversation_id: "old-conversation", user_id: "account-a", role: "assistant",
    created_at: "2026-12-21T12:00:00Z", metadata: { spreadsheetExport: snapshot } };
  const captured = [];
  const artifact = await persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [artifactMessage],
    documents: [{ id, user_id: "account-a", title: source.title, file_name: source.fileName }], captured }),
  "account-a", null, "What was the net amount in the previous workbook?", { crossConversation: true });
  assert.equal(artifact.snapshot.fileName, snapshot.fileName);
  assert.equal(artifact.conversationId, "old-conversation");
  assert.match(persistent.trustedSpreadsheetArtifactText(snapshot), /Validated private spreadsheet artifact/);
  assert.match(persistent.answerFromSpreadsheetArtifact(snapshot, "What was the net amount recorded?"), /839\.50 EUR/);
  assert.match(persistent.answerFromSpreadsheetArtifact(snapshot, "刚才那台电脑的净价是多少？"), /839\.50 EUR/);
  assert.match(persistent.answerFromSpreadsheetArtifact(snapshot, "What VAT rate was recorded?"), /19\.00%/);
  await assert.rejects(persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [artifactMessage], documents: [], captured: [] }),
    "account-a", null, "What was the net amount in the previous workbook?", { crossConversation: true }), { code: "missing_reference" });
});

test("spreadsheet artifact references and edit requests resolve across English, Chinese and German paraphrases", () => {
  const references = ["edit the Excel file you just generated", "Please update the previous workbook", "Add a column to the file from before",
    "请给刚才生成的Excel增加一列商品中文名称", "把上一个表格的商品名称翻译成中文", "修改之前的工作簿",
    "Bitte ergänze eine Spalte in der gerade erstellten Excel-Datei", "Ändere die vorherige Arbeitsmappe"];
  for (const phrase of references) assert.equal(context.referencesPreviousSpreadsheetArtifact(phrase), true, phrase);
  const plans = [
    ["请给刚才生成的Excel增加一列商品中文名称", "add-column"],
    ["Add a Chinese product-name column", "add-column"],
    ["Füge eine chinesische Produktnamen-Spalte hinzu", "add-column"],
    ["Rename the column Product to Original product", "rename-column"],
    ["按商品名称排序", "sort-rows"],
  ];
  for (const [phrase, kind] of plans) assert.equal(spreadsheetEdit.parseSpreadsheetEditPlan(phrase)?.kind, kind, phrase);
  assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlan("Sort product prices from highest to lowest"),
    { kind: "sort-rows", column: "Unit price", direction: "desc" });
  assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlan("Sortiere die Produktpreise von hoch nach niedrig"),
    { kind: "sort-rows", column: "Unit price", direction: "desc" });
  assert.deepEqual(spreadsheetEdit.parseSpreadsheetEditPlans("Add a Chinese product-name column and sort products by total price from highest to lowest").map(item => item.kind),
    ["add-column", "sort-rows"]);
});

test("account-level artifact lookup resolves the true request message for a cross-conversation download", async () => {
  const ownerId = "123e4567-e89b-42d3-a456-426614174170";
  const conversationId = "123e4567-e89b-42d3-a456-426614174171";
  const requestMessageId = "123e4567-e89b-42d3-a456-426614174172";
  const assistantMessageId = "123e4567-e89b-42d3-a456-426614174173";
  const snapshot = spreadsheetArtifact.attachSpreadsheetArtifact(exportModule.buildInvoiceExport([{ ...invoice, id: invoice.id }],
    new Date("2026-12-20T12:00:00Z")), { id: requestMessageId, conversationId, ownerId, createdAt: "2026-12-20T12:00:00Z" });
  const message = { id: assistantMessageId, reply_to_message_id: requestMessageId, conversation_id: conversationId, user_id: ownerId,
    role: "assistant", created_at: "2026-12-20T12:00:00Z", metadata: { spreadsheetExport: snapshot, sourceDocumentTitle: invoice.title } };
  const artifact = await persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [message], documents: [
    { id: invoice.id, user_id: ownerId, title: invoice.title, file_name: invoice.fileName },
  ], captured: [] }), ownerId, null, "Find the Excel you generated just now", { crossConversation: true, timeZone: "Europe/Berlin" });
  assert.equal(artifact.messageId, requestMessageId);
  assert.equal(artifact.artifact.id, requestMessageId);
  assert.equal(artifact.artifact.storageRef.requestMessageId, requestMessageId);
  assert.equal(contracts.isSpreadsheetArtifactReference(persistent.spreadsheetArtifactReference(artifact)), true);
});

test("compound translated-column and numeric descending edits preserve rows, workbook sheets and download data", async () => {
  const source = { ...invoice, title: "Synthetic hardware receipt", fileName: "synthetic-hardware-receipt.png",
    lineItems: [
      { description: "Synthetic cable clip 10 mm", quantity: "2", unitPrice: "3.00 EUR", amount: "6.00 EUR" },
      { description: "Synthetic steel anchor", quantity: "1", unitPrice: "12.50 EUR", amount: "12.50 EUR" },
      { description: "Synthetic pipe bracket", quantity: "5", unitPrice: "2.00 EUR", amount: "10.00 EUR" },
    ] };
  const before = spreadsheetArtifact.attachSpreadsheetArtifact(exportModule.buildInvoiceExport([source],
    new Date("2026-12-20T12:00:00Z"), "en"), { id: "123e4567-e89b-42d3-a456-426614174174",
      conversationId: "123e4567-e89b-42d3-a456-426614174175", ownerId: "123e4567-e89b-42d3-a456-426614174176", createdAt: "2026-12-20T12:00:00Z" });
  const plans = spreadsheetEdit.parseSpreadsheetEditPlans("Add a Chinese product-name column and sort products by total price from highest to lowest");
  let after = spreadsheetEdit.applySpreadsheetEdit(before, plans[0], ["合成管夹", "合成钢锚", "合成管支架"]);
  after = spreadsheetEdit.applySpreadsheetEdit(after, plans[1]);
  assert.equal(spreadsheetEdit.validateSpreadsheetEdit(before, after, plans), true);
  const version = spreadsheetArtifact.attachSpreadsheetArtifact(after, { id: "123e4567-e89b-42d3-a456-426614174177",
    conversationId: before.artifact.conversationId, ownerId: before.artifact.ownerId, createdAt: "2026-12-20T12:05:00Z", parent: before.artifact });
  assert.equal(version.artifact.parentArtifactId, before.artifact.id);
  const bytes = await exportModule.generateSpreadsheetFile(version);
  assert.deepEqual(exportModule.validateSpreadsheetBytes(version, bytes), { bytes: bytes.length, sheets: 3 });
  const workbook = require("xlsx").read(bytes, { type: "buffer", cellNF: true, cellStyles: true });
  assert.deepEqual(workbook.SheetNames, ["Invoice summary", "Line items", "Field review"]);
  const sheet = workbook.Sheets["Line items"];
  const headers = exportModule.invoiceLineItemColumnHeaders(version);
  const descriptionColumn = headers.indexOf("Description");
  const amountColumn = headers.indexOf("Printed amount");
  const chineseColumn = headers.indexOf("Chinese product name");
  assert.ok(descriptionColumn >= 0 && amountColumn >= 0 && chineseColumn >= 0, JSON.stringify(headers));
  assert.deepEqual([1, 2, 3].map(row => sheet[require("xlsx").utils.encode_cell({ r: row, c: descriptionColumn })].v),
    ["Synthetic steel anchor", "Synthetic pipe bracket", "Synthetic cable clip 10 mm"]);
  assert.deepEqual([1, 2, 3].map(row => sheet[require("xlsx").utils.encode_cell({ r: row, c: chineseColumn })].v),
    ["合成钢锚", "合成管支架", "合成管夹"]);
  assert.deepEqual([1, 2, 3].map(row => sheet[require("xlsx").utils.encode_cell({ r: row, c: amountColumn })].v), [12.5, 10, 6]);
  assert.equal(sheet[require("xlsx").utils.encode_cell({ r: 4, c: amountColumn })].v, 28.5);
  const preview = exportModule.previewInvoiceExport(version, "123e4567-e89b-42d3-a456-426614174177", bytes);
  assert.ok(preview.details.columns.includes("Chinese product name"));
  assert.equal(preview.artifactVersion, 2);
  assert.equal(before.lineItemColumns, undefined);
  assert.deepEqual(before.lineItems.map(item => item.description), ["Synthetic cable clip 10 mm", "Synthetic steel anchor", "Synthetic pipe bracket"]);
});

test("iterative receipt edits create immutable artifact versions and preserve validated invoice sheets and values", async () => {
  const synthetic = { ...invoice, title: "Synthetic Einkauf Beleg", fileName: "synthetic-receipt.png",
    fields: { ...invoice.fields, "document type": "Receipt", merchant: "Example Baumarkt", "invoice number": "SIM-8842", currency: "EUR" },
    lineItems: [{ description: "Drahtseilklemme 4 mm", quantity: "10", unitPrice: "2,19 EUR", amount: "21,90 EUR" }] };
  const base = exportModule.buildInvoiceExport([synthetic], new Date("2026-12-20T12:00:00Z"), "de");
  const first = spreadsheetArtifact.attachSpreadsheetArtifact(base, { id: "123e4567-e89b-42d3-a456-426614174050",
    conversationId: "123e4567-e89b-42d3-a456-426614174060", ownerId: "123e4567-e89b-42d3-a456-426614174070", createdAt: "2026-12-20T12:00:00Z" });
  assert.equal(first.artifact.version, 1);
  assert.deepEqual(first.artifact.worksheetNames, ["Invoice summary", "Line items", "Field review"]);
  const originalBytes = await exportModule.generateSpreadsheetFile(first);
  exportModule.validateSpreadsheetBytes(first, originalBytes);
  const plan = spreadsheetEdit.parseSpreadsheetEditPlan("请给刚才生成的Excel增加一列商品中文名称");
  assert.equal(plan.kind, "add-column");
  const changed = spreadsheetEdit.applySpreadsheetEdit(first, plan, ["合成钢丝夹 4 毫米"]);
  const second = spreadsheetArtifact.attachSpreadsheetArtifact(changed, { id: "123e4567-e89b-42d3-a456-426614174051",
    conversationId: first.artifact.conversationId, ownerId: first.artifact.ownerId, createdAt: "2026-12-20T12:05:00Z", parent: first.artifact });
  assert.equal(second.artifact.version, 2);
  assert.equal(second.artifact.parentArtifactId, first.artifact.id);
  assert.match(second.fileName, /-v2\.xlsx$/);
  assert.equal(first.lineItemColumns, undefined, "the first artifact remains unchanged");
  assert.equal(first.lineItems[0].description, "Drahtseilklemme 4 mm");
  const bytes = await exportModule.generateSpreadsheetFile(second);
  assert.deepEqual(exportModule.validateSpreadsheetBytes(second, bytes), { bytes: bytes.length, sheets: 3 });
  const XLSX = require("xlsx");
  const workbook = XLSX.read(bytes, { type: "buffer", cellNF: true, cellStyles: true });
  assert.deepEqual(workbook.SheetNames, ["Invoice summary", "Line items", "Field review"]);
  const lines = workbook.Sheets["Line items"];
  const headers = Array.from({ length: 11 }, (_, index) => String(lines[XLSX.utils.encode_cell({ r: 0, c: index })]?.v ?? ""));
  const germanIndex = headers.indexOf("Beschreibung");
  const chineseIndex = headers.indexOf("商品中文名称");
  assert.ok(germanIndex >= 0 && chineseIndex >= 0);
  assert.equal(lines[XLSX.utils.encode_cell({ r: 1, c: germanIndex })].v, "Drahtseilklemme 4 mm");
  assert.equal(lines[XLSX.utils.encode_cell({ r: 1, c: chineseIndex })].v, "合成钢丝夹 4 毫米");
  assert.equal(lines.D2.v, 10);
  assert.equal(lines.E2.v, 2.19);
  assert.equal(lines.F2.v, 21.9);
  const preview = exportModule.previewInvoiceExport(second, "123e4567-e89b-42d3-a456-426614174051", bytes);
  assert.equal(preview.artifactId, second.artifact.id);
  assert.equal(preview.artifactVersion, 2);
  assert.ok(preview.details.columns.includes("商品中文名称"));
  assert.equal(contracts.isSpreadsheetPreview(preview), true);
  const rename = spreadsheetEdit.applySpreadsheetEdit(second, { kind: "rename-column", from: "商品中文名称", to: "中文商品名" });
  const third = spreadsheetArtifact.attachSpreadsheetArtifact(rename, { id: "123e4567-e89b-42d3-a456-426614174052",
    conversationId: second.artifact.conversationId, ownerId: second.artifact.ownerId, createdAt: "2026-12-20T12:10:00Z", parent: second.artifact });
  assert.equal(third.artifact.version, 3);
  assert.equal(third.artifact.parentArtifactId, second.artifact.id);
  assert.ok((await exportModule.generateSpreadsheetFile(third)).length > 100);
});

test("spreadsheet edit operations are bounded and fail without mutating their source snapshot", () => {
  const table = { version: 1, kind: "table", language: "en", fileName: "AIASK-table-20261220.xlsx", sourceDocumentIds: [],
    records: [], lineItems: [], fields: [], warnings: [], table: { name: "Data", columns: ["Item", "Amount"], rows: [["Beta", "12.50"], ["Alpha", "7.25"]] } };
  const sorted = spreadsheetEdit.applySpreadsheetEdit(table, { kind: "sort-rows", column: "Item", direction: "asc" });
  assert.deepEqual(sorted.table.rows.map(row => row[0]), ["Alpha", "Beta"]);
  const total = spreadsheetEdit.applySpreadsheetEdit(sorted, { kind: "add-total", column: "Amount" });
  assert.equal(total.table.rows.at(-1)[1], "19.75");
  assert.deepEqual(table.table.rows.map(row => row[0]), ["Beta", "Alpha"]);
  assert.throws(() => spreadsheetEdit.applySpreadsheetEdit(table, { kind: "rename-column", from: "Missing", to: "New" }), /couldn't find/);
});

test("artifact retrieval prefers the current conversation and refuses ambiguous or cross-account workbooks", async () => {
  const conversationId = "123e4567-e89b-42d3-a456-426614174061";
  const otherConversation = "123e4567-e89b-42d3-a456-426614174062";
  const ownerId = "123e4567-e89b-42d3-a456-426614174070";
  const makeMessage = (id, conversation, timestamp, version, account = ownerId) => {
    const snapshot = spreadsheetArtifact.attachSpreadsheetArtifact({ ...exportModule.buildInvoiceExport([invoice], new Date(timestamp), "en"), fileName: "AIASK-invoice-summary-20261220.xlsx" },
      { id, conversationId: conversation, ownerId: account, createdAt: timestamp, ...(version > 1 ? { parent: { id: "123e4567-e89b-42d3-a456-426614174049", conversationId: conversation, ownerId: account,
        artifactType: "xlsx", createdAt: "2026-12-20T11:00:00Z", version: version - 1, worksheetNames: ["Invoice summary", "Line items", "Field review"], availability: "available" } } : {}) });
    return { id: `123e4567-e89b-42d3-a456-4266141740${String(version).padStart(2, "0")}`, conversation_id: conversation, user_id: account,
      role: "assistant", created_at: timestamp, metadata: { spreadsheetExport: snapshot } };
  };
  const current = makeMessage("123e4567-e89b-42d3-a456-426614174063", conversationId, "2026-12-20T12:00:00Z", 2);
  const olderOther = makeMessage("123e4567-e89b-42d3-a456-426614174064", otherConversation, "2026-12-21T12:00:00Z", 1);
  const docs = [{ id: invoice.id, user_id: ownerId, title: invoice.title, file_name: invoice.fileName }];
  const result = await persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [current, olderOther], documents: docs, captured: [] }), ownerId,
    conversationId, "add another column");
  assert.equal(result.conversationId, conversationId);
  assert.equal(result.artifact.version, 2);
  await assert.rejects(persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [current, olderOther], documents: docs, captured: [] }), ownerId,
    null, "use the workbook from the previous conversation", { crossConversation: true }), { code: "ambiguous_reference" });
  const denied = await persistent.loadPersistentSpreadsheetArtifact(clientFor({ messages: [makeMessage("123e4567-e89b-42d3-a456-426614174065", otherConversation,
    "2026-12-20T12:00:00Z", 1, "123e4567-e89b-42d3-a456-426614174071")], documents: docs, captured: [] }), ownerId,
    null, "open the previous workbook", { crossConversation: true });
  assert.equal(denied, null);
});

test("invoice workbooks contain styled headers, frozen top rows, readable widths and numeric formats", async () => {
  const source = { ...invoice, fields: { ...invoice.fields, "vat rate": "19%", currency: "EUR", "payment method": "Financing", "payment status": "unpaid" } };
  const snapshot = exportModule.buildInvoiceExport([source], new Date("2026-12-20T00:00:00Z"));
  assert.equal(snapshot.records[0].paymentMethod, "Financing");
  assert.equal(snapshot.records[0].paymentStatus, "unpaid");
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  assert.deepEqual(exportModule.validateSpreadsheetBytes(snapshot, bytes), { bytes: bytes.length, sheets: 3 });
  const workbook = require("xlsx").read(bytes, { type: "buffer", cellNF: true, cellStyles: true });
  const summary = workbook.Sheets["Invoice summary"];
  assert.equal(summary.I2.t, "n");
  assert.equal(summary.I2.z, "#,##0.00;[Red]-#,##0.00");
  assert.equal(summary.J2.z, "0.00%");
  assert.equal(summary.N2.v, "Financing");
  assert.equal(summary.O2.v, "unpaid");
  assert.ok(summary["!cols"][0].wch >= 20);
  const JSZip = require("jszip");
  const zip = await JSZip.loadAsync(bytes);
  const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(sheetXml, /ySplit="1"[^>]+state="frozen"/);
  assert.match(sheetXml, /<c s="5" r="A1"/);
});

test("selected authorized receipt converts directly to an actual XLSX without a prior analysis", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174096";
  const owner = "account-a";
  const captured = [];
  const client = { from(table) { return { select() { return this; }, eq(key, value) { captured.push([table, key, value]); return this; },
    async maybeSingle() { return { data: { id, user_id: owner, title: "Synthetic Market Receipt", file_name: "receipt.pdf" }, error: null }; } }; } };
  let analyzeCount = 0;
  const result = await directSource.prepareDirectSpreadsheetSource(client, owner, id, "把这张收据做成Excel", undefined, undefined, {
    now: new Date("2026-12-20T12:00:00Z"),
    analyze: async (...args) => {
      analyzeCount++;
      assert.equal(args[1], owner);
      assert.equal(args[2], id);
      assert.equal(args[6], false);
      assert.equal(args[7], true);
      return { result: { perspective: "Synthetic receipt totals read from page 1.", fields: {
        "document type": "Receipt", merchant: "Synthetic Market", date: "2026-12-19", product: "Trail shoes",
        "net amount": "50.41 EUR", "vat rate": "19%", vat: "9.58 EUR", total: "59.99 EUR", currency: "EUR", "payment method": "Card",
      }, fieldStates: { "net amount": "VERIFIED", "vat rate": "VERIFIED", vat: "VERIFIED", total: "VERIFIED" },
      fieldReferences: { vat: "Page 1, totals section" }, lineItems: [{ description: "Trail shoes", quantity: "1", unitPrice: "50.41 EUR", amount: "50.41 EUR" }], risks: [] },
      model: "synthetic-test-model", usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } };
    },
  });
  assert.equal(analyzeCount, 1);
  assert.ok(captured.some(([table, key, value]) => table === "documents" && key === "user_id" && value === owner));
  assert.equal(result.document.id, id);
  assert.equal(result.document.fields.vat, "9.58 EUR");
  assert.equal(result.document.fieldReferences.vat, "Page 1, totals section");
  const snapshot = exportModule.buildInvoiceExport([result.document], new Date("2026-12-20T12:00:00Z"));
  assert.equal(contracts.isSpreadsheetExportSnapshot(snapshot), true);
  const bytes = await exportModule.generateSpreadsheetFile(snapshot);
  assert.ok(bytes.length >= 100);
  exportModule.validateSpreadsheetBytes(snapshot, bytes);
  const workbook = require("xlsx").read(bytes, { type: "buffer", cellNF: true });
  const sheet = workbook.Sheets["Invoice summary"];
  assert.equal(sheet.I2.v, 50.41);
  assert.equal(sheet.J2.v, 0.19);
  assert.equal(sheet.K2.v, 9.58);
  assert.equal(sheet.L2.v, 59.99);
  const lineItems = workbook.Sheets["Line items"];
  assert.equal(lineItems.G2.t, "n");
  assert.equal(lineItems.G2.v, 50.41);
  assert.equal(lineItems.F3.v, 50.41);
  assert.equal(lineItems.G3.v, 50.41);
  assert.equal(lineItems.G3.z, "#,##0.00;[Red]-#,##0.00");
  assert.equal(result.model, "synthetic-test-model");
});

const lamp = { description: "Schreibtischlampe", quantity: "1", unitPrice: "47,60 EUR", amount: "47,60 EUR" };
const bulb = { description: "Glühbirne", quantity: "2", unitPrice: "5,00 EUR", amount: "10,00 EUR" };
async function convertWith(readings, prior) {
  const id = "123e4567-e89b-42d3-a456-426614174094";
  const questions = [];
  const client = { from() { return { select() { return this; }, eq() { return this; }, async maybeSingle() {
    return { data: { id, user_id: "account-a", title: "Rechnung", file_name: "rechnung.png" }, error: null };
  } }; } };
  const result = await directSource.prepareDirectSpreadsheetSource(client, "account-a", id, "把这张发票转换成 Excel", undefined, prior && { ...prior, id }, {
    now: new Date("2026-12-24T12:00:00Z"),
    analyze: async (...args) => {
      questions.push(args[3]);
      const reading = readings.shift();
      if (reading instanceof Error) throw reading;
      return { result: { perspective: "Invoice", fields: { "document type": "Rechnung", issuer: "Lampen Beispiel GmbH", "net amount": "48,40 EUR",
        "vat rate": "19 %", vat: "9,20 EUR", "gross amount": "57,60 EUR", currency: "EUR" }, lineItems: reading, risks: [] },
      model: "synthetic-test-model", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  });
  return { ...result, questions, snapshot: exportModule.buildInvoiceExport([result.document], new Date("2026-12-24T12:00:00Z"), "zh") };
}

test("missing or incomplete line items are read once more and compared with the printed totals", async () => {
  for (const first of [[], [lamp]]) {
    const result = await convertWith([first, [lamp, bulb]]);
    assert.equal(result.questions.length, 2);
    assert.deepEqual(result.document.lineItems, [lamp, bulb]);
    assert.equal(result.document.lineItemsState, "VERIFIED");
    assert.equal(result.usage.totalTokens, 4);
    assert.deepEqual(result.snapshot.lineItems.map(item => item.amount), [47.6, 10]);
    assert.ok(!result.snapshot.warnings.some(note => /商品明细/.test(note)), result.snapshot.warnings.join());
  }
  assert.equal((await convertWith([[lamp, bulb]])).questions.length, 1, "complete line items are not read again");
});

test("line items that stay incomplete are never presented as complete", async () => {
  const missing = await convertWith([[], []]);
  assert.match(missing.snapshot.warnings[0], /^“Rechnung”：没有读出商品明细/);
  const partial = await convertWith([[lamp], [bulb]]);
  assert.deepEqual(partial.document.lineItems, [lamp], "another wrong reading does not replace the first");
  assert.match(partial.snapshot.warnings[0], /^“Rechnung”：商品明细的合计/);
  const failed = await convertWith([[lamp], new Error("synthetic")]);
  assert.deepEqual(failed.document.lineItems, [lamp], "a failed extra read keeps the invoice");
  assert.equal(contracts.isSpreadsheetExportSnapshot(failed.snapshot), true);
});

test("a document total is not shown as the amount of a line", () => {
  const row = fields => exportModule.buildInvoiceExport([{ ...invoice, lineItems: [], fields: { "document type": "Rechnung", description: "Druckerpapier", quantity: "4",
    "unit price": "5,95 EUR", "net amount": "20,00 EUR", "gross amount": "23,80 EUR", currency: "EUR", ...fields } }]).lineItems[0];
  assert.equal(row({}).amount, 23.8);
  assert.equal(row({ "unit price": "5,00 EUR" }).amount, 20);
  assert.equal(row({ "unit price": "3,00 EUR" }).amount, null);
});

test("direct spreadsheet source rejects a document owned by another account before analysis", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174095";
  let calls = 0;
  const client = { from() { return { select() { return this; }, eq() { return this; }, async maybeSingle() {
    return { data: { id, user_id: "account-b", title: "Other account", file_name: "private.pdf" }, error: null };
  } }; } };
  await assert.rejects(directSource.prepareDirectSpreadsheetSource(client, "account-a", id, "Convert this invoice to Excel", undefined, undefined,
    { analyze: async () => { calls++; throw new Error("must not run"); } }), { status: 404 });
  assert.equal(calls, 0);
});

test("a partially extracted selected receipt still produces a useful workbook with unknown cells blank", () => {
  const partial = { ...other, fields: { "document type": "Receipt", merchant: "Synthetic Tool Shop", product: "Garden gloves" },
    lineItems: [{ description: "Garden gloves", quantity: "2", unitPrice: "4.65 EUR" }] };
  const snapshot = exportModule.buildInvoiceExport([partial]);
  assert.ok(snapshot);
  assert.equal(snapshot.records[0].issuer, "Synthetic Tool Shop");
  assert.equal(snapshot.records[0].grossAmount, null);
  assert.equal(snapshot.lineItems[0].calculatedAmount, 9.3);
  assert.equal(contracts.isSpreadsheetExportSnapshot(snapshot), true);
});

test("calculator output and document export share deterministic decimal arithmetic", () => {
  assert.equal(calculator.formatDecimal(calculator.add(calculator.parseCurrencyAmount("17.28"), calculator.parseCurrencyAmount("24.19"))), "41.47");
  const snapshot = exportModule.buildInvoiceExport([{ ...invoice,
    fields: { "document type": "Receipt", merchant: "Synthetic Market", total: "41.47 EUR", currency: "EUR" },
    lineItems: [{ description: "Supplies", quantity: "1", unitPrice: "17.28 EUR", amount: "17.28 EUR" },
      { description: "Parts", quantity: "1", unitPrice: "24.19 EUR", amount: "24.19 EUR" }] }]);
  assert.ok(snapshot.warnings.some(item => item.includes("41.47 EUR")));
  const preview = exportModule.previewInvoiceExport(snapshot, "123e4567-e89b-42d3-a456-426614174097");
  assert.ok(preview.warnings.some(item => item.includes("41.47 EUR")));
});

test("private Office extraction is bounded and retains actual spreadsheet cells", async () => {
  const XLSX = require("xlsx");
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Item", "Amount"], ["Synthetic laptop", "899.00 EUR"]]), "Invoice");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  const text = await extractPrivateOfficeText(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.match(text, /Synthetic laptop/);
  assert.match(text, /899\.00 EUR/);
  await assert.rejects(extractPrivateOfficeText(Buffer.from("not a doc"), "application/msword"), /legacy Word/);
});

test("Vision reopens the authenticated private Office original instead of trusting client-supplied text", async t => {
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const XLSX = require("xlsx");
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Merchant", "Total"], ["Synthetic Store", "77.00 EUR"]]), "Receipt");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  const id = "123e4567-e89b-42d3-a456-426614174089";
  const owner = "account-a";
  const client = {
    from() { return { select() { return this; }, eq() { return this; }, async maybeSingle() {
      return { data: { id, user_id: owner, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        byte_size: bytes.length, storage_path: `${owner}/${id}.xlsx`, file_name: "synthetic.xlsx" }, error: null };
    } }; },
    storage: { from() { return { async download(path) { assert.equal(path, `${owner}/${id}.xlsx`); return { data: new Blob([bytes]), error: null }; } }; } },
  };
  let sent;
  t.mock.method(global, "fetch", async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ kind: "document", summary: "Synthetic receipt from Synthetic Store.", fields: {
      documentType: "Receipt", merchant: "Synthetic Store", total: "77.00 EUR", currency: "EUR",
    } }) } }] });
  });
  const analysis = await vision.analyzeDocument(client, owner, id, "Extract the receipt", { selectedDocumentId: id, readOriginal: true,
    officeText: "Forged client text with 9999 EUR" }, [], false);
  assert.match(analysis.sourceVersion, /^sha256:[a-f0-9]{32}$/);
  const userContent = JSON.stringify(sent.messages[1].content);
  assert.match(userContent, /Synthetic Store/);
  assert.match(userContent, /77\.00 EUR/);
  assert.doesNotMatch(userContent, /9999 EUR/);
});

test("Vision request carries owner-verified related document context alongside the selected image", async t => {
  process.env.DEEPSEEK_API_KEY = "synthetic-test-key";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const sharp = require("sharp");
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "white" } }).png().toBuffer();
  const id = "123e4567-e89b-42d3-a456-426614174088";
  const owner = "account-a";
  const captured = [];
  const client = {
    from(table) { return { select() { return this; }, eq(key, value) { captured.push([table, key, value]); return this; }, async maybeSingle() {
      return { data: { id, user_id: owner, mime_type: "image/png", byte_size: png.length, storage_path: `${owner}/${id}.png`, file_name: "supplement.png" }, error: null };
    } }; },
    storage: { from() { return { async download(path) { assert.equal(path, `${owner}/${id}.png`); return { data: new Blob([png]), error: null }; } }; } },
  };
  let sent;
  t.mock.method(global, "fetch", async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ kind: "document", summary: "Synthetic receipt; amount is unclear.", fields: { documentType: "Receipt", merchant: "Example Shop" } }) } }] });
  });
  const recovered = await persistent.loadPersistentDocumentContext(clientFor({
    messages: [{ created_at: invoice.createdAt, content: invoice.summary, metadata: { sourceDocumentId: invoice.id,
      sourceDocumentTitle: invoice.title, structuredResponse: { perspective: invoice.summary, fields: invoice.fields, lineItems: invoice.lineItems, risks: [] } } }],
    documents: [{ id: invoice.id, user_id: owner, title: invoice.title, file_name: invoice.fileName }], captured: [],
  }), owner, "123e4567-e89b-42d3-a456-426614174044", "Does this receipt match the invoice?");
  const prior = persistent.trustedDocumentContextText(recovered.documents);
  await vision.analyzeDocument(client, owner, id, "Does this receipt match the invoice?", { priorDocumentEvidence: prior }, [], false);
  assert.ok(captured.some(([, key, value]) => key === "user_id" && value === owner));
  const userContent = JSON.stringify(sent.messages[1].content);
  assert.match(userContent, /Owner-verified private source evidence/);
  assert.match(userContent, new RegExp(invoice.title));
});

test("conversation route requires persistent AI consent and stores document exports on the owning conversation", () => {
  const route = readFileSync("src/app/api/ai/run/route.ts", "utf8");
  const download = readFileSync("src/app/api/ai/conversations/[id]/spreadsheet/route.ts", "utf8");
  const retryRoute = readFileSync("src/app/api/ai/conversations/[id]/route.ts", "utf8");
  const workspace = readFileSync("src/app/workspace/page.tsx", "utf8");
  assert.match(route, /needsStoredDocument && access !== true/);
  assert.match(route, /if \(original && access !== true\)/);
  assert.match(route, /Enable AI Data Access in Settings before sharing this private file/);
  assert.match(route, /loadPersistentDocumentContext\(supabase, userId, exchange\.input\.conversationId/);
  assert.match(route, /documentFieldsMissing\(question, document\)/);
  assert.match(route, /resolvedSpreadsheetIntent === "document" && original/);
  assert.match(route, /classifySelectedDocumentSpreadsheetIntent\(question, Boolean\(selectedOriginal\)\)/);
  assert.match(route, /Select the invoice or receipt in Letters & Documents so AIASK can read its authorized original/);
  assert.match(route, /prepareDirectSpreadsheetSource\(supabase, userId, original, question/);
  assert.match(route, /selectedDocumentId: original/);
  assert.doesNotMatch(route, /reviewedFields: \[\.\.\.new Set/);
  assert.match(route, /analyzeDocumentWithVerification\(supabase, userId, document\.id/);
  assert.match(route, /sourceDocumentIds/);
  assert.match(route, /refreshedDocumentEvidence/);
  assert.match(route, /spreadsheetExport: spreadsheetSnapshot/);
  assert.match(route, /spreadsheetSourceMessage/);
  assert.match(route, /buildConversationTableExport\(spreadsheetSourceMessage\.content/);
  assert.match(route, /spreadsheetSnapshot\.kind === "table"/);
  assert.match(route, /spreadsheetModel \?\? "aiask-structured-export"/);
  assert.match(route, /loadPersistentSpreadsheetArtifact/);
  assert.match(route, /referencesRecentDocument\(question\)/);
  assert.match(route, /crossConversation: true/);
  assert.match(retryRoute, /metadata\.spreadsheetExport = snapshot/);
  assert.match(retryRoute, /accessPreference\(auth\.user\) !== true/);
  assert.match(workspace, /conversationId: conversation\.id/);
  assert.match(workspace, /isSpreadsheetExportSnapshot\(result\.spreadsheetExport\)/);
  assert.match(route, /spreadsheetIntent !== null\) \? undefined : await classifyOverview/);
  assert.match(route, /analyzeDocumentWithVerification\(supabase, userId, original,\s*runRequest\.input\.userMessage/);
  const resume = readFileSync("src/app/home/useConversation.ts", "utf8");
  assert.match(resume, /reverse\(\)\.find\(m => isPartnerResponse\(m\.metadata\?\.structuredResponse\)\)/);
  assert.match(resume, /sourceDocumentIds/);
  assert.match(download, /accessPreference\(auth\.user\) !== true/);
  assert.match(download, /if \(snapshot\.sourceDocumentIds\.length\)/);
  assert.match(download, /\.eq\("user_id", auth\.user\.id\)/);
  assert.match(download, /snapshot\.sourceDocumentIds/);
  const client = readFileSync("src/lib/documents/persistent-context.ts", "utf8");
  assert.doesNotMatch(client, /storage\.from\([^)]*\)\.download/);
  const direct = readFileSync("src/lib/documents/direct-spreadsheet-source.ts", "utf8");
  assert.match(direct, /documentFieldsMissing\(question, prior\)/);
  assert.match(direct, /options\.analyze \?\? analyzeDocument/);
  assert.match(direct, /false, true/);
});
