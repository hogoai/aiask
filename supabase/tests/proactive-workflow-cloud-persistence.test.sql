begin;
select no_plan();

select ok(
  (select count(*) = 1 from supabase_migrations.schema_migrations where version = '20261211120000'),
  'the proactive workflow persistence migration is recorded exactly once'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.proactive_workspace_state'::regclass),
  'the account-scoped workflow state table has RLS enabled'
);
select ok(
  has_table_privilege('authenticated','public.proactive_workspace_state','SELECT')
  and not has_table_privilege('anon','public.proactive_workspace_state','SELECT')
  and not has_table_privilege('authenticated','public.proactive_workspace_state','INSERT')
  and not has_table_privilege('authenticated','public.proactive_workspace_state','UPDATE')
  and not has_table_privilege('authenticated','public.proactive_workspace_state','DELETE')
  and not has_table_privilege('anon','public.proactive_workspace_state','INSERT')
  and not has_table_privilege('anon','public.proactive_workspace_state','UPDATE')
  and not has_table_privilege('anon','public.proactive_workspace_state','DELETE'),
  'authenticated users can select only through RLS and cannot mutate the table directly'
);
select ok(
  exists(select 1 from pg_catalog.pg_policies where schemaname='public'
    and tablename='proactive_workspace_state' and cmd='SELECT'
    and roles @> array['authenticated'::name]),
  'the workflow table has an authenticated read policy'
);
select ok(
  pg_catalog.to_regprocedure('public.save_personal_proactive_state(bigint,uuid,jsonb)') is not null
  and (select p.prosecdef and coalesce(pg_catalog.array_to_string(p.proconfig,','),'') like '%search_path=""%'
       from pg_catalog.pg_proc p where p.oid='public.save_personal_proactive_state(bigint,uuid,jsonb)'::regprocedure),
  'the CAS save RPC is SECURITY DEFINER with a fixed empty search_path'
);
select ok(
  pg_catalog.has_function_privilege('authenticated','public.save_personal_proactive_state(bigint,uuid,jsonb)','EXECUTE')
  and not pg_catalog.has_function_privilege('anon','public.save_personal_proactive_state(bigint,uuid,jsonb)','EXECUTE')
  and not exists(select 1 from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    where p.oid='public.save_personal_proactive_state(bigint,uuid,jsonb)'::regprocedure
      and a.grantee=0 and a.privilege_type='EXECUTE'),
  'only authenticated users can execute the save RPC'
);
select ok(
  (select count(*) = 7 from pg_catalog.pg_attribute a
   where a.attrelid='public.proactive_workspace_state'::regclass
     and a.attnum>0 and not a.attisdropped
     and (a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod)) in (
       ('workspace_id','uuid'),('state_schema_version','smallint'),('version','bigint'),
       ('state','jsonb'),('request_history','jsonb'),('created_at','timestamp with time zone'),
       ('updated_at','timestamp with time zone'))),
  'workflow identity, schema version, CAS version, bounded retry history and timestamps have the expected types'
);

insert into auth.users
  (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
  ('00000000-0000-4000-8000-000000000091','authenticated','authenticated','proactive-a@example.invalid','',pg_catalog.now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb),
  ('00000000-0000-4000-8000-000000000092','authenticated','authenticated','proactive-b@example.invalid','',pg_catalog.now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb);

select set_config('aiask.ci.proactive_state_a',pg_catalog.jsonb_build_object(
  'version',1,'ownerId','00000000-0000-4000-8000-000000000091',
  'settings',pg_catalog.jsonb_build_object('enabled',true,'timeZone','UTC','maxVisibleQuestions',1,
    'maxQuestionsPerDay',1,'notificationCategories',array['deadlines','calendar','followups']),
  'cases','[]'::jsonb
)::text,true);
select set_config('aiask.ci.proactive_state_a_paused',pg_catalog.jsonb_set(
  current_setting('aiask.ci.proactive_state_a')::jsonb,'{settings,enabled}','false'::jsonb
)::text,true);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000091',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000091","role":"authenticated"}',true);

