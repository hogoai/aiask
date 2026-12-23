const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const XLSX = require("xlsx");
const original = Module._load;
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  return original.call(this, request, ...args);
};
const { replay } = require("../src/lib/ai/orchestrator/replay.ts");
const { createRequestTrace } = require("../src/lib/ai/orchestrator/trace.ts");
const { buildInvoiceExport, generateSpreadsheetFile, validateSpreadsheetBytes } = require("../src/lib/documents/invoice-export.ts");
const { executeSpreadsheetEdits } = require("../src/lib/documents/spreadsheet-edit.ts");
Module._load = original;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];
const fixture = JSON.parse(readFileSync("tests/fixtures/orchestrator-receipt.json", "utf8"));
const documentId = "123e4567-e89b-42d3-a456-426614174097";
const document = { ...fixture.document, id: documentId, fileName: "synthetic.png", createdAt: fixture.clock,
  exists: true, summary: "Synthetic purchase", risks: [], coverage: "Photo" };
const evidence = { sources: [{ kind: "document", id: documentId }], structuredData: document,
  authorization: "granted", retrieval: "ready", freshness: "saved", validation: "unverified", uncertainty: [], conflicts: [] };
const plan = { objective: "Convert and sort receipt", target: { kind: "document", id: documentId },
  operations: [{ kind: "sort-rows", column: "Printed amount", direction: "desc" }],
  requiredParameters: [], missingInformation: [], confirmation: "none", expectedOutcomes: ["xlsx", "descending_line_amount"] };

function adapter(overrides = {}) {
  return {
    retrieve: async () => evidence,
    plan: async () => plan,
    execute: async (bundle, proposal) => {
      const source = buildInvoiceExport([bundle.structuredData], new Date(fixture.clock), "en");
      assert.ok(source);
      const edited = await executeSpreadsheetEdits(source, proposal.operations, () => assert.fail("No translation requested"));
      return { snapshot: edited, bytes: await generateSpreadsheetFile(edited) };
    },
    verify: async (result, proposal) => {
      validateSpreadsheetBytes(result.snapshot, result.bytes);
      const workbook = XLSX.read(result.bytes, { type: "buffer" });
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets["Line items"], { header: 1 });
      const amount = rows[0].indexOf("Printed amount");
      const amounts = rows.slice(1, 3).map(row => row[amount]);
      assert.deepEqual(amounts, [14.8, 9]);
      assert.ok(proposal.expectedOutcomes.includes("descending_line_amount"));
      return { operations: [{ name: "sort-rows", status: "completed" }], validation: "passed",
        persistence: "not_required", completion: "completed" };
    },
    ...overrides,
  };
}

test("four replay layers isolate retrieval, model planning and deterministic workbook execution", async () => {
  for (const layer of [1, 2, 3, 4]) {
    const result = await replay(layer, { evidence, plan }, adapter());
    assert.equal(result.status, "passed", `Layer ${layer}: ${JSON.stringify(result)}`);
  }
  assert.equal((await replay(2, { evidence, plan }, adapter({ retrieve: async () => ({ ...evidence, retrieval: "failed" }) }))).stage, "retrieval");
  assert.equal((await replay(3, { evidence, plan }, adapter({ plan: async () => { throw Error("invalid plan"); } }))).stage, "planning");
  assert.equal((await replay(4, { evidence, plan }, adapter({ plan: async () => ({ ...plan, missingInformation: ["target workbook"] }) }))).status, "awaiting_clarification");
  assert.equal((await replay(2, { evidence, plan }, adapter({ retrieve: async () => ({ ...evidence, authorization: "denied" }) }))).status, "blocked");
});

test("fixture covers multilingual multi-turn cases and trace never emits private content", () => {
  assert.equal(fixture.scenarios.length, 10);
  assert.deepEqual(Object.keys(fixture.requests), ["zh", "en", "de"]);
  assert.equal(fixture.history.length, 3);
  const events = [];
  createRequestTrace("synthetic-request", event => events.push(event)).mark("evidence_selection", "passed", {
    sourceCount: 1, category: "document" });
  assert.equal(events[0].stage, "evidence_selection");
  assert.doesNotMatch(JSON.stringify(events), /Werkzeugmarkt|Schrauben|M6|23\.80/);
});
