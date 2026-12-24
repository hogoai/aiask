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
const { PATCH } = require("../src/app/api/ai/conversations/[id]/email/route.ts");
const { wordPlaceholders } = require("../src/lib/documents/word-contracts.ts");
const { attachedKinds, sendsFile, mailboxOf, classifyEmailIntent, emailRecipients, isEmailSnapshot, mailLink, textPlaceholders } = require("../src/lib/email/email-contracts.ts");
const { buildEmailFile, headerText, emailFileName } = require("../src/lib/email/email-file.ts");
const { chosenFileIds, rememberFileIds } = require("../src/lib/email/attachment-choices.ts");
const { normalizeEmail, tidyEmail } = require("../src/lib/email/email-generation.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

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

const email = { to: "", cc: "", subject: "Anfrage Bildmaterial", language: "de",
  body: "Sehr geehrte Damen und Herren,\n\nfür einen Bericht bitte ich um Fotos des neuen Modells.\n\nMit freundlichen Grüßen\n[Ihr Name]" };
const clean = { requirements: [{ text: "Deutsch", met: true, note: "" }], unsupported: [] };
const patch = (snapshot, content, change = {}) => PATCH(new NextRequest("https://example.invalid/email", { method: "PATCH",
  body: JSON.stringify({ message: snapshot.draft.requestMessageId, draft: snapshot.draft.id, content, ...change }) }), { params: Promise.resolve({ id: snapshot.draft.conversationId }) });

beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  account = owner;
  access = true;
  for (const table of Object.values(db)) table.length = 0;
});

test("Requests for an email are recognized without taking over other messages", () => {
  for (const q of ["写一封德语邮件给媒体部门，申请使用新车图片", "帮我起草邮件，询问交货时间", "给房东发一封邮件，说暖气坏了", "帮我回复这封邮件，说我周五可以", "把上面的内容改成邮件",
    "Write an email to my landlord about the heating", "Draft a polite e-mail asking for a refund", "Reply to this email and accept the date", "Can you write an email to the press office?",
    "Schreib eine E-Mail an die Pressestelle", "Kannst du eine Mail an meinen Vermieter schreiben?", "Antworte auf diese E-Mail", "email to: anna@example.com, meeting moved to Friday"]) assert.equal(classifyEmailIntent(q), "write", q);
  for (const q of ["你能写邮件吗？", "可以直接发邮件吗", "Can you send emails?", "Kannst du E-Mails schreiben?"]) assert.equal(classifyEmailIntent(q), "capability", q);
  for (const q of ["总结我收到的邮件", "翻译这封邮件", "提醒我明天发邮件给王先生", "Remind me to send an email tomorrow", "Add a task to write an email", "What is the best email client?", "Summarize this email",
    "如何写好一封邮件", "做一个 Excel 表格，包含姓名和邮件", "我的邮箱满了", "What did the email say?", "I need the email address of the office", "anna@mail.com 是谁", "Plan my day", "写一封信给房东"]) assert.equal(classifyEmailIntent(q), null, q);
});

test("Recipients, placeholders and links are handled safely", () => {
  assert.deepEqual(emailRecipients("Anna <anna@example.com>; bob@example.com, kaputt@"), { valid: ["anna@example.com", "bob@example.com"], invalid: ["kaputt@"] });
  const long = "[genauere Beschreibung des Defekts, zum Beispiel seit wann die Heizung im Wohnzimmer nicht mehr warm wird]";
  assert.deepEqual(textPlaceholders("Text " + long), [long]);
  assert.deepEqual(wordPlaceholders({ title: "T", showTitle: false, language: "de", style: {}, blocks: [{ type: "paragraph", text: long }] }), [long]);
  const content = { ...email, to: "press@example.com", subject: "Fotos & Text?", body: "Zeile 1\nZeile 2 +1" };
  const gmail = new URL(mailLink("gmail", content, "me@gmail.com").url);
  assert.equal(gmail.origin, "https://mail.google.com");
  assert.deepEqual(["authuser", "to", "su", "body"].map(key => gmail.searchParams.get(key)), ["me@gmail.com", "press@example.com", "Fotos & Text?", "Zeile 1\nZeile 2 +1"]);
  const app = mailLink("app", content, "me@gmx.de");
  assert.equal(app.url, "mailto:press@example.com?subject=Fotos%20%26%20Text%3F&body=Zeile%201%0D%0AZeile%202%20%2B1");
  assert.equal(app.bodyIncluded, true);
  // An address cannot smuggle another field into the link.
  assert.ok(!mailLink("app", { ...content, to: "a@example.com?bcc=x@example.com" }, "").url.includes("?bcc="));
  for (const target of ["gmail", "app"]) {
    const { url, bodyIncluded } = mailLink(target, { ...content, body: "中".repeat(3000) }, "");
    assert.equal(bodyIncluded, false);
    assert.ok(!url.includes("body=") && url.length < 1900);
  }
});

