const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { pathToFileURL } = require("node:url");
const ts = require("typescript");
const JSZip = require("jszip");
const mammoth = require("mammoth");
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
const { GET: download } = require("../src/app/api/ai/conversations/[id]/word/route.ts");
const files = require("../src/lib/documents/generated-files.ts");
const { classifyWordIntent, isWordContent, isWordSnapshot, classifyPdfIntent, requestsCurrentFile, requestsExport, wordPlaceholders, wordPlainText } = require("../src/lib/documents/word-contracts.ts");
const { generateWordFile, validateWordBytes } = require("../src/lib/documents/word-file.ts");
const { generatePdfFile } = require("../src/lib/documents/pdf-file.ts");
const { normalizeWordContent, removeUnsupported, unexplainedLoss } = require("../src/lib/documents/word-generation.ts");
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
  return download(new NextRequest(`https://example.invalid/word?message=${requestMessageId}&artifact=${id}`), { params: Promise.resolve({ id: conversationId }) });
}
async function pdfText(bytes) {
  const { getDocument } = await import(pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")));
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) pages.push((await (await pdf.getPage(n)).getTextContent()).items);
  await task.destroy();
  return { pages, text: pages.flat().map(item => item.str + (item.hasEOL ? "\n" : "")).join("") };
}
const rawText = async bytes => (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;

beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  account = owner;
  access = true;
  for (const table of Object.values(db)) table.length = 0;
  storedFiles.clear();
});

test("Word requests are recognized without taking over chat, reading or other formats", () => {
  for (const q of ["写一封德语投诉信，附上中文对照，语气正式，做成 Word", "请把上面的内容生成word文档", "帮我起草一份租房合同，要 Word 格式，里面加一个费用表格",
    "把小票明细整理成 Word", "把这个 Excel 转成 Word", "Create a Word document with a project report", "Turn this into a docx", "Can you write a cover letter as a Word file?",
    "Erstelle ein Word-Dokument mit einem Kündigungsschreiben", "Bitte als Word speichern", "翻译这个Word文档"]) assert.equal(classifyWordIntent(q), "write", q);
  for (const q of ["What does this word mean?", "Write a 500 word essay", "In other words, create a plan", "写一封德语投诉信", "把这个 Word 转成 Excel 表格", "把Word转成PDF",
    "总结 report.docx", "总结这份 Word 文档", "怎么在 Word 里创建目录？", "How do I create a Word document?", "生成Excel表格", "Forgot my password, create a new one"]) assert.equal(classifyWordIntent(q), null, q);
  for (const q of ["你能生成Word文档吗？", "Can you create Word documents?", "Kannst du Word-Dokumente erstellen?"]) assert.equal(classifyWordIntent(q), "capability", q);
  for (const q of ["下载刚才的Word", "Where is my Word document?", "找到昨天的 Word 文档"]) assert.equal(classifyWordIntent(q), "retrieve", q);
  assert.equal(requestsCurrentFile("下载"), true);
  assert.equal(requestsCurrentFile("下载并翻译成英文"), false);
});

test("a format named with any verb, and a poster without a format, become a file", () => {
  for (const q of ["请陈述这张图片上的内容，并用WORD形式展示出来", "请把内容做成一份简单的海报", "我需要一份WORD版的简单海报", "Describe the picture and show it as a Word document",
    "Beschreibe das Bild und zeig es als Word-Dokument", "Mach daraus ein Plakat", "Create a simple flyer from this"]) assert.equal(classifyWordIntent(q), "write", q);
  for (const q of ["这张海报上写了什么？", "怎么做海报？", "海报做好了", "把海报做成PPT", "Describe this poster", "明天提醒我做海报", "展示一下我的日历"]) assert.equal(classifyWordIntent(q), null, q);
  assert.equal(classifyPdfIntent("把图片内容用PDF形式展示出来"), "write");
});

