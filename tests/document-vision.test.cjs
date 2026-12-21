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
const { analyzeDocument, analyzeParts } = require("../src/lib/documents/vision.ts");
const { runPartnerFollowUpWithOpenAI } = require("../src/lib/ai/openai.ts");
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
      kind: "document", summary: "A receipt", fields: { amount: 12, paymentMethod: "card", payment: "unsupported" }, uncertain: ["Unreadable amount"],
    }) } }] }));
  await assert.rejects(analyzeDocument(client, "other", id, "Explain"), { status: 404 });
  assert.equal(reads, 0);
  assert.equal(mock.mock.callCount(), 0);
  const { result } = await analyzeDocument(client, "owner", id, "Explain");
  assert.equal(result.fields.amount, undefined);
  assert.equal(result.fieldStates.amount, "NOT_EXTRACTED");
  assert.equal(result.fields["payment method"], "card");
  assert.equal(result.fields.payment, undefined);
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

function mockDeepSeek(t, replies) {
  process.env.DEEPSEEK_API_KEY = "TEST_SECRET_NOT_FOR_LOGS";
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  const logs = [];
  const requests = [];
  t.mock.method(console, "info", (...args) => logs.push(args));
  t.mock.method(global, "fetch", async (_, init) => {
    requests.push(JSON.parse(init.body));
    const reply = replies.shift();
    assert.ok(reply, "unexpected model call");
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { logs, requests };
}

function choice(content, finish_reason = "stop", generated = 50, reasoning = 0) {
  return {
    choices: [{ finish_reason, message: { content, reasoning_content: "NEVER_LOG_REASONING" } }],
    usage: { prompt_tokens: 100, completion_tokens: generated, total_tokens: generated + 100,
      completion_tokens_details: { reasoning_tokens: reasoning } },
  };
}

test("small JPEG with multiple subjects retries length once, counts both calls and logs only diagnostics", async t => {
  const canvas = card("Synthetic test");
  const ctx = canvas.getContext("2d");
  ctx.fillRect(20, 100, 50, 90);
  ctx.beginPath(); ctx.arc(230, 240, 40, 0, Math.PI * 2); ctx.fill();
  const jpeg = canvas.toBuffer("image/jpeg", 90);
  assert.ok(jpeg.length < 208 * 1024);
  const parts = await visualSource(jpeg, "image/jpeg", "");
  const { requests, logs } = mockDeepSeek(t, [
    choice('{"kind":"photo","summary":"NEVER_LOG_PARTIAL', "length", 8192, 8180),
    choice(JSON.stringify({ kind: "photo", summary: "Two shapes", fields: { amount: "12" } })),
  ]);
  const result = await analyzeParts(parts, "NEVER_LOG_QUESTION");
  assert.deepEqual(result.result.fields, {});
  assert.match(result.answer, /Two shapes/);
  assert.deepEqual(requests.map(r => r.max_tokens), [8192, 16384]);
  assert.ok(requests.every(r => r.thinking.type === "disabled" && r.response_format.type === "json_object"));
  assert.deepEqual(requests[0].messages[1], requests[1].messages[1]);
  assert.ok(!JSON.stringify(requests[1]).includes("NEVER_LOG_PARTIAL"));
  assert.equal(result.usage.totalTokens, 8442);
  assert.equal(logs[0][1].requestId, logs[1][1].requestId);
  assert.deepEqual(logs.map(([, r]) => [r.finishReason, r.retryCount, r.reasoningTokens, r.category]),
    [["length", 0, 8180, "output_limit"], ["stop", 1, 0, "ok"]]);
  assert.doesNotMatch(JSON.stringify(logs), /NEVER_LOG|TEST_SECRET|base64|Two shapes|image_url/);
});

test("long receipt and complex layout stay capped, repeated incomplete JSON never becomes fields", async t => {
  const parts = await visualSource(receipt.toBuffer("image/png"), "image/png", "");
  const broken = choice('{"kind":"document","summary":"partial","fields":{"total":"12"', "length");
  const { requests } = mockDeepSeek(t, [broken, broken, choice('{"summary":')]);
  await assert.rejects(analyzeParts(parts, "Explain"), /output limit/);
  assert.deepEqual(requests.map(r => r.max_tokens), [16384, 16384]);
  assert.notEqual(requests[0].messages[0].content, requests[1].messages[0].content);
  await assert.rejects(analyzeParts(parts, "Explain"), /incomplete or invalid/);
  assert.equal(requests.length, 3);
});

test("document coverage survives a complete but limited letter result, no partial action is offered", async t => {
  const parts = await visualSource(card("An example letter").toBuffer("image/jpeg", 90), "image/jpeg", "");
  const complete = JSON.stringify({ kind: "document", summary: "A notice", fields: {
    documentType: "Letter", issuer: "Example", payment: "Extraneous",
  }, nextStep: "Respond" });
  mockDeepSeek(t, [choice(complete, "length"), choice("{", "length")]);
  const { result } = await analyzeParts(parts, "Explain");
  assert.equal(result.fields.issuer, "Example");
  assert.equal(result.fields.payment, undefined);
  assert.equal(result.hasSuggestion, false);
  assert.match(result.risks[0], /limit/);
});

test("visual follow-ups stay prose-only, one recovery preserves history and HTTP failures do not retry", async t => {
  const parts = await visualSource(card("Example").toBuffer("image/png"), "image/png", "");
  const { requests, logs } = mockDeepSeek(t, [choice("", "length"), choice("完整回答"), new Response("private", { status: 429 })]);
  const ask = () => analyzeParts(parts, "追问", undefined, [{ role: "assistant", content: "previous" }], true);
  assert.equal((await ask()).answer, "完整回答");
  assert.deepEqual(requests.map(r => r.max_tokens), [4096, 8192]);
  assert.ok(requests.every(r => !r.response_format && JSON.stringify(r.messages).includes("previous")));
  await assert.rejects(ask(), { status: 429 });
  assert.equal(requests.length, 3);
  assert.equal(logs[2][1].category, "http_error");
});

test("Responses API uses bounded chat and planner budgets, only max_output_tokens triggers recovery", async t => {
  const stop = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Done" }] }] };
  const { requests } = mockDeepSeek(t, [{ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    stop, stop, { status: "incomplete", incomplete_details: { reason: "content_filter" } }]);
  const ask = planner => runPartnerFollowUpWithOpenAI({ partnerRole: "guide", userMessage: "Hello" }, "Hello", "",
    [{ role: "user", content: "Hello" }], planner);
  assert.equal((await ask(false)).answer, "Done");
  assert.equal((await ask(true)).answer, "Done");
  await assert.rejects(ask(false), /content filter/);
  assert.deepEqual(requests.map(r => r.max_output_tokens), [2048, 4096, 4096, 2048]);
});

test("synthetic German letter and Home follow-up share the local clock and preview rules", async t => {
  const parts = await visualSource(card("Frist: 14 Tage nach Erhalt").toBuffer("image/png"), "image/png", "");
  const context = { serverZone: "Europe/Berlin", homePreview: true };
  const question = "Wann endet die Frist?";
  const answer = "Wann hast du den Brief erhalten?";
  const { requests } = mockDeepSeek(t, [choice(answer), { status: "completed", output: [
    { type: "message", content: [{ type: "output_text", text: answer }] },
  ] }]);
  await analyzeParts(parts, question, context, [], true);
  await runPartnerFollowUpWithOpenAI({ partnerRole: "guide", userMessage: question, context }, question, "",
    [{ role: "user", content: question }], false);
  for (const prompt of [requests[0].messages[0].content, requests[1].instructions]) {
    assert.match(prompt, /Server clock: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(Europe\/Berlin\)/);
    assert.match(prompt, /AIASK_PLAN/);
    assert.match(prompt, /ask when it was received/);
  }
});
