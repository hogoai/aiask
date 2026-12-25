const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, file);
const { metered, recordModelCall, refuseUsage, setUsageFeature, usageLimitsActive } = require("../src/lib/ai/usage.ts");
const { withOutputBudget } = require("../src/lib/ai/output-budget.ts");
const { auditText, money, toMicros } = require("../src/app/admin/admin-data.ts");

const open = () => ({ allowed: true, retryAfter: 0 });
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
function database(answer) {
  const calls = [];
  return { calls, rpc: async (name, values) => { calls.push([name, values]); return name === "ai_begin_request" ? answer : { data: 1, error: null }; } };
}
async function withKey(run) {
  const { error, info } = console;
  process.env.AI_USAGE_KEY = "synthetic-key";
  console.error = console.info = () => {};
  try { return await run(); } finally { delete process.env.AI_USAGE_KEY; Object.assign(console, { error, info }); }
}
const route = (client, work) => metered(async () => {
  const refused = await refuseUsage(client, "chat", open);
  if (refused) return Response.json(refused, { status: refused.status });
  return work();
});

test("one record holds every provider call of a request, in both token formats", () => withKey(async () => {
  const client = database({ data: { allowed: true, id: "event-1" }, error: null });
  const POST = route(client, async () => {
    await withOutputBudget("chat", "deepseek-flash", new AbortController().signal, async attempt => {
      attempt.received(new Response("{}"));
      attempt.decoded({ model: "deepseek-flash", usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_cache_hit_tokens: 40 } }, "stop");
    });
    recordModelCall({ usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 3 } } });
    setUsageFeature("slides");
    return new Response("ok");
  });
  assert.equal((await POST(new Request("http://localhost"))).status, 200);
  assert.deepEqual(client.calls.map(([name]) => name), ["ai_begin_request", "ai_finish_request"]);
  assert.deepEqual(client.calls[1][1], { p_key: "synthetic-key", p_id: "event-1", p_feature: "slides", p_failed: false,
    p_model: "deepseek-flash", p_calls: 2, p_input: 110, p_cached: 43, p_output: 25 });
}));

test("simultaneous requests never share a record", () => withKey(async () => {
  const run = async tokens => {
    const client = database({ data: { allowed: true, id: String(tokens) }, error: null });
    await route(client, async () => {
      await new Promise(done => setTimeout(done, 5));
      recordModelCall({ usage: { input_tokens: tokens, output_tokens: 1 } });
      return new Response("ok");
    })(new Request("http://localhost"));
    return client.calls[1][1].p_input;
  };
  assert.deepEqual(await Promise.all([run(1), run(20), run(300)]), [1, 20, 300]);
}));

test("failed answers and crashes are recorded as failed", () => withKey(async () => {
  const client = database({ data: { allowed: true, id: "event" }, error: null });
  await route(client, async () => new Response("no", { status: 502 }))(new Request("http://localhost"));
  await assert.rejects(route(client, async () => { throw new Error("crash"); })(new Request("http://localhost")), /crash/);
  assert.deepEqual(client.calls.filter(([name]) => name === "ai_finish_request").map(([, values]) => values.p_failed), [true, true]);
}));

test("each limit stops the request with its own message", () => withKey(async () => {
  for (const [reason, status, code] of [["points", 403, "ai_points_used"], ["paused", 403, "ai_paused"], ["budget", 503, "ai_budget_reached"], ["rate", 429, "rate_limited"]]) {
    const client = database({ data: { allowed: false, reason, ...(reason === "rate" ? { retryAfter: 30 } : {}) }, error: null });
    const response = await route(client, () => assert.fail("no model call after a refusal"))(new Request("http://localhost"));
    const body = await response.json();
    assert.deepEqual([response.status, body.code, body.retryAfter], [status, code, reason === "rate" ? 30 : undefined]);
    assert.equal(client.calls.length, 1);
  }
}));

test("without a key or without the tables the short-term limit still applies", async () => {
  const missing = { rpc: async () => ({ data: null, error: { code: "PGRST202" } }) };
  assert.equal(await refuseUsage({ rpc: () => assert.fail("no key, no database call") }, "chat", open), null);
  assert.equal(await usageLimitsActive(missing), false);
  await withKey(async () => {
    assert.equal(await refuseUsage(missing, "chat", open), null);
    assert.equal((await refuseUsage(missing, "chat", () => ({ allowed: false, retryAfter: 60 }))).code, "rate_limited");
  });
});

test("every route that calls the model is metered", () => {
  for (const file of ["src/app/api/ai/run/route.ts", "src/app/api/documents/explain/route.ts", "src/app/api/work-memory/extract/route.ts"]) {
    assert.match(read(file), /export const POST = metered\(/);
    assert.match(read(file), /await refuseUsage\(/);
  }
  const openai = read("src/lib/ai/openai.ts");
  assert.equal(openai.match(/recordModelCall\(payload\)/g).length + openai.match(/attempt\.decoded\(/g).length, openai.match(/\/responses["`]|requestDeepSeekChatCompletion\(config, \{/g).length);
});

test("server-only usage code never reaches the browser", () => {
  const seen = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    for (const [, name] of code.matchAll(/(?:require|import)\(["'](\.[^"']+)["']\)/g)) {
      const base = path.resolve(path.dirname(file), name);
      const target = [base + ".ts", base + ".tsx", base + "/index.ts"].find(item => fs.existsSync(item));
      if (target) visit(target);
    }
  }
  for (const entry of fs.readdirSync(path.join(root, "src"), { recursive: true })) {
    const file = path.join(root, "src", entry);
    if (/\.tsx?$/.test(file) && /^\s*["']use client["']/.test(fs.readFileSync(file, "utf8"))) visit(file);
  }
  assert.ok(seen.size > 30);
  assert.equal(seen.has(path.join(root, "src", "lib", "ai", "usage.ts")), false);
});

test("the admin page is private, not indexed, and leaves decisions to the database", () => {
  assert.match(read("src/proxy.ts"), /matcher: \["\/settings", "\/admin"/);
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /robots: \{ index: false, follow: false \}/);
  assert.match(page, /data\?\.admin !== true\) notFound\(\)/);
  const migration = read("supabase/migrations/20261225090000_admin_and_ai_quota.sql");
  for (const [name] of read("src/app/admin/AdminConsole.tsx").matchAll(/admin_(?:overview|list|update)\w*/g)) {
    const body = migration.slice(migration.indexOf(`create function public.${name}(`));
    assert.match(body.slice(0, body.indexOf("$$;")), /perform public\.admin_require\(\);/, name);
  }
  for (const definition of migration.split("create function ").slice(1)) assert.match(definition, /set search_path=''/);
  assert.doesNotMatch(migration, /user_metadata/);
});

test("the activity log names only what changed", () => {
  const base = { id: 1, createdAt: "2026-12-24T10:00:00Z", admin: "admin@example.invalid", target: "user@example.invalid" };
  assert.equal(auditText({ ...base, action: "account_changed", details: { before: { plan: "free", extra: 0, paused: false }, after: { plan: "pro", extra: 0, paused: true } } }),
    "user@example.invalid: plan free → pro, AI paused no → yes");
  assert.equal(auditText({ ...base, action: "settings_changed", details: { before: { budget: 20000000 }, after: { budget: 35500000 } } }), "AI settings: monthly budget $20 → $35.5");
  assert.deepEqual([money(0), money(4200), money(20_000_000), toMicros("0.006")], ["$0.00", "less than $0.01", "$20.00", 6000]);
});
