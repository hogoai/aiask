const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const migration = readFileSync(path.join(root, "supabase/migrations/20261209120000_calendar_cloud_persistence.sql"), "utf8");
const pgTap = readFileSync(path.join(root, "supabase/tests/calendar-cloud-persistence.test.sql"), "utf8");
const has = (source, fragment) => assert.equal(source.includes(fragment), true, "Expected SQL fragment: " + fragment);

test("Calendar migration adds version, idempotency, source links, and preserves local scheduling values", () => {
  has(migration, "add column if not exists version integer");
  has(migration, "add column if not exists updated_at timestamptz");
  has(migration, "add column if not exists create_request_id uuid");
  has(migration, "add column if not exists source_document_id uuid");
  has(migration, "on delete set null not valid");
  has(migration, "calendar_task_same_workspace");
  has(migration, "calendar_idea_same_workspace");
  has(migration, "schedule_resolution_status:='needs_review'");
  has(migration, "new.version:=old.version+1");
  assert.doesNotMatch(migration, /\b(drop|truncate)\s+(table|column|schema)\b/i);
  assert.doesNotMatch(migration, /disable\s+row\s+level\s+security/i);
});

test("Calendar CRUD and import functions are workspace-authorized SECURITY DEFINER RPCs", () => {
  for (const name of [
    "create_personal_calendar_event", "update_personal_calendar_event", "delete_personal_calendar_event",
    "start_calendar_import_batch", "import_local_calendar_event", "mark_local_calendar_import_failed",
    "finish_calendar_import_batch",
  ]) {
    assert.match(migration, new RegExp("create function public\\." + name + "\\b"));
    assert.match(migration, new RegExp("revoke all on function public\\." + name + "\\("));
    assert.match(migration, new RegExp("grant execute on function public\\." + name + "\\([^;]+ to authenticated;"));
  }
  assert.equal((migration.match(/security definer set search_path=''/g) ?? []).length, 13);
  has(migration, "public.task_current_personal_workspace()");
  has(migration, "calendar_reference_not_authorized");
  has(migration, "calendar_not_found_or_version_conflict");
  has(migration, "calendar_idempotency_conflict");
  has(migration, "grant select on table public.calendar_events to authenticated");
  has(migration, "revoke all privileges on table public.calendar_events from public,anon,authenticated");
});

test("Calendar import binds explicit confirmation, canonical hashes, stable source IDs, and review states", () => {
  has(migration, "calendar_import_confirmation_required");
  has(migration, "aiask-calendar-manifest-v1");
  has(migration, "calendar_manifest_entry_hash");
  has(migration, "manifest_payload_mismatch");
  has(migration, "import_target_changed");
  has(migration, "import_target_deleted");
  has(migration, "status='needs_review'");
  has(migration, "record_type='calendar_event'");
  has(migration, "expected:=pg_catalog.jsonb_array_length(b.manifest_entries)");
  has(pgTap, "an identical create retry returns the original event");
  has(pgTap, "retrying an unchanged import returns the existing event rather than creating a duplicate");
  has(pgTap, "a changed cloud target is preserved and the local import is marked for review");
  has(pgTap, "cross-account source Documents are rejected");
});
