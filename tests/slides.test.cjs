const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const JSZip = require("jszip");
const { NextRequest } = require("next/server");

const load = Module._load;
const loader = require.extensions[".ts"];
const owner = crypto.randomUUID();
const letterId = crypto.randomUUID();
let account = owner;
let access = true;
let clock = Date.now();
let failNextReply = false;
const letterText = "Hausverwaltung Muster GmbH\nMieterhöhung zum 01.03.2027, Aktenzeichen MV-2210";
const db = { documents: [], ai_conversations: [], ai_conversation_messages: [], generated_files: [] };
const storedFiles = new Map();

function pick(row, key) {
  const [column, field, ...rest] = key.split(/->>?/);
  return [field, ...rest].filter(Boolean).reduce((value, name) => value?.[name], row[column]);
}
const client = {
  auth: { getUser: async () => ({ data: { user: { id: account, user_metadata: { aiask_workspace_access_v1: access } } } }) },
  storage: { from: () => ({ upload: async (path, bytes) => { storedFiles.set(path, Buffer.from(bytes)); return { error: null }; } }) },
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
  if (request === "./vision") return { ...load.call(this, request, ...args),
    readPrivateSource: async () => ({ parts: [{ label: "Private Office source text", text: letterText }] }) };
  return load.call(this, request, ...args);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
const { GET: download } = require("../src/app/api/ai/conversations/[id]/slides/route.ts");
const files = require("../src/lib/documents/generated-files.ts");
const { classifySlidesIntent, isSlideDeck, isSlideSnapshot } = require("../src/lib/documents/slides-contracts.ts");
const { fitSlide, splitSlide } = require("../src/lib/documents/slides-layout.ts");
const { generateSlidesFile, readSlidesFile, validateSlidesBytes } = require("../src/lib/documents/slides-file.ts");
const { enliven, normalizeDeck, removeFromDeck } = require("../src/lib/documents/slides-generation.ts");
const slidesRequest = require("../src/lib/documents/slides-request.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const letter = {
  title: "Reklamation Bohrmaschine", showTitle: false, language: "de", style: {},
  blocks: [
    { type: "paragraph", text: "[Ihr Name]\n[Ihre Anschrift]" },
    { type: "paragraph", text: "Berlin, 23.12.2026", align: "right" },
    { type: "paragraph", text: "**Betreff: Reklamation**" },
    { type: "paragraph", text: "Sehr geehrte Damen und Herren,\nhiermit reklamiere ich die gelieferte Bohrmaschine." },
  ],
};
const met = text => ({ text, met: true, note: "" });
const reply = value => Response.json({ choices: [{ finish_reason: "stop", message: { content: typeof value === "string" ? value : JSON.stringify(value) } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });

function model(t, ...answers) {
  const calls = [];
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ system: body.messages[0].content, input: JSON.parse(body.messages[1].content), body });
    assert.ok(answers.length, "unexpected model call");
    return reply(answers.shift());
  });
  return calls;
}
function send(userMessage, conversationId, extra = {}) {
  const { requestId = crypto.randomUUID(), context, headers } = extra;
  return POST(new NextRequest("https://example.invalid/api/ai/run", {
    method: "POST", headers: { "content-type": "application/json", "X-AIASK-Home": "1", ...headers },
    body: JSON.stringify({ requestId, userMessage, partnerRole: "guide", expectedUserId: account, ...(context ? { context } : {}),
      ...(conversationId ? { conversationId, mode: "follow_up", originalIdea: "Start", perspectiveContext: "", history: [{ role: "user", content: userMessage }] } : {}) }),
  }));
}
function getFile(snapshot, change = {}) {
  const { conversationId, requestMessageId, id } = { ...snapshot.artifact, ...change };
  return download(new NextRequest(`https://example.invalid/slides?message=${requestMessageId}&artifact=${id}`), { params: Promise.resolve({ id: conversationId }) });
}
beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  account = owner;
  access = true;
  for (const table of Object.values(db)) table.length = 0;
  storedFiles.clear();
});