test("the .docx contains every part, restarts numbering and is reproducible", async () => {
  const content = { title: "Bericht & <Plan>", showTitle: true, language: "de", style: { font: "Arial", fontSize: 12, lineSpacing: 1.5, pageNumbers: true }, blocks: [
    { type: "heading", level: 1, text: "Übersicht" }, { type: "paragraph", text: "Ein **wichtiger** Punkt\nneue Zeile 😀 \u0007中文", align: "justify" },
    { type: "list", ordered: true, items: ["eins", "zwei"] }, { type: "list", ordered: false, items: ["Punkt"] }, { type: "list", ordered: true, items: ["wieder eins"] },
    { type: "table", columns: ["Artikel", "Preis"], rows: [["Schraube", "1,50 €"], ["Winkel", "3,00 €"]] },
    { type: "pagebreak" }, { type: "table", columns: ["", ""], rows: [["links", "rechts"]] },
  ] };
  assert.equal(isWordContent(content), true);
  const bytes = await generateWordFile(content, "2026-12-23T10:00:00.000Z");
  await validateWordBytes(content, bytes);
  assert.deepEqual(await generateWordFile(content, "2026-12-23T10:00:00.000Z"), bytes);
  const zip = await JSZip.loadAsync(bytes);
  const part = name => zip.file(name).async("string");
  const main = await part("word/document.xml");
  for (const name of Object.keys(zip.files)) assert.doesNotMatch(await part(name), /undefined|NaN|\[object|\u0007/, name);
  assert.match(main, /Bericht &amp; &lt;Plan&gt;/);
  assert.match(main, /<w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t xml:space="preserve">wichtiger/);
  assert.deepEqual([...main.matchAll(/w:numId w:val="(\d)"/g)].map(match => match[1]), ["2", "2", "1", "3"]);
  assert.equal(main.match(/<w:tblHeader\/>/g).length, 1, "a table without headings has no heading row");
  assert.equal([...main.matchAll(/<w:gridCol w:w="(\d+)"/g)].slice(0, 2).reduce((sum, match) => sum + Number(match[1]), 0), 9070);
  assert.match(await part("word/footer1.xml"), / PAGE /);
  assert.match(await part("word/styles.xml"), /w:ascii="Arial".*w:val="24"/s);
  const html = (await mammoth.convertToHtml({ buffer: bytes })).value;
  assert.match(html, /<h1>Übersicht<\/h1>/);
  assert.match(html, /<ol><li>eins<\/li><li>zwei<\/li><\/ol><ul><li>Punkt/);
  await assert.rejects(validateWordBytes({ ...content, title: "Anderer Titel" }, bytes), /missing part/);
});

test("a justified paragraph with line breaks never stretches a short line", async () => {
  const content = { ...letter, blocks: [
    { type: "paragraph", align: "justify", text: "Sehr geehrte Damen und Herren,\n\nseit Montag ist die **Heizung** defekt.\nBitte helfen Sie." },
    { type: "paragraph", align: "justify", text: "Vor **fett\nweiter fett** danach" },
    { type: "paragraph", align: "right", text: "Berlin\n23.12.2026" },
  ] };
  const bytes = await generateWordFile(content, "2026-12-23T10:00:00.000Z");
  await validateWordBytes(content, bytes);
  const main = await (await JSZip.loadAsync(bytes)).file("word/document.xml").async("string");
  const paragraphs = main.match(/<w:p>.*?<\/w:p>/gs);
  assert.equal(paragraphs.length, 5);
  for (const item of paragraphs) assert.ok(!(item.includes('w:val="both"') && item.includes("<w:br/>")), item);
  assert.match(paragraphs[0], /^<w:p><w:pPr><w:jc w:val="both"\/><\/w:pPr>/, "a blank line keeps normal paragraph spacing");
  assert.match(paragraphs[1], /<w:spacing w:after="0"\/><w:jc w:val="both"\/>/, "a single break keeps the lines together");
  assert.match(paragraphs[4], /w:val="right".*<w:br\/>/);
});

test("small format variations are accepted without losing text", () => {
  const content = normalizeWordContent({ document: { title: " Plan ", showTitle: true, language: "zh", style: { fontSize: "12pt", font: "<bad>" }, blocks: [
    { type: "heading1", text: "Plan" }, "一段文字", { type: "numbered_list", items: [{ text: "一" }, "二"] }, { type: "unordered_list", items: ["三"] },
    { type: "table", headers: ["A", "B"], rows: [{ A: "1", B: 2 }, ["x", "y", "多一列"]] }, { type: "note", content: "未知类型" }, { type: "table", columns: [], rows: [] }] } });
  assert.deepEqual(content.style, { fontSize: 12 });
  assert.deepEqual(content.blocks, [{ type: "paragraph", text: "一段文字" }, { type: "list", ordered: true, items: ["一", "二"] }, { type: "list", ordered: false, items: ["三"] },
    { type: "table", columns: ["A", "B", ""], rows: [["1", "2", ""], ["x", "y", "多一列"]] }, { type: "paragraph", text: "未知类型" }]);
  assert.equal(normalizeWordContent({ title: "Beschwerde_Baumarkt__CN.docx", blocks: ["x"] }).title, "Beschwerde Baumarkt CN");
  assert.throws(() => normalizeWordContent({ title: "Leer", blocks: [] }));
  assert.deepEqual(wordPlaceholders({ ...letter, blocks: [{ type: "paragraph", text: "[Name] [1] 【电话】 [Name]" }] }), ["[Name]", "【电话】"]);
  const long = { ...letter, blocks: [{ type: "paragraph", text: "x".repeat(1000) }] };
  assert.equal(unexplainedLoss("改一下日期", long, letter), true);
  assert.equal(unexplainedLoss("请缩短", long, letter), false);
});

test("a new Word document is checked, saved, downloadable and changed in the same conversation", async t => {
  const calls = model(t,
    { action: "create", document: letter }, { requirements: [met("德语投诉信"), met("语气正式")] },
    { action: "revise", document: { ...letter, blocks: [...letter.blocks, { type: "paragraph", text: "Frist: 14 Tage" }] } }, { requirements: [met("加上14天期限")] });
  const first = await send("写一封德语投诉信，语气正式，做成 Word");
  assert.equal(first.status, 200);
  const one = await first.json();
  assert.equal(isWordSnapshot(one.wordDocument), true);
  assert.equal(one.saved, true);
  assert.equal(one.wordDocument.fileName, "Reklamation Bohrmaschine.docx");
  assert.match(one.answer, /已完成：\n- 德语投诉信\n- 语气正式/);
  assert.match(one.answer, /发送前请补上：\[Ihr Name\]、\[Ihre Anschrift\]/);
  assert.doesNotMatch(one.answer, /没有完成/);
  assert.equal(calls[0].body.thinking.type, "disabled");
  assert.match(calls[0].input.currentDate, /^\d{4}-\d{2}-\d{2}/);
  assert.equal(calls[1].input.document.title, letter.title, "the check reads the finished document");

  const file = await getFile(one.wordDocument);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition"), /filename\*=UTF-8''Reklamation%20Bohrmaschine\.docx/);
  assert.match(await rawText(await file.arrayBuffer()), /hiermit reklamiere ich/);

  // No "Word" in this message: the conversation already has the document.
  const second = await (await send("再加上14天的期限", one.conversationId)).json();
  assert.deepEqual(calls[2].input.previousDocument, letter);
  assert.equal(second.wordDocument.artifact.version, 2);
  assert.equal(second.wordDocument.artifact.parentArtifactId, one.wordDocument.artifact.id);
  assert.equal(second.wordDocument.fileName, "Reklamation Bohrmaschine v2.docx");
  assert.match(second.answer, /第 2 版/);

  assert.deepEqual(db.generated_files.map(row => [row.kind, row.version, row.parent_id, row.storage_path === `${owner}/${row.id}.docx`]),
    [["docx", 1, null, true], ["docx", 2, one.wordDocument.artifact.id, true]]);
  assert.match(await rawText(storedFiles.get(db.generated_files[1].storage_path)), /Frist: 14 Tage/);

  // Asking for the file makes no model call and no new version.
  const again = await (await send("下载刚才的 Word", one.conversationId)).json();
  assert.equal(again.wordDocument.artifact.id, second.wordDocument.artifact.id);
  assert.equal(db.generated_files.length, 2);
  assert.equal((await files.listGeneratedFiles(client, owner)).pending, 0);
  assert.equal(calls.length, 4);

  assert.equal((await getFile(one.wordDocument, { id: second.wordDocument.artifact.id })).status, 404);
  account = crypto.randomUUID();
  assert.equal((await getFile(one.wordDocument)).status, 404, "another account cannot download it");
});

test("a missed part is repaired once, and what still fails is stated plainly", async t => {
  const translated = { ...letter, blocks: [...letter.blocks, { type: "heading", level: 1, text: "中文对照" }, { type: "paragraph", text: "尊敬的女士们、先生们" }] };
  const calls = model(t, { action: "create", document: letter },
    { requirements: [met("德语投诉信"), { text: "附上中文对照", met: false, note: "没有中文" }, { text: "加上公司徽标", met: false, note: "暂不支持图片" }] },
    { action: "revise", document: translated }, { requirements: [met("德语投诉信"), met("附上中文对照"), { text: "加上公司徽标", met: false, note: "暂不支持图片" }] });
  const result = await (await send("写一封德语投诉信，附上中文对照，加上公司徽标，生成 Word")).json();
  assert.deepEqual(calls[2].input.missing.map(item => item.text), ["附上中文对照", "加上公司徽标"]);
  assert.match(result.answer, /没有完成：\n- 加上公司徽标：暂不支持图片\n\n已完成：\n- 德语投诉信\n- 附上中文对照/);
  assert.equal(result.wordDocument.artifact.version, 1, "a repair is not a second version");
  assert.match(await rawText(storedFiles.values().next().value), /尊敬的女士们/);
});

test("an invalid answer is requested again, and a failed check is not presented as success", async t => {
  const calls = model(t, { action: "create", document: { title: "Leer", blocks: [] } }, { action: "create", document: letter }, { nonsense: true });
  const result = await (await send("Create a complaint letter as a Word document")).json();
  assert.match(calls[1].system, /previous answer was rejected/);
  assert.deepEqual(result.wordDocument.requirements, []);
  assert.match(result.answer, /could not be checked automatically/);
  assert.doesNotMatch(result.answer, /Done:/);
});

test("ordinary chat continues normally after a Word document", async t => {
  const calls = model(t, { action: "create", document: letter }, { requirements: [met("Letter")] }, { action: "other" });
  const { conversationId } = await (await send("Create a complaint letter as a Word document")).json();
  global.fetch.mock.mockImplementation(async (url, init) => {
    const body = JSON.parse(init.body);
    const system = body.messages?.[0]?.content ?? "";
    calls.push({ system, url });
    if (/Word documents for AIASK/.test(system)) return reply({ action: "other" });
    return url.endsWith("/responses") ? Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Usually 14 days." }] }] }) : reply("Usually 14 days.");
  });
  const response = await send("How long do they usually have to answer?", conversationId);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.wordDocument, undefined);
  assert.match(result.answer, /14 days/);
  assert.equal(db.generated_files.length, 1);
});

