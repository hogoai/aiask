// Manual, server-side only. Never print model content, file paths or private fields.
const { readFileSync, statSync } = require("node:fs");
const { extname } = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function loadAdapter() {
  const prior = Module._load;
  const loader = require.extensions[".ts"];
  require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, path);
  Module._load = function (request, ...args) {
    if (request === "server-only") return {};
    return prior.call(this, request, ...args);
  };
  try {
    return { ...require("../src/lib/documents/vision.ts"), ...require("../src/lib/documents/visual-source.ts") };
  } finally {
    Module._load = prior;
    require.extensions[".ts"] = loader;
  }
}

async function main() {
  const [flag, file, ocr, reference] = process.argv.slice(2);
  if (flag !== "--send-to-deepseek" || !file || !process.env.DEEPSEEK_API_KEY?.trim()) {
    console.error("Requires server DEEPSEEK_API_KEY and --send-to-deepseek FILE [OCR.txt REFERENCE.json]. No request sent.");
    process.exitCode = 2;
    return;
  }
  const mime = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".png": "image/png", ".pdf": "application/pdf" }[extname(file).toLowerCase()];
  if (!mime || statSync(file).size > 10 * 1024 * 1024 || (ocr && statSync(ocr).size > 96000)) throw new Error();
  const { analyzeParts, visualSource, DocumentError } = loadAdapter();
  const expected = reference ? JSON.parse(readFileSync(reference, "utf8")) : null;
  const question = "Identify this file. Extract its key facts and any required action.";
  const norm = s => String(s).toLowerCase().replace(/\s+/g, "");
  async function measure(mode, read) {
    const start = performance.now();
    const parts = await read();
    const ready = performance.now();
    try {
      const { result, usage, model } = await analyzeParts(parts, question);
      const scores = expected && Object.entries(expected).map(([field, value]) =>
        norm(result.fields[field] ?? "") === norm(value));
      console.log(JSON.stringify({ mode, model, preparationMs: Math.round(ready - start),
        providerMs: Math.round(performance.now() - ready), usage,
        matched: scores?.filter(Boolean).length, evaluated: scores?.length }));
    } catch (error) {
      console.error(mode, error instanceof DocumentError ? error.message : "Analysis unavailable.");
      process.exitCode = 1;
    }
  }
  await measure("vision", () => visualSource(readFileSync(file), mime, question));
  if (ocr) await measure("ocr-text", () => [{ label: "OCR", text: readFileSync(ocr, "utf8").slice(0, 24000) }]);
}

main().catch(() => { console.error("Check sample format, size and local configuration."); process.exitCode = 1; });
