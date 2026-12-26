const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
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
const { addPeriod, asksAboutLetter, calendarFile, datesIn, deadlineDate, draftsAlone, isLetterSnapshot, settleDeadline, suggestReminder } = require("../src/lib/letters/letter-contracts.ts");
const { unprovenClaims } = require("../src/lib/letters/letter-facts.ts");
const { requestsLetterReply, leavesAnswerOpen } = require("../src/lib/letters/letter-contracts.ts");
const { classifyWordIntent } = require("../src/lib/documents/word-contracts.ts");
const { claimsPersonalRight, correctTerms, letterTerms } = require("../src/lib/letters/legal-terms.ts");
const { lateness } = require("../src/lib/letters/letter-contracts.ts");
const { classifyEmailIntent } = require("../src/lib/email/email-contracts.ts");
const { classifySelectedDocumentSpreadsheetIntent } = require("../src/lib/documents/conversation-context.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

function model(t, ...answers) {
  const calls = [];
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    // The provider refuses JSON answers unless the prompt names the format.
    assert.match(body.messages[0].content, /json/i);
    calls.push({ system: body.messages[0].content, input: JSON.stringify(body.messages[1].content) });
    assert.ok(answers.length, "unexpected model call");
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answers.shift()) } }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });
  });
  return calls;
}
function send(userMessage, conversationId, { context, headers } = {}) {
  return POST(new NextRequest("https://example.invalid/api/ai/run", {
    method: "POST", headers: { "content-type": "application/json", "X-AIASK-Home": "1", ...headers },
    body: JSON.stringify({ requestId: crypto.randomUUID(), userMessage, partnerRole: "guide", expectedUserId: account, ...(context ? { context } : {}),
      ...(conversationId ? { conversationId, mode: "follow_up", originalIdea: "Start", perspectiveContext: "", history: [{ role: "user", content: userMessage }] } : {}) }),
  }));
}
const file = { selectedDocumentId: letterId, readOriginal: true };
const reading = {
  letter: true, sender: "Hausverwaltung Muster GmbH", email: "post@muster.example", recipient: "Beispiel Bistro", reference: "Aktenzeichen MV-2210", date: "2027-01-04", amount: "", language: "de",
  summary: "房东要求涨租金。", actions: ["在期限前书面答复"], legal: false,
  deadlines: [{ what: "书面答复", quote: "Bitte antworten Sie bis zum 31.01.2027.", date: "2027-01-31", count: 0, unit: "days", from: "other" }],
  reply: { needed: true, reason: "对方要求书面答复", options: ["请对方说明计算依据", "同意涨租"], decides: false },
  senderAddress: "Musterweg 12, 99999 Musterstadt", recipientAddress: "Testallee 5, 99999 Musterstadt",
};
const draft = { action: "create", email: { to: "post@muster.example", cc: "", subject: "Aktenzeichen MV-2210", language: "de", body: "Sehr geehrte Damen und Herren,\n\nbitte erläutern Sie die Berechnung.\n\nMit freundlichen Grüßen\nBeispiel Bistro" } };
const checked = { requirements: [{ text: "德语", met: true, note: "" }], unsupported: [], claims: [] };

beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  access = true;
  for (const table of Object.values(db)) table.length = 0;
  db.documents.push({ id: letterId, user_id: owner, title: "brief.jpg" });
});

test("Only complete dates in the words of the letter count", () => {
  assert.deepEqual(datesIn("bis zum 31.01.2027, 5. März 2027, 3.2.27 oder 2027-04-09"), ["2027-04-09", "2027-01-31", "2027-02-03", "2027-03-05"]);
  assert.deepEqual(datesIn("bis zum 31.01., am 31.02.2027, Az. 12.34.5678"), []);
  assert.deepEqual(datesIn("by March 5, 2027 / 2027年1月8日"), ["2027-01-08", "2027-03-05"]);
  // The model may not add a year or change the day.
  assert.equal(settleDeadline({ what: "x", quote: "bis zum 31.01.", date: "2027-01-31" }, "").date, "");
  assert.equal(settleDeadline({ what: "x", quote: "bis zum 13.01.2027", date: "2027-01-31" }, "").date, "2027-01-13");
  assert.equal(settleDeadline({ what: "x", quote: "", date: "2027-01-31" }, ""), null);
});