test("a selected private original is used as the source and respects AI Data Access", async t => {
  db.documents.push({ id: letterId, user_id: owner, title: "Mieterhöhung" });
  const calls = model(t, { action: "create", document: letter }, { requirements: [met("回复信")] });
  const context = { selectedDocumentId: letterId, readOriginal: true };
  const result = await (await send("根据这封信写一封回复，做成 Word", undefined, { context })).json();
  assert.equal(calls[0].input.sourceText, letterText);
  assert.deepEqual(result.wordDocument.sourceDocumentIds, [letterId]);
  assert.deepEqual(result.documentContext.documents, [{ id: letterId, title: "Mieterhöhung" }]);
  access = false;
  assert.equal((await send("根据这封信写一封回复，做成 Word", undefined, { context })).status, 403);
  const change = await send("语气更强硬一点", result.conversationId);
  assert.equal(change.status, 403);
  assert.equal((await change.json()).error.code, "access_required");
  assert.equal(calls.length, 2, "nothing is sent to the model without access");
});

test("a repeated request returns the saved document, and an unsaved one can be retried", async t => {
  model(t, { action: "create", document: letter }, { requirements: [met("Brief")] }, { action: "create", document: letter }, { requirements: [met("Brief")] });
  const requestId = crypto.randomUUID();
  failNextReply = true;
  const failed = await send("Erstelle ein Word-Dokument mit einer Reklamation", undefined, { requestId });
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error.code, "word_save_failed");
  assert.equal(db.generated_files.length, 0, "no file is listed for an answer that was not saved");
  const retried = await (await send("Erstelle ein Word-Dokument mit einer Reklamation", undefined, { requestId })).json();
  assert.match(retried.answer, /Das Word-Dokument .* ist fertig/);
  const repeated = await (await send("Erstelle ein Word-Dokument mit einer Reklamation", undefined, { requestId })).json();
  assert.equal(repeated.wordDocument.artifact.id, retried.wordDocument.artifact.id);
});

