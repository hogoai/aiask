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
Module._load = function (request, ...args) { return original.call(this, request, ...args); };
const calculator = require("../src/lib/tools/calculator.ts");
const documentContext = require("../src/lib/documents/conversation-context.ts");
Module._load = original;
require.extensions[".ts"] = loader;

const decimal = value => calculator.parseDecimal(value);
const formatted = value => calculator.formatDecimal(value);

test("fixed-point calculator adds decimal currency without binary drift", () => {
  assert.equal(formatted(calculator.add(decimal("0.10"), decimal("0.20"))), "0.30");
  assert.equal(formatted(calculator.add(decimal("12.90"), decimal("21.90"))), "34.80");
});

test("calculator multiplies quantity and unit price with currency rounding", () => {
  assert.equal(formatted(calculator.lineItemTotal(decimal("2.5"), decimal("3.99"))), "9.98");
  assert.equal(formatted(calculator.lineItemTotal(decimal("3"), decimal("1.235"))), "3.71");
});

test("calculator aggregates all printed receipt lines deterministically", () => {
  const amounts = ["8.45", "13.20", "4.17", "26.39"].map(decimal);
  assert.equal(formatted(calculator.roundCurrency(calculator.sum(amounts))), "52.21");
});

test("calculator reconciles net, VAT and gross exactly", () => {
  const result = calculator.reconcileNetVatGross(decimal("80.00"), decimal("15.20"), decimal("95.20"));
  assert.equal(formatted(result.expectedGross), "95.20");
  assert.equal(result.matches, true);
  assert.equal(result.matches && calculator.reconcileNetVatGross(decimal("80.00"), decimal("15.19"), decimal("95.20")).matches, false);
});

test("calculator rounds currency half away from zero", () => {
  assert.equal(formatted(calculator.roundCurrency(decimal("1.005"))), "1.01");
  assert.equal(formatted(calculator.roundCurrency(decimal("-1.005"))), "-1.01");
});

test("calculator preserves printed values and flags quantity discrepancies", () => {
  const result = calculator.validateFinancialValues({ lines: [{ quantity: "3", unitPrice: "4.20", printedAmount: "12.50" }] });
  assert.equal(formatted(result.lines[0].calculatedAmount), "12.60");
  assert.equal(formatted(result.lines[0].printedAmount), "12.50");
  assert.equal(result.lines[0].discrepancy, true);
});

test("calculator groups multiple VAT rates and tax-exempt goods", () => {
  const groups = calculator.calculateVatByRate([
    { amount: "20.00", ratePercent: "19" }, { amount: "10.00", ratePercent: "7%" }, { amount: "5.00", ratePercent: "0" },
  ]);
  assert.deepEqual(groups.map(item => [formatted(item.ratePercent), formatted(item.taxableAmount), formatted(item.taxAmount)]),
    [["19", "20.00", "3.80"], ["7", "10.00", "0.70"], ["0", "5.00", "0.00"]]);
});

test("calculator supports discounts, deposits and negative return entries", () => {
  const result = calculator.validateFinancialValues({ lines: [
    { quantity: "1", unitPrice: "50.00", printedAmount: "50.00" },
    { quantity: "1", unitPrice: "-5.00", printedAmount: "-5.00", adjustment: "return" },
  ], adjustments: [{ amount: "2.50", kind: "discount" }, { amount: "10", kind: "deposit" }] });
  assert.equal(formatted(result.printedLineTotal), "45.00");
  assert.equal(formatted(result.calculatedLineTotal), "32.50");
});

test("calculator rejects malformed inputs and bounded numeric overflow", () => {
  assert.equal(decimal("NaN"), null);
  assert.equal(decimal("12.3.4"), null);
  assert.equal(calculator.parseDecimal("1e100"), null);
  assert.equal(calculator.parseDecimal("1234567890123456789012345678901"), null);
});

test("calculator reports division by zero without producing a value", () => {
  assert.throws(() => calculator.divide(decimal("1"), decimal("0")), /Division by zero/);
});

test("calculator provides a bounded natural-language arithmetic result", () => {
  assert.equal(calculator.calculateArithmeticQuestion("What is 12.90 + 21.90?"), "34.80");
  assert.equal(calculator.calculateArithmeticQuestion("请计算 8.25 × 2"), "16.50");
  assert.equal(calculator.calculateArithmeticQuestion("What is 9 / 0?"), null);
  assert.equal(calculator.calculateArithmeticQuestion("Plan my week"), null);
});

test("document note textarea remains usable without horizontal overflow", () => {
  const component = readFileSync("src/app/documents/DocumentLibrary.tsx", "utf8");
  const css = readFileSync("src/app/documents/documents.css", "utf8");
  assert.ok(component.includes('id="document-note"') && component.includes("rows={5}"));
  assert.match(css, /#document-note\{[^}]*min-height:116px[^}]*max-height:320px[^}]*resize:vertical/);
  assert.match(css, /\.documents-capture-modal form\{[^}]*overflow-x:hidden/);
});

test("direct document spreadsheet routing outranks generic workbook creation only for a selected source", () => {
  assert.equal(documentContext.classifySelectedDocumentSpreadsheetIntent("Make an Excel workbook", true), "document");
  assert.equal(documentContext.classifySelectedDocumentSpreadsheetIntent("Create a blank expense workbook", true), "create");
  assert.equal(documentContext.classifySelectedDocumentSpreadsheetIntent("Make an Excel workbook", false), "create");
});