test("An address the user never gave is left out", () => {
  const made = normalizeEmail({ email: { ...email, to: "info@invented.example", cc: "Anna <anna@example.com>", subject: "Betreff: Anfrage", body: "**Hallo**\r\n\r\n\r\nText" } }, "Schreib an Anna@example.com");
  assert.deepEqual([made.to, made.cc, made.subject, made.body], ["", "anna@example.com", "Anfrage", "Hallo\n\nText"]);
});

test("The name placeholder follows the language and an attachment is announced once", () => {
  const tidy = (body, language, files, previous) => tidyEmail({ ...email, body, language }, files, previous && { ...email, body: previous }).body;
  const twice = "您好，\n\n附件是介绍图书馆的PPT，共3页，请您查收。\n\n图书馆.pptx 已作为附件随本邮件发送。\n\n祝好\n[Ihr Name]";
  assert.equal(tidy(twice, "zh", ["图书馆.pptx"]), "您好，\n\n附件是介绍图书馆的PPT，共3页，请您查收。\n\n祝好\n[您的姓名]");
  assert.match(tidy(twice, "zh", ["图书馆.pptx"], twice), /图书馆\.pptx 已作为附件/, "text the user already had stays");
  const once = "您好，\n\n图书馆.pptx 已作为附件发送，请查收。\n\n[您的姓名]";
  assert.equal(tidy(once, "zh", ["图书馆.pptx"]), once);
  assert.equal(tidy("Hallo,\n\nText\n\n[Your name]", "de"), "Hallo,\n\nText\n\n[Ihr Name]");
  assert.equal(tidy("Hello,\n\nText\n\n[Ihr Name]", "en"), "Hello,\n\nText\n\n[Your name]");
  assert.equal(tidy("Hallo\n[Ihr Name]\n---\n您好，这是中文版本\n[Ihr Name]", "de"), "Hallo\n[Ihr Name]\n---\n您好，这是中文版本\n[您的姓名]");
  assert.equal(tidy("Bonjour\n[Votre nom]", "fr"), "Bonjour\n[Votre nom]");
});

test("A draft is written, edited by the user, and continued from the edited text", async t => {
  const calls = model(t, { action: "create", email }, clean);
  const first = await (await send("写一封德语邮件给媒体部门，申请使用新车图片")).json();
  assert.ok(isEmailSnapshot(first.emailDraft), JSON.stringify(first));
  assert.equal(first.saved, true);
  assert.match(first.answer, /还没有发送/);
  assert.match(first.answer, /发送前请补上：\[Ihr Name\]/);
  assert.equal(calls.length, 2);

  const edited = { ...first.emailDraft.content, to: "presse@example.com", body: first.emailDraft.content.body.replace("[Ihr Name]", "Li Wei") };
  assert.equal((await patch(first.emailDraft, edited)).status, 200);
  assert.equal((await patch(first.emailDraft, { ...edited, subject: "a\nBcc: x" })).status, 400);
  assert.equal((await patch(first.emailDraft, edited, { draft: crypto.randomUUID() })).status, 404);
  account = crypto.randomUUID();
  assert.equal((await patch(first.emailDraft, edited)).status, 404);
  account = owner;

  t.mock.restoreAll();
  const next = model(t, { action: "revise", email: { ...edited, to: "", body: edited.body.replace("bitte ich", "bitte ich Sie höflich") } }, clean);
  const second = await (await send("语气再正式一点", first.conversationId)).json();
  assert.equal(next[0].input.previousEmail.body, edited.body);
  assert.equal(second.emailDraft.draft.version, 2);
  assert.equal(second.emailDraft.content.to, "presse@example.com");
  assert.match(second.emailDraft.content.body, /höflich[^]*Li Wei/);
});

