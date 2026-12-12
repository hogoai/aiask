#!/usr/bin/env bash
set -euo pipefail

fixture_user="00000000-0000-4000-8000-000000000198"
run_dir="${RUNNER_TEMP}/aiask-proactive-concurrency"
mkdir -p "$run_dir"
a_sql="$run_dir/session-a.sql"
b_sql="$run_dir/session-b.sql"
a_log="$run_dir/session-a.log"
b_log="$run_dir/session-b.log"
a_pid=""
b_pid=""

cleanup() {
  if [[ -n "$a_pid" ]]; then kill "$a_pid" 2>/dev/null || true; wait "$a_pid" 2>/dev/null || true; fi
  if [[ -n "$b_pid" ]]; then kill "$b_pid" 2>/dev/null || true; wait "$b_pid" 2>/dev/null || true; fi
  supabase db query --local "delete from auth.users where id = '$fixture_user'::uuid;" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# This test only targets the disposable local PostgreSQL service created by this workflow.
supabase db query --local "$(cat <<'SQL'
insert into auth.users
  (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
  ('00000000-0000-4000-8000-000000000198','authenticated','authenticated',
   'proactive-concurrency-ci@example.invalid','',pg_catalog.now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb);
SQL
)"

supabase db query --local "$(cat <<'SQL'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
select * from public.save_personal_proactive_state(
  0,'00000000-0000-4000-8000-000000001981'::uuid,
  pg_catalog.jsonb_build_object(
    'version',1,'ownerId','00000000-0000-4000-8000-000000000198',
    'settings',pg_catalog.jsonb_build_object('enabled',true,'timeZone','UTC','maxVisibleQuestions',1,
      'maxQuestionsPerDay',1,'notificationCategories',array['deadlines','calendar','followups']),
    'cases','[]'::jsonb
  )
);
commit;
SQL
)"

cat > "$a_sql" <<'SQL'
DO $race_a$/* pg_sleep(8) */
DECLARE
  v_saved_version bigint;
  v_state jsonb;
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
  PERFORM pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
  v_state := pg_catalog.jsonb_build_object(
    'version',1,'ownerId','00000000-0000-4000-8000-000000000198',
    'settings',pg_catalog.jsonb_build_object('enabled',true,'timeZone','UTC','maxVisibleQuestions',1,
      'maxQuestionsPerDay',1,'notificationCategories',array['deadlines','calendar','followups']),
    'cases',pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'id','race-case-a','ownerId','00000000-0000-4000-8000-000000000198',
      'sourceType','task','sourceId','race-task-a','triggerKey','race-trigger-a',
      'sourceSnapshot',pg_catalog.jsonb_build_object('revision','race-revision-a'),
      'currentQuestion',pg_catalog.jsonb_build_object('id','race-question-a','text','Synthetic race question A',
        'askedAt',pg_catalog.to_char(pg_catalog.transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'triggerKey','race-trigger-a','sourceRevision','race-revision-a','invalidatedAt',null),
      'memory',pg_catalog.jsonb_build_object('questions',pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('id','race-question-a','text','Synthetic race question A',
          'askedAt',pg_catalog.to_char(pg_catalog.transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'triggerKey','race-trigger-a','sourceRevision','race-revision-a','invalidatedAt',null)
      ))
    ))
  );
  SELECT saved_version INTO v_saved_version
  FROM public.save_personal_proactive_state(1,'00000000-0000-4000-8000-000000001982'::uuid,v_state);
  IF v_saved_version <> 2 THEN
    RAISE EXCEPTION 'proactive_race_first_write_failed';
  END IF;
  PERFORM pg_catalog.pg_sleep(8);
END;
$race_a$;
SQL