test("A period is calculated only from a known day", () => {
  const period = settleDeadline({ what: "x", quote: "innerhalb eines Monats nach Bekanntgabe", count: 1, unit: "months", from: "receipt" }, "2027-01-04");
  assert.equal(deadlineDate(period), "");
  assert.equal(deadlineDate(period, "2027-01-31"), "2027-02-28");
  assert.equal(deadlineDate(settleDeadline({ what: "x", quote: "14 Tage ab Rechnungsdatum", count: 14, unit: "days", from: "letterDate" }, "2027-01-04")), "2027-01-18");
  // A period after another event does not start with the arrival of the letter.
  const event = settleDeadline({ what: "x", quote: "innerhalb von 14 Tagen nach der Begehung", count: 14, unit: "days", from: "other" }, "2027-01-04");
  assert.equal(deadlineDate(event, "2027-01-05"), "");
  assert.equal(deadlineDate(settleDeadline({ what: "x", quote: "14 Tage ab dem 05.01.2027", count: 14, unit: "days", from: "other" }, "")), "2027-01-19");
  // The latest day is never taken for the first one.
  for (const from of ["other", "receipt"]) assert.equal(deadlineDate(settleDeadline({ what: "x", quote: "innerhalb von 14 Tagen, spätestens bis zum 31.01.2027", count: 14, unit: "days", from }, ""), "2027-01-29"), "2027-01-31");
  assert.equal(addPeriod("2027-12-30", 2, "weeks"), "2028-01-13");
  assert.equal(suggestReminder("2027-01-31", "2027-01-04"), "2027-01-28");
  assert.equal(suggestReminder("2027-01-31", "2027-01-29"), "2027-01-30");
  assert.equal(suggestReminder("2027-01-31", "2027-01-31"), "");
});

test("The calendar file reminds without AIASK and keeps long text intact", () => {
  const text = calendarFile({ id: letterId, title: "回复, Hausverwaltung; " + "很长".repeat(40), description: "Zeile 1\nZeile 2", date: "2027-01-31", reminder: { date: "2027-01-28", time: "09:00" }, now: new Date("2027-01-05T10:00:00Z") });
  assert.ok(text.includes("DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201\r\n"));
  assert.ok(text.includes("TRIGGER:-PT3780M") && text.includes("TRIGGER:-PT900M"));
  assert.ok(text.split("\r\n").every(line => Buffer.byteLength(line) <= 75));
  assert.ok(text.replace(/\r\n /g, "").includes("SUMMARY:回复\\, Hausverwaltung\\; " + "很长".repeat(40)));
  assert.ok(text.includes("DESCRIPTION:Zeile 1\\nZeile 2"));
});

test("Questions about a letter are recognized, bills keep their own reading", () => {
  for (const q of ["请解释这个文件，并指出我需要注意的地方。", "这封信说了什么？", "怎么办", "Erkläre mir diese Datei und zeige mir, worauf ich achten muss.", "Explain this file and highlight what needs my attention.", "Was will das Amt?", "请阅读罚单，总结内容", "总结一下", "Fass den Inhalt zusammen", "Summarize this"]) assert.equal(asksAboutLetter(q), true, q);
  for (const q of ["把发票整理一下", "这张收据多少钱", "Was steht auf der Rechnung?", "总价是多少"]) assert.equal(asksAboutLetter(q), false, q);
});

