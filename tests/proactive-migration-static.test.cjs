const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const migration = readFileSync("supabase/migrations/20261211120000_proactive_workflow_cloud_persistence.sql", "utf8");
const pgTap = readFileSync("supabase/tests/proactive-workflow-cloud-persistence.test.sql", "utf8");
const apiRoute = readFileSync("src/app/api/workspace/proactive-state/route.ts", "utf8");
const capacityUi = readFileSync("src/app/workspace/ProactiveInsights.tsx", "utf8");
const controllerHook = readFileSync("src/app/workspace/useProactiveController.ts", "utf8");

function assertBalancedSql(source, label) {
  const stack = [];
  for (let index = 0; index < source.length;) {
    const character = source[index];
    if (source.startsWith("--", index)) {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source.startsWith("/*", index)) {
      let depth = 1;
      index += 2;
      while (index < source.length && depth) {
        if (source.startsWith("/*", index)) { depth++; index += 2; }
        else if (source.startsWith("*/", index)) { depth--; index += 2; }
        else index++;
      }
      assert.equal(depth, 0, `${label} has an unterminated comment`);
      continue;
    }
    if (character === "'" || character === '"') {
      const quote = character;
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === quote && source[end + 1] === quote) { end += 2; continue; }
        if (source[end] === quote) break;
        end++;
      }
      assert.equal(source[end], quote, `${label} has an unterminated quoted value`);
      index = end + 1;
      continue;
    }
    if (character === "$") {
      const tag = source.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
      if (tag) {
        const end = source.indexOf(tag, index + tag.length);
        assert.notEqual(end, -1, `${label} has an unterminated ${tag} body`);
        assertBalancedSql(source.slice(index + tag.length, end), `${label} ${tag} body`);
        index = end + tag.length;
        continue;
      }
    }
    if (character === "(") stack.push(index);
    if (character === ")") {
      assert.ok(stack.length, `${label} has an unmatched closing parenthesis`);
      stack.pop();
    }
    index++;
  }
  assert.equal(stack.length, 0, `${label} has unclosed parentheses`);
}

test("Proactive migration and pgTAP SQL have balanced quoting and parentheses", () => {
  assertBalancedSql(migration, "Proactive migration");
  assertBalancedSql(pgTap, "Proactive pgTAP test");
});

test("workflow state migration is additive, bounded, and protected by RLS", () => {
  assert.match(migration, /create table public\.proactive_workspace_state/i);
  assert.match(migration, /workspace_id uuid primary key references public\.workspaces\(id\) on delete cascade/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /w\.kind = 'personal' and w\.owner_id = \(select auth\.uid\(\)\)/i);
  assert.match(migration, /octet_length\(state::text\) <= 262144/i);
  assert.match(migration, /revoke all on table public\.proactive_workspace_state from public, anon, authenticated/i);
  assert.match(migration, /grant select on table public\.proactive_workspace_state to authenticated/i);
  assert.doesNotMatch(migration, /\b(drop|truncate)\s+(table|column|schema)\b/i);
  assert.doesNotMatch(migration, /disable\s+row\s+level\s+security/i);
});