test("Invented statements are removed and unfinished parts are named", async t => {
  const invented = "Wie telefonisch besprochen, ist die Frist der 5. Januar.";
  model(t, { action: "create", email: { ...email, body: email.body.replace("\n\nMit", "\n\n" + invented + "\n\nMit") } },
    { requirements: [{ text: "PDF anhängen", met: false, note: "Anhänge sind nicht möglich" }], unsupported: [{ quote: invented, replacement: "", about: "Telefonat und Frist" }] },
    { action: "revise", email }, { requirements: [{ text: "PDF anhängen", met: false, note: "Anhänge sind nicht möglich" }], unsupported: [] });
  const result = await (await send("Schreib bitte eine E-Mail an die Pressestelle und häng das PDF an")).json();
  assert.equal(result.emailDraft.content.body, email.body);
  assert.match(result.answer, /Nicht erledigt:\n- PDF anhängen: Anhänge/);
  assert.match(result.answer, /Telefonat und Frist/);
  assert.match(result.answer, /Attach a file/);
});

test("A failed check keeps the draft and says so, and paragraphs survive a removal", async t => {
  model(t, { action: "create", email }, "not json", "not json", "not json");
  const result = await (await send("Write an email to the press office asking for photos")).json();
  assert.ok(isEmailSnapshot(result.emailDraft), JSON.stringify(result));
  assert.match(result.answer, /could not be checked automatically/);
});

test("The capability answer needs no model and promises no sending", async t => {
  const calls = model(t);
  const result = await (await send("可以直接发邮件吗？")).json();
  assert.match(result.answer, /不会代你发送/);
  assert.equal(result.emailDraft, undefined);
  assert.equal(calls.length, 0);
});

test("An email can be turned into a PDF and does not replace an older document", async t => {
  model(t, { action: "create", email }, clean);
  const first = await (await send("Schreib eine E-Mail an die Pressestelle")).json();
  t.mock.restoreAll();
  const calls = model(t, { action: "create", document: { title: "Anfrage", showTitle: false, language: "de", style: {}, blocks: [{ type: "paragraph", text: "Text" }] } }, clean);
  const pdf = await (await send("Als PDF exportieren", first.conversationId)).json();
  assert.equal(pdf.wordDocument?.format, "pdf", JSON.stringify(pdf));
  assert.ok(JSON.stringify(calls[0].input.conversation).includes("Fotos des neuen Modells"));
});

test("Each address leads to its own mailbox", () => {
  for (const [address, kind, url] of [["a@gmx.de", "gmx", "https://www.gmx.net/"], ["a@gmx.at", "gmx", "https://www.gmx.at/"], ["A@WEB.DE", "webde", "https://web.de/"],
    ["a@hotmail.com", "outlook"], ["a@outlook.de", "outlook"], ["a@live.co.uk", "outlook"], ["a@googlemail.com", "gmail"]]) {
    assert.equal(mailboxOf(address).kind, kind, address);
    assert.equal(mailboxOf(address).url, url, address);
  }
  for (const address of ["a@firma.de", "a@notgmx.de", "a@gmx.de.example.com", "a@web.de.example", "", "gmx.de"]) assert.equal(mailboxOf(address), null, address);
  const link = new URL(mailLink("outlook", { ...email, to: "x@example.com", subject: "A & B", body: "Zeile 1\nZeile 2" }, "").url);
  assert.equal(link.origin, "https://outlook.live.com");
  assert.deepEqual(["to", "subject", "body"].map(key => link.searchParams.get(key)), ["x@example.com", "A & B", "Zeile 1\nZeile 2"]);
});