test("A letter becomes a card, and its answer comes with a translation", async t => {
  const calls = model(t, reading, draft, checked, { translation: ["尊敬的女士们、先生们：", "请说明计算依据。"] });
  const first = await (await send("这封信说了什么？", undefined, { context: file })).json();
  assert.equal(first.saved, true);
  assert.ok(isLetterSnapshot(first.letter));
  assert.equal(first.letter.deadlines[0].date, "2027-01-31");
  assert.match(first.answer, /房东要求涨租金[\s\S]*在期限前书面答复/);
  assert.equal(calls.length, 1);
  assert.equal(db.ai_conversation_messages.at(-1).metadata.letter.id, first.letter.id);

  // Words such as Excel or a reminder inside the chosen answer do not change what is made.
  const second = await (await send("请用德语写一封邮件回复这封信：请对方用 Excel 表格说明，并提醒他们", first.conversationId, { headers: { "X-AIASK-Letter-Reply": "email", "X-AIASK-Letter": first.letter.id } })).json();
  assert.equal(second.emailDraft.content.to, "post@muster.example");
  assert.deepEqual(second.emailDraft.sourceDocumentIds, [letterId]);
  assert.match(calls[1].input, /MV-2210/);
  assert.match(calls[1].input, /Beispiel Bistro/);
  assert.match(calls[1].input, /Testallee 5/);
  assert.match(calls[1].input, /Musterweg 12/);
  assert.match(second.answer, /中文对照[\s\S]*> 尊敬的女士们、先生们：\n\n> 请说明计算依据/);
  assert.doesNotMatch(second.emailDraft.content.body, /请说明/);
});

test("Nothing that commits the user is drafted without a choice", async t => {
  model(t, reading, { ...reading, reply: { ...reading.reply, decides: true } }, { ...reading, reply: { needed: true, reason: "", options: ["同意"] } }, { ...reading, legal: true });
  const drafts = [];
  for (let index = 0; index < 4; index++) drafts.push(draftsAlone((await (await send("这封信说了什么？", undefined, { context: file })).json()).letter));
  assert.deepEqual(drafts, [true, false, false, false]);
});

test("An answer holds no fact that nobody supplied", async t => {
  const option = "提出异议，说明橱窗价格标示的情况";
  const fine = { ...reading, sender: "Ordnungsamt Musterstadt", email: "", amount: "120,00 EUR", legal: true, summary: "因橱窗没有标价被罚款 120,00 EUR。", reply: { needed: true, reason: "", options: [option], decides: true } };
  const invented = "Die Preise waren im Schaufenster ausgezeichnet.";
  const amount = "Der Bescheid setzt eine Zahlung von 120,00 EUR fest.";
  const document = text => ({ action: "create", document: { title: "Einspruch", showTitle: false, language: "de", blocks: [
    { type: "paragraph", text: "Sehr geehrte Damen und Herren," }, { type: "paragraph", text: "hiermit lege ich gegen den Bescheid Einspruch ein. " + amount }, { type: "paragraph", text }, { type: "paragraph", text: "Bitte prüfen Sie den Bescheid und bestätigen Sie mir den Eingang dieses Schreibens." }] } });
  const claim = { quote: invented, source: option, about: "价格已标明", replacement: "[Bitte ergänzen: Wie waren die Preise ausgezeichnet?]" };
  const note = { quote: amount, about: "罚款金额", replacement: "Der Bescheid setzt 120,00 EUR fest." };
  const headers = id => ({ headers: { "X-AIASK-Letter-Reply": "word", "X-AIASK-Letter": id } });
  const ask = "请用德语写一封回信，做成 Word 文档：" + option;
  const calls = model(t, fine,
    document(invented), { ...checked, claims: [claim], unsupported: [note] }, { translation: ["好"] },
    document(invented), { ...checked, claims: [{ ...claim, quote: "Die Preise waren sichtbar.", source: "" }] }, { translation: ["好"] },
    document(invented), { requirements: checked.requirements, unsupported: [] }, { translation: ["好"] },
    { action: "create", email: { ...draft.email, body: "Guten Tag,\n\n" + invented + "\n\nBitte prüfen Sie den Bescheid und bestätigen Sie mir den Eingang dieses Schreibens.\n\nBeispiel Bistro" } }, { ...checked, claims: [{ ...claim, replacement: "Die Preise waren gut lesbar." }] }, { translation: ["好"] },
    document(invented), { ...checked, claims: [{ ...claim, source: "当时价格牌就放在橱窗里" }] }, { translation: ["好"] });
  const { conversationId, letter } = await (await send("这封信说了什么？", undefined, { context: file })).json();
  const text = reply => JSON.stringify(reply.wordDocument.content);

  // The choice on the card is not a source. The printed amount is no reason for a note.
  const first = await (await send(ask, conversationId, headers(letter.id))).json();
  assert.doesNotMatch(text(first), /ausgezeichnet\./);
  assert.match(text(first), /\[Bitte ergänzen: Wie waren die Preise ausgezeichnet\?\]/);
  assert.match(text(first), /Zahlung von 120,00 EUR/);
  assert.match(first.answer, /价格已标明/);
  assert.doesNotMatch(first.answer, /罚款金额/);
  assert.doesNotMatch(JSON.parse(JSON.parse(calls[2].input)).grounds, /橱窗价格标示的情况/);

  // A claim that cannot be found again is reported, and a missing check is not passed off as one.
  assert.match((await (await send(ask, conversationId, headers(letter.id))).json()).answer, /价格已标明/);
  assert.doesNotMatch((await (await send(ask, conversationId, headers(letter.id))).json()).answer, /已完成/);

  // A new wording without a gap could still hold the claim.
  const mail = await (await send(ask, conversationId, { headers: { "X-AIASK-Letter-Reply": "email", "X-AIASK-Letter": letter.id } })).json();
  assert.doesNotMatch(mail.emailDraft.content.body, /Preise/);

  // What the user wrote may be said.
  const told = await (await send(ask + "。当时价格牌就放在橱窗里", conversationId, headers(letter.id))).json();
  assert.match(text(told), /Die Preise waren im Schaufenster ausgezeichnet\./);
});