const deck = {
  title: "Solar für Mehrfamilienhäuser", language: "de", color: "blue", slides: [
    { layout: "cover", title: "Solar für Mehrfamilienhäuser", text: "Informationen für Eigentümer & Verwalter" },
    { layout: "bullets", title: "Strom vom eigenen Dach senkt die Nebenkosten", ordered: false, items: ["**Eigenverbrauch:** Strom wird direkt im Haus genutzt", "Überschuss geht ins Netz", "Wenig Wartung"], notes: "Kurz begrüßen.\nDann das Dach zeigen." },
    { layout: "columns", title: "Kauf und Pacht im Vergleich", left: { heading: "Kauf", items: ["Höhere Anfangskosten", "Volle Kontrolle"] }, right: { heading: "Pacht", items: ["Kaum Anfangskosten", "Feste monatliche Rate"] } },
    { layout: "table", title: "Der Ablauf in drei Schritten", columns: ["Schritt", "Dauer", "Kosten"], rows: [["Dach prüfen <vor Ort>", "2 Wochen", "0 €"], ["Angebot", "1 Woche", "[Betrag]"], ["Montage", "3 Tage", "1.200,50 €"]] },
    { layout: "closing", title: "Nächster Schritt: Dachprüfung", text: "[Ansprechpartner]\n[Telefon]" },
  ],
};
const when = "2026-12-23T10:00:00.000Z";

test("requests for slides are recognized without taking over reading, reminders or other formats", () => {
  for (const q of ["做一份 8 页的德语 PPT，向客户介绍我们的服务", "帮我生成一个关于太阳能的幻灯片", "把上面的内容转成PPT", "把这个 Word 做成 PowerPoint", "根据这个PDF做一份PPT", "写一个PPT，再附上演讲备注",
    "Create a PowerPoint presentation about our new product", "Make 5 slides for the parents evening", "Turn this report into slides", "Can you make me a short pitch deck?", "Erstelle eine Präsentation über Solarstrom", "Bitte als PowerPoint",
    "Mach daraus eine PowerPoint-Präsentation", "修改PPT第三页，加一个表格", "我需要一份演示文稿"]) assert.equal(classifySlidesIntent(q), q === "Bitte als PowerPoint" ? null : "write", q);
  for (const q of ["总结这个PPT", "总结我做的PPT", "怎么做好一份PPT？", "How do I create a PowerPoint?", "Remind me to prepare the presentation", "提醒我明天做PPT", "把PPT转成Word", "把幻灯片导出成PDF", "Turn the slides into a PDF",
    "写一封邮件给老师，说我的PPT做好了", "Write an email about the presentation", "做一份PPT大纲", "My presentation went well", "生成Excel表格", "写一封德语投诉信，做成 Word", "Create a task: finish slides", "How was the presentation?"]) assert.equal(classifySlidesIntent(q), null, q);
  for (const q of ["你能做PPT吗？", "Can you create PowerPoint presentations?", "Kannst du Präsentationen erstellen?"]) assert.equal(classifySlidesIntent(q), "capability", q);
  for (const q of ["下载刚才的PPT", "Where is my presentation?", "Öffne die Präsentation"]) assert.equal(classifySlidesIntent(q), "retrieve", q);
});

test("a table on a slide does not turn a presentation into a spreadsheet request", () => {
  for (const q of ["做一份6页的德语PPT，请用表格列出价格，加上公司徽标", "做一份PPT，把价格整理成表格", "做一个PPT介绍我们的服务，价格以表格形式列出",
    "把PPT第3页改成表格", "用Word里的内容做一份PPT", "根据这份Word文档做一份PPT，用表格对比价格", "Create a 5-slide presentation and put the prices in a table"])
    assert.equal(classifySlidesIntent(q), "write", q);
  for (const q of ["把PPT里的价格整理成Excel表格", "把PPT里的价格整理成表格", "把这份PPT的数据导出为Excel", "Turn the slides into an Excel file"])
    assert.equal(classifySlidesIntent(q), null, q);
});