test("state writes use authenticated fixed-search-path CAS RPC and reject direct table writes", () => {
  assert.equal((migration.match(/security definer set search_path=''/gi) || []).length, 2);
  assert.match(migration, /create function public\.save_personal_proactive_state\(\s*p_expected_version bigint,\s*p_request_id uuid,\s*p_state jsonb/is);
  assert.match(migration, /perform pg_catalog\.pg_advisory_xact_lock/i);
  assert.match(migration, /v_row\.version <> p_expected_version/i);
  assert.match(migration, /proactive_version_conflict/i);
  assert.match(migration, /proactive_idempotency_conflict/i);
  assert.match(migration, /revoke all on function public\.save_personal_proactive_state\(bigint,uuid,jsonb,boolean\) from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.save_personal_proactive_state\(bigint,uuid,jsonb,boolean\) to authenticated/i);
  assert.match(migration, /revoke all on table public\.proactive_workspace_state from public, anon, authenticated/i);
});

test("daily question issuance uses UTC quotas, does not block unrelated writes, and preserves history", () => {
  assert.match(migration, /pg_advisory_xact_lock[\s\S]*?v_today := \(pg_catalog\.transaction_timestamp\(\) at time zone 'UTC'\)::date/i);
  assert.match(migration, /pg_catalog\.pg_timezone_names[\s\S]*?maxQuestionsPerDay/i);
  assert.match(migration, /proactive_question_history_is_immutable/i);
  assert.match(migration, /proactive_duplicate_question/i);
  assert.match(migration, /proactive_question_timestamp_invalid/i);
  assert.match(migration, /v_new_questions_today > greatest\(v_daily_limit::bigint - v_existing_questions_today, 0::bigint\)[\s\S]*?proactive_daily_question_limit/i);
  assert.doesNotMatch(migration, /pg_catalog\.greatest/i);
  assert.match(migration, /group by c\.value->>'id',q\.value->>'triggerKey',q\.value->>'sourceRevision'[\s\S]*?proactive_duplicate_question/i);
  assert.match(migration, /p_preserve_legacy_question_history and p_expected_version <> 0/i);
  assert.match(migration, /proactive_state_capacity_reached/i);
  assert.match(migration, /currentQuestion[\s\S]*?memory[\s\S]*?questions/i);
  assert.match(migration, /preserve_legacy_question_history[\s\S]*?request_id/i);
  for (const fragment of [
    "the database rejects a single write that exceeds the account daily question limit",
    "a rejected over-limit write does not confirm or persist additional questions",
    "a second device from the same version cannot commit a competing question",
    "even a fresh version cannot exceed the persisted account daily limit",
    "a new question cannot reuse a case trigger and source-revision identity already in history",
    "persisted question history cannot be removed to regain daily quota",
    "the database rejects an unknown scheduling time zone while quota days remain UTC-based",
    "ordinary initial workflow creation rejects duplicate questions for one trigger revision",
    "explicit initial legacy import preserves duplicate historical question entries",
    "lowering the daily limit and changing timezone still allows a preference update after the quota was already used",
    "an answer and its feedback history save after the lowered daily quota is exhausted",
    "snoozing a workflow remains available after the lowered daily quota is exhausted",
    "dismissing a workflow remains available after the lowered daily quota is exhausted",
    "resolving a workflow remains available after the lowered daily quota is exhausted",
    "the database reports an explicit capacity error before an oversized workflow snapshot can be saved",
    "new questions remain blocked after lowering the daily limit below the already-issued count",
    "multiple new questions for one workflow trigger revision are rejected in the same update",
  ]) assert.ok(pgTap.includes(fragment), fragment);
});

test("PostgreSQL regression tests cover account isolation, idempotency, stale CAS and denied direct writes", () => {
  for (const fragment of [
    "Account A creates the initial cloud workflow",
    "an uncertain identical retry returns the saved workflow",
    "reusing a request ID for different workflow content is rejected",
    "a stale device cannot replace a newer workflow version with its conflicting snapshot",
    "Account B cannot read Account A workflow state through RLS",
    "Account B cannot write a payload owned by Account A",
    "authenticated clients cannot bypass CAS with a direct update",
    "anonymous users cannot read workflow state",
  ]) assert.ok(pgTap.includes(fragment), fragment);
});

test("explicit legacy import is initial-only and capacity failures remain visible", () => {
  assert.match(apiRoute, /preserveLegacyQuestionHistory === true && payload\.expectedVersion !== 0/);
  assert.match(apiRoute, /payload\.preserveLegacyQuestionHistory === true/);
  assert.match(capacityUi, /latest change was not confirmed/);
  assert.match(controllerHook, /latest change was not confirmed because workflow history reached its safe storage limit/i);
  assert.match(migration, /proactive_state_capacity_reached/);
});

test("isolated PostgreSQL CI launches the real two-session race check", () => {
  assert.match(readFileSync(".github/workflows/database-migrations.yml", "utf8"), /Verify simultaneous proactive issuance from two database sessions/);
  assert.match(readFileSync("scripts/proactive-workflow-concurrency-ci.sh", "utf8"), /supabase db query --local/);
  assert.match(readFileSync("scripts/proactive-workflow-concurrency-ci.sh", "utf8"), /proactive_version_conflict/);
  assert.match(readFileSync("scripts/proactive-workflow-concurrency-ci.sh", "utf8"), /pg_catalog\.pg_locks[\s\S]*?not granted/);
});
