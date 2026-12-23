const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
const original = Module._load;
const id = "123e4567-e89b-42d3-a456-426614174003";
let rows = [];
let owner = id;
let historyReads = 0;
let taskRows = [];
const taskFixture = { id, workspace_id: id, title: "Current task", description: "", due_at: null, due_date: "2026-12-17",
    status: "open", priority: "attention", remind_at: "2026-12-17T09:00:00Z", reminded_at: null, reminder_pending: false,
    completed_at: null, idea_id: null, source_document_id: null, origin_conversation_id: null, version: 1,
    created_at: "2026-12-16T09:00:00Z", updated_at: "2026-12-17T09:00:00Z" };
let retried = "";
let inserts = 0;
let account = { id, user_metadata: {} };
let reads = 0;
const client = {
  auth: { getUser: async () => ({ data: { user: account } }),
    updateUser: async ({ data }) => {
      Object.assign(account.user_metadata, data);
      return { data: { user: account } };
    } },
  from(table) {
    return {
      insert() { inserts++; return this; },
      maybeSingle() { if (table === "proactive_workspace_state") return {data:null}; return { data: table === "ai_conversations" ? { id, partner_role: "planner" }
        : { id, role: "user", status: "failed", content: retried } }; },
      then(resolve) { resolve({ data: table === "tasks" ? taskRows : [] }); },
      in() { return this; }, select() { return this; }, order() { return this; },
      eq(key, value) {
        if (table === "calendar_events" || table === "tasks") assert.deepEqual([key, value], ["workspace_id", id]);
        return this;
      },
      range() { reads++; return { data: rows }; },
      limit() { historyReads++; return { data: [{ role: "assistant", content: "stale history" }] }; },
      single() { return { data: { id } }; },
      update() { return this; }, upsert() { return {}; },
    };
  },
};
Module._load = function(request, parent, main) {
  if (request === "server-only") return {};
  if (request.endsWith("/workspace/authorized-ideas")) return {
    MAX_AUTHORIZED_WORKSPACE_IDEAS:500,
    getAuthorizedWorkspaceIdeas: async () => ({userId:owner,complete:true,notes:[{id,text:"Trip checklist",createdAt:"2026-12-19T13:00:00Z"}]}),
  };
  if (request.endsWith("/workspace/server")) return {
    getCurrentPersonalWorkspace: async () => ({ userId: owner, workspace: { id }, supabase: client }),
    WorkspaceResolutionError: class extends Error {},
  };
  if (request.endsWith("/supabase/config")) return { isSupabaseConfigured: () => true };
  if (request.endsWith("/supabase/server")) return { createClient: async () => client };
  return original.call(this, request, parent, main);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
const { calendarRange, queryCalendar, cloudCalendarQuery } = require("../src/lib/calendar/query.ts");
const access = require("../src/app/api/ai/access/route.ts");
const { liveIntent } = require("../src/lib/ai/live-context.ts");
Module._load = original;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const now = new Date("2026-12-17T10:00:00Z");
const event = { id, title: "Shenzhen Tour", scheduledDate: "2026-12-25", scheduledTime: null };
const question = "我这个月还有哪些行程？";
const ask = (text, events = [event]) => queryCalendar(text, events, "Asia/Shanghai", now);

test("Demo inventories use the requested period, not the selected day or task projections", () => {
  for (const text of [question, "What are my upcoming events?", "What is on my calendar this month?", "Do I have any events next week?"]) {
    const { answer } = ask(text, [event, event, { ...event, id: "task", origin: "task-deadline" }]);
    assert.equal(answer, "2026-12-25 — Shenzhen Tour");
  }
  assert.match(ask("我下个月有哪些行程？").answer, /没有/);
  assert.match(ask("today", []).answer, /No calendar events/);
  assert.equal(ask("本月剩余行程", [{ ...event, id: "past", scheduledDate: "2026-12-01" }, event]).answer, "2026-12-25 — Shenzhen Tour");
  const old = Array.from({ length: 120 }, (_, i) => ({ ...event, id: String(i), scheduledDate: "2026-11-02" }));
  assert.match(ask(question, [...old, event]).answer, /Shenzhen Tour/);
  assert.match(ask(question, old.map(e => ({ ...e, scheduledDate: event.scheduledDate }))).answer, /120/);
});

test("Civil days, Monday weeks, year rollover, DST and timestamp-only events", () => {
  for (const [terms, start, end] of [
    [["今天", "today"], "2026-12-17", "2026-12-18"],
    [["明天", "tomorrow"], "2026-12-18", "2026-12-19"],
    [["本周", "this week"], "2026-12-14", "2026-12-21"],
    [["下周", "next week"], "2026-12-21", "2026-12-28"],
    [["本月", "this month"], "2026-12-01", "2027-01-01"],
    [["下个月", "next month"], "2027-01-01", "2027-02-01"],
  ]) for (const term of terms) {
    const range = calendarRange(term, "2026-12-17");
    assert.deepEqual([range.start, range.end], [start, end]);
  }
  const instant = new Date("2026-03-08T23:10:00Z");
  const item = { ...event, startsAt: instant.toISOString() };
  assert.match(cloudCalendarQuery("today", [item], "Asia/Shanghai", instant).answer, /03-09 07:10/);
  assert.match(cloudCalendarQuery("today", [item], "America/New_York", instant).answer, /03-08 19:10/);
});

test("Authenticated run route re-reads Calendar, rejects stale owners and distinguishes failure from empty", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  account.user_metadata.aiask_workspace_access_v1 = true;
  async function send(userMessage, retry = false) {
    const response = await POST(new Request("https://example.invalid/api/ai/run", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(retry ? { conversationId: id, retryMessageId: id } : {}), expectedUserId: id, partnerRole: "planner", mode: "follow_up", plannerChat: true,
        originalIdea: "Calendar", perspectiveContext: "Calendar", userMessage, history: [{ role: "user", content: userMessage }],
        context: { calendarTimeZone: "Asia/Shanghai", currentDate: "2001-01-01", relevantCalendarItems: ["untrusted stale data"] } }),
    }));
    return response.json();
  }
  owner = "other";
  assert.equal((await send(question)).error.code, "calendar_unavailable");
  owner = id;
  rows = null;
  assert.equal((await send(question)).error.code, "calendar_unavailable");
  rows = [];
  assert.match((await send(question)).answer, /没有/);
  rows.push({ id, workspace_id: id, task_id: id, idea_id: null, source_document_id: null, title: event.title,
    starts_at: null, notes: "private details", created_at: "2026-12-10", updated_at: "2026-12-10", version: 1,
    priority: null, source_local_date: event.scheduledDate, source_local_time: null, timezone_name: null,
    schedule_resolution_status: "needs_review" });
  const result = await send(question);
  assert.match(result.answer, /Shenzhen Tour/);
  assert.equal(result.plannerChange, undefined);
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  let body;
  t.mock.method(global, "fetch", async (_, options) => {
    body = JSON.parse(options.body);
    const change = { action: "delete_task", targetId: "x", fields: [], title: null, dueDate: null,
      scheduledDate: null, scheduledTime: null, status: null, priority: null, ideaId: null };
    return { ok: true, json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ answer: "Analysis", change }) }] }] }) };
  });
  const analysis = await send("Analyze my calendar this month");
  assert.match(JSON.stringify(body.input), /Shenzhen Tour/);
  assert.doesNotMatch(JSON.stringify(body.input), /stale|private details/);
  assert.match(body.instructions, /2026-12-17/);
  assert.equal(analysis.answer, "Analysis");
  assert.equal(analysis.plannerChange, undefined);
  assert.equal(historyReads, 0);
  taskRows = null;
  retried = "今天的任务";
  const failed = await send(retried);
  assert.equal(failed.error.code, "planner_unavailable");
  assert.equal(failed.historySaved, true);
  const beforeRetry = inserts;
  taskRows = [taskFixture];
  assert.equal((await send(retried, true)).answer, "Analysis");
  assert.equal(inserts, beforeRetry);
  assert.match(JSON.stringify(body.input), /Current task/);
  const reminder = await send("Can you remind me about Shenzhen Tour?");
  assert.equal(reminder.answer, "Analysis", JSON.stringify(reminder.error));
  assert.equal(reminder.plannerChange, undefined);
  assert.match(body.instructions, /closed-app/);
  assert.match(JSON.stringify(body.input), /17:00/);
  assert.doesNotMatch(JSON.stringify(body.input), /stale history/);
  assert.equal((await send("明天的任务")).answer, "Analysis");
  assert.doesNotMatch(JSON.stringify(body.input), /Current task/);
});