test("the .pptx is complete, reproducible and reads back unchanged", async () => {
  assert.equal(isSlideDeck(deck), true);
  const bytes = await generateSlidesFile(deck, when);
  await validateSlidesBytes(deck, bytes);
  assert.deepEqual(Buffer.from(await generateSlidesFile(deck, when)), Buffer.from(bytes));
  assert.deepEqual(await readSlidesFile(bytes), deck);
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  const types = await zip.file("[Content_Types].xml").async("string");
  for (const name of names) {
    const source = await zip.file(name).async("string");
    assert.doesNotMatch(source, /undefined|NaN|\[object/, name);
    if (name.endsWith(".xml") && name !== "[Content_Types].xml") assert.ok(types.includes(`PartName="/${name}"`), name);
    if (!name.endsWith(".rels")) continue;
    const base = name === "_rels/.rels" ? "" : name.replace(/_rels\/[^/]+$/, "");
    for (const [, target] of source.matchAll(/Target="([^"]+)"/g)) assert.ok(names.includes(new URL(target, `file:///${base}`).pathname.slice(1)), `${name} -> ${target}`);
  }
  assert.ok(names.includes("ppt/notesSlides/notesSlide2.xml") && !names.includes("ppt/notesSlides/notesSlide1.xml"));
  assert.ok(!Object.keys((await JSZip.loadAsync(await generateSlidesFile({ ...deck, slides: [deck.slides[0]] }, when))).files).some(name => /notes/i.test(name)));
  await assert.rejects(validateSlidesBytes({ ...deck, slides: deck.slides.slice(1) }, bytes), /missing part/);
  const changed = structuredClone(deck);
  changed.slides[3].rows[2][2] = "1.300 €";
  await assert.rejects(validateSlidesBytes(changed, bytes), /missing part/);
});

test("short content fills the slide in the file as well as in the preview", async () => {
  const short = { layout: "bullets", title: "四个特点", ordered: false, items: ["**位置：** 市中心", "**规模：** 覆盖各行业", "交通方便", "服务完善"] };
  const steps = { ...short, ordered: true, start: 3, items: ["Anmelden", "Prüfen & <freigeben>", "**Fertig**: abholen"] };
  for (const slide of [short, steps]) {
    const { cards, text, fits } = fitSlide(slide);
    assert.ok(fits && text >= 24 && cards.length === slide.items.length);
    assert.ok(cards.at(-1).y + cards.at(-1).h > 440 && cards.at(-1).y + cards.at(-1).h <= 484);
  }
  assert.equal(fitSlide({ ...short, items: ["**Teil A**", "eins", "zwei"] }).cards.length, 0, "a list with headings stays a list");
  assert.equal(fitSlide({ ...short, items: Array(7).fill("kurz") }).cards.length, 0);
  const table = fitSlide({ layout: "table", title: "T", columns: ["A", "B"], rows: Array(5).fill(["a", "b"]) });
  assert.ok(table.text === 22 && table.heights.reduce((a, b) => a + b) > 280);
  const columns = fitSlide({ layout: "columns", title: "T", left: { heading: "L", items: ["a", "b", "c"] }, right: { heading: "R", items: ["a"] } });
  assert.ok(columns.text === 24 && columns.gap > 1);
  const filled = { ...deck, slides: [short, steps] };
  const bytes = await generateSlidesFile(filled, when);
  await validateSlidesBytes(filled, bytes);
  assert.deepEqual((await readSlidesFile(bytes)).slides, filled.slides);
});

test("key figures are drawn large, kept complete and read back", async () => {
  const four = [["1.250.000 €", "Budget"], ["24 Monate", "Bauzeit"], ["3.400 m²", "Fläche"], ["98,5 %", "**Quote** gesamt"]].map(([value, label]) => ({ value, label }));
  for (const count of [1, 2, 3, 4]) {
    const slide = { layout: "stats", title: "Zahlen", stats: four.slice(0, count), text: count % 2 ? "Quelle: Beispiel, 2025" : "" };
    const fit = fitSlide(slide);
    assert.ok(fit.fits && fit.heading >= 28 && fit.cards.length === count, String(count));
    assert.ok(fit.cards.every(box => box.x >= 48 && box.x + box.w <= 912 && box.y + box.h <= 416));
    const content = { ...deck, slides: [slide] };
    const bytes = await generateSlidesFile(content, when);
    await validateSlidesBytes(content, bytes);
    assert.deepEqual((await readSlidesFile(bytes)).slides, [slide]);
  }
  const value = normalizeDeck({ title: "Z", slides: [
    { layout: "stats", title: "Fünf", stats: [...four, { number: 7, text: "Orte" }], source: "Quelle" },
    { layout: "stats", title: "Lang", stats: [{ value: "Ein sehr langer Satz statt einer Zahl, der nicht in eine Karte passt", label: "Text" }, { value: "5", label: "" }] }] });
  assert.deepEqual(value.slides.filter(slide => slide.layout === "stats").flatMap(slide => slide.stats.map(stat => stat.value)), [...four.map(stat => stat.value), "7", "5"]);
  assert.match(JSON.stringify(value.slides.at(-1)), /Ein sehr langer Satz statt einer Zahl/);
  assert.equal(isSlideDeck(value), true);
  const result = removeFromDeck({ ...deck, slides: [{ layout: "stats", title: "Z", stats: four, text: "" }] }, [{ quote: "Bauzeit", replacement: "", about: "Bauzeit" }]);
  assert.deepEqual(result.removed, ["Bauzeit"]);
});

test("too much text continues on another slide and nothing is lost", async () => {
  const many = Array.from({ length: 34 }, (_, index) => `Punkt ${index + 1}: ` + "ein recht ausführlicher Satz mit vielen Wörtern ".repeat(3).trim());
  const parts = splitSlide({ layout: "bullets", title: "Viele Punkte", ordered: true, items: many.slice(0, 28), notes: "Nur einmal" });
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flatMap(part => part.items), many.slice(0, 28));
  assert.deepEqual(parts.map(part => part.title).slice(0, 2), ["Viele Punkte", "Viele Punkte (2)"]);
  assert.equal(parts[1].start, parts[0].items.length + 1);
  assert.equal(parts.filter(part => part.notes).length, 1);
  assert.ok(parts.every(part => fitSlide(part).fits));
  const rows = many.slice(0, 20).map((text, index) => [String(index), text]);
  const tables = splitSlide({ layout: "table", title: "Tabelle", columns: ["Nr.", "Text"], rows });
  assert.ok(tables.length > 1 && tables.every(part => part.columns[1] === "Text"));
  assert.deepEqual(tables.flatMap(part => part.rows), rows);
  const columns = splitSlide({ layout: "columns", title: "Zwei", left: { heading: "Links", items: many.slice(0, 12) }, right: { heading: "Rechts", items: ["kurz"] } });
  assert.deepEqual(columns.flatMap(part => part.layout === "columns" ? part.left.items : part.items.filter(item => item !== "**Links**")), many.slice(0, 12));
  const value = normalizeDeck({ deck: { title: "Plan_2027.pptx", language: "zh", color: "pink", slides: [
    { layout: "title", title: "计划" }, { type: "bullets", title: "要点", bullets: ["• 第一点", { text: "第二点" }] }, { title: "表", headers: ["甲", "乙"], rows: [{ 甲: 1, 乙: "2" }] },
    { layout: "two", title: "比较", left: { title: "左", items: ["a"] }, right: { heading: "右", items: [] } }] } });
  assert.deepEqual([value.title, value.color], ["Plan 2027", "green"]);
  assert.deepEqual(value.slides, [{ layout: "cover", title: "计划", text: "" }, { layout: "bullets", title: "要点", ordered: false, items: ["第一点", "第二点"] },
    { layout: "table", title: "表", columns: ["甲", "乙"], rows: [["1", "2"]] }, { layout: "bullets", title: "比较", ordered: false, items: ["**左**", "a", "**右**"] }]);
  assert.throws(() => normalizeDeck({ slides: [{ layout: "bullets", title: "x".repeat(170), items: ["a"] }] }), /too long/);
  assert.throws(() => normalizeDeck({ slides: [] }));
});

