const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const sharp = require("sharp");
const XLSX = require("xlsx");
const { NextRequest } = require("next/server");

const load = Module._load;
const loader = require.extensions[".ts"];
const owner = crypto.randomUUID();
let account = owner;
let access = true;
let clock = Date.now();
let failNextReply = false;
const db = { documents: [], ai_conversations: [], ai_conversation_messages: [], generated_files: [] };
const storedFiles = new Map();
const originals = new Map();
const reads = [];

function pick(row, key) {
  const [column, field, ...rest] = key.split(/->>?/);
  return [field, ...rest].filter(Boolean).reduce((value, name) => value?.[name], row[column]);
}
const client = {
  auth: { getUser: async () => ({ data: { user: { id: account, user_metadata: { aiask_workspace_access_v1: access } } } }) },
  storage: { from: () => ({ upload: async (path, bytes) => { storedFiles.set(path, Buffer.from(bytes)); return { error: null }; },
    download: async path => ({ data: new Blob([storedFiles.get(path)]), error: null }) }) },
  from(table) {
    const filters = [];
    let change, ordering, count, selected = "";
    const commit = () => {
      let rows = db[table].filter(row => row.user_id === account && filters.every(check => check(row)));
      if (change) {
        const { method, record } = change;
        if (method === "update") rows.forEach(row => Object.assign(row, structuredClone(record)));
        else {
          if (method === "upsert" && failNextReply) { failNextReply = false; return { data: null, error: { code: "synthetic" } }; }
          const existing = method === "upsert" && db[table].find(row => row.reply_to_message_id === record.reply_to_message_id);
          const created = { id: crypto.randomUUID(), created_at: new Date(clock += 1000).toISOString(), ...structuredClone(record) };
          if (existing) Object.assign(existing, { ...created, id: existing.id });
          else db[table].push(created);
          rows = [existing || created];
        }
      }
      if (ordering) rows = [...rows].sort((a, b) => String(a[ordering.key]).localeCompare(String(b[ordering.key])) * ordering.direction);
      rows = structuredClone(rows.slice(0, count));
      const alias = /artifact_id:([^,]+)/.exec(selected)?.[1];
      return { data: alias ? rows.map(row => ({ ...row, artifact_id: pick(row, alias) ?? null })) : rows, error: null };
    };
    return {
      select(value = "") { selected = value; return this; },
      insert(record) { change = { method: "insert", record }; return this; },
      upsert(record) { change = { method: "upsert", record }; return this; },
      update(record) { change = { method: "update", record }; return this; },
      eq(key, value) { filters.push(row => pick(row, key) === value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      not(key) { filters.push(row => pick(row, key) != null); return this; },
      order(key, { ascending }) { ordering ??= { key, direction: ascending ? 1 : -1 }; return this; },
      limit(size) { count = size; return this; },
      then(resolve, reject) { return Promise.resolve().then(commit).then(resolve, reject); },
      async maybeSingle() { const outcome = commit(); return { ...outcome, data: outcome.data?.[0] ?? null }; },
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
  if (request.endsWith("/ai/workspace-context")) return { AIWorkspaceContextError: class extends Error {},
    buildAuthenticatedAIWorkspaceContext: async () => ({ snapshot: undefined, proactiveEnabled: false, receipt: undefined }) };
  if (request.endsWith("/vision")) return { ...load.call(this, request, ...args),
    readPrivateSource: async (_client, _owner, id, question) => { reads.push({ id, question }); return originals.get(id); } };
  return load.call(this, request, ...args);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
test("a pasted screenshot becomes a named file, copied text stays text", () => {
  const { pastedFiles } = require("../src/lib/documents/attachments.ts");
  const now = new Date(2026, 11, 26, 9, 5);
  const clipboard = (files, text = "") => ({ files, getData: () => text });
  const shot = new File(["x"], "image.png", { type: "image/png" });
  assert.deepEqual(pastedFiles(clipboard([shot]), "截图", now).map(file => [file.name, file.type]), [["截图 2026-12-26 09.05.png", "image/png"]]);
  assert.deepEqual(pastedFiles(clipboard([new File(["x"], "brief.pdf")]), "截图", now).map(file => file.name), ["brief.pdf"]);
  assert.equal(pastedFiles(clipboard([shot], "Artikel\t12,00"), "截图", now).length, 0);
  assert.equal(pastedFiles(clipboard([], "hello"), "截图", now).length, 0);
});

const { addAttachments, MAX_ATTACHED_FILES } = require("../src/lib/documents/attachments.ts");
const { refersToAttached, refersToPicture } = require("../src/lib/documents/originals.ts");
const { withoutPictureNotes } = require("../src/lib/documents/word-generation.ts");
const { fitImages } = require("../src/lib/documents/visual-source.ts");
const { joinTables } = require("../src/lib/analysis/analysis-request.ts");
const { partnerRoleToStoredId } = require("../src/lib/ai/contracts.ts");
const { parseAIASKRunRequest } = require("../src/lib/ai/contracts.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const reply = value => Response.json({ choices: [{ finish_reason: "stop", message: { content: typeof value === "string" ? value : JSON.stringify(value) } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });
function model(t, ...answers) {
  const calls = [];
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (url, init) => {
    calls.push(init.body);
    assert.ok(answers.length, "unexpected model call: " + init.body.slice(0, 300));
    const answer = answers.shift();
    // Ordinary chat uses the other endpoint of the provider.
    return String(url).endsWith("/responses") ? Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: answer }] }],
      usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } }) : reply(answer);
  });
  return calls;
}
function send(userMessage, conversationId, context) {
  return POST(new NextRequest("https://example.invalid/api/ai/run", {
    method: "POST", headers: { "content-type": "application/json", "X-AIASK-Home": "1" },
    body: JSON.stringify({ requestId: crypto.randomUUID(), userMessage, partnerRole: "guide", expectedUserId: account, ...(context ? { context } : {}),
      ...(conversationId ? { conversationId, mode: "follow_up", originalIdea: "Start", perspectiveContext: "", history: [{ role: "user", content: userMessage }] } : {}) }),
  }));
}
function store(title, text, extra = {}) {
  const id = crypto.randomUUID();
  db.documents.push({ id, user_id: owner, title, mime_type: extra.type ?? "application/pdf" });
  originals.set(id, { parts: [{ label: "Page 1/1", text }], sourceBytes: extra.bytes ?? Buffer.from(text) });
  return id;
}
/** A conversation in which one file was already described. */
function described(id, answer) {
  const conversationId = crypto.randomUUID();
  const at = () => new Date(clock += 1000).toISOString();
  db.ai_conversations.push({ id: conversationId, user_id: owner, title: "Bild", partner_role: partnerRoleToStoredId("guide"), created_at: at(), updated_at: at() });
  const question = { id: crypto.randomUUID(), user_id: owner, conversation_id: conversationId, role: "user", content: "请陈述这张图片上的内容", kind: "follow_up", status: "completed", metadata: {}, created_at: at() };
  db.ai_conversation_messages.push(question, { id: crypto.randomUUID(), user_id: owner, conversation_id: conversationId, role: "assistant", content: answer, kind: "follow_up", status: "completed",
    reply_to_message_id: question.id, metadata: { sourceDocumentId: id, sourceDocumentTitle: "Angebot Foto" }, created_at: at() });
  return { conversationId };
}
const together = ids => ({ selectedDocumentId: ids[0], readOriginal: true, selectedDocumentIds: ids });

beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  account = owner; access = true; failNextReply = false;
  for (const rows of Object.values(db)) rows.length = 0;
  storedFiles.clear(); originals.clear(); reads.length = 0;
});

test("photos and files are added one after another, without repeats and up to the limit", () => {
  const photo = time => new File(["x"], "image.jpg", { type: "image/jpeg", lastModified: time });
  let { list } = addAttachments([], [photo(1)]);
  ({ list } = addAttachments(list, [photo(2)]));
  assert.deepEqual(list.map(file => file.name), ["image.jpg", "image (2).jpg"]);
  assert.equal(addAttachments(list, [photo(2)]).list.length, 2, "the renamed photo is recognized");
  assert.equal(addAttachments([{ id: "a" }], [{ id: "a" }]).list.length, 1);
  const full = addAttachments(list, [3, 4, 5, 6, 7, 8].map(photo));
  assert.deepEqual([full.list.length, full.left], [MAX_ATTACHED_FILES, 2]);
});

test("the request accepts a short list of different private files only", () => {
  const ids = Array.from({ length: 7 }, () => crypto.randomUUID());
  const check = context => parseAIASKRunRequest({ requestId: crypto.randomUUID(), userMessage: "Compare", partnerRole: "guide", context }).success;
  assert.equal(check(together(ids.slice(0, 6))), true);
  assert.equal(check(together(ids)), false);
  assert.equal(check(together([ids[0], ids[0]])), false);
  assert.equal(check({ ...together(ids.slice(0, 2)), selectedDocumentId: ids[2] }), false);
  assert.equal(check({ selectedDocumentIds: ids.slice(0, 2) }), false);
});

