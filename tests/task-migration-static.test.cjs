const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const taskDraft = readFileSync("supabase/migrations/20261201113401_tasks_cloud_persistence.sql", "utf8");
const taskMigration = readFileSync("supabase/migrations/20261204120000_task_import_versioning.sql", "utf8");
const migration0003 = readFileSync("supabase/migrations/0003_workspace_data_foundation.sql", "utf8");

test("full migration chain provides the due date and reminder columns used by the preserved task draft", () => {
  assert.match(migration0003, /add column if not exists due_date date/i);
  assert.match(migration0003, /add column if not exists remind_at timestamptz/i);
  assert.match(migration0003, /add column if not exists reminded_at timestamptz/i);
  assert.match(migration0003, /add column if not exists reminder_pending boolean/i);
  assert.match(taskDraft, /on public\.tasks\(workspace_id, status, due_date\)/i);
  assert.match(taskDraft, /comment on column public\.tasks\.due_date/i);
  assert.doesNotMatch(taskDraft, /alter column due_at|update public\.tasks[\s\S]*due_at\s*=/i);
});

test("task migration adds versioning without converting existing due timestamps", () => {
  assert.match(taskMigration, /add column if not exists version integer not null default 1/i);
  assert.match(taskMigration, /new\.version := old\.version \+ 1/i);
  assert.match(taskMigration, /new\.updated_at := pg_catalog\.clock_timestamp\(\)/i);
  assert.doesNotMatch(taskMigration, /update public\.tasks[\s\S]*set\s+due_date\s*=\s*due_at/i);
  assert.doesNotMatch(taskMigration, /alter column due_at/i);
  assert.match(taskMigration, /tasks_title_length_check[\s\S]*not valid/i);
});

test("migration fails safely if required RLS and source ownership controls are missing", () => {
  assert.match(taskMigration, /RLS to remain enabled on tasks, import ledgers, documents, and conversations/i);
  assert.match(taskMigration, /reviewed owner-scoped task source policies/i);
  assert.match(taskMigration, /tasks_source_document_id_fkey/i);
  assert.match(taskMigration, /tasks_origin_conversation_id_fkey/i);
});
test("task insert and update policies keep Idea references in the same Workspace", () => {
  const policies = taskMigration.match(/alter policy "Members can (?:create|update) workspace tasks"[\s\S]*?;/gi) || [];
  assert.equal(policies.length, 2);
  for (const policy of policies) {
    assert.match(policy, /i\.id = tasks\.idea_id and i\.workspace_id = tasks\.workspace_id/i);
    assert.match(policy, /d\.id = tasks\.source_document_id and d\.user_id = \(select auth\.uid\(\)\)/i);
    assert.match(policy, /c\.id = tasks\.origin_conversation_id and c\.user_id = \(select auth\.uid\(\)\)/i);
  }
});
test("task importer verifies canonical hashes and preserves idempotent source ledger keys", () => {
  assert.match(taskMigration, /pg_catalog\.sha256\(pg_catalog\.convert_to\(p_canonical_payload, 'UTF8'\)\)/i);
  assert.match(taskMigration, /p_payload_hash <> v_actual_hash/i);
  assert.match(taskMigration, /'aiask-planner', p_source_record_id, 'task'/i);
  assert.match(migration0003, /workspace_import_items_source_record_key/i);
  assert.match(taskMigration, /source_payload_changed/i);
  assert.match(taskMigration, /status = 'needs_review'/i);
});

test("import RPCs are authenticated, search-path hardened, and scoped to the signed-in personal Workspace", () => {
  for (const functionName of ["start_task_import_batch", "import_local_task", "mark_local_task_import_failed", "finish_task_import_batch"]) {
    const functionIndex = taskMigration.indexOf("function public." + functionName);
    assert.notEqual(functionIndex, -1, functionName + " is present");
    const functionBody = taskMigration.slice(functionIndex, taskMigration.indexOf("$$;", functionIndex) + 3);
    assert.match(functionBody, /security definer/i, functionName + " uses a bounded definer context");
    assert.match(functionBody, /set search_path = ''/i, functionName + " pins an empty search path");
    assert.match(functionBody, /auth\.uid\(\)/i, functionName + " derives the caller from Auth");
  }
  assert.match(taskMigration, /revoke all on function public\.import_local_task\(uuid, text, text, text\) from public, anon/i);
  assert.match(taskMigration, /grant execute on function public\.import_local_task\(uuid, text, text, text\) to authenticated/i);
});

test("source references are checked against the caller account before task insertion", () => {
  assert.match(taskMigration, /i\.id = v_idea_id and i\.workspace_id = v_workspace_id/i);
  assert.match(taskMigration, /d\.id = v_source_document_id and d\.user_id = v_user_id/i);
  assert.match(taskMigration, /c\.id = v_origin_conversation_id and c\.user_id = v_user_id/i);
  assert.match(taskMigration, /task_constraints_rejected/i);
});