test("A source with other figures proves nothing", () => {
  const open = (source, grounds) => unprovenClaims({ claims: [{ quote: "Ich habe bezahlt.", source, replacement: "", about: "Zahlung" }] }, grounds).length;
  assert.equal(open("Ich habe am 11.2.2027 bezahlt.", "Ich habe am 1.12.2027 bezahlt."), 1);
  assert.equal(open("bezahlt habe ich 1250 EUR", "Bezahlt habe ich 12,50 EUR."), 1);
  assert.equal(open("bezahlt habe ich 120", "Bezahlt habe ich 1200 EUR."), 1);
  assert.equal(open("bezahlt habe ich 120", "Bezahlt habe ich 120,50 EUR."), 1);
  assert.equal(open("ich habe am  1.12.2027 bezahlt", "Hallo, „Ich habe am 1.12.2027 bezahlt!“"), 0);
  assert.equal(open("我在2026年12月21日收到", "你好。我在 2026年12月21日 收到这封信。"), 0);
  assert.equal(open("", "Ich habe bezahlt."), 1);
  assert.equal(unprovenClaims({}, "x"), null);
});

test("A typed request reaches the letter in the conversation", async t => {
  for (const q of ["请撰写回复信件", "请用信件格式回复", "帮我写一封德语回信", "Schreib bitte eine Antwort", "Write a reply"]) assert.deepEqual([q, requestsLetterReply(q), leavesAnswerOpen(q)], [q, true, true]);
  for (const q of ["写回信，说我需要更多时间", "Schreib eine Antwort, dass ich mehr Zeit brauche", "Write a reply that I need more time"]) assert.deepEqual([q, requestsLetterReply(q), leavesAnswerOpen(q)], [q, true, false]);
  for (const q of ["请用中文回复", "怎么回复这封信？", "提醒我写回信", "总结内容"]) assert.equal(requestsLetterReply(q), false, q);

  const fine = { ...reading, email: "", legal: true, reply: { needed: true, reason: "", options: ["提出异议", "请求更多时间"], decides: true } };
  const word = { action: "create", document: { title: "Antwort", showTitle: false, language: "de", blocks: [{ type: "paragraph", text: "Ich bitte um mehr Zeit für die Prüfung." }] } };
  const calls = model(t, fine, word, checked, { translation: ["好"] });
  const first = await (await send("请阅读罚单，总结内容", undefined, { context: file })).json();
  assert.ok(first.letter);
  // The user decides what the answer says. Showing the choices again needs no model.
  const choice = await (await send("请撰写回复信件", first.conversationId)).json();
  assert.equal(choice.letter.id, first.letter.id);
  assert.equal(choice.wordDocument, undefined);
  assert.equal(calls.length, 1);
  const reply = await (await send("写回信，说我需要更多时间", first.conversationId)).json();
  assert.match(JSON.stringify(reply.wordDocument.content), /mehr Zeit/);
  assert.match(calls[1].input, /MV-2210/);
  assert.match(JSON.parse(JSON.parse(calls[2].input)).grounds, /说我需要更多时间/);
});