test("one question is answered from all files, and a later one still knows them", async t => {
  const ids = [store("Angebot Nord", "Gesamt 410 EUR"), store("Angebot Süd", "Gesamt 380 EUR")];
  const calls = model(t, "Angebot Süd ist günstiger.", "Nord liefert in 5 Tagen.");
  const response = await send("Welches Angebot ist günstiger?", undefined, together(ids));
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.match(result.answer, /Süd ist günstiger/);
  assert.match(calls[0], /File 1 of 2: Angebot Nord[\s\S]*410 EUR[\s\S]*File 2 of 2: Angebot Süd[\s\S]*380 EUR/);
  assert.deepEqual(result.documentContext.documents.map(item => item.title).sort(), ["Angebot Nord", "Angebot Süd"]);
  const saved = db.ai_conversation_messages.find(row => row.role === "assistant").metadata;
  assert.deepEqual([...saved.sourceDocumentIds].sort(), [...ids].sort());
  assert.equal(saved.sourceDocumentTitles[ids[1]], "Angebot Süd");
  reads.length = 0;
  const later = await (await send("Und was steht in der ersten Datei zur Lieferung?", result.conversationId)).json();
  assert.match(later.answer, /5 Tagen/, JSON.stringify(later));
  assert.deepEqual(reads.map(item => item.id).sort(), [...ids].sort());
  access = false;
  assert.equal((await send("Welches ist günstiger?", undefined, together(ids))).status, 403);
  assert.equal(calls.length, 2);
});

test("one picture stays known in the following messages", async t => {
  const id = store("Angebot Foto", "AI-Rechner, noch 5 Tage, 1000 Yuan Rabatt");
  const calls = model(t, "短一点：仅剩5天，立减 ¥1000。", "图上写着：仅剩5天。");
  const first = described(id, "图片是一张促销海报：仅剩5天，限时立减 ¥1000。");
  const shorter = await (await send("请写短一点", first.conversationId)).json();
  assert.match(shorter.answer, /短一点/, JSON.stringify(shorter));
  assert.equal(reads.length, 0, "a change of the answer does not read the file again");
  assert.match(calls[0], /限时立减 ¥1000/, "the earlier answer reaches the model");
  const again = await (await send("就是这个图片上的内容 以及刚才上面的文字内容", first.conversationId)).json();
  assert.match(again.answer, /图上写着/, JSON.stringify(again));
  assert.deepEqual(reads.map(item => item.id), [id]);
  access = false;
  reads.length = 0;
  await send("这张图片呀", first.conversationId);
  assert.equal(reads.length, 0, "without AI Data Access the file stays closed");
});

test("a page named in a later question about one file is the page that is read", async t => {
  const id = store("Scan", "Seite fünf: Frist 14 Tage");
  originals.get(id).parts[0].label = "Page 5/8";
  model(t, "Die Frist beträgt 14 Tage.");
  const first = described(id, "Ein Scan mit acht Seiten.");
  const result = await (await send("Describe page 5 of the scan", first.conversationId)).json();
  assert.match(result.answer, /14 Tage/, JSON.stringify(result));
  assert.doesNotMatch(result.answer, /only the beginning/);
  assert.equal(reads.length, 1);
  assert.match(reads[0].question, /page 5/);
});