test("an invented statement is taken out only when that is safe", () => {
  const result = removeFromDeck(deck, [{ quote: "Wenig Wartung", replacement: "", about: "Wartung" }, { quote: "Kauf", replacement: "", about: "mehrfach" }, { quote: deck.slides[0].title + "!", replacement: "", about: "fehlt" }]);
  assert.deepEqual([result.removed, result.unconfirmed], [["Wartung"], ["mehrfach", "fehlt"]]);
  assert.equal(result.content.slides[1].items.length, 2);
  const single = { ...deck, slides: [{ layout: "bullets", title: "Titel", ordered: false, items: ["einzig"] }] };
  assert.deepEqual(removeFromDeck(single, [{ quote: "einzig", replacement: "", about: "leer" }]).unconfirmed, ["leer"]);
});

test("slides are created, saved in Files, revised and downloaded", async t => {
  const calls = model(t, { action: "create", deck }, { requirements: [met("PPT")], unsupported: [] },
    { action: "revise", deck: { ...deck, color: "red" } }, { requirements: [met("改成红色")], unsupported: [] });
  const response = await send("做一份德语 PPT，介绍太阳能，蓝色");
  const created = await response.json();
  assert.equal(response.status, 200, JSON.stringify(created));
  assert.equal(isSlideSnapshot(created.slideDeck), true);
  assert.match(created.answer, /已生成 PowerPoint“Solar für Mehrfamilienhäuser”[\s\S]*发送前请补上：\[Betrag\]、\[Ansprechpartner\]、\[Telefon\]/);
  assert.equal(calls[1].input.slideCount, 5);
  assert.equal(db.generated_files[0].kind, "pptx");
  assert.ok(storedFiles.has(`${owner}/${created.slideDeck.artifact.id}.pptx`));
  const revised = await (await send("改成红色", created.conversationId)).json();
  assert.equal(revised.slideDeck?.artifact.version, 2, JSON.stringify(revised));
  assert.equal(revised.slideDeck.artifact.parentArtifactId, created.slideDeck.artifact.id);
  assert.equal(calls[2].input.previousDeck.color, "blue");
  const file = await getFile(revised.slideDeck);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-type"), /presentationml/);
  assert.match(decodeURIComponent(file.headers.get("content-disposition")), / v2\.pptx/);
  assert.equal((await readSlidesFile(await file.arrayBuffer())).color, "red");
  assert.equal((await getFile(revised.slideDeck, { id: created.slideDeck.artifact.id })).status, 404);
  account = crypto.randomUUID();
  assert.equal((await getFile(revised.slideDeck)).status, 404, "another account cannot download it");
  account = owner;
  const shown = await (await send("下载刚才的PPT", created.conversationId)).json();
  assert.equal(shown.slideDeck.artifact.id, revised.slideDeck.artifact.id);
  const pdf = await (await send("把PPT导出成PDF", created.conversationId)).json();
  assert.match(pdf.answer, /另存为 → PDF/);
  assert.equal(calls.length, 4, "download and PDF advice need no model");
  assert.equal(db.generated_files.length, 2);
  storedFiles.clear();
  db.generated_files.length = 0;
  assert.equal((await files.syncGeneratedFiles(client, owner)).saved, 2, "missing files are rebuilt from the conversation");
});