test("A reply that commits to nothing is drafted at once", async t => {
  model(t, reading, draft, checked, { translation: ["好"] });
  const first = await (await send("总结一下", undefined, { context: file })).json();
  const reply = await (await send("请撰写回复信件", first.conversationId)).json();
  assert.equal(reply.emailDraft.content.to, "post@muster.example");
});

test("A text to download or print is a Word document", () => {
  for (const q of ["做成可以下载的文本", "我用word版可以直接打印成书信", "整理成可打印的信件", "Make it a downloadable text"]) assert.equal(classifyWordIntent(q), "write", q);
  for (const q of ["生成可以下载的EXCEL表格", "做成可以下载的表格", "下载文件", "怎么做成可以下载的文本", "做成可以下载的PDF文本文件"]) assert.equal(classifyWordIntent(q), null, q);
});

test("An old letter warns before anything is sent", () => {
  const week = settleDeadline({ what: "x", quote: "innerhalb einer Woche nach Zugang", count: 1, unit: "weeks", from: "receipt" }, "2026-04-23");
  const old = { date: "2026-04-23", deadlines: [week] };
  assert.equal(lateness(old, "", "2026-12-26"), "likely");
  assert.equal(lateness(old, "", "2026-05-14"), "");
  assert.equal(lateness(old, "", "2026-05-15"), "likely");
  assert.equal(lateness(old, "2026-12-25", "2026-12-26"), "passed");
  assert.equal(lateness(old, "2026-12-26", "2026-12-26"), "");
  assert.equal(lateness({ date: "", deadlines: [week] }, "", "2026-12-26"), "");
  assert.equal(lateness({ date: "2026-04-23", deadlines: [] }, "", "2026-12-26"), "");
});

test("Legal terms are spelled as in the letter", () => {
  const terms = letterTerms({ sender: "Zentrale Musterstelle", reference: "", deadlines: [{ quote: "selbst wenn Sie von Ihrem Zeugnisverweigerungsrecht Gebrauch machen" }] });
  assert.equal(correctTerms("行使拒绝作证权（Zeugnisweigerungsrecht）", terms), "行使拒绝作证权（Zeugnisverweigerungsrecht）");
  assert.equal(correctTerms("Der Bussgeldbescheid", terms), "Der Bußgeldbescheid");
  for (const right of ["Zeugnisverweigerungsrechts", "Bußgeldbescheide", "Widerspruchsfrist", "Einspruchsfrist", "Geschäftsführung", "Betriebskosten", "Aussageverweigerungsrecht", "Vollstreckungsbescheinigung"]) assert.equal(correctTerms(right, terms), right);
  for (const option of ["书面说明行使拒绝作证权", "Vom Zeugnisverweigerungsrecht Gebrauch machen", "Refuse to testify"]) assert.equal(claimsPersonalRight(option), true, option);
  for (const option of ["书面拒绝涨租", "提出异议", "Ablehnen"]) assert.equal(claimsPersonalRight(option), false, option);
});

test("A letter reply has one page and correct terms", async t => {
  const notice = { ...reading, email: "", legal: true, summary: "可以行使 Zeugnisweigerungsrecht。", deadlines: [{ what: "寄回问卷", quote: "Senden Sie den Bogen innerhalb einer Woche zurück, auch bei Zeugnisverweigerungsrecht.", count: 1, unit: "weeks", from: "receipt" }], reply: { needed: true, reason: "", options: ["行使拒绝作证权（Zeugnisweigerungsrecht）"], decides: true } };
  model(t, notice, { action: "create", document: { title: "Zeugnisweigerungsrecht", showTitle: false, language: "de", blocks: [{ type: "paragraph", text: "Hiermit mache ich vom Zeugnisweigerungsrecht Gebrauch und bitte um eine Bestätigung." }, { type: "paragraph", text: "Mit freundlichen Grüßen" }, { type: "pagebreak" }, { type: "table", columns: ["Name", "Geburtsdatum"], rows: [["[Name]", "[Datum]"]] }] } }, checked, { translation: ["好"] });
  const first = await (await send("请解释这封信", undefined, { context: file })).json();
  assert.match(first.letter.reply.options[0], /Zeugnisverweigerungsrecht/);
  assert.match(first.answer, /Zeugnisverweigerungsrecht/);
  const reply = await (await send("请用德语写一封回信，做成 Word 文档：" + first.letter.reply.options[0], first.conversationId, { headers: { "X-AIASK-Letter-Reply": "word", "X-AIASK-Letter": first.letter.id } })).json();
  assert.equal(reply.wordDocument.content.title, "Zeugnisverweigerungsrecht");
  assert.equal(reply.wordDocument.content.blocks.length, 2);
  assert.doesNotMatch(JSON.stringify(reply.wordDocument.content), /Zeugnisweigerungsrecht|Geburtsdatum/);
});

