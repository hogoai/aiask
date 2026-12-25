const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const read = file => readFileSync(path.join(root, file), "utf8");
const collection = read("src/app/api/workspace/calendar/route.ts");
const item = read("src/app/api/workspace/calendar/[id]/route.ts");
const preview = read("src/app/api/workspace/calendar/import/preview/route.ts");
const importer = read("src/app/api/workspace/calendar/import/route.ts");
const service = read("src/lib/calendar/server-service.ts");
const importService = read("src/lib/calendar/import-service.ts");
const client = read("src/lib/calendar/client.ts");
const migrationUi = read("src/app/CalendarMigration.tsx");
const words = JSON.parse(read("messages/en.json")).migration;
const page = read("src/app/page.tsx");
const workspace = read("src/app/workspace/page.tsx");
const unifiedWorkspace = read("src/lib/workspace/unified-data.ts");
const workflow = read(".github/workflows/database-migrations.yml");
const migrationTestPath = "supabase/tests/calendar-cloud-persistence.test.sql";
const has = (source, fragment) => assert.equal(source.includes(fragment), true, "Expected source fragment: " + fragment);

test("Calendar APIs require server Workspace authorization and return no-store responses", () => {
  has(service, "getCurrentPersonalWorkspace()");
  has(service, "context.userId !== expectedUserId");
  has(service, '.eq("workspace_id", context.workspace.id)');
  has(collection + item + preview + importer, "Cache-Control");
  has(collection + item + preview + importer, 'runtime = "nodejs"');
  assert.doesNotMatch(collection + item + preview + importer + service, /service_role|serviceRole|access_token/i);
  has(collection, 'listPersonalCalendarEvents(request.headers.get("X-AIASK-Account") ?? undefined)');
  has(collection, "CALENDAR_EVENT_WRITE_FIELDS.includes");
  has(collection, "const { id, ...eventInput } = payload.event");
  has(item, "expectedVersion");
});

test("Calendar reads use RLS while all writes call versioned database RPCs", () => {
  has(service, '.from("calendar_events").select(CALENDAR_COLUMNS)');
  has(service, '"create_personal_calendar_event"');
  has(service, '"update_personal_calendar_event"');
  has(service, '"delete_personal_calendar_event"');
  has(service, 'p_expected_version: expectedVersion');
  has(service, '"source_document_id"');
  assert.doesNotMatch(service, /\.from\("calendar_events"\)\.(insert|update|delete)\(/);
  has(service, 'calendar_conflict", 409');
  has(service, "calendar_idempotency_conflict");
});

test("Calendar client uses numeric CAS versions and discards stale account responses", () => {
  has(client, 'cache: "no-store"');
  has(client, "scopeRef.current === requestedOwner");
  has(client, "requestId === generation.current");
  has(client, "expectedVersion: number");
  has(client, "version: number, changes: CalendarEventChanges");
  has(client, "const remove = useCallback((id: string, version: number)");
});

test("Calendar migration requires explicit confirmation and preserves local source records", () => {
  has(preview, "previewLocalCalendarImport");
  has(importer, "confirmed !== true");
  has(importService, '"start_calendar_import_batch"');
  has(importService, '"import_local_calendar_event"');
  has(importService, '"finish_calendar_import_batch"');
  has(importService, "resolveLegacyReference");
  has(migrationUi, 'tx("migration.eventsLead")');
  has(words.eventsLead, "Nothing is sent until you confirm");
  has(migrationUi, 'tx("migration.eventsSeparate")');
  has(words.eventsSeparate, "Task deadline projections are excluded");
  has(migrationUi, 'tx("migration.retained")');
  has(words.retained, "Local records are retained");
  has(migrationUi, 'onClick={() => void importEvents()}');
  has(page, '<CalendarMigration key={`calendar-migration-${workflowOwnerId}`}');
  has(page, '<PlannerAIChat key={`calendar-ai-chat-${workflowOwnerId ?? "local"}`}');
});

test("Calendar and To-do workflow components use distinct account-scoped React keys", () => {
  has(page, '<CalendarMigration key={`calendar-migration-${workflowOwnerId}`}');
  has(page, '<PlannerAIChat key={`calendar-ai-chat-${workflowOwnerId ?? "local"}`}');
  has(page, '<TaskMigration key={`task-migration-${workflowOwnerId}`}');
  has(page, '<PlannerAIChat key={`todo-ai-chat-${workflowOwnerId ?? "local"}`}');
  has(page, "const fingerprint = JSON.stringify([workflowOwnerId, write])");
});

test("Calendar projection deduplication and Workspace cloud views remain connected", () => {
  has(page, 'origin === "task-deadline"');
  has(unifiedWorkspace, 'id: "cloud-task-deadline:" + task.id');
  has(unifiedWorkspace, "!actualEvents.some(event => event.todoId === task.id && event.scheduledDate === task.dueDate)");
  has(page, "calendarCloud.update(calendarEvent.id, calendarEvent.version, { priority })");
  has(page, "calendarCloud.remove(event.id, event.version)");
  has(workspace, "useCloudCalendarEvents(ownerId");
  has(workspace, "calendarEvents: { ownerId: cloudCalendar.ownerId");
  has(unifiedWorkspace, "remote.ownerId !== ownerId");
  has(workspace, "const planner = unifiedData.records.planner.data");
  has(workspace, "planner.events.filter(event => event.scheduledDate");
  has(unifiedWorkspace, "events: [...actualEvents, ...taskDeadlineProjections]");
});

test("Calendar migration database tests are included in isolated PostgreSQL CI", () => {
  assert.equal(existsSync(path.join(root, migrationTestPath)), true);
  has(workflow, 'cp "$GITHUB_WORKSPACE"/supabase/tests/calendar-cloud-persistence.test.sql');
  has(workflow, "supabase test db --local");
  assert.doesNotMatch(workflow, /^\s*run:.*(?:supabase link|db push --linked|project-ref)/im);
});
