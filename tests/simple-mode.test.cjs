const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const { routeRoles, partnerInstructions } = require("../src/lib/ai/role-router.ts");
const { AI_ROLE_REGISTRY } = require("../src/lib/ai/roles.ts");
const { runPartnerWithOpenAI, runPartnerFollowUpWithOpenAI } = require("../src/lib/ai/openai.ts");
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

test("bilingual requests select one of the six existing identities and unknown requests use Assistant", () => {
  const cases = {
    action_partner: ["Draft an email", "润色这封信", "Hello", "你好"],
    planner: ["Schedule my week", "安排深圳行程"],
    advisor: ["Should I accept the offer?", "分析战略取舍"],
    knowledge_partner: ["Explain interest rates", "研究市场趋势"],
    guide: ["Help me learn Spanish", "我想学习法语"],
    evaluator: ["Review my plan", "检查合同风险"],
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(AI_ROLE_REGISTRY).sort());
  for (const [role, inputs] of Object.entries(cases)) {
    for (const input of inputs) assert.deepEqual(routeRoles(input), [role]);
    assert.ok(partnerInstructions([role], true).includes(AI_ROLE_REGISTRY[role].systemPrompt));
  }
  assert.deepEqual(routeRoles("继续", "研究光伏"), ["knowledge_partner"]);
  assert.deepEqual(routeRoles("Draft a reply", "Review risks"), ["action_partner"]);
});

test("multiple intents are synthesized in one provider call, without changing the historical ID", async t => {
  assert.deepEqual(routeRoles("制定计划并评估风险"), ["planner", "evaluator"]);
  assert.equal(routeRoles("Plan and research and evaluate and write").length, 2);
  const old = process.env.DEEPSEEK_API_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = old;
  });
  process.env.DEEPSEEK_API_KEY = "test-only";
  const request = t.mock.method(global, "fetch", async (_, options) => {
    const { instructions } = JSON.parse(options.body);
    assert.match(instructions, /Internal perspective \(Planner\)/);
    assert.match(instructions, /Internal perspective \(Auditor\)/);
    assert.match(instructions, /Respond in the same language as the user/);
    assert.match(instructions, /Synthesize one coherent answer/);
    assert.equal(instructions.match(/Internal perspective/g).length, 2);
    const result = { perspective: "Combined", nextStep: "Review", questions: [], risks: [], opportunities: [], uncertainty: [] };
    return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(result) }] }] });
  });
  const input = Object.freeze({ partnerRole: "guide", userMessage: "Plan the launch and evaluate risks" });
  assert.equal((await runPartnerWithOpenAI(input)).result.perspective, "Combined");
  assert.equal(request.mock.callCount(), 1);
});

test("V0.1 loads English UI copy without browser or cookie negotiation", () => {
  const config = readFileSync(require.resolve("../src/i18n/request.ts"), "utf8");
  assert.match(config, /messages\/en\.json/);
  assert.doesNotMatch(config, /next\/headers|accept-language|cookies|zh\.json/i);
  const en = require("../messages/en.json").simple;
  assert.equal(en.forward, "AI that helps you move forward.");
  for (const value of Object.values(en)) assert.doesNotMatch(value, /<[^>]+>/);
});

test("an English UI does not override the latest chat language", async t => {
  const old = process.env.DEEPSEEK_API_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = old;
  });
  process.env.DEEPSEEK_API_KEY = "test-only";
  t.mock.method(global, "fetch", async (_, options) => {
    const { instructions, input } = JSON.parse(options.body);
    assert.match(instructions, /language of the latest user message/);
    assert.doesNotMatch(instructions, /requested locale en/);
    return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: input.at(-1).content }] }] });
  });
  for (const userMessage of ["请帮我安排明天的日程", "Wie geht es weiter?", "What comes next?"]) {
    const reply = await runPartnerFollowUpWithOpenAI({ partnerRole: "guide", userMessage },
      "Original idea", "", [{ role: "user", content: userMessage }]);
    assert.equal(reply.answer, userMessage);
  }
});
