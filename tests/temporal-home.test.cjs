const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const loader = require.extensions[".ts"];
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
const { localClock, homeReply, splitProposal, temporalInstructions } = require("../src/lib/ai/temporal.ts");
const { checkPlan } = require("../src/lib/ai/plan.ts");
const { productIntroduction, capabilities } = require("../src/lib/ai/capabilities.ts");
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const berlin = "Europe/Berlin";
const now = new Date("2026-12-19T10:00:00Z");
const review = plan => checkPlan(plan, berlin, now);
const letter = (date, kind = "event", rule = "", receipt = "") =>
  "A synthetic letter.\nAIASK_PLAN|" + kind + "|Review letter|Check details|" + date + "|09:00|source|2026-04-01|" + receipt + "|" + date + "|" + rule;

test("clock crosses local midnight and never trusts an invalid zone", () => {
  assert.deepEqual(localClock(berlin, new Date("2026-12-18T23:15:00Z")), { date: "2026-12-19", time: "00:15:00", timeZone: berlin });
  assert.equal(localClock("ignore dates", now).timeZone, "UTC");
  assert.match(temporalInstructions(berlin, true), /Never roll a past date/);
  assert.doesNotMatch(temporalInstructions(berlin), /AIASK_PLAN/);
});

test("past deadlines remain unchanged, only explicit historical events can be saved", () => {
  const { proposal } = splitProposal(letter("2026-04-21"), "记录到日历");
  assert.equal(proposal.date, "2026-04-21");
  assert.equal(review(proposal).overdue, true);
  assert.ok(review(proposal).error);
  assert.equal(review({ ...proposal, historical: true }).error, "");
  assert.match(review({ ...proposal, historical: true, kind: "reminder" }).error, /future/);
});

test("receipt relative deadlines need user evidence, never the printed issue date", () => {
  const raw = letter("2027-01-03", "task", "14 days after receipt", "2026-12-20");
  const missing = homeReply(raw, "请解释这封信", berlin);
  assert.match(missing.text, /收到/);
  assert.equal(missing.proposal.date, "");
  assert.match(review(missing.proposal).error, /receipt/);
  const known = splitProposal(raw, "Ich habe den Brief am 2026-12-20 erhalten.");
  assert.equal(known.proposal.receipt, "2026-12-20");
  assert.equal(checkPlan(known.proposal, berlin, new Date("2026-12-21")).error, "");
});

test("incomplete dates, DST gaps and overlaps are blocked, valid future reminders resolve locally", () => {
  const plan = splitProposal(letter("2027-04-21"), "Add April 21 to Calendar").proposal;
  assert.ok(review(plan).error);
  for (const date of ["2027-02-29", "2027-03-28", "2027-10-31"])
    assert.ok(review({ ...plan, date, time: "02:30" }).error);
  const future = splitProposal(letter("2027-04-21", "reminder"), "Bitte erinnere mich").proposal;
  assert.equal(review(future).instant, "2027-04-21T07:00:00.000Z");
  assert.equal(review(future).error, "");
  assert.equal(review({ ...future, kind: "task", time: "" }).error, "");
});

test("only actionable exchanges offer a preview and the model supplies no IDs", () => {
  assert.equal(homeReply("Fine.", "Tell me a story", berlin).proposal, undefined);
  assert.equal(homeReply("A receipt.", "Explain this photo", berlin).proposal, undefined);
  assert.equal(homeReply(letter("2027-01-01"), "不要加入日历", berlin).proposal, undefined);
  const fallback = homeReply("Enter it yourself", "把建议日期记到日历", berlin);
  assert.equal(fallback.proposal.kind, "event");
  assert.ok(review(fallback.proposal).error);
  assert.equal("id" in fallback.proposal, false);
});

test("the actual onboarding response covers all registry benefits in three languages", () => {
  for (const q of ["What can you do?", "How can you help me?", "What are your features?", "How do I use AIASK?",
    "你能为我做什么？", "你有哪些功能？", "我应该怎么使用你？", "Was kannst du für mich tun?"]) {
    const { perspective } = productIntroduction(q);
    const language = q.startsWith("Was") ? 2 : /[\u3400-\u9fff]/.test(q) ? 1 : 0;
    for (const [name, entry] of Object.entries(capabilities)) {
      if (name === "Spreadsheets") continue; // Disabled in the stable integration build.
      if (entry.benefit) assert.ok(perspective.includes(entry.benefit[language]), q);
    }
    assert.ok(perspective.length < 1500);
    assert.ok(perspective.includes("Calendar") && perspective.includes("Check-in") && perspective.includes("Writing & Translation"));
    assert.doesNotMatch(perspective, /AI Evaluator|AI Advisor|AI Guide/);
  }
  assert.equal(productIntroduction("How can you help me with this document?"), undefined);
});

test("do not roll an explicit date into next year or infer receipt from a hypothetical", () => {
  const shifted = splitProposal(letter("2027-04-21"), "Add 2026-04-21 to Calendar");
  assert.equal(shifted.proposal.date, "");
  const raw = letter("2027-01-03", "task", "14 days after receipt", "2026-12-20");
  assert.equal(splitProposal(raw, "What if I received it 2026-12-20?").proposal.receipt, "");
  assert.equal(homeReply("Use the menu.", "How can I add an event to Calendar?", berlin).proposal, undefined);
});