cat > "$b_sql" <<'SQL'
DO $race_b$
DECLARE
  v_saved_version bigint;
  v_state jsonb;
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
  PERFORM pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
  v_state := pg_catalog.jsonb_build_object(
    'version',1,'ownerId','00000000-0000-4000-8000-000000000198',
    'settings',pg_catalog.jsonb_build_object('enabled',true,'timeZone','UTC','maxVisibleQuestions',1,
      'maxQuestionsPerDay',1,'notificationCategories',array['deadlines','calendar','followups']),
    'cases',pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'id','race-case-b','ownerId','00000000-0000-4000-8000-000000000198',
      'sourceType','task','sourceId','race-task-b','triggerKey','race-trigger-b',
      'sourceSnapshot',pg_catalog.jsonb_build_object('revision','race-revision-b'),
      'currentQuestion',pg_catalog.jsonb_build_object('id','race-question-b','text','Synthetic race question B',
        'askedAt',pg_catalog.to_char(pg_catalog.transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'triggerKey','race-trigger-b','sourceRevision','race-revision-b','invalidatedAt',null),
      'memory',pg_catalog.jsonb_build_object('questions',pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('id','race-question-b','text','Synthetic race question B',
          'askedAt',pg_catalog.to_char(pg_catalog.transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'triggerKey','race-trigger-b','sourceRevision','race-revision-b','invalidatedAt',null)
      ))
    ))
  );

  -- First attempt with the stale version must wait for session A and conflict.
  BEGIN
    SELECT saved_version INTO v_saved_version
    FROM public.save_personal_proactive_state(1,'00000000-0000-4000-8000-000000001983'::uuid,v_state);
    RAISE EXCEPTION 'proactive_stale_conflict_missing';
  EXCEPTION WHEN SQLSTATE '40001' THEN
    IF SQLERRM <> 'proactive_version_conflict' THEN
      RAISE;
    END IF;
  END;

  -- Retrying with the now-current version must still respect the shared daily limit.
  BEGIN
    SELECT saved_version INTO v_saved_version
    FROM public.save_personal_proactive_state(2,'00000000-0000-4000-8000-000000001984'::uuid,v_state);
    RAISE EXCEPTION 'proactive_quota_rejection_missing';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'proactive_daily_question_limit' THEN
      RAISE;
    END IF;
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='proactive_daily_question_limit';
  END;
END;
$race_b$;
SQL

supabase db query --local "$(cat "$a_sql")" >"$a_log" 2>&1 &
a_pid=$!

# Wait until session A has acquired the Workspace lock and entered its deliberate hold.
hold_seen=0
for _ in $(seq 1 30); do
  if supabase db query --local --read-only \
    "select case when exists (select 1 from pg_catalog.pg_stat_activity where state='active' and query ilike '%pg_sleep(8)%') then 'hold_seen' else 'waiting' end" \
    2>/dev/null | grep -q 'hold_seen'; then
    hold_seen=1
    break
  fi
  sleep 0.25
done
if [[ "$hold_seen" -ne 1 ]]; then
  cat "$a_log"
  echo "Session A did not reach the advisory-lock hold." >&2
  exit 1
fi

supabase db query --local "$(cat "$b_sql")" >"$b_log" 2>&1 &
b_pid=$!

# Require evidence that session B is blocked on an advisory lock before A releases it.
wait_seen=0
for _ in $(seq 1 30); do
  if supabase db query --local --read-only \
    "select case when exists (select 1 from pg_catalog.pg_locks where locktype='advisory' and not granted) then 'wait_seen' else 'waiting' end" \
    2>/dev/null | grep -q 'wait_seen'; then
    wait_seen=1
    break
  fi
  sleep 0.25
done
if [[ "$wait_seen" -ne 1 ]]; then
  cat "$a_log" "$b_log"
  echo "No simultaneous advisory-lock wait was observed for session B." >&2
  exit 1
fi

set +e
wait "$a_pid"
a_status=$?
a_pid=""
wait "$b_pid"
b_status=$?
b_pid=""
set -e
if [[ "$a_status" -ne 0 ]]; then
  cat "$a_log"
  echo "The first isolated session failed unexpectedly." >&2
  exit 1
fi
if [[ "$b_status" -eq 0 ]] || ! grep -Fq "proactive_daily_question_limit" "$b_log"; then
  cat "$b_log"
  echo "The competing session was not rejected by the UTC daily quota after its stale-version conflict." >&2
  exit 1
fi

supabase db query --local "$(cat <<'SQL'
do $verify$
declare
  v_version bigint;
  v_case_count integer;
  v_question_count bigint;
begin
  select s.version,
    pg_catalog.jsonb_array_length(s.state->'cases'),
    coalesce((select pg_catalog.sum(pg_catalog.jsonb_array_length(c.value->'memory'->'questions'))
      from pg_catalog.jsonb_array_elements(s.state->'cases') as c(value)),0)
  into v_version,v_case_count,v_question_count
  from public.proactive_workspace_state s
  join public.workspaces w on w.id=s.workspace_id
  where w.owner_id='00000000-0000-4000-8000-000000000198'::uuid
    and w.kind='personal';
  if v_version<>2 or v_case_count<>1 or v_question_count<>1 then
    raise exception 'proactive_concurrent_issuance_result_invalid';
  end if;
end
$verify$;
SQL
)"

echo "Two-session race passed: stale write conflicted and the daily quota rejected the retry."
