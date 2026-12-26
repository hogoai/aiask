const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const activeDir = "supabase/migrations";
const canonicalName = "20261204210125_tasks_cloud_persistence.sql";
const migration = readFileSync(join(activeDir, canonicalName), "utf8");
const ledgerFoundation = readFileSync(join(activeDir, "0003_workspace_data_foundation.sql"), "utf8");
const notesMigration = readFileSync(join(activeDir, "0006_notes_cloud_persistence.sql"), "utf8");
const archiveDir = "supabase/migration-drafts/phase-2a";
const archivedTask = readFileSync(join(archiveDir, "20261201113401_tasks_cloud_persistence.sql.draft"));
const archivedImport = readFileSync(join(archiveDir, "20261204120000_task_import_versioning.sql.draft"), "utf8");

function functionBody(name) {
  const start = migration.indexOf("create function public." + name + "(");
  assert.notEqual(start, -1, name + " is present");
  const end = migration.indexOf("$function$;", start);
  assert.notEqual(end, -1, name + " has a function terminator");
  const match = migration.slice(start, end + "$function$;".length);
  assert.ok(match, name + " is present");
  return match;
}

function assertBalancedSqlParentheses(source, context = "SQL") {
  function scan(text, label) {
    const stack = [];
    for (let i = 0; i < text.length;) {
      const ch = text[i];
      if (text.startsWith("--", i)) {
        const newline = text.indexOf("\n", i + 2);
        i = newline < 0 ? text.length : newline + 1;
        continue;
      }
      if (text.startsWith("/*", i)) {
        let depth = 1;
        i += 2;
        while (i < text.length && depth > 0) {
          if (text.startsWith("/*", i)) { depth++; i += 2; }
          else if (text.startsWith("*/", i)) { depth--; i += 2; }
          else i++;
        }
        assert.equal(depth, 0, label + " has an unterminated block comment");
        continue;
      }
      if (ch === "'" || ch === '"') {
        const quote = ch;
        const escapeString = quote === "'" &&
          /[Ee]/.test(text[i - 1] || "") &&
          (i < 2 || !/[A-Za-z0-9_$]/.test(text[i - 2]));
        let j = i + 1;
        while (j < text.length) {
          if (quote === "'" && escapeString && text[j] === "\\") { j += 2; continue; }
          if (text[j] === quote && text[j + 1] === quote) { j += 2; continue; }
          if (text[j] === quote) { j++; break; }
          j++;
        }
        assert.equal(text[j - 1], quote, label + " has an unterminated quoted literal or identifier");
        i = j;
        continue;
      }
      if (ch === "$") {
        const match = text.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
        if (match) {
          const tag = match[0];
          const end = text.indexOf(tag, i + tag.length);
          assert.notEqual(end, -1, label + " has an unterminated dollar-quoted body " + tag);
          scan(text.slice(i + tag.length, end), label + " body " + tag);
          i = end + tag.length;
          continue;
        }
      }
      if (ch === "(") stack.push(i);
      else if (ch === ")") {
        assert.ok(stack.length > 0, label + " has an unmatched closing parenthesis at offset " + i);
        stack.pop();
      }
      i++;
    }
    assert.equal(stack.length, 0, label + " has " + stack.length + " unclosed parenthesis(es)");
  }
  scan(source, context);
}

test("migration SQL and dollar-quoted bodies have balanced parentheses", () => {
  assert.throws(
    () => assertBalancedSqlParentheses("create function f() returns void as $fn$ begin if exists(select 1 then null; end if; end $fn$;"),
    /unclosed parenthesis/i,
  );
  assert.doesNotThrow(() => assertBalancedSqlParentheses(migration, canonicalName));
});
test("active migrations are linear and task drafts are preserved outside discovery", () => {
  const active = readdirSync(activeDir).filter(name => name.endsWith(".sql")).sort();
  assert.deepEqual(active, [
    "0001_personal_workspaces.sql",
    "0002_ai_pilot_conversations.sql",
    "0003_workspace_data_foundation.sql",
    "0004_workspace_integrity_hardening.sql",
    "0005_private_documents.sql",
    "0006_notes_cloud_persistence.sql",
    "20261201202328_documents_office_file_support.sql",
    canonicalName,
    "20261209120000_calendar_cloud_persistence.sql",
    "20261211120000_proactive_workflow_cloud_persistence.sql",
    "20261223150000_generated_files.sql",
    "20261223190000_backup_read_access.sql",
    "20261224090000_generated_presentations.sql",
    "20261225090000_admin_and_ai_quota.sql",
    "20261226150000_rename_documents.sql",
  ]);
  assert.equal(existsSync(join(activeDir, "20261201113401_tasks_cloud_persistence.sql")), false);
  assert.equal(existsSync(join(activeDir, "20261204120000_task_import_versioning.sql")), false);
  assert.match(migration, /DRAFT ONLY: not executed/i);
});

