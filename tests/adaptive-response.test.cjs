const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const loader = require.extensions[".ts"];
const load = Module._load;
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
Module._load = function (name, ...args) {
  if (name === "server-only") return {};
  return load.call(this, name, ...args);
};
let owner = randomUUID();
let reads = 0;
const client = {
  auth: { getUser: async () => ({ data: { user: { id: owner } } }) },
  from(table) {
    assert.ok(["ai_conversation_messages", "ai_conversations"].includes(table), table);
    return {
      insert() { return this; }, select() { return this; }, eq() { return this; },
      update() { return this; }, upsert() { return this; },
      single: async () => ({ data: { id: randomUUID() } }),
      maybeSingle: async () => ({ data: table === "ai_conversations" ? { partner_role: "guide" } : null }),
      in() { reads++; return this; }, order() { return this; },
      limit: async () => ({ data: [{ role: "assistant", content: "OLD COACHING HISTORY" }] }),
    };
  },
};
function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}
stub("../src/lib/supabase/config.ts", { isSupabaseConfigured: () => true });
stub("../src/lib/supabase/server.ts", { createClient: async () => client });
const { POST } = require("../src/app/api/ai/run/route.ts");
const { registryIntroduction, productIntroduction } = require("../src/lib/ai/capabilities.ts");
const { formatPartnerResponse } = require("../src/lib/ai/conversations.ts");
const { additionalDetails, presentationFor } = require("../src/lib/ai/presentation.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const questions = {
  zh: ["你能为我做什么？", "你能为我做些哪些事情？", "你可以帮我干什么？", "你会些什么？", "你有什么本事？",
    "这个软件能帮我做什么？", "请问，你到底能帮我做些什么呢？", "我应该怎么使用你？"],
  en: ["What can you do for me?", "What are you capable of?", "Hey, wat can u do?", "What are your capabilites?", "How can this app help me?"],
  de: ["Was kannst du für mich machen?", "Was kannst du eigentlich alles für mich tun?", "Wie kannst du mir helfen?"],
};
const groups = ["Notes & Ideas", "Letters & Documents", "Vision-First", "Calendar", "To-do", "Reminder Settings",
  "Proactive Insights", "Daily Briefing", "Check-in", "Workspace", "Conversation history", "AI Partner", "Writing & Translation"];
async function run(userMessage, conversationId, mask = 0) {
  const body = { partnerRole: "guide", userMessage, expectedUserId: owner,
    workspaceContextOptions: { notes: !!(mask & 1), calendar: !!(mask & 2), tasks: !!(mask & 4), proactive: !!(mask & 8) },
    ...(conversationId && { conversationId, mode: "follow_up", originalIdea: "OLD COACHING HISTORY",
      perspectiveContext: "PRIVATE CONTEXT", history: [{ role: "user", content: userMessage }] }),
  };
  const response = await POST(new Request("http://localhost/api/ai/run", { method: "POST",
    headers: { "Content-Type": "application/json", "X-AIASK-Home": "1" }, body: JSON.stringify(body) }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload.error));
  return payload;
}

test("all broad phrasings bypass model and history for ten turns with varied context", async t => {
  const network = t.mock.method(global, "fetch", () => assert.fail("unexpected network request"));
  t.mock.method(console, "info", () => {});
  for (const [language, prompts] of Object.entries(questions)) {
    const expected = registryIntroduction(language).perspective;
    for (const group of groups) assert.ok(expected.includes("**" + group + "**"));
    for (const prompt of prompts) {
      owner = randomUUID();
      let conversation;
      for (let turn = 0; turn < 10; turn++) {
        const payload = await run(prompt, conversation, [0, 15, 1, 2, 4, 8, 3, 5, 6, 12][turn]);
        conversation = payload.conversationId;
        assert.equal(payload.model, "aiask-registry", prompt);
        assert.equal(payload.response.content, expected, prompt);
        assert.equal(payload.proposal, undefined);
        if (payload.result) assert.equal(additionalDetails(payload.result), "");
      }
    }
  }
  assert.equal(reads, 0);
  assert.equal(network.mock.calls.length, 0);
});

function provider(t, reply) {
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fixture";
  t.after(() => { if (previous === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previous; });
  return t.mock.method(global, "fetch", async (_, init) => Response.json({
    output: [{ type: "message", content: [{ type: "output_text", text: reply(JSON.parse(init.body)) }] }],
  }));
}

test("semantic classification selects the registry, never generates feature text", async t => {
  const question = "Where could you lend a hand in my everyday life?";
  const network = provider(t, request => {
    assert.deepEqual(request.input, [{ role: "user", content: question }]);
    assert.doesNotMatch(JSON.stringify(request), /PRIVATE CONTEXT|OLD COACHING/);
    return "en";
  });
  const result = await run(question, randomUUID());
  assert.equal(result.answer, registryIntroduction("en").perspective);
  assert.equal(network.mock.calls.length, 1);
});

test("plain first turns request prose and never manufacture a structured recap", async t => {
  provider(t, request => {
    assert.equal(request.text.format.type, "text");
    assert.doesNotMatch(request.instructions, /Return only a JSON object/);
    return "Hello!";
  });
  const reply = await run("Hi there");
  assert.equal(reply.answer, "Hello!");
  assert.equal(reply.result, undefined);
  assert.equal(reply.proposal, undefined);
});

test("specific tasks stay focused and structured details preserve only useful additional facts", () => {
  for (const q of ["What can you do with this PDF?", "你可以帮我分析信件吗？", "Was kannst du über Berlin sagen?",
    "Translate 'what can you do?'", "How do you do?", "你能提醒我吗？"]) assert.equal(productIntroduction(q), undefined);
  const base = { perspective: "Use **A**.", nextStep: "Use A", risks: ["None"], opportunities: [], questions: [], uncertainty: [] };
  assert.equal(formatPartnerResponse(base), base.perspective);
  const analysis = { ...base, risks: ["Check cost.", "Check cost"], questions: ["Which budget?"], uncertainty: ["N/A"] };
  assert.equal(additionalDetails(analysis), "## Questions to explore\n\n- Which budget?\n\n## Risks\n\n- Check cost.");
  assert.equal(presentationFor("Compare the risks"), "analysis");
  assert.equal(presentationFor("Hello"), "conversation");
  for (const mode of ["introduction", "action", "document", "proactive"])
    assert.equal(presentationFor("Hello", { [mode]: true }), mode);
});