test("a poster of the discussed picture is a Word file made from the original", async t => {
  const id = store("Angebot Foto", "仅剩5天 限时立减 ¥1000");
  const poster = { action: "create", document: { title: "限时优惠", showTitle: false, language: "zh", style: { fontSize: 14 }, blocks: [
    { type: "heading", level: 1, text: "限时立减 ¥1000", align: "center" }, { type: "paragraph", text: "仅剩5天", align: "center" },
    { type: "paragraph", text: "【示意图：灰色长方形，上部一个圆形】" }] } };
  const checked = { requirements: [{ text: "海报", met: true, note: "" }] };
  const calls = model(t, poster, checked, poster, checked);
  const first = described(id, "一张促销图片。");
  const result = await (await send("请把内容做成一份简单的海报", first.conversationId)).json();
  assert.ok(result.wordDocument, JSON.stringify(result));
  assert.deepEqual(reads.map(item => item.id), [id]);
  assert.match(calls[0], /限时立减 ¥1000/);
  assert.match(calls[0], /wants a poster on one page/);
  assert.equal(result.wordDocument.content.blocks[0].align, "center");
  assert.equal(result.wordDocument.content.blocks.length, 2, "a description of the drawing is not part of the poster");
  const next = await (await send("请把内容做成一份简单的海报", first.conversationId)).json();
  assert.ok(next.wordDocument, JSON.stringify(next));
  assert.match(calls[2], /wants a poster on one page/, "the poster rules also apply after another Word file");
});

test("another account's file is refused before anything is sent to the model", async t => {
  const ids = [store("Meins", "A"), store("Fremd", "B")];
  db.documents[1].user_id = crypto.randomUUID();
  const calls = model(t);
  assert.equal((await send("Vergleiche die Dateien", undefined, together(ids))).status, 404);
  assert.equal(calls.length, 0);
});

test("a Word document uses every attached file as its source", async t => {
  const ids = [store("Brief", "Kündigung zum 01.03."), store("Vertrag", "Frist drei Monate")];
  const calls = model(t, { action: "create", document: { title: "Antwort", showTitle: false, language: "de", style: {}, blocks: [{ type: "paragraph", text: "Sehr geehrte Damen und Herren,\ndie Frist beträgt drei Monate." }] } },
    { requirements: [{ text: "Antwort", met: true, note: "" }] });
  const result = await (await send("Schreibe aus diesen Dateien eine Antwort als Word-Dokument", undefined, together(ids))).json();
  const source = JSON.parse(JSON.parse(calls[0]).messages[1].content).sourceText;
  assert.match(source, /File 1 of 2: Brief[\s\S]*Kündigung[\s\S]*File 2 of 2: Vertrag[\s\S]*drei Monate/);
  assert.deepEqual(result.wordDocument.sourceDocumentIds, ids);
});

test("workbooks with the same columns are analysed as one table", async t => {
  const book = rows => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Tabelle1"); return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }); };
  const sheet = (title, rows) => store(title, "", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: book(rows) });
  const ids = [sheet("Januar", [["Produkt", "Umsatz"], ["Lampe", 100], ["Regal", 300]]), sheet("Februar", [["Produkt", "Umsatz"], ["Lampe", 250], ["Regal", 330]])];
  model(t, { action: "analyse", title: "Umsatz", charts: [{ title: "Umsatz je Produkt", chart: "bar", groupBy: "Produkt", measures: ["Umsatz"], sort: "desc" }], cannot: [] });
  const result = await (await send("Werte diese Tabellen aus: Umsatz je Produkt als Balkendiagramm", undefined, together(ids))).json();
  assert.deepEqual(result.dataAnalysis?.charts[0].chart.series[0].values, [630, 350], JSON.stringify(result));
  assert.deepEqual(result.dataAnalysis.sourceDocumentIds, ids);
  const different = joinTables([{ file: "A", name: "x", rows: [["P"], ["1"]] }, { file: "B", name: "x", rows: [["Q"], ["2"]] }], "Datei");
  assert.deepEqual(different.map(table => table.name), ["A · x", "B · x"]);
});