test("archived drafts match the original byte-for-byte hashes verified before removal", () => {
  assert.equal(createHash("sha256").update(archivedTask).digest("hex").toUpperCase(),
    "EDBA736C430FC24CE82B0FA354B2FA975365192F59F496C39E952EFC8F409E03");
  assert.equal(createHash("sha256").update(archivedImport, "utf8").digest("hex").toUpperCase(),
    "5F3D634574AAA4ACF0376346DC6F8A328B78AAE1053F08BC5AA5922E1451F8E0");
  assert.equal(archivedTask.includes("create policy"), true);
  assert.equal(archivedImport.includes("start_task_import_batch"), true);
});

test("migration verifies dependencies, RLS, ownership columns and incompatible existing task data", () => {
  for (const fragment of [
    "workspaces_one_personal_per_owner_uidx",
    "workspace_import_batches_manifest_key",
    "workspace_import_items_source_record_key",
    "task_rls_precondition_failed",
    "task_existing_title_data_incompatible",
    "task_existing_description_data_incompatible",
    "task_existing_version_data_incompatible",
    "task_source_owner_schema_precondition_failed",
    "task_import_batch_optional_column_type_mismatch",
    "task_import_item_optional_column_type_mismatch",
  ]) assert.ok(migration.includes(fragment), fragment);
  assert.match(migration, /relrowsecurity/i);
  const typeCheckEnd = migration.indexOf("task_existing_column_type_mismatch");
  const nullabilityCheck = migration.indexOf("task_existing_nullability_mismatch");
  assert.ok(typeCheckEnd >= 0 && nullabilityCheck > typeCheckEnd);
  assert.match(migration.slice(typeCheckEnd, nullabilityCheck), /end if;\s*if exists/i);
  assert.doesNotMatch(migration, /disable row level security/i);
});