test("missed parts are repaired once, and what stays open is reported", async t => {
  const calls = model(t, { action: "create", deck }, { requirements: [{ text: "配图", met: false, note: "暂不支持图片" }], unsupported: [{ quote: "Wenig Wartung", replacement: "", about: "维护少" }] },
    { action: "revise", deck }, { requirements: [{ text: "配图", met: false, note: "暂不支持图片" }], unsupported: [{ quote: "Wenig Wartung", replacement: "", about: "维护少" }] });
  const result = await (await send("做一份带配图的德语PPT")).json();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[2].input.leaveOut, ["维护少"]);
  assert.match(result.answer, /没有完成：\n- 配图：暂不支持图片/);
  assert.match(result.answer, /没有写进文档[\s\S]*维护少/);
  assert.equal(result.slideDeck.slides, undefined);
  assert.equal(result.slideDeck.content.slides[1].items.includes("Wenig Wartung"), false);
});

test("a Word document in the conversation can be turned into slides, and slides into a document", async t => {
  const calls = model(t, { action: "create", document: letter }, { requirements: [met("Word")], unsupported: [] },
    { action: "create", deck }, { requirements: [met("PPT")], unsupported: [] },
    { action: "create", document: letter }, { requirements: [met("Word")], unsupported: [] });
  const word = await (await send("写一封投诉信，做成 Word")).json();
  const slides = await (await send("把上面的内容做成PPT", word.conversationId)).json();
  assert.equal(slides.slideDeck?.artifact.version, 1, JSON.stringify(slides));
  assert.ok(calls[2].input.conversation.some(item => item.content.includes("hiermit reklamiere ich")));
  const again = await (await send("把幻灯片内容整理成一份 Word 报告", word.conversationId)).json();
  assert.ok(again.wordDocument, JSON.stringify(again));
  assert.ok(calls[4].input.conversation.some(item => item.content.includes("Kauf und Pacht im Vergleich")));
});

