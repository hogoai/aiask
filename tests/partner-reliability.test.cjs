const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const loader = require.extensions[".ts"];
const jsx = require.extensions[".tsx"];
require.extensions[".ts"] = require.extensions[".tsx"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, path);
const { systemCapabilities, capabilityInstructions, requestsChange } = require("../src/lib/ai/capabilities.ts");
const { lookupKind, plannerSnapshot, followUpScope } = require("../src/lib/planner/lookup.ts");
const { parsePlannerAnswer, runPartnerFollowUpWithOpenAI } = require("../src/lib/ai/openai.ts");
const Markdown = require("../src/app/partners/MarkdownContent.tsx").default;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];
if (jsx) require.extensions[".tsx"] = jsx;
else delete require.extensions[".tsx"];

const now = new Date("2026-12-17T07:00:00Z");
const event = { id: "e", taskId: "t", title: "Shenzhen Tour", scheduledDate: "2026-12-25", scheduledTime: "10:12", timezoneName: "Asia/Shanghai" };
const task = { id: "t", title: "Prepare", status: "open", dueDate: "2026-12-25", remindAt: "2026-12-25T01:00:00Z" };
const today = { ...task, id: "other", title: "Call", dueDate: "2026-12-17" };
const snapshot = (message, prior) => plannerSnapshot(message, "Asia/Shanghai", now, [event], [task, today], prior);

test("capability facts respect authorized coverage and avoid unrelated features", () => {
  const registry = systemCapabilities({ userPreferences: { notificationPermission: "denied" }, verifiedPlannerSources: ["tasks"] });
  assert.equal(registry.length, 18);
  assert.match(registry.find(item => item.name === "Email drafts").description, /never sends/);
  assert.equal(registry.find(item => item.name === "Word documents").inApp, true);
  assert.equal(registry.find(item => item.name === "Spreadsheets").inApp, true);
  assert.ok(registry.every(item => !item.backgroundPush));
  assert.equal(registry.find(item => item.name === "Notification Channels").browserPermission, "denied");
  assert.equal(registry.find(item => item.name === "Reminder Settings").access, true);
  assert.equal(registry.find(item => item.name === "Proactive Insights").enabled, "unknown");
  const paused = systemCapabilities({ verifiedProactiveEnabled: false });
  assert.equal(paused.find(item => item.name === "Proactive Insights").enabled, false);
  const prompt = capabilityInstructions("你能主动提醒我吗？");
  assert.match(prompt, /linked To-do/);
  assert.match(prompt, /closed-app/);
  assert.doesNotMatch(prompt, /Letters & Documents/);
  assert.equal(capabilityInstructions("Explain photosynthesis"), "");
});

test("planner changes require explicit intent and a valid non-empty proposal", () => {
  const change = { action: "delete_task", targetId: "t", fields: [], title: null, dueDate: null,
    scheduledDate: null, scheduledTime: null, status: null, priority: null, ideaId: null };
  assert.equal(requestsChange("Can you remind me to move this?"), false);
  assert.equal(requestsChange("How do I delete a task?"), false);
  assert.equal(requestsChange("请帮我删除这个任务"), true);
  const parse = (data, allowed = true) => parsePlannerAnswer(JSON.stringify(data), allowed);
  assert.equal(parse({ answer: "Yes" }).answer, "Yes");
  assert.equal(parse({ answer: "Yes", change: { action: "bad" } }).plannerChange, undefined);
  assert.equal(parse({ answer: "Yes", change: { ...change, action: "none", targetId: null } }).plannerChange, undefined);
  assert.equal(parse({ answer: "Yes", change }, false).plannerChange, undefined);
  assert.equal(parse({ answer: "Review", change }).plannerChange.action, "delete_task");
  assert.equal(parsePlannerAnswer("**Advice**", true).answer, "**Advice**");
  assert.throws(() => parsePlannerAnswer('{"answer":', false));
  assert.throws(() => parsePlannerAnswer("", false));
});