test("A letter that continues after a page break keeps its text and signature", async t => {
  model(t, { ...reading, email: "" }, { action: "create", document: { title: "Antwort", showTitle: false, language: "de", blocks: [{ type: "paragraph", text: "Sehr geehrte Damen und Herren," }, { type: "pagebreak" }, { type: "paragraph", text: "bitte erläutern Sie die Berechnung." }, { type: "paragraph", text: "Mit freundlichen Grüßen" }] } }, checked, { translation: ["好"] });
  const first = await (await send("请解释这封信", undefined, { context: file })).json();
  const reply = await (await send("请用德语写一封回信，做成 Word 文档：请对方说明计算依据", first.conversationId, { headers: { "X-AIASK-Letter-Reply": "word", "X-AIASK-Letter": first.letter.id } })).json();
  assert.deepEqual(reply.wordDocument.content.blocks.map(block => block.type), ["paragraph", "paragraph", "paragraph"]);
  assert.match(JSON.stringify(reply.wordDocument.content), /Berechnung.*Mit freundlichen Grüßen/);
});

test("A file read after the letter is the one that gets the reply", async t => {
  const fine = { ...reading, email: "", legal: true, reply: { needed: true, reason: "", options: ["提出异议"], decides: true } };
  const calls = model(t, fine, { action: "create", document: { title: "Antwort", showTitle: false, language: "de", blocks: [{ type: "paragraph", text: "Vielen Dank für Ihre Rechnung." }] } }, checked);
  const first = await (await send("请解释这封信", undefined, { context: file })).json();
  const last = db.ai_conversation_messages.findLast(row => row.role === "assistant");
  const later = (id, minutes) => db.ai_conversation_messages.push({ ...last, id: crypto.randomUUID(), content: "内容", created_at: new Date(Date.now() + minutes * 60_000).toISOString(), metadata: { sourceDocumentId: id, sourceDocumentTitle: "x", sourceDocumentIds: [id] } });
  // Another question about the same letter changes nothing.
  later(letterId, 1);
  const same = await (await send("请撰写回复信件", first.conversationId)).json();
  assert.equal(same.letter.id, first.letter.id);
  // The invoice is a different file.
  const invoice = crypto.randomUUID();
  db.documents.push({ ...db.documents.find(row => row.id === letterId), id: invoice, title: "rechnung.jpg" });
  db.ai_conversation_messages.at(-1).created_at = new Date(Date.now() + 90_000).toISOString();
  later(invoice, 2);
  const other = await (await send("写回信，说我需要更多时间", first.conversationId)).json();
  assert.equal(other.letter, undefined);
  assert.doesNotMatch(calls.slice(1).map(call => call.input).join(), /Letter the user received/);
});

test("The buttons for a file lead to the letter card and to Excel", () => {
  for (const locale of ["en", "de", "zh"]) {
    const { home } = JSON.parse(readFileSync(require("node:path").join(__dirname, "..", "messages", locale + ".json"), "utf8"));
    for (const q of [home.quickReplyText, home.explainFile]) {
      assert.equal(asksAboutLetter(q), true, q);
      assert.equal(classifyWordIntent(q) ?? classifyEmailIntent(q) ?? classifySelectedDocumentSpreadsheetIntent(q, true), null, q);
    }
    for (const q of [home.quickTableText, home.quickTableTexts]) {
      assert.equal(classifyWordIntent(q), null, q);
      assert.equal(classifySelectedDocumentSpreadsheetIntent(q, true), "document", q);
    }
  }
});

