const test = require("node:test");
const assert = require("node:assert/strict");
const { nextReminder, isFutureReminderTime, toDateTimeLocalValue } = require("../src/lib/tasks/reminders.ts");
const { getHomeView, homeViewUrl } = require("../src/lib/home-navigation.ts");

test("Planner deep links keep the right active view without forwarding completed handoffs", () => {
  const params = new URLSearchParams("continue=1&capture=1&captureDocument=1&view=calendar");
  assert.equal(getHomeView(params), "todos");
  assert.equal(homeViewUrl("calendar", params.toString()), "/?view=calendar");
  for (const view of ["inbox", "calendar", "todos", "documents"]) {
    assert.equal(getHomeView(new URLSearchParams({ view })), view);
  }
});

test("one pending reminder takes priority over new due tasks, excluding completed and acknowledged tasks", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const due = { status: "open", remindAt: new Date(now).toISOString(), remindedAt: null, reminderPending: false };
  const pending = { ...due, reminderPending: true, remindedAt: due.remindAt };
  const ignored = [{ ...pending, status: "done" }, { ...due, remindedAt: due.remindAt }, { ...due, remindAt: "invalid" }];
  assert.equal(nextReminder([...ignored, due, pending], now), pending);
  assert.equal(nextReminder([...ignored, due], now), due);
  assert.equal(nextReminder([...ignored, due], now - 1), undefined);
  assert.equal(nextReminder(ignored, now), undefined);
});

test("reminder time input preserves local minutes and rejects past or invalid values", () => {
  const date = new Date(2035, 6, 1, 15, 42);
  assert.equal(toDateTimeLocalValue(date), "2035-07-01T15:42");
  assert.equal(isFutureReminderTime(""), false);
  assert.equal(isFutureReminderTime("2000-01-01T08:30"), false);
  assert.equal(isFutureReminderTime(new Date(Date.now() + 60000).toISOString()), true);
});

test("acknowledging, snoozing and finishing a reminder do not retrigger it early", () => {
  const now = Date.parse("2030-07-12T10:00:00+02:00");
  const task = { status: "open", remindAt: new Date(now).toISOString(), remindedAt: null, reminderPending: false };
  assert.equal(nextReminder([task], now), task);
  task.remindedAt = task.remindAt;
  assert.equal(nextReminder([task], now), undefined);
  task.remindedAt = null;
  task.remindAt = new Date(now + 900000).toISOString();
  assert.equal(nextReminder([task], now + 899999), undefined);
  assert.equal(nextReminder([task], now + 900000), task);
  task.status = "done";
  assert.equal(nextReminder([task], now + 900001), undefined);
});