test("fresh task windows and mixed inventories exclude duplicate linked records", () => {
  assert.equal(lookupKind("今天的任务", "2026-12-17", "calendar"), "tasks");
  assert.equal(followUpScope("那明天呢？", "今天的任务", "calendar"), "todos");
  assert.equal(lookupKind("本月剩余任务和日程", "2026-12-17", "calendar"), "both");
  assert.match(snapshot("今天的任务").relevantTasks[0], /Call/);
  assert.deepEqual(snapshot("明天的任务").relevantTasks, []);
  const both = snapshot("本月剩余任务和日程");
  assert.equal(both.relevantCalendarItems.length, 1);
  assert.equal(both.relevantTasks.length, 1);
  assert.equal(JSON.parse(both.relevantCalendarItems[0]).linkedTask.title, "Prepare");
  assert.equal(snapshot("下个月的任务和日程").relevantCalendarItems.length, 0);
});

test("reminders resolve references against current records without copying unrelated tasks", () => {
  for (const q of ["Shenzhen Tour 提前多久提醒？", "你能主动提醒我吗？"]) {
    const data = snapshot(q, "2026-12-23 — Shenzhen Tour");
    assert.equal(JSON.parse(data.relevantCalendarItems[0]).linkedTask.reminder.time, "09:00");
    assert.doesNotMatch(JSON.stringify(data), /Call|2026-12-23/);
  }
});

test("planner asks for prose in conversation and JSON only for explicit edits", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  let body;
  t.mock.method(global, "fetch", async (_, options) => {
    body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: "Useful answer" }] }] }) };
  });
  const ask = message => runPartnerFollowUpWithOpenAI({ partnerRole: "planner", userMessage: message }, "Calendar", "Planner",
    [{ role: "assistant", content: "Shenzhen Tour" }, { role: "user", content: message }], true);
  assert.equal((await ask("What is Shenzhen known for?")).answer, "Useful answer");
  assert.equal(body.text.format.type, "text");
  assert.match(JSON.stringify(body.input), /Shenzhen Tour/);
  await ask("What can you do?");
  assert.match(body.instructions, /Vision-First/);
  assert.deepEqual(body.input, [{ role: "user", content: "What can you do?" }]);
  await ask("How can you help me with this trip?");
  assert.match(JSON.stringify(body.input), /Shenzhen Tour/);
  await ask("Can you remind me?");
  assert.match(body.instructions, /Enable browser notifications/);
  assert.doesNotMatch(body.instructions, /targetId/);
  await ask("Delete this task");
  assert.equal(body.text.format.type, "json_object");
});

test("shared Markdown renders line breaks, paragraphs, emphasis and lists without HTML injection", () => {
  const content = "**First**\nSecond\n\n1. Item\n2. More\n\n- Bullet\n\n<script>alert(1)</script> [test](javascript:alert)";
  const html = renderToStaticMarkup(React.createElement(Markdown, { content }));
  assert.match(html, /<p><strong>First<\/strong><br\/>Second<\/p>/);
  assert.match(html, /<ol><li>Item<\/li><li>More<\/li><\/ol>/);
  assert.match(html, /<ul><li>Bullet/);
  assert.doesNotMatch(html, /<script|href=|\*\*/);
});

test("general product guidance is multilingual and needs no private context", () => {
  for (const question of ["How do I use AIASK?", "What can you do?", "How can you help me?",
    "你是谁？", "我应该怎么使用你？", "你能帮助我做什么？", "Was kannst du für mich tun?"]) {
    const prompt = capabilityInstructions(question);
    for (const feature of ["AI Partner", "Vision-First", "Conversation history", "Notes & Ideas",
      "Letters & Documents", "Calendar", "To-do", "Workspace", "Proactive Insights", "Reminder Settings"]) {
      assert.ok(prompt.includes(feature), question + " missing " + feature);
    }
    assert.match(prompt, /no private data/);
    assert.match(prompt, /verified save success/);
    assert.match(prompt, /latest user’s language/);
    assert.doesNotMatch(prompt, /"access":true/);
  }
  for (const question of ["Can you remind me about an appointment?", "如果我关闭 AIASK，你还能提醒我吗？"]) {
    const facts = capabilityInstructions(question);
    assert.match(facts, /No closed-app push, SMS or email/);
    assert.match(facts, /linked To-do/);
  }
  const vision = capabilityInstructions("Can you read a photo of a German letter?");
  assert.match(vision, /confirm sharing with DeepSeek/);
  assert.match(vision, /Letters & Documents/);
});