test("Files saves a missing Word document later and before its conversation is deleted", async t => {
  model(t, { action: "create", document: letter }, { requirements: [met("Letter")] });
  const { conversationId, wordDocument } = await (await send("Create a complaint letter as a Word document")).json();
  db.generated_files.length = 0;
  storedFiles.clear();
  assert.equal((await files.listGeneratedFiles(client, owner)).pending, 1);
  const synced = await files.syncGeneratedFiles(client, owner);
  assert.deepEqual([synced.saved, synced.pending, synced.files[0].kind, synced.files[0].title], [1, 0, "docx", letter.title]);
  db.generated_files.length = 0;
  await files.keepConversationFiles(client, owner, conversationId);
  assert.deepEqual(db.generated_files.map(row => row.id), [wordDocument.artifact.id]);
});

test("questions about Word are answered without the model", async t => {
  const calls = model(t);
  assert.match((await (await send("你能生成Word文档吗？")).json()).answer, /可以。/);
  assert.match((await (await send("Where is my Word document?")).json()).answer, /Created by AIASK/);
  assert.equal(calls.length, 0);
});

test("a PDF is made only when it is the wanted result, not when one is mentioned", () => {
  for (const q of ["写一封德语投诉信，附上中文对照，做成 PDF", "生成一份租房合同PDF", "帮我写个PDF报告", "导出成PDF", "把Word转成PDF", "把这封信转成 PDF 格式", "请给我一份PDF版的简历",
    "Create a PDF with a project report", "Write a cover letter as a PDF", "Turn this into a PDF", "Generate a two page PDF about bees", "export as pdf",
    "Erstelle ein PDF mit einem Kündigungsschreiben", "Bitte als PDF speichern", "把这个PDF翻译成德语，做成新的PDF"]) assert.equal(classifyPdfIntent(q), "write", q);
  for (const q of ["总结这个PDF", "这份 PDF 里写了什么？", "翻译这个PDF", "写一份这个PDF的总结", "请做PDF的摘要", "写一封信回复 brief.pdf", "我收到了合同的PDF，帮我看看", "Summarize this PDF", "Write a summary of the PDF",
    "Create a task from this PDF", "I received the contract as a PDF, what should I check?", "Fasse das PDF zusammen", "Ich habe den Vertrag als PDF bekommen", "把这个PDF转成Word", "把PDF里的表格做成Excel",
    "Turn this PDF into a Word document", "How do I save a file as PDF?", "怎么把文件转成PDF？", "提醒我明天把合同发成PDF", "Write a poem"]) assert.equal(classifyPdfIntent(q), null, q);
  for (const q of ["你能生成PDF吗？", "Can you create PDF files?", "Kannst du PDFs erstellen?"]) assert.equal(classifyPdfIntent(q), "capability", q);
  for (const q of ["导出成PDF", "下载 PDF", "把这封信转成 PDF", "请把它保存为PDF格式", "Export it as a PDF please", "Can I get this as PDF?", "Bitte als PDF speichern", "把这个Word转成PDF"]) assert.equal(requestsExport(q), "pdf", q);
  for (const q of ["再导出成 Word", "Turn this PDF into Word", "give me the word file"]) assert.equal(requestsExport(q), "docx", q);
  for (const q of ["加上14天期限，导出成PDF", "写一封新的信，做成PDF", "生成一份报告PDF", "Create a letter as PDF", "Translate it to English as PDF", "导出 Word 和 PDF", "再正式一点"]) assert.equal(requestsExport(q), null, q);
});