test("an unrelated message after slides stays ordinary chat", async t => {
  const calls = model(t, { action: "create", deck }, { requirements: [met("PPT")], unsupported: [] }, { action: "other" });
  const created = await (await send("做一份德语PPT")).json();
  const { answerSlidesRequest } = slidesRequest;
  assert.equal(await answerSlidesRequest({ supabase: client, userId: owner, question: "谢谢，今天天气怎么样？", intent: null, conversationId: created.conversationId, continued: true,
    requestMessageId: crypto.randomUUID(), access: true, now: new Date(), currentDate: "2026-12-23", startedAt: Date.now() }), null);
  assert.equal(calls.length, 3);
  const result = await (await send("你能做PPT吗？")).json();
  assert.match(result.answer, /暂不支持图片/);
});

test("a Chinese request is not answered with a German presentation", async t => {
  const german = { action: "create", deck: { title: "销售", language: "de", slides: [{ layout: "cover", title: "Umsatz", text: "" }, { layout: "bullets", title: "Der Umsatz steigt", items: ["Januar", "Februar"] }] } };
  const chinese = { action: "create", deck: { title: "销售", language: "zh", slides: [{ layout: "cover", title: "销售额", text: "" }, { layout: "bullets", title: "销售额上升", items: ["一月", "二月"] }] } };
  const checked = { requirements: [{ text: "PPT", met: true, note: "" }], unsupported: [] };
  const calls = model(t, german, chinese, checked);
  const body = await (await send("做一份关于销售的 PPT")).json();
  assert.equal(body.slideDeck.content.slides[1].title, "销售额上升", JSON.stringify(body).slice(0, 400));
  assert.equal(calls.length, 3);
  // A named language is respected without asking again.
  const more = model(t, german, checked);
  const named = await (await send("用德语做一份关于销售的 PPT")).json();
  assert.equal(named.slideDeck.content.slides[1].title, "Der Umsatz steigt");
  assert.equal(more.length, 2);
});

const styled = [
  { layout: "cover", title: "Größe & Übung", text: "Fach Wirtschaft", icon: "heart" },
  { layout: "cards", title: "Drei Begriffe", items: [{ title: "Pflicht", text: "Fast alle sind versichert", icon: "shield" }, { title: "Gesetz", text: "SGB III", icon: "book-open" }, { title: "Träger", text: "" }], notes: "Langsam sprechen" },
  { layout: "process", title: "Wer hat Anspruch?", start: 2, items: [{ title: "Gemeldet?", text: "persönlich", otherwise: "Erst melden" }, { title: "Geld", text: "jeden Monat" }] },
  { layout: "process", title: "Drei Schritte", items: [{ title: "Melden", text: "früh", icon: "calendar" }, { title: "Antrag", text: "" }, { title: "Suchen", text: "aktiv" }] },
  { layout: "timeline", title: "Geschichte", items: [{ label: "1927", title: "Gesetz", text: "Start" }, { label: "1998", title: "SGB III", text: "" }] },
  { layout: "compare", title: "Zwei Wege", left: "ALG I", right: "Grundsicherung", rows: [{ label: "Geld aus", left: "Beiträgen", right: "Steuern" }, { label: "Dauer", left: "begrenzt", right: "unbegrenzt" }] },
  { layout: "stats", title: "Zahlen", stats: [{ value: "2,6 %", label: "vom Lohn" }, { value: "39 €", label: "Anteil" }], text: "Beispiel" },
  { layout: "columns", title: "Beide Seiten", left: { heading: "Pro", items: ["A"] }, right: { heading: "Contra", items: ["B"] } },
  { layout: "closing", title: "Danke!", text: "", icon: "trophy" },
];

test("every look keeps the content of the new layouts in the file", async () => {
  for (const style of ["modern", "playful", "dark", "elegant", "pixel"]) {
    const content = { title: "Vortrag", language: "de", color: "blue", style, slides: styled };
    assert.ok(isSlideDeck(content));
    assert.ok(styled.every(slide => splitSlide(slide, style)?.length === 1), style);
    const bytes = await generateSlidesFile(content, "2026-12-24T10:00:00.000Z");
    await validateSlidesBytes(content, bytes);
    const back = await readSlidesFile(bytes);
    assert.equal(back.style, style);
    assert.equal(back.color, "blue");
    assert.deepEqual(back.slides, styled, style);
  }
});