test("Home uses fresh, scoped, deterministic records across consent and account changes", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T10:00:00Z") });
  t.mock.method(console, "info", () => {});
  account = { id, user_metadata:{} };
  const headers = { "Content-Type": "application/json", "X-AIASK-Home": "1", "X-AIASK-Zone": "Europe/Berlin" };
  const request = body => new Request("https://example.invalid", { method: "POST", headers, body: JSON.stringify(body) });
  const enable = (enabled, expectedUserId = id) => access.POST(request({ enabled, expectedUserId }));
  const q = "这个月我还有哪些日程？";
  async function ask(userMessage = q, follow = false, expectedUserId = id) {
    const response = await POST(request({ userMessage, expectedUserId, partnerRole: "planner",
      workspaceContextOptions: { tasks:true, calendar:true, notes:true, proactive:true },
      ...(follow ? { mode:"follow_up", conversationId:id, originalIdea:"stale tasks",
        perspectiveContext:"old Calendar unavailable", history:[{role:"user",content:userMessage}] } : {}) }));
    return response.json();
  }
  const fixture = (day, title, time = "10:00") => ({
    id: require("node:crypto").randomUUID(), workspace_id: id, title, version: 1, task_id:null,
    idea_id:null, source_document_id:null, notes:"private details", created_at:"2026-12-10",updated_at:"2026-12-10",
    priority:null, source_local_date:"2026-12-" + day, source_local_time: time, timezone_name:"Europe/Berlin",
    starts_at:"2026-12-" + day + "T09:00:00Z", schedule_resolution_status:"resolved",
  });
  rows = [fixture(10,"Past one"), fixture(11,"Past two"), fixture(22,"Berlin trip"), fixture(26,"Prague trip","09:00")];
  const before = reads;
  assert.equal((await (await access.GET()).json()).enabled,null);
  assert.match((await ask()).answer,/Settings/);
  assert.equal((await enable(false)).status,200);
  assert.match((await ask()).answer,/Settings/);
  assert.equal(reads,before);
  assert.equal((await enable(true,"other")).status,409);
  assert.equal((await enable(true)).status,200);
  assert.equal((await (await access.GET()).json()).enabled,true);
  for (const prompt of [q,"请看看我这个月还有哪些日程？","下周有哪些安排？","What appointments remain this month?","Welche Termine habe ich noch diesen Monat?"]) {
    for (const existing of [false,true]) {
      const result = await ask(prompt,existing);
      assert.match(result.answer ?? JSON.stringify(result.error),/Berlin trip/, prompt);
      assert.match(result.answer,/09:00 — Prague trip/);
      assert.doesNotMatch(result.answer,/Past|stale|private/);
      assert.equal(result.contextReceipt.processing,"local");
      assert.equal(result.contextReceipt.sources.calendar.included,2);
      assert.equal(result.contextReceipt.sources.tasks.status,"not_requested");
    }
  }
  assert.doesNotMatch((await ask("12月22日有什么安排？")).answer,/Prague/);
  rows.push(fixture(24,"New record"));
  assert.match((await ask(q,true)).answer,/New record/);
  rows.at(-1).title = "Edited record";
  assert.match((await ask()).answer,/Edited record/);
  rows.pop();
  assert.doesNotMatch((await ask()).answer,/Edited record/);
  rows.unshift(...Array.from({length:105},()=>fixture(10,"Past")));
  assert.match((await ask()).answer,/Berlin trip/);
  rows.push(...Array.from({length:102},()=>fixture(27,"More")));
  assert.equal((await ask()).contextReceipt.sources.calendar.omitted,4);
  rows = [];
  assert.equal((await ask()).contextReceipt.sources.calendar.status,"empty");
  rows = null;
  assert.equal((await ask()).error.code,"records_unavailable");
  rows = [fixture(22,"Berlin trip")];
  taskRows = Array.from({length:5},(_,i)=>({ ...taskFixture,title:"Current task "+i }));
  assert.match((await ask("我还有哪些待办事项？")).answer,/Current task 4/);
  assert.match((await ask("What tasks are incomplete?")).answer,/Current task 4/);
  assert.match((await ask("What notes did I create this week?")).answer,/Trip checklist/);
  assert.equal((await ask("12月32日有什么安排？")).error.code,"unsupported_range");
  const old = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  t.after(() => { if (!old) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY=old; });
  let input;
  t.mock.method(global,"fetch",async (_, options) => {
    input = JSON.stringify(JSON.parse(options.body).input);
    return {ok:true,json:async()=>({output:[{type:"message",content:[{type:"output_text",text:"Analysis"}]}]})};
  });
  const combined = await ask("Help me plan next week with my calendar and tasks", true);
  assert.equal(combined.answer,"Analysis");
  assert.match(input,/Berlin trip/);
  assert.match(input,/Current task/);
  assert.doesNotMatch(input,/stale|private details|unavailable/);
  assert.equal(combined.contextReceipt.processing,"provider");
  const summary = await ask("My daily briefing");
  assert.equal(summary.contextReceipt.sources.proactive.status,"empty");
  assert.equal(summary.contextReceipt.sources.notes.included,1);
  assert.equal(summary.contextReceipt.sources.calendar.included,1);
  assert.equal(summary.contextReceipt.sources.tasks.included,5);
  assert.equal((await enable(false)).status,200);
  const count = reads;
  assert.match((await ask(q,true)).answer,/Settings/);
  assert.equal((await ask("Hello")).answer,"Analysis");
  assert.doesNotMatch(input,/Berlin trip|Current task/);
  await enable(true);
  account = { id:"other", user_metadata:{} };
  assert.equal((await ask()).error.code,"account_changed");
  assert.match((await ask(q,false,"other")).answer,/Settings/);
  account = null;
  assert.equal((await ask()).error.code,"sign_in_required");
  assert.equal(reads,count);
});

test("personal intent is independent of the conversation role", () => {
  assert.deepEqual(liveIntent("What is a lunar calendar?"),[]);
  assert.deepEqual(liveIntent("Give me some ideas for a present"),[]);
  assert.deepEqual(liveIntent("Translate my notes into German"),[]);
  assert.deepEqual(liveIntent("Review my document follow-ups"),["document","tasks","proactive"]);
  assert.deepEqual(liveIntent("What appointments do I have tomorrow?"),["calendar"]);
  assert.deepEqual(liveIntent("What notes did I create this week?"),["notes"]);
  assert.deepEqual(liveIntent("Review my progress"),["tasks","notes"]);
  assert.deepEqual(liveIntent("Plan next week"),["calendar","tasks"]);
});
