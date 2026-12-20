const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
const { createCloudWorkflowSession } = require("../src/lib/proactive/cloud-storage.ts");
const { advanceWorkflows, createWorkflowState, setWorkflowSettings } = require("../src/lib/proactive/engine.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

const ownerA = "00000000-0000-4000-8000-0000000000a1";
const ownerB = "00000000-0000-4000-8000-0000000000b2";
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const readyState = (ownerId, enabled = true) => setWorkflowSettings(createWorkflowState(ownerId, "UTC"), { enabled });

test("cloud session distinguishes loading from an empty account and loads only the server state", async () => {
  let url;
  const session = createCloudWorkflowSession({ fetcher: async input => { url = String(input); return json({ version: 0, state: null }); } });
  session.setAccount({ status: "ready", userId: ownerA });
  assert.equal(session.read().status, "loading");
  const loaded = await session.load();
  assert.equal(loaded.status, "ready");
  assert.equal(loaded.state.ownerId, ownerA);
  assert.equal(loaded.state.cases.length, 0);
  assert.match(url, new RegExp(`expectedUserId=${ownerA}`));
});

test("cloud load reports unavailable, failed, and malformed responses without substituting browser state", async () => {
  const cases = [
    { fetcher: async () => json({ error: "unauthorized" }, 401), expected: "scope_unavailable" },
    { fetcher: async () => json({ error: "offline" }, 503), expected: "read_failed" },
    { fetcher: async () => json({ version: 1, state: readyState(ownerB) }), expected: "corrupt" },
    { fetcher: async () => { throw new Error("offline"); }, expected: "read_failed" },
  ];
  for (const [index, scenario] of cases.entries()) {
    const session = createCloudWorkflowSession({ fetcher: scenario.fetcher });
    session.setAccount({ status: "ready", userId: ownerA });
    assert.equal((await session.load()).status, scenario.expected, `scenario ${index + 1}`);
    assert.equal(session.read().status, "loading", `scenario ${index + 1} must not reveal a local workflow`);
  }
});

test("cloud updates use request ids and the server compare-and-swap version", async () => {
  let body;
  const next = readyState(ownerA, false);
  const session = createCloudWorkflowSession({
    createRequestId: () => id(101),
    fetcher: async (_url, init) => {
      if (init?.method === "GET") return json({ version: 0, state: null });
      body = JSON.parse(init.body);
      return json({ version: 1, state: next, idempotent: false });
    },
  });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const before = session.read();
  const saved = await session.update(before.token, state => setWorkflowSettings(state, { enabled: false }));
  assert.equal(saved.status, "ready");
  assert.equal(body.expectedUserId, ownerA);
  assert.equal(body.expectedVersion, 0);
  assert.equal(body.requestId, id(101));
  assert.equal(body.state.settings.enabled, false);
  assert.equal(session.read().state.settings.enabled, false);
});

test("network retry reuses the same idempotency key and payload", async () => {
  let attempts = 0;
  const payloads = [];
  const next = readyState(ownerA, false);
  const session = createCloudWorkflowSession({
    createRequestId: () => id(102),
    fetcher: async (_url, init) => {
      if (init?.method === "GET") return json({ version: 0, state: null });
      attempts++;
      payloads.push(init.body);
      if (attempts === 1) throw new Error("connection dropped after request");
      return json({ version: 1, state: next, idempotent: true });
    },
  });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const before = session.read();
  const saved = await session.update(before.token, state => setWorkflowSettings(state, { enabled: false }));
  assert.equal(saved.status, "ready");
  assert.equal(attempts, 2);
  assert.equal(payloads[0], payloads[1]);
});

test("two clients loaded at one version cannot both overwrite it; the loser reloads the winner", async () => {
  let version = 0;
  let state = null;
  let requestNo = 110;
  const fetcher = async (_url, init) => {
    if (init?.method !== "PUT") return json({ version, state });
    const body = JSON.parse(init.body);
    if (body.expectedVersion !== version) return json({ error: { code: "workflow_version_conflict" } }, 409);
    version++;
    state = body.state;
    return json({ version, state, idempotent: false });
  };
  const a = createCloudWorkflowSession({ fetcher, createRequestId: () => id(requestNo++) });
  const b = createCloudWorkflowSession({ fetcher, createRequestId: () => id(requestNo++) });
  a.setAccount({ status: "ready", userId: ownerA });
  b.setAccount({ status: "ready", userId: ownerA });
  await Promise.all([a.load(), b.load()]);
  const beforeA = a.read();
  const beforeB = b.read();
  const results = await Promise.all([
    a.update(beforeA.token, value => setWorkflowSettings(value, { enabled: false })),
    b.update(beforeB.token, value => setWorkflowSettings(value, { maxQuestionsPerDay: 2 })),
  ]);
  assert.equal(results.filter(result => result.status === "ready").length, 1);
  assert.equal(results.filter(result => result.status === "version_conflict").length, 1);
  assert.equal(version, 1);
  assert.equal(b.read().status, "ready");
  assert.equal(b.read().state.settings.enabled, false);
});

test("two devices cannot persist separate proactive questions from the same daily-limit version", async () => {
  let version = 0;
  let state = null;
  const fetcher = async (_url, init) => {
    if (init?.method !== "PUT") return json({ version, state });
    const body = JSON.parse(init.body);
    if (body.expectedVersion !== version) return json({ error: { code: "workflow_version_conflict" } }, 409);
    version++;
    state = body.state;
    return json({ version, state, idempotent: false });
  };
  const sessions = [
    createCloudWorkflowSession({ fetcher, createRequestId: () => id(130) }),
    createCloudWorkflowSession({ fetcher, createRequestId: () => id(131) }),
  ];
  for (const session of sessions) {
    session.setAccount({ status: "ready", userId: ownerA });
    await session.load();
  }
  const now = new Date("2026-11-18T09:00:00.000Z");
  const observations = ["device-a-task", "device-b-task"].map(taskId => ({
    ownerId: ownerA,
    ownership: "verified_owner",
    taskCreated: true,
    trackingRequested: true,
    source: { type: "task", record: {
      id: taskId, title: "Synthetic task with a near deadline", description: "", status: "Open",
      dueDate: "2026-11-20", ideaId: null, eventId: null,
    } },
  }));
  const results = await Promise.all(sessions.map((session, index) => {
    const before = session.read();
    return session.update(before.token, current => advanceWorkflows(current, [observations[index]], now));
  }));

  assert.equal(results.filter(result => result.status === "ready").length, 1);
  assert.equal(results.filter(result => result.status === "version_conflict").length, 1);
  assert.equal(state.cases.length, 1);
  assert.equal(state.cases.filter(item => item.currentQuestion !== null).length, 1);
  assert.equal(state.cases.reduce((count, item) => count + item.memory.questions.filter(question => question.askedAt.startsWith("2026-11-18")).length, 0), 1);
});

test("late responses from a previous account cannot populate the next account cache", async () => {
  let resolveA;
  const session = createCloudWorkflowSession({ fetcher: async input => {
    const url = String(input);
    if (url.includes(ownerA)) return new Promise(resolve => { resolveA = () => resolve(json({ version: 1, state: readyState(ownerA) })); });
    return json({ version: 1, state: readyState(ownerB, false) });
  } });
  session.setAccount({ status: "ready", userId: ownerA });
  const oldRequest = session.load();
  session.setAccount({ status: "ready", userId: ownerB });
  const current = await session.load();
  resolveA();
  assert.equal((await oldRequest).status, "account_changed");
  assert.equal(current.status, "ready");
  assert.equal(session.read().state.ownerId, ownerB);
  assert.equal(session.read().state.settings.enabled, false);
});

test("a delayed save response cannot roll the session cache back behind a newer cloud version", async () => {
  let version = 1;
  let state = readyState(ownerA, true);
  let resolveSave;
  const session = createCloudWorkflowSession({ fetcher: async (_url, init) => {
    if (init?.method !== "PUT") return json({ version, state });
    const request = JSON.parse(init.body);
    version = 2;
    state = request.state;
    const saved = state;
    return new Promise(resolve => { resolveSave = () => resolve(json({ version: 2, state: saved, idempotent: false })); });
  } });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const before = session.read();
  const pendingSave = session.update(before.token, value => setWorkflowSettings(value, { enabled: false }));
  while (!resolveSave) await new Promise(resolve => setImmediate(resolve));

  version = 3;
  state = setWorkflowSettings(state, { maxQuestionsPerDay: 3 });
  await session.load();
  resolveSave();
  const result = await pendingSave;

  assert.equal(result.status, "ready");
  assert.equal(session.read().state.settings.enabled, false);
  assert.equal(session.read().state.settings.maxQuestionsPerDay, 3);
});

test("legacy workflow copy is available only for an empty cloud state and marks the explicit import", async () => {
  let version = 0;
  let state = null;
  let requestBody;
  const session = createCloudWorkflowSession({ createRequestId: () => id(120), fetcher: async (_url, init) => {
    if (init?.method !== "PUT") return json({ version, state });
    requestBody = JSON.parse(init.body);
    if (requestBody.expectedVersion !== version) return json({ error: { code: "workflow_version_conflict" } }, 409);
    version++;
    state = requestBody.state;
    return json({ version, state, idempotent: false });
  } });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const token = session.read().token;
  assert.equal(session.canImportInitial(token), true);
  assert.equal((await session.importInitial(token, readyState(ownerA))).status, "ready");
  assert.equal(requestBody.preserveLegacyQuestionHistory, true);
  assert.equal(session.canImportInitial(token), false);
  assert.equal((await session.importInitial(token, readyState(ownerA, false))).status, "version_conflict");
});

test("cloud storage rejects more than 100 cases without sending a write", async () => {
  let writes = 0;
  const session = createCloudWorkflowSession({ fetcher: async (_url, init) => {
    if (init?.method !== "PUT") return json({ version: 0, state: null });
    writes++;
    return json({ version: 1, state: JSON.parse(init.body).state });
  } });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const sources = Array.from({ length: 101 }, (_, index) => ({
    ownerId: ownerA, ownership: "verified_owner", taskCreated: true,
    source: { type: "task", record: {
      id: `capacity-task-${index}`, title: "Synthetic capacity fixture", description: "", status: "Open",
      dueDate: "2026-11-20", ideaId: null, eventId: null,
    } },
  }));
  const expanded = advanceWorkflows(createWorkflowState(ownerA, "UTC"), sources, new Date("2026-11-18T09:00:00.000Z"));
  const result = await session.update(session.read().token, () => expanded);
  assert.equal(result.status, "size_limit");
  assert.equal(writes, 0);
});

test("cloud storage rejects state beyond the byte cap without submitting history", async () => {
  let writes = 0;
  const session = createCloudWorkflowSession({ fetcher: async (_url, init) => {
    if (init?.method !== "PUT") return json({ version: 0, state: null });
    writes++;
    return json({ version: 1, state: JSON.parse(init.body).state });
  } });
  session.setAccount({ status: "ready", userId: ownerA });
  await session.load();
  const oversized = readyState(ownerA);
  oversized.teamSources = Array.from({ length: 40 }, (_, index) => ({
    type: "conversation",
    record: { id: `capacity-conversation-${index}`, title: "Synthetic capacity source", partnerRole: "guide",
      nextStep: "n".repeat(4_000), perspective: "p".repeat(5_000) },
  }));
  const result = await session.update(session.read().token, () => oversized);
  assert.equal(result.status, "size_limit");
  assert.equal(writes, 0);
});