test("a presentation without a style looks as before", async () => {
  const content = { title: "Alt", language: "de", color: "green", slides: [{ layout: "cover", title: "Alt", text: "" }, { layout: "bullets", title: "Punkte", ordered: false, items: ["Eins", "Zwei"] }] };
  const zip = await JSZip.loadAsync(await generateSlidesFile(content, "2026-12-24T10:00:00.000Z"));
  assert.match(await zip.file("ppt/theme/theme1.xml").async("string"), /name="AIASK green"/);
  assert.equal((await readSlidesFile(await generateSlidesFile(content, "2026-12-24T10:00:00.000Z"))).style, undefined);
});

test("diagrams that are too long continue on another slide", () => {
  const steps = Array.from({ length: 12 }, (_, index) => ({ title: `Schritt ${index + 1}`, text: "Eine kurze Erklärung zu diesem Schritt" }));
  const parts = splitSlide({ layout: "process", title: "Ablauf", items: steps }, "modern");
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flatMap(part => part.items), steps);
  assert.equal(parts[1].start, parts[0].items.length + 1);
  const long = "Ein sehr langer Satz mit vielen Worten. ".repeat(14).trim();
  const list = splitSlide({ layout: "cards", title: "Lang", items: [{ title: "Eins", text: long }, { title: "Zwei", text: long }, { title: "Drei", text: long }] }, "modern");
  assert.ok(list.every(part => fitSlide(part, "modern").fits));
  assert.ok(JSON.stringify(list).includes("Drei"));
});

test("answers of the model become valid diagrams", () => {
  const value = { title: "T", language: "de", style: "PIXEL", color: "blue", slides: [{ layout: "cover", title: "T", text: "", icon: "no-such-icon" },
    { layout: "cards", title: "Karten", items: [{ icon: "Shield", title: "**Pflicht**", text: "x" }, "**Gesetz:** SGB III"] },
    { layout: "timeline", title: "Ohne Datum", items: [{ title: "A", text: "" }, { title: "B", text: "" }] },
    { layout: "compare", title: "V", left: { heading: "L" }, right: "R", rows: [["Preis", "1", "2"]] }] };
  const result = normalizeDeck(value, new Map(), [], "modern");
  assert.equal(result.style, "pixel");
  assert.equal(result.slides[0].icon, undefined);
  assert.deepEqual(result.slides[1].items, [{ title: "Pflicht", text: "x", icon: "shield" }, { title: "Gesetz", text: "SGB III" }]);
  assert.equal(result.slides[2].layout, "process");
  assert.deepEqual(result.slides[3].rows, [{ label: "Preis", left: "1", right: "2" }]);
  assert.equal(normalizeDeck({ ...value, style: "none" }, new Map(), [], "modern").style, "modern");
  assert.equal("style" in normalizeDeck({ ...value, style: undefined }), false);
});

test("only the first list of key phrases stays a list", () => {
  const points = title => ({ layout: "bullets", title, ordered: false, items: ["**Eins:** a", "**Zwei:** b", "**Drei:** c"] });
  const result = enliven({ title: "T", language: "de", color: "blue", style: "modern", slides: [points("A"), points("B"), { ...points("C"), items: ["Eins", "Zwei", "Drei"] }] });
  assert.deepEqual(result.slides.map(slide => slide.layout), ["bullets", "cards", "bullets"]);
  assert.deepEqual(result.slides[1].items[0], { title: "Eins", text: "a" });
});

test("a new presentation gets a look, a changed one keeps its own, and changeable facts are named", async t => {
  const plain = { ...deck, style: undefined, slides: deck.slides.map((item, index) => index ? item : { ...item, notes: "Beitragssatz 2,6 % (2026)" }) };
  const calls = model(t, { action: "create", deck: plain, verify: ["Beitragssatz 2,6 % (Stand 2026)"] }, { requirements: [met("PPT")], unsupported: [] },
    { action: "revise", deck: plain }, { requirements: [met("PPT")], unsupported: [] });
  const created = await (await send("做一份德语PPT")).json();
  assert.equal(created.slideDeck.content.style, "modern");
  assert.match(created.answer, /使用前请核对[\s\S]*2,6 %/);
  const revised = await (await send("把标题改短一点", created.conversationId)).json();
  assert.equal(revised.slideDeck.content.style, "modern");
  assert.equal(calls[2].input.previousDeck.style, "modern");
});

