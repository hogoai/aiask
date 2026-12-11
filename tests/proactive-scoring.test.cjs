const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");

const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
const { createWorkflowState, advanceWorkflows, applyWorkflowCommand, setWorkflowSettings } = require("../src/lib/proactive/engine.ts");
const { detectTriggers } = require("../src/lib/proactive/rules.ts");
const { buildQuestionInput, generateRuleQuestion } = require("../src/lib/proactive/interfaces.ts");
const { isWorkflowState } = require("../src/lib/proactive/validation.ts");
const { scoreProactiveSignal, scoreWorkflowCase } = require("../src/lib/proactive/scoring.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

const ownerId = "scoring-owner";
const now = new Date("2026-12-11T09:00:00.000Z");
function task(id, dueDate, priority = "onTrack") {
  return {
    ownerId, ownership: "verified_owner", source: { type: "task", record: {
      id, title: "Synthetic " + id, dueDate, status: "Open", priority,
    } },
  };
}
function calendar(id, date) {
  return {
    ownerId, ownership: "verified_owner", source: { type: "calendar", record: {
      id, title: "Synthetic event " + id, scheduledDate: date, scheduledTime: null,
    } },
  };
}

test("signal scores are deterministic, explainable, and account for urgency, priority, recency, and reminder fatigue", () => {
  const urgent = scoreProactiveSignal({ kind: "task_deadline_near", today: "2026-12-11", dueDate: "2026-12-14", priority: "urgent" });
  const ordinary = scoreProactiveSignal({ kind: "task_deadline_near", today: "2026-12-11", dueDate: "2026-12-14", priority: "onTrack" });
  const stale = scoreProactiveSignal({ kind: "staleTodo", today: "2026-12-11", lastActivityAt: "2026-11-20T12:00:00.000Z" });
  const repeated = scoreProactiveSignal({ kind: "staleTodo", today: "2026-12-11", lastActivityAt: "2026-11-20T12:00:00.000Z", previousReminders: 2 });
  const answered = scoreProactiveSignal({ kind: "task_deadline_near", today: "2026-12-11", dueDate: "2026-12-14", feedback: "answered" });
  const snoozedDue = scoreProactiveSignal({ kind: "followup_due", feedback: "snoozed_due" });
  assert.ok(urgent.score > ordinary.score);
  assert.ok(stale.score > repeated.score);
  assert.ok(ordinary.score > answered.score);
  assert.ok(snoozedDue.score > scoreProactiveSignal({ kind: "followup_due" }).score);
  assert.ok(urgent.reasons.includes("User marked it urgent"));
  assert.ok(stale.reasons.includes("No recorded update for at least 14 days"));
  assert.ok(repeated.reasons.some(reason => reason.includes("previous reminders")));
});

test("workflow scoring reduces answered cases and raises user-scheduled follow-ups", () => {
  const item = {
    triggerType: "task_deadline_near",
    sourceSnapshot: { priority: "onTrack", dueDate: "2026-12-14" },
    memory: { answers: [], questions: [] },
  };
  const ordinary = scoreWorkflowCase(item, "2026-12-11");
  const answered = scoreWorkflowCase({ ...item, memory: { ...item.memory, answers: [{ id: "answer-1" }] } }, "2026-12-11");
  assert.equal(ordinary.score - answered.score, 60);

  const scheduled = scoreWorkflowCase({ ...item, triggerType: "followup_due" }, "2026-12-11");
  const unscheduled = scoreProactiveSignal({ kind: "followup_due", priority: "onTrack", today: "2026-12-11", dueDate: "2026-12-14" });
  assert.equal(scheduled.score - unscheduled.score, 8);
});

test("category preferences filter new triggers while source ownership stays explicit", () => {
  const state = setWorkflowSettings(createWorkflowState(ownerId, "UTC"), { notificationCategories: ["deadlines"] });
  const found = detectTriggers(state, [calendar("meeting", "2026-12-12"), task("report", "2026-12-11")], now);
  assert.deepEqual(found.triggers.map(trigger => trigger.sourceId), ["report"]);
  assert.equal(found.triggers[0].type, "task_deadline_near");
});

test("priority ordering and configurable daily frequency ask the highest-ranked items without exceeding visible capacity", () => {
  const sameDay = task("due-today", "2026-12-11", "onTrack");
  const urgentSoon = task("urgent-soon", "2026-12-14", "urgent");
  let state = setWorkflowSettings(createWorkflowState(ownerId, "UTC"), { maxQuestionsPerDay: 2 });
  state = advanceWorkflows(state, [sameDay, urgentSoon], now);
  let active = state.cases.find(item => item.workflowStatus === "waiting_for_answer");
  assert.equal(active.sourceId, "urgent-soon");
  assert.equal(state.cases.filter(item => item.workflowStatus === "waiting_for_answer").length, 1);
  state = applyWorkflowCommand(state, { type: "answer", caseId: active.id, questionId: active.currentQuestion.id, text: "I have a next step." }, now);
  state = advanceWorkflows(state, [sameDay, urgentSoon], new Date(now.getTime() + 60_000));
  active = state.cases.find(item => item.workflowStatus === "waiting_for_answer");
  assert.equal(active.sourceId, "due-today");
  assert.equal(state.cases.reduce((count, item) => count + item.memory.questions.length, 0), 2);
  assert.ok(isWorkflowState(state, ownerId));
});

test("daily question limits count every question, including repeat questions stored on one workflow", () => {
  const sources = [task("one", "2026-12-11"), task("two", "2026-12-11")];
  let state = setWorkflowSettings(createWorkflowState(ownerId, "UTC"), { maxQuestionsPerDay: 2 });
  state = advanceWorkflows(state, sources, now);
  const active = state.cases.find(item => item.workflowStatus === "waiting_for_answer");
  const pending = state.cases.find(item => item.workflowStatus === "pending");
  active.memory.questions.unshift({
    ...active.currentQuestion,
    id: "earlier-same-day-question",
    askedAt: new Date(now.getTime() - 60_000).toISOString(),
  });
  const output = generateRuleQuestion(buildQuestionInput(pending));
  assert.throws(() => applyWorkflowCommand(state, { type: "ask", caseId: pending.id, output }, now), /question_not_available/);
});

test("existing v1 account-scoped workflow envelopes remain valid with default settings", () => {
  const state = createWorkflowState(ownerId, "UTC");
  delete state.settings.maxQuestionsPerDay;
  delete state.settings.notificationCategories;
  assert.ok(isWorkflowState(state, ownerId));
});