const { decidingWords, decisionGuard, named } = require("../src/lib/letters/letter-decisions.ts");
test("Only the user's words name a decision", () => {
  const cases = { "写回信，说我需要更多时间": [], "对罚款提出异议": ["object", "refuse"], "不要提出异议，只要更多时间": [], "请求延长异议期限": [], "我需要时间考虑是否提出异议": [],
    "接受罚款并支付 120 EUR": ["agree", "pay"], "不同意涨租": ["object", "refuse"], "Ich bin nicht gefahren und lege Einspruch ein": ["object", "refuse"], "Bitte um mehr Zeit, um einen Einspruch zu prüfen": [], "Ask for more time": [],
    "Schreib eine Antwort: Ich akzeptiere die Forderung nicht.": ["object", "refuse"], "Der Mieterhöhung stimme ich nicht zu": ["object", "refuse"], "Ich zahle das nicht": ["object", "refuse"], "我不会付款": ["object", "refuse"], "I cannot accept the claim": ["object", "refuse"],
    "Ich lehne nicht ab": [], "Ich lege Einspruch ein weil ich nicht gefahren bin": ["object", "refuse"], "Ich akzeptiere die Rechnung": ["agree", "pay"] };
  for (const [words, kinds] of Object.entries(cases)) assert.deepEqual([words, named(words).sort()], [words, [...kinds].sort()]);
  assert.deepEqual(named(decidingWords("写回信，说我需要更多时间", ["提出异议"])), []);
  assert.ok(named(decidingWords("按我刚才说的写回信", ["我不同意，提出异议"])).includes("object"));
});

test("A declaration the user did not ask for is taken out of the draft", () => {
  const clean = (text, words = "写回信，说我需要更多时间", earlier = "") => { const guard = decisionGuard(words, earlier, "zh"); return [guard.clean(text), guard.removed()]; };
  const time = "Ich bitte um eine Verlängerung der Frist bis zum 15. Januar 2027.";
  assert.deepEqual(clean("Gegen diesen Bescheid vom 17.12.2026 lege ich hiermit Einspruch ein. " + time), [time, ["提出异议"]]);
  assert.deepEqual(clean("Hiermit lege ich Einspruch ein und bitte um mehr Zeit."), ["Ich bitte um mehr Zeit.", ["提出异议"]]);
  assert.deepEqual(clean(time + " Vorsorglich erhebe ich Widerspruch."), [time, ["提出异议"]]);
  assert.deepEqual(clean("Einspruch gegen den Bußgeldbescheid vom 17.12.2026"), ["Ihr Schreiben: Bußgeldbescheid vom 17.12.2026", ["提出异议"]]);
  assert.deepEqual(clean("Der Mieterhöhung stimme ich zu. " + time), [time, ["表示同意或接受"]]);
  assert.deepEqual(clean("Den Betrag werde ich überweisen. " + time), [time, ["承诺付款"]]);
  for (const fine of [time, "Ich möchte prüfen, ob ich Einspruch einlege.", "Bitte teilen Sie mir mit, bis wann Sie den Einspruch benötigen.", "Einen Einspruch behalte ich mir vor.", "Bitte teilen Sie mir mit, wohin ich den Betrag überweisen soll.", "Sie erheben eine Gebühr und verweisen auf den Widerspruch.", "Az.: 32-1187/26\n\nSehr geehrte Damen und Herren,"]) assert.deepEqual(clean(fine), [fine, []]);
  const wanted = "Gegen den Bescheid lege ich Einspruch ein.";
  assert.deepEqual(clean(wanted, "提出异议"), [wanted, []]);
  const refusal = "Die Forderung akzeptiere ich nicht.";
  assert.deepEqual(clean(refusal, "Schreib eine Antwort: Ich akzeptiere die Forderung nicht."), [refusal, []]);
  const later = "Ich akzeptiere die Rechnung, kann den Betrag aber nicht sofort überweisen.";
  assert.deepEqual(clean(later, "接受账单，请求分期付款"), [later, []]);
  // What the user already had stays when the wording changes.
  assert.deepEqual(clean(wanted, "写短一点", wanted), [wanted, []]);
});