test("schema adds bounded text, version, source links and idempotency without due_at conversion", () => {
  assert.match(migration, /add column if not exists description text not null default ''/i);
  assert.match(migration, /add column if not exists version integer not null default 1/i);
  assert.match(migration, /tasks_title_length_check check\(char_length\(btrim\(title,U&'[^']+'\)\) between 1 and 240\)/i);
  assert.match(migration, /tasks_description_length_check check\(char_length\(description\)<=4000\)/i);
  assert.equal((migration.match(/btrim\((?:title|v_task\.title),U&/g) || []).length, 3);
  assert.doesNotMatch(migration, /btrim\((?:title|v_task\.title)\)/i);
  assert.match(migration, /references public\.documents\(id\) on delete set null/i);
  assert.match(migration, /references public\.ai_conversations\(id\) on delete set null/i);
  assert.match(migration, /tasks_workspace_create_request_uidx/i);
  assert.match(ledgerFoundation, /add column if not exists due_date date/i);
  assert.doesNotMatch(migration, /update public\.tasks[\s\S]{0,300}due_date\s*=\s*due_at/i);
  assert.doesNotMatch(migration, /alter column due_at/i);
});

test("secure task RPCs derive Personal Workspace and validate owner-scoped references", () => {
  for (const name of ["create_personal_task", "update_personal_task", "delete_personal_task"]) {
    const body = functionBody(name);
    assert.match(body, /security definer/i);
    assert.match(body, /set search_path=''/i);
    assert.match(body, /auth\.uid\(\)/i);
    assert.match(body, /task_current_personal_workspace/i);
  }
  assert.match(functionBody("task_current_personal_workspace"), /owner_id=v_user_id and w\.kind='personal'/i);
  assert.match(functionBody("task_assert_reference_ownership"), /d\.user_id=p_user_id/i);
  assert.match(functionBody("task_assert_reference_ownership"), /c\.user_id=p_user_id/i);
  assert.match(functionBody("task_assert_reference_ownership"), /i\.workspace_id=p_workspace_id/i);
  assert.match(functionBody("task_parse_write_payload"), /v_key<>all\(v_allowed\)/i);
});

test("updates and deletes use compare-and-swap and never reveal cross-account task existence", () => {
  const update = functionBody("update_personal_task");
  const del = functionBody("delete_personal_task");
  assert.match(update, /v_current\.version<>p_expected_version/i);
  assert.match(update, /t\.version=p_expected_version/i);
  assert.match(update, /task_not_found_or_version_conflict/i);
  assert.match(del, /t\.version=p_expected_version/i);
  assert.match(del, /task_not_found_or_version_conflict/i);
  assert.match(functionBody("set_task_updated_at"), /new\.version:=old\.version\+1/i);
  assert.match(functionBody("set_task_updated_at"), /task_version_exhausted/i);
});

test("ordinary roles lose table and column writes while authenticated RLS reads remain", () => {
  assert.match(migration, /revoke all privileges on table public\.tasks from public,anon,authenticated/i);
  assert.match(migration, /revoke %s \(%s\) on table public\.tasks from public,anon,authenticated/i);
  assert.match(migration, /has_table_privilege\('authenticated','public\.tasks','insert'\)/i);
  assert.match(migration, /has_column_privilege\('authenticated','public\.tasks',v_col\.attname,'update'\)/i);
  assert.match(migration, /has_column_privilege\('anon','public\.tasks',v_col\.attname,'select'\)/i);
  assert.match(migration, /grant select on table public\.tasks to authenticated/i);
  for (const name of ["create_personal_task", "update_personal_task", "delete_personal_task"]) {
    assert.ok(migration.includes("grant execute on function public." + name + "("));
    assert.ok(migration.includes("revoke all on function public." + name + "("));
  }
  assert.doesNotMatch(migration, /grant .*service_role/i);
  assert.match(migration, /task_anon_or_public_function_execute_precondition_failed/);
  assert.match(migration, /task_helper_function_execute_precondition_failed/);
  assert.match(migration, /task_authenticated_function_execute_precondition_failed/);
});

test("manifest binds canonical source IDs and payload hashes and blocks incomplete completion", () => {
  const start = functionBody("start_task_import_batch");
  const importer = functionBody("import_local_task");
  const finish = functionBody("finish_task_import_batch");
  assert.match(start, /jsonb_array_elements\(p_manifest_entries\)/i);
  assert.match(start, /octet_length\(e\.value->>'sourceRecordId'\)/i);
  assert.match(start, /collate "C"/i);
  assert.match(start, /pg_catalog\.sha256\(pg_catalog\.convert_to/i);
  assert.doesNotMatch(migration, /jsonb_object_length/i);
  assert.match(start, /manifest_violation=false/i);
  assert.match(importer, /task_manifest_entry_hash/i);
  assert.match(importer, /canonical_payload_invalid/i);
  assert.match(importer, /manifest_payload_mismatch/i);
  assert.match(importer, /payload_hash/i);
  assert.match(finish, /v_items=v_expected and v_valid=v_expected/i);
  assert.match(finish, /i\.target_version/i);
  assert.match(notesMigration, /function public\.start_idea_import_batch/i);
  assert.doesNotMatch(migration, /function public\.start_idea_import_batch|function public\.import_local_idea/i);
});

test("creation and import retries are idempotent and serialize ledger writes", () => {
  const create = functionBody("create_personal_task");
  const importer = functionBody("import_local_task");
  assert.match(create, /on conflict\(workspace_id,create_request_id\)[\s\S]*?do nothing returning/i);
  assert.match(create, /task_idempotency_conflict/i);
  assert.match(importer, /on conflict\(workspace_id,source_key,record_type,source_record_id\) do nothing/i);
  assert.match(importer, /select \* into v_existing[\s\S]*?for update/i);
  assert.match(importer, /return query select v_existing\.target_id,true,false/i);
});
test("completed-batch missing manifest items persist review state before returning", () => {
  const importer = functionBody("import_local_task");
  const branch = importer.slice(importer.indexOf("if v_batch.status='completed'"));
  assert.match(branch, /update public\.workspace_import_items[\s\S]*?status='needs_review'[\s\S]*?update public\.workspace_import_batches[\s\S]*?manifest_violation=true,status='partial'[\s\S]*?return query/i);
});
test("retries verify existing targets and never recreate changed or deleted imports", () => {
  const importer = functionBody("import_local_task");
  const importedBranch = importer.indexOf("if v_existing.status='imported'");
  const newInsert = importer.indexOf("insert into public.tasks");
  assert.ok(importedBranch >= 0 && importedBranch < newInsert);
  for (const marker of ["import_target_deleted", "import_target_changed", "v_existing.target_version", "status='needs_review'"]) {
    assert.ok(importer.includes(marker), marker);
  }
  assert.match(importer, /return query select v_existing\.target_id,false,true/i);
});