test("the PDF keeps every character, splits long tables and is reproducible", async () => {
  const rows = Array.from({ length: 70 }, (_, index) => [index % 9 ? "Schraube" : "Winkel verzinkt, mit einem sehr langen Namen für zwei Zeilen in dieser Spalte", "钢丝绳夹", String(index + 1), (index + 1) + ",50 €"]);
  const content = { title: "Bericht – 女士 & <Plan>", showTitle: true, language: "de", style: { font: "Arial", fontSize: 12, lineSpacing: 1.5, pageNumbers: true }, blocks: [
    { type: "heading", level: 1, text: "Übersicht" }, { type: "paragraph", align: "justify", text: "Sehr geehrte Damen und Herren,\n\n„Größe“ ‒ ein **wichtiger** Punkt. ".padEnd(900, "Die Beleuchtung im Treppenhaus ist ausgefallen. ") },
    { type: "paragraph", align: "justify", text: "尊敬的女士们、先生们：“首先”，请在**14天**内回复，生产用工停止。".repeat(5) }, { type: "list", ordered: true, items: ["eins", "二"] },
    { type: "paragraph", text: "https://example.invalid/" + "abc/".repeat(60) + "\nZażółć gęślą · Привет · Ελληνικά ☐" },
    { type: "table", columns: ["Artikel", "名称", "Menge", "Preis"], rows }, { type: "pagebreak" }, { type: "paragraph", text: "Ende" },
  ] };
  const { bytes, pages, omitted } = generatePdfFile(content);
  assert.deepEqual(generatePdfFile(content).bytes, bytes);
  assert.deepEqual(omitted, []);
  const read = await pdfText(bytes);
  assert.equal(read.pages.length, pages);
  assert.ok(pages >= 5);
  const count = value => [...value.replace(/\s+/g, "")].reduce((all, item) => all.set(item, (all.get(item) || 0) + 1), new Map());
  const found = count(read.text);
  for (const [character, times] of count(wordPlainText(content).replace(/‒/g, "–").replace(/☐/g, "□"))) assert.ok(found.get(character) >= times, character);
  assert.doesNotMatch(read.text, /[\u2e80-\u2fdf\u2012]/, "copied text uses the normal characters");
  assert.ok(read.text.match(/Menge/g).length >= 3, "the heading row is repeated on every page");
  for (const [index, items] of read.pages.entries()) {
    assert.ok(items.some(item => item.str === String(index + 1) && item.transform[5] < 40), "page number " + (index + 1));
    for (const item of items) {
      assert.ok(item.transform[4] >= 70 && item.transform[4] + item.width <= 595.28 - 70, "inside the margins: " + item.str);
      assert.ok(item.str.trim() === "" || item.transform[5] < 40 || item.transform[5] > 70, "above the footer: " + item.str);
    }
  }
  // The salutation line of a justified paragraph is not stretched.
  const greeting = read.pages[0].filter(item => /Sehr|geehrte|Damen|Herren/.test(item.str));
  assert.ok(Math.max(...greeting.map(item => item.transform[4] + item.width)) < 320);
});

