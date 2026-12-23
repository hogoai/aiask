#!/usr/bin/env bash
set -euo pipefail

fixture_user="00000000-0000-4000-8000-000000000198"
run_dir="${RUNNER_TEMP}/aiask-proactive-concurrency"
mkdir -p "$run_dir"
initial_sql="$run_dir/session-initial.sql"
a_sql="$run_dir/session-a.sql"
b_sql="$run_dir/session-b.sql"
c_sql="$run_dir/session-c.sql"
a_log="$run_dir/session-a.log"
b_log="$run_dir/session-b.log"
c_log="$run_dir/session-c.log"
db_container="supabase_db_aiask-migration-ci"
a_pid=""
b_pid=""

cleanup() {
  if [[ -n "$a_pid" ]]; then kill "$a_pid" 2>/dev/null || true; wait "$a_pid" 2>/dev/null || true; fi
  if [[ -n "$b_pid" ]]; then kill "$b_pid" 2>/dev/null || true; wait "$b_pid" 2>/dev/null || true; fi
  supabase db query --local "delete from auth.users where id = '$fixture_user'::uuid;" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if ! docker inspect "$db_container" --format '{{.State.Running}}' 2>/dev/null | grep -Fxq true; then
  echo "The isolated Supabase PostgreSQL container is unavailable." >&2
  exit 1
fi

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

cat > "$initial_sql" <<'SQL'
begin;
set local role authenticated;
select pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
select pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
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
docker exec -i "$db_container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <"$initial_sql"

cat > "$a_sql" <<'SQL'
begin;
set local role authenticated;
select pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
select pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
select * from public.save_personal_proactive_state(
  1,'00000000-0000-4000-8000-000000001982'::uuid,
  pg_catalog.jsonb_build_object(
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
  )
);
select pg_catalog.pg_sleep(8);
commit;
SQL

cat > "$b_sql" <<'SQL'
begin;
set local role authenticated;
select pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
select pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
select * from public.save_personal_proactive_state(
  1,'00000000-0000-4000-8000-000000001983'::uuid,
  pg_catalog.jsonb_build_object(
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
  )
);
commit;
SQL

docker exec -i "$db_container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <"$a_sql" >"$a_log" 2>&1 &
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

docker exec -i "$db_container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <"$b_sql" >"$b_log" 2>&1 &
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
if [[ "$b_status" -eq 0 ]] || ! grep -Fq "proactive_version_conflict" "$b_log"; then
  cat "$b_log"
  echo "The competing session did not fail with the expected stale-version conflict." >&2
  exit 1
fi

cat > "$c_sql" <<'SQL'
begin;
set local role authenticated;
select pg_catalog.set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000198',true);
select pg_catalog.set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000198","role":"authenticated"}',true);
select * from public.save_personal_proactive_state(
  2,'00000000-0000-4000-8000-000000001984'::uuid,
  (
    select pg_catalog.jsonb_set(
      s.state,
      '{cases}',
      s.state->'cases' || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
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
    )
    from public.proactive_workspace_state s
    where s.state->>'ownerId'='00000000-0000-4000-8000-000000000198'
  )
);
commit;
SQL
set +e
docker exec -i "$db_container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <"$c_sql" >"$c_log" 2>&1
c_status=$?
set -e
if [[ "$c_status" -eq 0 ]] || ! grep -Fq "proactive_daily_question_limit" "$c_log"; then
  cat "$c_log"
  echo "The current-version retry was not rejected by the UTC daily question limit." >&2
  exit 1
fi

supabase db query --local "$(cat <<'SQL'
select 1 / case when coalesce((
  select s.version=2
    and pg_catalog.jsonb_array_length(s.state->'cases')=1
    and coalesce((select pg_catalog.sum(pg_catalog.jsonb_array_length(c.value->'memory'->'questions'))
      from pg_catalog.jsonb_array_elements(s.state->'cases') as c(value)),0)=1
  from public.proactive_workspace_state s
  join public.workspaces w on w.id=s.workspace_id
  where w.owner_id='00000000-0000-4000-8000-000000000198'::uuid
    and w.kind='personal'
),false) then 1 else 0 end as concurrent_question_result_verified;
SQL
)"

echo "Two-session race passed: stale write conflicted, latest-version retry hit the daily quota, and only one question persisted."