select is(
  (select saved_version from public.save_personal_proactive_state(
    0,'00000000-0000-4000-8000-000000001091'::uuid,current_setting('aiask.ci.proactive_state_a')::jsonb)),
  1::bigint,
  'Account A creates the initial cloud workflow through the authenticated RPC'
);
select ok(
  (select idempotent and saved_version=1 from public.save_personal_proactive_state(
    0,'00000000-0000-4000-8000-000000001091'::uuid,current_setting('aiask.ci.proactive_state_a')::jsonb)),
  'an uncertain identical retry returns the saved workflow without incrementing its version'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    0,'00000000-0000-4000-8000-000000001091'::uuid,current_setting('aiask.ci.proactive_state_a_paused')::jsonb)$$,
  '23505','proactive_idempotency_conflict',
  'reusing a request ID for different workflow content is rejected'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    0,'00000000-0000-4000-8000-000000001092'::uuid,current_setting('aiask.ci.proactive_state_a_paused')::jsonb)$$,
  '40001','proactive_version_conflict',
  'a stale device cannot replace a newer workflow version with its conflicting snapshot'
);
select is(
  (select saved_version from public.save_personal_proactive_state(
    1,'00000000-0000-4000-8000-000000001093'::uuid,current_setting('aiask.ci.proactive_state_a_paused')::jsonb)),
  2::bigint,
  'a fresh preference update advances the server-managed version once'
);

select set_config('aiask.ci.proactive_question_time',
  pg_catalog.to_char(pg_catalog.transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),true);
select set_config('aiask.ci.proactive_two_questions',pg_catalog.jsonb_build_object(
  'version',1,'ownerId','00000000-0000-4000-8000-000000000091',
  'settings',pg_catalog.jsonb_build_object('enabled',true,'timeZone','Europe/Berlin','maxVisibleQuestions',3,
    'maxQuestionsPerDay',1,'notificationCategories',array['deadlines','calendar','followups']),
  'cases',pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('id','proactive-case-one','ownerId','00000000-0000-4000-8000-000000000091',
      'sourceType','task','sourceId','synthetic-task-one',
      'triggerKey','synthetic-trigger-one','sourceSnapshot',pg_catalog.jsonb_build_object('revision','synthetic-revision'),
      'currentQuestion',pg_catalog.jsonb_build_object('id','proactive-question-one','text','Synthetic question one',
        'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-one',
        'sourceRevision','synthetic-revision','invalidatedAt',null),
      'memory',pg_catalog.jsonb_build_object('questions',pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('id','proactive-question-one','text','Synthetic question one',
          'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-one',
          'sourceRevision','synthetic-revision','invalidatedAt',null)))),
    pg_catalog.jsonb_build_object('id','proactive-case-two','ownerId','00000000-0000-4000-8000-000000000091',
      'sourceType','task','sourceId','synthetic-task-two',
      'triggerKey','synthetic-trigger-two','sourceSnapshot',pg_catalog.jsonb_build_object('revision','synthetic-revision'),
      'currentQuestion',pg_catalog.jsonb_build_object('id','proactive-question-two','text','Synthetic question two',
        'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-two',
        'sourceRevision','synthetic-revision','invalidatedAt',null),
      'memory',pg_catalog.jsonb_build_object('questions',pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('id','proactive-question-two','text','Synthetic question two',
          'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-two',
          'sourceRevision','synthetic-revision','invalidatedAt',null))))
  )
)::text,true);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    2,'00000000-0000-4000-8000-000000001095'::uuid,current_setting('aiask.ci.proactive_two_questions')::jsonb)$$,
  '22023','proactive_daily_question_limit',
  'the database rejects a single write that exceeds the account daily question limit'
);
select ok(
  (select version=2 and pg_catalog.jsonb_array_length(state->'cases')=0
   from public.proactive_workspace_state),
  'a rejected over-limit write does not confirm or persist additional questions'
);

select set_config('aiask.ci.proactive_one_question',pg_catalog.jsonb_set(
  current_setting('aiask.ci.proactive_two_questions')::jsonb,'{cases}',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'id','proactive-case-one','ownerId','00000000-0000-4000-8000-000000000091',
    'sourceType','task','sourceId','synthetic-task-one',
    'triggerKey','synthetic-trigger-one','sourceSnapshot',pg_catalog.jsonb_build_object('revision','synthetic-revision'),
    'currentQuestion',pg_catalog.jsonb_build_object('id','proactive-question-one','text','Synthetic question one',
      'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-one',
      'sourceRevision','synthetic-revision','invalidatedAt',null),
    'memory',pg_catalog.jsonb_build_object('questions',pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('id','proactive-question-one','text','Synthetic question one',
        'askedAt',current_setting('aiask.ci.proactive_question_time'),'triggerKey','synthetic-trigger-one',
        'sourceRevision','synthetic-revision','invalidatedAt',null)))
  )),true)::text,true);
