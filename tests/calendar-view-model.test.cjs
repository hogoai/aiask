const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => {
  const source = readFileSync(path, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, path);
};
const calendar = require("../src/lib/calendar/view-model.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

test("month grid is Monday-first and handles leap February without shifting dates", () => {
  const cells = calendar.buildCalendarMonthGrid(new Date(2024, 1, 15));
  assert.equal(cells.length, 35);
  assert.equal(cells[0].date, "2024-01-29");
  assert.equal(cells[3].date, "2024-02-01");
  assert.equal(cells.filter(cell => cell.inMonth).length, 29);
  assert.equal(cells.at(-1).date, "2024-03-03");
});

test("months requiring six calendar rows show a complete Monday-first grid", () => {
  const cells = calendar.buildCalendarMonthGrid(new Date(2026, 7, 1));
  assert.equal(cells.length, 42);
  assert.equal(cells[0].date, "2026-07-27");
  assert.equal(cells.at(-1).date, "2026-09-06");
  assert.equal(cells.slice(5, 36).every(cell => cell.inMonth), true);
});

test("month navigation and selection update the cursor and preserve a date-only value", () => {
  const moved = calendar.moveCalendarMonth(new Date(2026, 11, 24), 1);
  assert.deepEqual([moved.getFullYear(), moved.getMonth(), moved.getDate()], [2027, 0, 1]);
  assert.deepEqual(calendar.selectCalendarDate("2027-01-15"), {
    selectedDate: "2027-01-15",
    calendarCursor: new Date(2027, 0, 1),
    eventDraftDate: "2027-01-15",
  });
  assert.equal(calendar.selectCalendarDate("2026-02-29"), null);
  assert.equal(calendar.shiftCalendarDate("2027-01-01", -1), "2026-12-31");
});

test("selected-day agenda sorts real events and tasks separately and excludes task projections", () => {
  const events = [
    { id: "late", title: "Later", scheduledDate: "2026-12-24", scheduledTime: "14:00", origin: "calendar" },
    { id: "projection", title: "Synthetic task deadline", scheduledDate: "2026-12-24", origin: "task-deadline" },
    { id: "early", title: "Earlier", scheduledDate: "2026-12-24", scheduledTime: "09:00", origin: "calendar" },
    { id: "other-day", title: "Other", scheduledDate: "2026-12-25", origin: "calendar" },
  ];
  const tasks = [
    { id: "done", title: "Done task", dueDate: "2026-12-24", status: "Done" },
    { id: "open-b", title: "Open B", dueDate: "2026-12-24", status: "Open" },
    { id: "open-a", title: "Open A", dueDate: "2026-12-24", status: "Open" },
  ];
  const result = calendar.calendarAgendaForDate("2026-12-24", events, tasks);
  assert.deepEqual(result.events.map(event => event.id), ["early", "late"]);
  assert.deepEqual(result.tasks.map(task => task.id), ["open-a", "open-b", "done"]);
});

test("month cells show an event and due task before overflow, with separate totals", () => {
  const events = Array.from({ length: 3 }, (_, index) => ({
    id: "event-" + index, title: "Event " + index, scheduledDate: "2026-12-24", scheduledTime: "0" + index + ":00", origin: "calendar",
  }));
  const tasks = Array.from({ length: 2 }, (_, index) => ({
    id: "task-" + index, title: "Task " + index, dueDate: "2026-12-24", status: "Open",
  }));
  const cell = calendar.calendarDayCellItems("2026-12-24", events, tasks, 3);
  assert.deepEqual(cell.items.map(item => item.kind), ["event", "task", "event"]);
  assert.equal(cell.eventCount, 3);
  assert.equal(cell.taskCount, 2);
  assert.equal(cell.overflow, 2);
});

test("Calendar UI wires date selection, date prefill, quick adds and confirmed Planner actions", () => {
  const page = readFileSync(require.resolve("../src/app/page.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(page.includes("onClick={() => selectCalendarDay(day.date)}"));
  assert.ok(page.includes('updateCalendarEventDraft("date", selection.eventDraftDate)'));
  assert.ok(page.includes("onClick={openCalendarEventForm}"));
  assert.ok(page.includes("onClick={quickAddCalendarTask}"));
  assert.ok(page.includes("onConfirm={(change, conversationId) => confirmAIPlannerChange(change, conversationId)}"));
  assert.ok(page.includes('origin === "task-deadline"'));
});

test("Calendar keeps one AI entry and aligns the bottom Planner with the month column", () => {
  const page = readFileSync(require.resolve("../src/app/page.tsx"), "utf8").replace(/\r\n/g, "\n");
  const css = readFileSync(require("node:path").join(__dirname, "../src/app/globals.css"), "utf8");
  const layoutStart = page.indexOf('<div className="calendar-layout calendar-redesign-layout">');
  const plannerStart = page.indexOf('<section className="calendar-ai-planner"');
  const plannerEnd = page.indexOf("</section>", plannerStart);
  const branchEnd = page.indexOf(': view === "todos"', plannerStart);
  const layoutEnd = page.lastIndexOf("</div>", branchEnd);
  assert.ok(layoutStart >= 0 && plannerStart > layoutStart && plannerEnd > plannerStart && layoutEnd > plannerEnd && branchEnd > layoutEnd);
  assert.equal(page.includes("calendar-planner-prompt"), false);
  assert.ok(css.includes(".calendar-ai-planner{grid-column:1;"));
  assert.ok(css.includes(".calendar-redesign-layout{grid-template-columns:1fr}"));
});
