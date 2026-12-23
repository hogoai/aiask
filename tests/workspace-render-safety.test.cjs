const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { NextIntlClientProvider } = require("next-intl");

const oldLoaders = Object.fromEntries([".ts", ".tsx", ".css"].map(extension => [extension, require.extensions[extension]]));
for (const extension of [".ts", ".tsx"]) require.extensions[extension] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText, path);
require.extensions[".css"] = () => {};
const { composeUnifiedWorkspaceData } = require("../src/lib/workspace/unified-data.ts");
const { localDateKey } = require("../src/lib/workspace/browser-records.ts");
const { calendarEventForPlanner } = require("../src/lib/calendar/client.ts");
const { createProactiveController } = require("../src/lib/proactive/controller.ts");
const { default: DailyBriefing } = require("../src/app/workspace/DailyBriefing.tsx");
for (const [extension, loader] of Object.entries(oldLoaders)) {
  if (loader) require.extensions[extension] = loader;
  else delete require.extensions[extension];
}

const messages = JSON.parse(readFileSync(require.resolve("../messages/en.json"), "utf8"));
const empty = { ideas: { data: [], incomplete: false }, planner: { data: { todos: [], events: [] }, incomplete: false } };
const event = changes => ({
  id: "event-a", workspaceId: "workspace-a", taskId: null, ideaId: null, sourceDocumentId: null, title: "Gallery appointment",
  description: "", priority: "onTrack", startsAt: null, scheduledDate: localDateKey(new Date()), scheduledTime: null,
  sourceLocalDate: localDateKey(new Date()), sourceLocalTime: null, timezoneName: null, scheduleResolutionStatus: "needs_review",
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", version: 1, ...changes,
});
function renderBriefing(record) {
  const data = composeUnifiedWorkspaceData({
    ownerId: "account-a", cloudEnabled: true, localRecords: empty,
    tasks: { ownerId: "account-a", records: [], loading: false },
    calendarEvents: { ownerId: "account-a", records: [record], loading: false },
    ideas: { ownerId: "account-a", records: [], loading: false },
  });
  return renderToStaticMarkup(React.createElement(NextIntlClientProvider, { locale: "en", messages, timeZone: "UTC" },
    React.createElement(DailyBriefing, { data })));
}

for (const time of ["11:15", "11:15:00", "11:15:30.250"]) test(`Daily Briefing renders a cloud event stored at ${time}`, () => {
  const html = renderBriefing(event({ scheduledTime: time, sourceLocalTime: time }));
  assert.match(html, /Gallery appointment/);
  assert.match(html, /11:15\sAM/u);
});

test("Workspace renders an event whose stored timezone name is unknown", () => {
  const startsAt = new Date(new Date().setHours(12, 0, 0, 0)).toISOString();
  const html = renderBriefing(event({ startsAt, sourceLocalDate: null, timezoneName: "Not/A_Zone", scheduleResolutionStatus: "resolved" }));
  assert.match(html, /Gallery appointment/);
});

test("planner events use HH:MM so follow-ups and conflicts compare the same key", () => {
  assert.equal(calendarEventForPlanner(event({ scheduledTime: "11:15:00" })).scheduledTime, "11:15");
  assert.equal(calendarEventForPlanner(event()).scheduledTime, null);
});

test("the render-time import check treats a stale session as nothing to import", () => {
  const values = new Map();
  const controller = createProactiveController({ getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } });
  controller.setAccount({ status: "ready", userId: "account-a" });
  const { token } = controller.snapshot();
  controller.setAccount({ status: "ready", userId: "account-b" });
  assert.equal(controller.canImportLocalWorkflow(token), false);
  assert.throws(() => controller.reviewLocalWorkflow(token));
});