for (const second of ["read again", "left out"]) test("several invoices become one Excel file, one first taken for a picture and " + second, async t => {
  process.env.AIASK_EXPERIMENTAL_SPREADSHEETS = process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS = "true";
  t.after(() => { delete process.env.AIASK_EXPERIMENTAL_SPREADSHEETS; delete process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS; });
  const photo = async (title, width) => {
    const bytes = await sharp({ create: { width, height: 300, channels: 3, background: "white" } }).png().toBuffer();
    const id = store(title, "");
    const path = owner + "/" + id + ".png";
    Object.assign(db.documents.at(-1), { mime_type: "image/png", byte_size: bytes.length, storage_path: path, file_name: title + ".png" });
    storedFiles.set(path, bytes);
    return id;
  };
  const ids = [await photo("Rechnung 1", 300), await photo("Rechnung 2", 360)];
  const pictures = new Set();
  let secondReads = 0;
  const invoice = (number, gross) => ({ kind: "document", summary: "Rechnung", fields: { documentType: "invoice", issuer: "Muster GmbH", invoiceNumber: number, invoiceDate: "01.12.2026", grossAmount: gross, currency: "EUR" } });
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (url, init) => {
    const picture = /base64,([^"]+)/.exec(init.body)[1];
    pictures.add(picture);
    if ([...pictures].indexOf(picture) === 0) return reply(invoice("R-1", "119,00"));
    return reply(++secondReads === 2 && second === "read again" ? invoice("R-2", "238,00") : { kind: "photo", summary: "A sheet of paper" });
  });
  const response = await send("把这些发票转换成 Excel", undefined, together(ids));
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  const saved = db.ai_conversation_messages.find(row => row.role === "assistant").metadata;
  assert.ok(saved.spreadsheetExport, JSON.stringify(result));
  assert.equal(secondReads, 2, "read once more, not more often");
  const complete = second === "read again";
  assert.deepEqual(saved.spreadsheetExport.records.map(record => record.invoiceNumber).sort(), complete ? ["R-1", "R-2"] : ["R-1"]);
  assert.equal(saved.spreadsheetExport.sourceDocumentIds.length, complete ? 2 : 1);
  assert.equal(saved.spreadsheetExport.warnings.some(note => /^未包含“Rechnung [12]”/.test(note)), !complete);
});

for (const failures of [0, 1, 2]) test("a presentation of an exercise in three pictures: " + ["the solution fails and the answer says so", "one reading fails once and is repeated", "one reading fails twice and is reported"][failures], async t => {
  const ids = ["Blatt 1", "Blatt 2", "Blatt 3"].map(title => {
    const id = store(title, "");
    originals.set(id, { parts: [{ label: "Image", jpeg: Buffer.from(title) }], sourceBytes: Buffer.from(title) });
    return id;
  });
  const second = Buffer.from("Blatt 2").toString("base64");
  let failed = 0;
  const readings = [];
  let written;
  let solving;
  const rules = [];
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (url, init) => {
    const picture = /base64,([^"]+)/.exec(init.body)?.[1];
    if (picture) {
      readings.push(picture);
      return picture === second && failed < failures ? (failed++, reply("")) : reply("f(x,y) = (x²+2y²)·e^(−(x²+y²))");
    }
    const body = JSON.parse(init.body);
    if (/^You solve exercises/.test(body.messages[0].content)) {
      solving = body;
      return reply(failures ? { exercise: true, solution: "(0,±1): 2/e; (±1,0): SADDLE" } : { exercise: true, solution: "" });
    }
    rules.push(body.messages[0].content);
    if (written) assert.equal(JSON.parse(body.messages[1].content).solution, written.solution, "the check compares with the same solution");
    if (!written) {
      written = JSON.parse(JSON.parse(init.body).messages[1].content);
      return reply({ work: "NOT_SHOWN f(0,1) = 2/e", action: "create", deck: { title: "极值", language: "zh", slides: [{ layout: "cover", title: "函数的极值", text: "学习展示" }, { layout: "bullets", title: "最大值是 2/e", items: ["在 (0,±1) 处取到"] }] }, verify: [] });
    }
    return reply({ requirements: [{ text: "PPT", met: true, note: "" }], unsupported: [] });
  });
  const response = await send("分析下这三幅图上的内容，并写成一个PPT的学习展示", undefined, together(ids));
  const result = await response.json();
  assert.equal(readings.length, failures ? 4 : 3, "only the failed picture is read again, and only once");
  if (failures < 2) {
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.slideDeck.content.slides.length, 2);
    assert.equal(solving.thinking, undefined, "the solution is calculated with thinking");
    assert.match(JSON.parse(solving.messages[1].content).material, /e\^\(−\(x²\+y²\)\)/);
    assert.equal(written.solution, failures ? "(0,±1): 2/e; (±1,0): SADDLE" : undefined);
    assert.equal(/未能自动核对[^]*没能单独验算/.test(JSON.stringify(result)), !failures);
    assert.doesNotMatch(JSON.stringify(result), /NOT_SHOWN/, "the calculation stays out of the answer and the file");
    assert.match(rules[0], /then solve it, also when the original shows no solution/);
    assert.match(rules[1], /every part is solved with steps and results/);
    assert.match(written.sourceText, /File 1 of 3: Blatt 1[\s\S]*File 2 of 3: Blatt 2 ===\nf\(x,y\)[\s\S]*File 3 of 3/);
  } else {
    assert.equal(response.status, 502);
    assert.match(result.error.message, /^Blatt 2: /);
    assert.equal(written, undefined);
  }
});
test("large photos are made smaller together, and small ones stay unchanged", async () => {
  const noise = await sharp(Buffer.from(Uint8Array.from({ length: 2400 * 1800 * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: 2400, height: 1800, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  const parts = [1, 2, 3].map(number => ({ label: String(number), jpeg: noise }));
  const fitted = await fitImages(parts, noise.length * 2);
  assert.ok(fitted.reduce((sum, part) => sum + part.jpeg.length, 0) <= noise.length * 2);
  assert.equal(await fitImages(parts, noise.length * 4), parts);
});

test("a poster keeps photo credits and loses only descriptions of a picture", () => {
  const texts = ["Photo: Jane Doe", "Bild: Max Mustermann", "图片：张三", "【示意图：灰色长方形】", "Bildbeschreibung: ein graues Rechteck"];
  const content = { title: "P", showTitle: false, language: "de", style: {}, blocks: texts.map(text => ({ type: "paragraph", text })) };
  assert.deepEqual(withoutPictureNotes(content).blocks.map(block => block.text), texts.slice(0, 3));
});

test("reading an original for a document brings in no remarks about making files", async t => {
  const id = store("Angebot Foto", "");
  originals.set(id, { parts: [{ label: "Image", jpeg: await sharp({ create: { width: 20, height: 20, channels: 3, background: "white" } }).jpeg().toBuffer() }], sourceBytes: Buffer.from("x") });
  const calls = model(t, "仅剩5天", { action: "create", document: { title: "Angebot", showTitle: true, language: "zh", style: {}, blocks: [{ type: "paragraph", text: "仅剩5天" }] } },
    { requirements: [{ text: "Word", met: true, note: "" }] });
  const result = await (await send("请陈述这张图片上的内容，并用WORD形式展示出来", undefined, { selectedDocumentId: id, readOriginal: true })).json();
  assert.ok(result.wordDocument, JSON.stringify(result));
  assert.doesNotMatch(calls[0], /preview card|On Home, ask for a document/);
  assert.match(calls[0], /never write about files/);
});

test("a picture is read again only when the message names it", () => {
  for (const text of ["就是这个图片上的内容 以及刚才上面的文字内容", "这张图片呀", "图片里的价格是多少", "图上写了什么", "What does this photo say?", "Was steht auf dem Bild?"]) assert.equal(refersToPicture(text), true, text);
  for (const text of ["谢谢", "请写短一点", "地图上怎么走", "这个图表改成饼图", "这本图书多少钱", "明天提醒我买牛奶", "Thanks, that helps", "Wie wird das Wetter?"]) assert.equal(refersToPicture(text), false, text);
});

test("ordinary messages do not reopen the attached files", () => {
  for (const text of ["第二张照片上写的是什么？", "这几份文件哪个更便宜", "What is on the second photo?", "Was steht auf Seite 2?"]) assert.equal(refersToAttached(text), true, text);
  for (const text of ["谢谢", "明天提醒我买牛奶", "Thanks, that helps", "Wie wird das Wetter?"]) assert.equal(refersToAttached(text), false, text);
});