test("unsupported writing is refused and missing symbols are reported", async t => {
  assert.throws(() => generatePdfFile({ ...letter, blocks: [{ type: "paragraph", text: "مرحبا" }] }), { name: "PdfTextError" });
  assert.deepEqual(generatePdfFile({ ...letter, blocks: [{ type: "paragraph", text: "Hallo 😀 Welt" }] }).omitted, ["😀"]);
  model(t, { action: "create", document: { ...letter, blocks: [{ type: "paragraph", text: "مرحبا" }] } }, { requirements: [met("Letter")] },
    { action: "create", document: { ...letter, blocks: [{ type: "paragraph", text: "Hallo 😀 Welt" }] } }, { requirements: [met("Letter")] });
  const refused = await send("Write an Arabic letter as a PDF");
  assert.equal(refused.status, 422);
  assert.match((await refused.json()).error.message, /as Word instead/);
  assert.equal(db.generated_files.length, 0);
  const result = await (await send("Write a letter with an emoji as a PDF")).json();
  assert.match(result.answer, /Not done:\n- Show symbols the PDF does not support: 😀/);
});

test("a new PDF is checked, saved, downloadable and changed in the same conversation", async t => {
  const calls = model(t, { action: "create", document: letter }, { requirements: [met("德语投诉信")] },
    { action: "revise", document: { ...letter, blocks: [...letter.blocks, { type: "paragraph", text: "Frist: 14 Tage" }] } }, { requirements: [met("加上14天期限")] });
  const one = await (await send("写一封德语投诉信，做成 PDF")).json();
  assert.equal(isWordSnapshot(one.wordDocument), true);
  assert.equal(one.wordDocument.format, "pdf");
  assert.equal(one.wordDocument.fileName, "Reklamation Bohrmaschine.pdf");
  assert.match(one.answer, /^已生成 PDF 文档/);
  assert.match(calls[0].system, /PDF documents for AIASK/);
  assert.match(calls[1].system, /format itself is PDF/);
  const file = await getFile(one.wordDocument);
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.match(file.headers.get("content-disposition"), /Bohrmaschine\.pdf/);
  assert.match((await pdfText(await file.arrayBuffer())).text, /hiermit reklamiere ich/);
  const second = await (await send("再加上14天的期限", one.conversationId)).json();
  assert.equal(second.wordDocument.fileName, "Reklamation Bohrmaschine v2.pdf");
  assert.deepEqual(db.generated_files.map(row => [row.kind, row.version, row.parent_id, row.storage_path === owner + "/" + row.id + ".pdf"]),
    [["pdf", 1, null, true], ["pdf", 2, one.wordDocument.artifact.id, true]]);
  db.generated_files.length = 0;
  storedFiles.clear();
  assert.equal((await files.syncGeneratedFiles(client, owner)).saved, 2);
  assert.match((await pdfText(storedFiles.get(db.generated_files[1].storage_path))).text, /Frist: 14 Tage/);
  assert.equal(isWordSnapshot({ ...one.wordDocument, fileName: "x.docx" }), false);
});