select is(
  (select saved_version from public.save_personal_proactive_state(
    2,'00000000-0000-4000-8000-000000001096'::uuid,current_setting('aiask.ci.proactive_one_question')::jsonb)),
  3::bigint,
  'the first question within the daily limit is accepted'
);
select set_config('aiask.ci.proactive_duplicate_trigger',pg_catalog.jsonb_set(
  pg_catalog.jsonb_set(
    pg_catalog.jsonb_set(
      pg_catalog.jsonb_set(current_setting('aiask.ci.proactive_one_question')::jsonb,
        '{settings,maxQuestionsPerDay}','3'::jsonb),
      '{cases,0,memory,questions}',
      (current_setting('aiask.ci.proactive_one_question')::jsonb#>'{cases,0,memory,questions}') ||
        pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id','proactive-question-repeat',
          'text','Synthetic repeated question','askedAt',current_setting('aiask.ci.proactive_question_time'),
          'triggerKey','synthetic-trigger-one','sourceRevision','synthetic-revision','invalidatedAt',null))),
    '{cases,0,currentQuestion}',pg_catalog.jsonb_build_object('id','proactive-question-repeat',
      'text','Synthetic repeated question','askedAt',current_setting('aiask.ci.proactive_question_time'),
      'triggerKey','synthetic-trigger-one','sourceRevision','synthetic-revision','invalidatedAt',null)),
  '{cases,0,triggerKey}','"synthetic-trigger-one"'::jsonb,true)::text,true);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    3,'00000000-0000-4000-8000-000000001100'::uuid,current_setting('aiask.ci.proactive_duplicate_trigger')::jsonb)$$,
  '22023','proactive_duplicate_question',
  'a newly issued question cannot reuse an already handled trigger key'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    3,'00000000-0000-4000-8000-000000001101'::uuid,
    pg_catalog.jsonb_set(current_setting('aiask.ci.proactive_one_question')::jsonb,'{cases}','[]'::jsonb))$$,
  '22023','proactive_question_history_is_immutable',
  'persisted question history cannot be removed to regain daily quota'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    2,'00000000-0000-4000-8000-000000001097'::uuid,current_setting('aiask.ci.proactive_two_questions')::jsonb)$$,
  '40001','proactive_version_conflict',
  'a second device from the same version cannot commit a competing question'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    3,'00000000-0000-4000-8000-000000001098'::uuid,current_setting('aiask.ci.proactive_two_questions')::jsonb)$$,
  '22023','proactive_daily_question_limit',
  'even a fresh version cannot exceed the persisted account daily limit'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    3,'00000000-0000-4000-8000-000000001099'::uuid,
    pg_catalog.jsonb_set(current_setting('aiask.ci.proactive_one_question')::jsonb,'{settings,timeZone}','"Not/A_Time_Zone"'::jsonb))$$,
  '22023','proactive_state_invalid',
  'the database rejects an unknown time zone instead of using inconsistent daily-limit dates'
);
select throws_ok(
  $$insert into public.proactive_workspace_state(workspace_id,state)
    select id,'{}'::jsonb from public.workspaces where owner_id='00000000-0000-4000-8000-000000000091' and kind='personal'$$,
  '42501',null,
  'authenticated clients cannot bypass the save RPC with a direct insert'
);
select throws_ok(
  $$update public.proactive_workspace_state set state='{}'::jsonb$$,
  '42501',null,
  'authenticated clients cannot bypass CAS with a direct update'
);
select throws_ok(
  $$delete from public.proactive_workspace_state$$,
  '42501',null,
  'authenticated clients cannot delete saved workflow state directly'
);

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000092',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000092","role":"authenticated"}',true);
select is(
  (select count(*) from public.proactive_workspace_state),
  0::bigint,
  'Account B cannot read Account A workflow state through RLS'
);
select throws_ok(
  $$select * from public.save_personal_proactive_state(
    0,'00000000-0000-4000-8000-000000001094'::uuid,current_setting('aiask.ci.proactive_state_a')::jsonb)$$,
  '42501','proactive_state_not_authorized',
  'Account B cannot write a payload owned by Account A'
);

set local role anon;
select throws_ok(
  $$select * from public.proactive_workspace_state$$,
  '42501',null,
  'anonymous users cannot read workflow state'
);
reset role;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000091',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000091","role":"authenticated"}',true);
set local role authenticated;
select ok(
  (select version=3 and state->'settings'->>'enabled'='true'
      and pg_catalog.jsonb_array_length(state->'cases')=1
      and pg_catalog.jsonb_array_length(state->'cases'->0->'memory'->'questions')=1
      and state->'cases'->0->'currentQuestion'->>'id'='proactive-question-one'
      and pg_catalog.jsonb_array_length(request_history)=3
   from public.proactive_workspace_state),
  'failed writes preserve the accepted workflow and retain bounded idempotency evidence'
);
reset role;

select * from finish();
rollback;
