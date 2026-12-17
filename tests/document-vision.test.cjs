const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { createCanvas, PDFDocument } = require("@napi-rs/canvas");
const sharp = require("sharp");
const loader = require.extensions[".ts"];
const original = Module._load;
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  return original.call(this, request, ...args);
};
const { visualSource } = require("../src/lib/documents/visual-source.ts");
const { analyzeDocument } = require("../src/lib/documents/vision.ts");
const { parseAIASKInput, PARTNER_ROLE_ID } = require("../src/lib/ai/contracts.ts");
Module._load = original;
require.extensions[".ts"] = loader;

const id = "123e4567-e89b-42d3-a456-426614174003";
function card(text, height = 400) {
  const canvas = createCanvas(400, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 400, height);
  ctx.fillStyle = "black";
  ctx.font = "24px sans-serif";
  text.split("\n").forEach((line, i) => ctx.fillText(line, 12, 50 + 45 * i));
  return canvas;
}

const receipt = card("star Tankstelle\n22.09.2026\nDiesel\n49.99 L\nEUR 2.519/L\nEUR 125.92\nAmerican Express", 1600);
test("synthetic German fuel receipt is tiled without losing its bottom edge", async () => {
  const parts = await visualSource(receipt.toBuffer("image/png"), "image/png", "");
  assert.equal(parts.length, 3);
  const metadata = await Promise.all(parts.map(p => sharp(p.jpeg).metadata()));
  assert.ok(metadata.every(m => m.width === 400 && m.format === "jpeg" && !m.exif));
  assert.ok(metadata.reduce((n, m) => n + m.height, 0) > 1600);
});

for (const [name, text, format] of [
  ["shopping receipt", "Store\nApples 3.40", "webp"],
  ["German letter", "Sehr geehrte Frau Beispiel", "jpeg"],
  ["phone scan", "Rotated scan", "jpeg"],
  ["handwritten note", "Note", "png"],
  ["ordinary photo", "Landscape", "png"],
  ["blurred copy", "Unclear", "jpeg"],
]) test("synthetic image transport: " + name, async () => {
  const canvas = card(text);
  const ctx = canvas.getContext("2d");
  if (name === "handwritten note") {
    ctx.beginPath(); ctx.moveTo(20, 200); ctx.bezierCurveTo(100, 25, 4, 250, 300, 180); ctx.stroke();
  }
  if (name === "ordinary photo") { ctx.fillStyle = "green"; ctx.fillRect(0, 0, 400, 400); }
  let source = sharp(canvas.toBuffer("image/png"));
  if (name === "phone scan") source = source.withMetadata({ orientation: 6 });
  if (name === "blurred copy") source = source.blur(10);
  const bytes = await source.toFormat(format).toBuffer();
  const [part] = await visualSource(bytes, "image/" + format, "");
  assert.equal((await sharp(part.jpeg).metadata()).format, "jpeg");
  await assert.rejects(visualSource(bytes, "image/gif", ""), { status: 415 });
});

test("scanned and native PDF pages use actual rendering, bounded coverage and page selection", async () => {
  const pdf = new PDFDocument();
  for (let n = 1; n <= 5; n++) {
    const page = pdf.beginPage(400, 400);
    if (n === 5) { page.font = "24px sans-serif"; page.fillText("Native text", 20, 40); }
    else page.drawImage(card("Scan " + n), 0, 0);
    pdf.endPage();
  }
  const bytes = pdf.close();
  const scans = await visualSource(bytes, "application/pdf", "");
  assert.equal(scans.length, 4);
  assert.equal(scans[3].label, "Page 4/5");
  assert.ok((await sharp(scans[0].jpeg).stats()).channels[0].min < 100);
  const [native] = await visualSource(bytes, "application/pdf", "第5页写了什么？");
  assert.match(native.text, /Native/);
  assert.ok(native.jpeg.length);
  await assert.rejects(visualSource(bytes, "application/pdf", "page 6"), { status: 422 });
});

test("explicit selection required, metadata alone never opts in", () => {
  const parse = context => parseAIASKInput({ partnerRole: PARTNER_ROLE_ID.knowledgePartner, userMessage: "Explain", context });
  assert.equal(parse({ readOriginal: true }).success, false);
  assert.equal(parse({ selectedDocumentId: id }).data.context.readOriginal, undefined);
  assert.equal(parse({ selectedDocumentId: id, readOriginal: true }).data.context.readOriginal, true);
});

test("mock RLS, storage and DeepSeek: original re-read, field validation, no private paths or OCR fallback", async t => {
  process.env.DEEPSEEK_API_KEY = "test-only";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  const data = new Blob([receipt.toBuffer("image/png")]);
  const row = { user_id: "owner", id, storage_path: "owner/" + id + ".png", mime_type: "image/png", byte_size: data.size };
  let reads = 0;
  const client = {
    from() { return this; }, select() { return this; }, eq() { return this; }, maybeSingle: () => ({ data: row }),
    storage: { from: () => ({ download: () => { reads++; return { data }; } }) },
  };
  let reject = false;
  const mock = t.mock.method(global, "fetch", async () => reject ? new Response("", { status: 400 }) :
    Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
      kind: "document", summary: "A receipt", fields: { amount: 12, payment: "card" }, uncertain: ["Unreadable amount"],
    }) } }] }));
  await assert.rejects(analyzeDocument(client, "other", id, "Explain"), { status: 404 });
  assert.equal(reads, 0);
  assert.equal(mock.mock.callCount(), 0);
  const { result } = await analyzeDocument(client, "owner", id, "Explain");
  assert.equal(result.fields.amount, "unknown");
  assert.equal(result.fields.payment, "card");
  assert.equal(result.hasSuggestion, false);
  await analyzeDocument(client, "owner", id, "支付方式？");
  assert.equal(reads, 2);
  const [url, options] = mock.mock.calls[1].arguments;
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.ok(!options.body.includes(row.storage_path));
  assert.doesNotMatch(options.body, /Tankstelle|American Express|125\.92/);
  const images = JSON.parse(options.body).messages[1].content.filter(p => p.type === "image_url");
  assert.equal(images.length, 3);
  assert.ok(images.every(p => p.image_url.detail === "high" && p.image_url.url.startsWith("data:image/jpeg;base64,")));
  reject = true;
  await assert.rejects(analyzeDocument(client, "owner", id, "Explain"), { status: 422 });
  assert.equal(mock.mock.callCount(), 3);
});