test("A reply that asks for time does not object, and says what was left out", async t => {
  const fine = { ...reading, email: "", legal: true, reply: { needed: true, reason: "", options: ["提出异议", "请求更多时间"], decides: true } };
  model(t, fine, { action: "create", document: { title: "Einspruch gegen den Bescheid", showTitle: true, language: "de", blocks: [{ type: "paragraph", text: "Gegen diesen Bescheid lege ich hiermit Einspruch ein." }, { type: "paragraph", text: "Ich bitte um mehr Zeit für die Prüfung." }] } }, checked, { translation: ["好"] });
  const first = await (await send("请解释这封信", undefined, { context: file })).json();
  const reply = await (await send("写回信，说我需要更多时间", first.conversationId)).json();
  assert.doesNotMatch(JSON.stringify(reply.wordDocument.content), /Einspruch/);
  assert.match(JSON.stringify(reply.wordDocument.content), /mehr Zeit/);
  assert.match(reply.answer, /提出异议/);
});

test("Fines and witness forms are legal letters, and short terms are spelled right", () => {
  const { normalizeLetter } = require("../src/lib/letters/letter-request.ts");
  const read = value => normalizeLetter({ letter: true, summary: "通知。", deadlines: [], actions: [], reply: { needed: true, reason: "", options: ["寄回填写好的问卷"], decides: false }, ...value });
  assert.equal(read({ summary: "你被要求填写证人问卷。" }).legal, true);
  assert.equal(read({ sender: "Zentrale Bußgeldstelle" }).legal, true);
  assert.equal(read({ sender: "Stadtwerke Beispiel", summary: "电费通知。" }).legal, false);
  const letter = read({ summary: "可以提出异议（Einsprich）。", deadlines: [{ what: "异议", quote: "Sie können innerhalb von zwei Wochen Einsprich einlegen.", count: 2, unit: "weeks", from: "receipt" }] });
  assert.match(letter.summary, /Einspruch/);
  assert.match(letter.deadlines[0].quote, /Einspruch/);
  for (const right of ["Einsprüche", "Anspruch", "Einbruch", "widersprich", "Bescheide", "Ankündigung", "Beschwerde", "Bescheinigung"]) assert.equal(correctTerms(right, letterTerms({ sender: "", reference: "", deadlines: [] })), right);
});

test("The answer belongs to the letter whose card was used", async t => {
  const other = { ...reading, sender: "Stadtwerke Beispiel", email: "", reference: "Kundennummer 7788", summary: "电费通知。" };
  const calls = model(t, reading, other, draft, checked, { translation: "好" });
  const first = await (await send("这封信说了什么？", undefined, { context: file })).json();
  const second = await (await send("这封信说了什么？", first.conversationId, { context: file })).json();
  assert.equal(second.letter.sender, "Stadtwerke Beispiel");
  const reply = await (await send("请用德语写一封邮件回复这封信：同意", first.conversationId, { headers: { "X-AIASK-Letter-Reply": "email", "X-AIASK-Letter": first.letter.id } })).json();
  assert.equal(reply.emailDraft.content.to, "post@muster.example");
  assert.match(calls[2].input, /MV-2210/);
  assert.doesNotMatch(calls[2].input, /7788|Stadtwerke|电费/);
  const missing = await send("请用德语写一封邮件回复这封信：同意", first.conversationId, { headers: { "X-AIASK-Letter-Reply": "email", "X-AIASK-Letter": crypto.randomUUID() } });
  assert.equal(missing.status, 404);
  assert.equal(calls.length, 5);
});

test("A failed translation keeps the draft and says so", async t => {
  model(t, reading, draft, checked, { translation: "" });
  const first = await (await send("这封信说了什么？", undefined, { context: file })).json();
  const second = await (await send("请用德语写一封邮件回复这封信：同意", first.conversationId, { headers: { "X-AIASK-Letter-Reply": "email", "X-AIASK-Letter": first.letter.id } })).json();
  assert.ok(second.emailDraft);
  assert.match(second.answer, /没能生成中文对照/);
});

test("Without AI Data Access no letter is read", async t => {
  access = false;
  const calls = model(t);
  assert.equal((await send("这封信说了什么？", undefined, { context: file })).status, 403);
  assert.equal(calls.length, 0);
});