test("a document is exported to the other format without the model and without changes", async t => {
  const calls = model(t, { action: "create", document: letter }, { requirements: [met("Letter")] });
  const word = await (await send("Create a complaint letter as a Word document")).json();
  const pdf = await (await send("Export it as a PDF please", word.conversationId)).json();
  assert.equal(calls.length, 2);
  assert.deepEqual(pdf.wordDocument.content, word.wordDocument.content);
  assert.match(pdf.answer, /exported as PDF. The content is unchanged/);
  assert.doesNotMatch(pdf.answer, /could not be checked/);
  assert.deepEqual(db.generated_files.map(row => [row.kind, row.version, row.parent_id]), [["docx", 1, null], ["pdf", 1, null]]);
  // Asking for either file again returns the saved one.
  assert.equal((await (await send("download the PDF", word.conversationId)).json()).wordDocument.artifact.id, pdf.wordDocument.artifact.id);
  assert.equal((await (await send("give me the word file", word.conversationId)).json()).wordDocument.artifact.id, word.wordDocument.artifact.id);
  assert.equal(db.generated_files.length, 2);
  assert.equal(calls.length, 2);
});

test("statements the user never made are taken out and named in the answer", async t => {
  const invented = { ...letter, blocks: [...letter.blocks, { type: "paragraph", text: "Der Motor ist defekt. Ich habe das Gerät bereits zweimal geprüft. Bitte antworten Sie." }, { type: "paragraph", text: "Ich behalte mir vor, den Preis zu mindern." }] };
  const calls = model(t, { action: "create", document: invented }, { requirements: [met("投诉信")], unsupported: [
    { quote: "Ich habe das Gerät bereits zweimal geprüft.", replacement: "", about: "已检查两次" },
    { quote: "Ich behalte mir vor, den Preis zu mindern.", replacement: "", about: "保留减价权利" },
    { quote: "Dieser Satz steht nicht im Dokument.", replacement: "", about: "附有照片" }] });
  const result = await (await send("电钻的电机坏了，写一封德语投诉信，做成 Word")).json();
  assert.equal(calls.length, 2);
  const text = await rawText(storedFiles.values().next().value);
  assert.match(text, /Der Motor ist defekt\. Bitte antworten Sie\./);
  assert.doesNotMatch(text, /zweimal|mindern/);
  assert.match(result.answer, /所以没有写进文档。.*：\n- 已检查两次\n- 保留减价权利/);
  assert.doesNotMatch(result.answer, /附有照片/, "a sentence that is not in the document is no reason for a warning");
  assert.match(calls[0].system, /Never add legal claims/);
});

test("removing statements never takes a document apart or touches repeated text", () => {
  const content = { ...letter, blocks: [{ type: "paragraph", text: "**Wichtig:** Eins. Zwei. Zwei. Drei und noch etwas mehr Text." }, { type: "list", ordered: false, items: ["Foto", "Beleg der Zahlung"] }] };
  const result = removeUnsupported(content, [{ quote: "Zwei.", replacement: "", about: "twice" }, { quote: "**Wichtig:", replacement: "", about: "mark" }, { quote: "Preis: 20 % Rabatt", replacement: "", about: "nowhere" }, { quote: "Foto", replacement: "", about: "photo" },
    { quote: "Eins. Zwei. Zwei. Drei und noch etwas mehr Text.", replacement: "", about: "everything" }]);
  assert.deepEqual(result.removed, ["photo"]);
  assert.deepEqual(result.unconfirmed, ["twice", "mark", "everything"]);
  assert.deepEqual(result.content.blocks, [content.blocks[0], { type: "list", ordered: false, items: ["Beleg der Zahlung"] }]);
});

test("questions about PDF are answered without the model", async t => {
  const calls = model(t);
  assert.match((await (await send("你能生成PDF吗？")).json()).answer, /导出成 PDF/);
  assert.equal(calls.length, 0);
});
