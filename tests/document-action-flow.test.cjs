const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

const loader = require.extensions[".ts"];
const originalLoad = Module._load;
let writes;
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request.endsWith("/calendar/client")) return {
    createClientCalendarEvent: async (id, owner, event) => {
      writes.push({ kind: "event", id, owner, event });
      return { id };
    },
  };
  return originalLoad.call(this, request, ...args);
};
const { draftPlanFromProposal, isDuplicateConfirmedPlan } = require("../src/lib/ai/plan.ts");
const { saveConfirmedPlan } = require("../src/lib/ai/confirmed-plan.ts");
const { localPhotoTitle, suggestedDocumentTitle } = require("../src/lib/documents/titles.ts");
Module._load = originalLoad;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const owner = "123e4567-e89b-42d3-a456-426614174003";
const conversation = "123e4567-e89b-42d3-a456-426614174004";
const source = { id: "123e4567-e89b-42d3-a456-426614174005", title: "Synthetic Letter" };
const baseProposal = { kind: "event", title: "Review synthetic notice", description: "Check the response date.",
  date: "2099-12-22", time: "09:00", basis: "source", issue: "2026-12-01", receipt: "", deadline: "2099-12-22", relative: "" };
const tasks = {
  create: async (id, task) => {
    writes.push({ kind: "task", id, owner, task });
    return { id };
  },
};

test("proposal cards validate untrusted API payloads and retain source links", () => {
  const plan = draftPlanFromProposal(baseProposal, "123e4567-e89b-42d3-a456-426614174006", conversation, source);
  assert.equal(plan.documentId, source.id);
  assert.equal(plan.documentName, source.title);
  assert.equal(draftPlanFromProposal({ ...baseProposal, time: "9 am" }, "id", conversation), undefined);
  assert.equal(isDuplicateConfirmedPlan(plan, [{ ...plan, id: "other-id", status: "saved" }]), true);
  assert.equal(isDuplicateConfirmedPlan(plan, [{ ...plan, id: "other-id", status: "failed" }]), false);
});

test("confirmed Calendar events use the authenticated service and keep the original document reference", async () => {
  writes = [];
  const plan = draftPlanFromProposal(baseProposal, "123e4567-e89b-42d3-a456-426614174006", conversation, source);
  await saveConfirmedPlan(plan, owner, tasks, "Europe/Berlin");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].kind, "event");
  assert.equal(writes[0].owner, owner);
  assert.equal(writes[0].id, plan.id);
  assert.equal(writes[0].event.sourceDocumentId, source.id);
  assert.equal(writes[0].event.timezoneName, "Europe/Berlin");
});

test("confirmed reminders are linked To-do writes with source and conversation references", async () => {
  writes = [];
  const proposal = { ...baseProposal, kind: "reminder", date: "2099-12-22", time: "09:00" };
  const plan = draftPlanFromProposal(proposal, "123e4567-e89b-42d3-a456-426614174007", conversation, source);
  await saveConfirmedPlan(plan, owner, tasks, "Europe/Berlin");
  assert.equal(writes[0].kind, "task");
  assert.equal(writes[0].task.sourceDocumentId, source.id);
  assert.equal(writes[0].task.originConversationId, conversation);
  assert.equal(writes[0].task.remindAt, "2099-12-22T08:00:00.000Z");
  assert.equal(writes[0].task.status, "open");
});

test("invalid or past suggestions never reach Calendar or To-do services", async () => {
  writes = [];
  const old = draftPlanFromProposal({ ...baseProposal, date: "2020-04-21" },
    "123e4567-e89b-42d3-a456-426614174008", conversation);
  await assert.rejects(saveConfirmedPlan(old, owner, tasks, "Europe/Berlin"), /date has passed/i);
  const noTitle = draftPlanFromProposal({ ...baseProposal, title: "" },
    "123e4567-e89b-42d3-a456-426614174009", conversation);
  await assert.rejects(saveConfirmedPlan(noTitle, owner, tasks, "Europe/Berlin"), /short title/i);
  assert.equal(writes.length, 0);
});

test("camera captures get a compact local-date title and AI title reuse avoids another analysis request", () => {
  assert.equal(localPhotoTitle(new Date("2026-12-20T23:15:00Z")), "Photo · 2026-12-20");
  assert.equal(suggestedDocumentTitle({ "document type": "Invoice" }), "Invoice");
  assert.equal(suggestedDocumentTitle({ "document type": "unknown" }), "");
});

test("Home and AI Partner share the action suggestion and confirmed Planner save path", () => {
  const partner = readFileSync("src/app/partners/PartnersExperience.tsx", "utf8");
  const route = readFileSync("src/app/api/ai/run/route.ts", "utf8");
  const retry = readFileSync("src/app/api/ai/conversations/[id]/route.ts", "utf8");
  const home = readFileSync("src/app/home/useConversation.ts", "utf8");
  assert.match(partner, /X-AIASK-Action-Suggestions/);
  assert.match(partner, /<PlanCard/);
  assert.match(partner, /saveConfirmedPlan\(plan, partnerOwnerId/);
  assert.match(home, /saveConfirmedPlan\(plan, owner/);
  assert.match(route, /proposal: parsed\.proposal, actionRequestId/);
  assert.match(route, /reply\.metadata\?\.proposal/);
  assert.match(retry, /metadata\.proposal = reply\.proposal/);
});

test("Files hands its selected source to the authenticated Home conversation", () => {
  const documents = readFileSync("src/app/documents/DocumentLibrary.tsx", "utf8");
  const home = readFileSync("src/app/home/Home.tsx", "utf8");
  assert.match(documents, /router\.push\(/);
  assert.match(documents, /documentId=\$\{encodeURIComponent\(document\.id\)\}/);
  assert.match(home, /listPrivateDocuments\(owner\)/);
  assert.match(home, /addAttachments\(sources, \[selected\]\)/);
  assert.match(home, /Explain this document and help me identify practical next steps\./);
});