test("A draft file carries text and attachments unchanged and no foreign header", () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index * 7 % 256);
  const subject = "Bewerbung für die Stelle 🙂 " + "关于德国展会的演示文稿".repeat(4);
  const body = "Hallo <Anna> & Co,\n\n中文 ÄÖÜ\n.\nEnde";
  const made = buildEmailFile({ ...email, to: "Anna <anna@example.com>; b@example.com", cc: "kaputt@", subject, body }, "me@gmx.de\r\nBcc: x@example.com",
    [{ name: "Präsentation 展会 (1).pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes }, { name: 'a"\r\nX: y.pdf', type: "application/pdf", bytes: bytes.slice(0, 5) }], "test");
  assert.ok(made.startsWith("X-Unsent: 1\r\nTo: anna@example.com,\r\n b@example.com\r\nSubject: "));
  assert.ok(!/^(?:Bcc|Cc|From|X):/m.test(made), "no injected or empty header");
  assert.ok(/^[\x20-\x7e\r\n]*$/.test(made) && !/[^\r]\n/.test(made) && made.split("\r\n").every(line => line.length <= 200));
  const decode = part => Buffer.from(part, "base64");
  const heading = /Subject: ([^]*?)\r\nMIME/.exec(made)[1];
  assert.equal(heading.split("\r\n ").map(part => decode(/^=\?UTF-8\?B\?(.+)\?=$/.exec(part)[1]).toString()).join(""), subject);
  assert.ok(heading.split("\r\n ").every(part => part.length <= 75 && !decode(part.slice(10, -2)).toString().includes("\ufffd")));
  const parts = made.split(/--aiask-(?:mixed|text)-test(?:--)?\r\n/).filter(part => part.includes("base64")).map(part => decode(part.split("\r\n\r\n")[1]));
  assert.equal(parts[0].toString(), body.replace(/\n/g, "\r\n"));
  assert.match(parts[1].toString(), /Hallo &lt;Anna&gt; &amp; Co,<br>/);
  assert.ok(parts[2].equals(Buffer.from(bytes)) && parts[3].equals(Buffer.from(bytes.slice(0, 5))));
  assert.ok(made.includes("filename*=UTF-8''Pr%C3%A4sentation%20%E5%B1%95%E4%BC%9A%20%281%29.pptx"));
  assert.equal(headerText("Plain subject"), "Plain subject");
  assert.equal(emailFileName("Re: A/B?"), "Re- A-B-.eml");
});

test("Sending a finished file is an email, making one is not", () => {
  for (const q of ["把这个PPT作为附件 发给老师：teacher@schule.de", "把刚生成的PPT发给 a@b.de", "请把这份PDF发给我的老师", "把它转发到 a@b.de", "Send this presentation to anna@example.com", "Please send the PDF to my teacher",
    "Schick die Präsentation an anna@example.com", "Sende das Dokument an meinen Lehrer"]) { assert.ok(sendsFile(q), q); assert.equal(classifyEmailIntent(q), "write", q); }
  for (const q of ["做一个PPT发给老师 a@b.de", "把PPT发给我", "把这份文件翻译成英文发给 a@b.de", "提醒我明天把PPT发给 a@b.de", "怎么把PPT发给老师", "我昨天把PPT发给了 a@b.de", "把这份文件的发票号找出来", "PPT发给谁比较好",
    "Create a PDF and send it to a@b.de", "Send me the PDF", "Schick mir die Präsentation", "What did I send to a@b.de?", "发票总额是多少", "anna@mail.com 是谁"]) assert.ok(!sendsFile(q), q);
  for (const [q, kinds] of [["把这个PPT作为附件发给 a@b.de", ["pptx"]], ["写封邮件，附件为刚生成的PPT和Word", ["pptx", "docx"]], ["把它转发到 a@b.de", ["any"]], ["写封邮件给房东，附上照片", []], ["写封邮件，不要附件，介绍这个PPT", []],
    ["Write an email and attach the PDF", ["pdf"]], ["写一封邮件介绍这个PPT", []], ["Schreib eine E-Mail mit dem Excel im Anhang", ["xlsx"]]]) assert.deepEqual(attachedKinds(q), kinds, q);
});

test("A file made in the conversation is attached to the draft that sends it", async t => {
  const calls = model(t, { action: "create", email }, clean);
  const { conversationId } = await (await send("写一封德语邮件给媒体部门")).json();
  assert.equal(calls.length, 2);
  const made = (title, version) => {
    const id = crypto.randomUUID(), createdAt = new Date(clock += 1000).toISOString();
    db.ai_conversation_messages.push({ id: crypto.randomUUID(), user_id: owner, conversation_id: conversationId, role: "assistant", status: "completed", content: "Fertig", created_at: createdAt, metadata: { slideDeck: {
      version: 1, content: { title, language: "zh", color: "blue", slides: [{ layout: "cover", title, text: "" }] }, requirements: [], fileName: title + ".pptx", sourceDocumentIds: [],
      artifact: { id, ownerId: owner, conversationId, requestMessageId: crypto.randomUUID(), version, createdAt } } } });
    return id;
  };
  made("旧资料", 1);
  const newest = made("数学资料", 1);
  t.mock.restoreAll();
  const next = model(t, { action: "create", email: { ...email, to: "teacher@schule.de", subject: "数学资料", language: "zh", body: "老师您好：\n\n附件是数学资料。\n\n[您的姓名]" } }, clean);
  const sent = await (await send("把这个PPT作为附件 发给老师：teacher@schule.de", conversationId)).json();
  assert.ok(isEmailSnapshot(sent.emailDraft), JSON.stringify(sent));
  assert.deepEqual([sent.emailDraft.draft.fileIds, sent.emailDraft.draft.newFileIds], [[newest], [newest]]);
  assert.equal(sent.emailDraft.content.to, "teacher@schule.de");
  assert.deepEqual(next[0].input.attachments, ["数学资料.pptx"]);
  assert.match(sent.answer, /附件：已在下面的卡片里选好“数学资料”（PowerPoint）/);
  t.mock.restoreAll();
  model(t, { action: "revise", email: { ...sent.emailDraft.content, body: "尊敬的老师：\n\n附件是数学资料。\n\n[您的姓名]" } }, clean);
  const revised = await (await send("语气再正式一点", conversationId)).json();
  assert.deepEqual([revised.emailDraft.draft.fileIds, revised.emailDraft.draft.newFileIds], [[newest], undefined], "a new version keeps the file");
});

test("Attachments survive a reload and move on to the next version", t => {
  const before = globalThis.window, stored = new Map();
  t.after(() => { globalThis.window = before; });
  globalThis.window = { localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) } };
  const draft = (id, version, conversationId = "c1") => ({ id, version, conversationId });
  assert.deepEqual(chosenFileIds(draft("d1", 1)), []);
  rememberFileIds(draft("d1", 1), ["f1"]);
  assert.deepEqual(chosenFileIds(draft("d1", 1)), ["f1"]);
  assert.deepEqual(chosenFileIds(draft("d2", 2)), ["f1"], "a new version takes them over");
  assert.deepEqual(chosenFileIds(draft("x1", 2, "c2")), [], "another conversation does not");
  rememberFileIds(draft("d2", 2), []);
  rememberFileIds(draft("d1", 1), ["f1", "f2"]);
  assert.deepEqual(chosenFileIds(draft("d2", 2)), [], "a removed file stays removed");
  assert.deepEqual(chosenFileIds(draft("d3", 3)), [], "the version just before counts, not the last one changed");
  assert.deepEqual(chosenFileIds({ ...draft("s1", 1, "c3"), fileIds: ["f7"], newFileIds: ["f7"] }), ["f7"], "files named by the server are there from the start");
  assert.deepEqual(chosenFileIds({ ...draft("d3", 3), fileIds: ["f1"] }), [], "the server does not bring a removed file back");
  assert.deepEqual(chosenFileIds({ ...draft("d3", 3), fileIds: ["f1", "f8"], newFileIds: ["f8"] }), ["f8"], "a file asked for now is added");
  for (let index = 0; index < 60; index++) rememberFileIds(draft("n" + index, 1, "n" + index), ["f"]);
  assert.equal(JSON.parse([...stored.values()][0]).length, 40);
  stored.set([...stored.keys()][0], '[{"draftId":1},null]');
  assert.deepEqual(chosenFileIds(draft("d1", 1)), []);
  globalThis.window = { localStorage: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } } };
  rememberFileIds(draft("d9", 1, "c9"), ["f9"]);
  assert.deepEqual(chosenFileIds(draft("d9", 1, "c9")), ["f9"], "works without storage");
});