test("orders without a verb are understood, remarks about a file are not", () => {
  for (const order of ["5min Vortrag über Arbeitslosenversicherung, Fach Wirtschaft, als PPT mit Stichpunkten für den Vortrag. Coole Pixel Design",
    "5min Vortrag über Arbeitslosenversicherung Fach Wirtschaft\nVortrag in ppt oder pdf und stichpunkte für vortragen\nCoole Pixel Design",
    "PPT zum Thema Klimawandel, 8 Folien", "一份关于新能源汽车的PPT，8页", "PPT：关于德国展会", "A 5 minute talk about bees as slides"])
    assert.equal(classifySlidesIntent(order), "write", order);
  assert.equal(classifySlidesIntent("5min Vortrag über Leihräder als PPT, 5 Folien, mit einem Ja/Nein-Ablaufdiagramm: Ist das Rad beschädigt?"), "write");
  for (const remark of ["Ist der Vortrag als PPT da: ja oder nein?", "Der Vortrag über Bienen ist als PPT im Anhang", "I have a talk about bees as slides", "这份关于展会的PPT讲了什么", "总结关于展会的PPT", "Ich habe den Vortrag als PPT bekommen", "Wie lang ist die PPT über Bienen?"])
    assert.notEqual(classifySlidesIntent(remark), "write", remark);
});

test("showing one slide differently replaces it instead of adding a slide", () => {
  const { replaceInPlace, statementsToVerify } = require("../src/lib/documents/slides-generation.ts");
  const { NOTHING } = require("../src/lib/documents/word-generation.ts");
  const list = title => ({ layout: "bullets", title, ordered: false, items: [title + " eins", title + " zwei"] });
  const flow = { layout: "process", title: "Neu", items: [{ title: "Gemeldet?", text: "", otherwise: "Kein Geld" }, { title: "Antrag?", text: "" }] };
  const base = { title: "T", language: "de", color: "blue", slides: [list("A"), list("B"), list("C")] };
  const doubled = { ...base, slides: [list("A"), flow, list("B"), list("C")] };
  const titles = deck => deck.slides.map(item => item.title).join();
  for (const request of ["Folie 2 als Flussdiagramm", "第2页改成流程图", "Turn slide 2 into a flow chart"]) assert.equal(titles(replaceInPlace(request, base, doubled)), "A,Neu,C", request);
  for (const request of ["Füge vor Folie 2 ein Flussdiagramm ein", "在第2页前加一页流程图", "Add a flow chart before slide 2", "Als Flussdiagramm"]) assert.equal(replaceInPlace(request, base, doubled).slides.length, 4, request);
  assert.equal(replaceInPlace("Folie 2 als Flussdiagramm", base, { ...base, slides: [list("A"), flow, list("C")] }).slides.length, 3);
  for (const word of ["keine", "None.", "无", "-"]) assert.ok(NOTHING.test(word), word);
  assert.ok(!NOTHING.test("keine Quellenangabe"));
  const rates = { ...base, slides: [list("60 Prozent"), list("67 % mit Kind")] };
  assert.deepEqual(statementsToVerify(["60 % vom Netto, mit Kind 67 Prozent", "Ziel 55 %", "Seit 2020 Pflicht"], rates), ["60 % vom Netto, mit Kind 67 Prozent", "Seit 2020 Pflicht"]);
});
test("the decoration of covers and closing slides stays clear of their text", () => {
  const { coverBoxes, coverIcon, decoration } = require("../src/lib/documents/slides-style.ts");
  for (const style of ["modern", "playful", "dark", "elegant", "pixel"]) {
    const { title, text } = coverBoxes(style);
    const circles = decoration(style, true).filter(item => item.kind === "ellipse");
    if (style !== "pixel") assert.ok(circles.length, style);
    for (const area of [title, text]) {
      for (const { name, box, width = 0 } of circles) {
        const [x, y] = [box.x + box.w / 2, box.y + box.h / 2];
        const distance = Math.hypot(x - Math.min(Math.max(x, area.x), area.x + area.w), y - Math.min(Math.max(y, area.y), area.y + area.h));
        assert.ok(distance >= box.w / 2 + width / 2, `${style}: ${name}`);
      }
      for (const { name, box } of coverIcon("star", style)) assert.ok(box.x >= area.x + area.w || box.y + box.h <= area.y, `${style}: ${name}`);
    }
  }
});
