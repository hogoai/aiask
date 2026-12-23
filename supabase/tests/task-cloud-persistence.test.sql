begin;
select no_plan();

-- The test runner applies this file in a disposable Supabase PostgreSQL 17
-- database. Every user, task, idea, import batch, and ledger row below is
-- synthetic and rolled back at the end of this file.

select ok(
  (select count(*) = 8
   from supabase_migrations.schema_migrations
   where version in (
     '0001', '0002', '0003', '0004', '0005', '0006',
     '20261201202328', '20261204210125'
   )),
  'all active foundation, Office, and task migrations are recorded'
);

select ok(to_regclass('public.tasks') is not null, 'the tasks table exists');
select ok(
  (select count(*) = 13
   from pg_catalog.pg_attribute a
   where a.attrelid = 'public.tasks'::regclass
     and a.attnum > 0 and not a.attisdropped
     and (a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod)) in (
       ('description', 'text'),
       ('updated_at', 'timestamp with time zone'),
       ('version', 'integer'),
       ('source_document_id', 'uuid'),
       ('origin_conversation_id', 'uuid'),
       ('due_date', 'date'),
       ('due_at', 'timestamp with time zone'),
       ('remind_at', 'timestamp with time zone'),
       ('reminded_at', 'timestamp with time zone'),
       ('reminder_pending', 'boolean'),
       ('completed_at', 'timestamp with time zone'),
       ('title', 'text'),
       ('workspace_id', 'uuid')
     )),
  'task and legacy date/reminder columns have the expected PostgreSQL types'
);
select ok(
  (select count(*) = 5
   from pg_catalog.pg_constraint
   where conrelid = 'public.tasks'::regclass
     and conname in ('tasks_title_length_check', 'tasks_description_length_check',
                     'tasks_version_positive_check', 'tasks_source_document_id_fkey',
                     'tasks_origin_conversation_id_fkey')),
  'task length, version, and source relationship constraints exist'
);
select ok(
  (select count(*) = 4
   from pg_catalog.pg_index i
   join pg_catalog.pg_class x on x.oid = i.indexrelid
   where i.indrelid = 'public.tasks'::regclass
     and x.relname in ('tasks_workspace_status_due_date_idx',
                       'tasks_source_document_id_idx',
                       'tasks_origin_conversation_id_idx',
                       'tasks_workspace_create_request_uidx')),
  'task query, source, and idempotency indexes exist'
);
select ok(
  (select c.relrowsecurity
   from pg_catalog.pg_class c
   where c.oid = 'public.tasks'::regclass),
  'task row-level security remains enabled'
);
select ok(
  exists(select 1 from pg_catalog.pg_policies
         where schemaname = 'public' and tablename = 'tasks'
           and cmd = 'SELECT' and roles @> ARRAY['authenticated'::name]),
  'authenticated task reads remain policy-controlled'
);
select ok(
  has_table_privilege('authenticated', 'public.tasks', 'SELECT')
  and not has_table_privilege('anon', 'public.tasks', 'SELECT')
  and not has_table_privilege('authenticated', 'public.tasks', 'INSERT')
  and not has_table_privilege('authenticated', 'public.tasks', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.tasks', 'DELETE')
  and not has_table_privilege('anon', 'public.tasks', 'INSERT')
  and not has_table_privilege('anon', 'public.tasks', 'UPDATE')
  and not has_table_privilege('anon', 'public.tasks', 'DELETE'),
  'effective direct table grants preserve reads and deny ordinary writes'
);
select ok(
  (select count(*) = 7
   from pg_catalog.pg_proc p
   join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('create_personal_task', 'update_personal_task',
                       'delete_personal_task', 'start_task_import_batch',
                       'import_local_task', 'mark_local_task_import_failed',
                       'finish_task_import_batch')),
  'all seven task write and import RPCs are created and compile'
);
select ok(
  (select count(*) = 7
   from pg_catalog.pg_proc p
   join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('create_personal_task', 'update_personal_task',
                       'delete_personal_task', 'start_task_import_batch',
                       'import_local_task', 'mark_local_task_import_failed',
                       'finish_task_import_batch')
     and p.prosecdef
     and coalesce(pg_catalog.array_to_string(p.proconfig, ','), '') like '%search_path=""%'),
  'task RPCs are SECURITY DEFINER with an empty search_path'
);
select ok(
  (select count(*) = 7
   from pg_catalog.pg_proc p
   join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('create_personal_task', 'update_personal_task',
                       'delete_personal_task', 'start_task_import_batch',
                       'import_local_task', 'mark_local_task_import_failed',
                       'finish_task_import_batch')
     and has_function_privilege('authenticated', p.oid, 'EXECUTE')
     and not has_function_privilege('anon', p.oid, 'EXECUTE')
     and not exists (
       select 1 from pg_catalog.aclexplode(
         coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
       ) acl where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
     )),
  'all authenticated task RPCs are executable only by authenticated users'
);
select ok(
  pg_catalog.to_regprocedure('public.start_idea_import_batch(text,integer)') is not null,
  'the legacy Notes import-batch RPC retains its declared signature'
);
select ok(
  pg_catalog.to_regprocedure('public.import_local_idea(uuid,text,text,uuid,text,text,text,text,timestamptz,timestamptz,timestamptz)') is not null,
  'the legacy Notes import-item RPC retains its declared signature'
);
select ok(
  exists(
    select 1
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any(c.conkey)
     and a.attname = 'record_type'
    where c.conrelid = 'public.workspace_import_items'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%= ANY%'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%idea%'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%task%'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%calendar_event%'
  ),
  'the record_type CHECK retains the legacy idea and calendar_event values and supports task imports'
);

insert into auth.users
  (id, aud, role, email, encrypted_password, email_confirmed_at,
   raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'aiask-ci-a@example.invalid', '', pg_catalog.now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb),
  ('00000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'aiask-ci-b@example.invalid', '', pg_catalog.now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb);

select set_config(
  'aiask.ci.workspace_a',
  (select id::text from public.workspaces
   where owner_id = '00000000-0000-4000-8000-000000000001' and kind = 'personal'),
  true
);
select set_config(
  'aiask.ci.workspace_b',
  (select id::text from public.workspaces
   where owner_id = '00000000-0000-4000-8000-000000000002' and kind = 'personal'),
  true
);
insert into public.ideas(workspace_id, body)
values (current_setting('aiask.ci.workspace_a')::uuid, 'Synthetic CI idea');
select set_config(
  'aiask.ci.idea_a',
  (select id::text from public.ideas
   where workspace_id = current_setting('aiask.ci.workspace_a')::uuid
     and body = 'Synthetic CI idea'),
  true
);
select ok(
  (select count(*) = 2 from public.workspaces
   where owner_id in ('00000000-0000-4000-8000-000000000001'::uuid,
                      '00000000-0000-4000-8000-000000000002'::uuid)
     and kind = 'personal')
  and (select count(*) = 2 from public.workspace_members
       where user_id in ('00000000-0000-4000-8000-000000000001'::uuid,
                         '00000000-0000-4000-8000-000000000002'::uuid)
         and role = 'owner'),
  'synthetic auth users receive isolated Personal Workspaces and owner memberships'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select ok(auth.uid() = '00000000-0000-4000-8000-000000000001'::uuid, 'the synthetic Account A JWT claim is recognized');
select ok((select count(*) = 0 from public.tasks), 'Account A begins with no visible tasks');

select set_config(
  'aiask.ci.task_a',
  (select id::text from public.create_personal_task(
    '00000000-0000-4000-8000-000000001001'::uuid,
    jsonb_build_object('title','Synthetic account A task','description','CI-only task',
      'status','open','priority','onTrack','due_date',null,'remind_at',null,
      'reminded_at',null,'reminder_pending',false,'completed_at',null,
      'idea_id',null,'source_document_id',null,'origin_conversation_id',null)
  )),
  true
);
select ok(
  (select count(*) = 1 from public.tasks
   where id = current_setting('aiask.ci.task_a')::uuid
     and workspace_id = current_setting('aiask.ci.workspace_a')::uuid),
  'Account A creates and reads a task through its owned Workspace RPC'
);
select is(
  (select id::text from public.create_personal_task(
    '00000000-0000-4000-8000-000000001001'::uuid,
    jsonb_build_object('title','Synthetic account A task','description','CI-only task',
      'status','open','priority','onTrack','due_date',null,'remind_at',null,
      'reminded_at',null,'reminder_pending',false,'completed_at',null,
      'idea_id',null,'source_document_id',null,'origin_conversation_id',null)
  )),
  current_setting('aiask.ci.task_a'),
  'an identical create retry returns the original task'
);
select throws_ok(
  $$select * from public.create_personal_task(
      '00000000-0000-4000-8000-000000001001'::uuid,
      jsonb_build_object('title','Conflicting retry','description','CI-only task',
        'status','open','priority','onTrack','due_date',null,'remind_at',null,
        'reminded_at',null,'reminder_pending',false,'completed_at',null,
        'idea_id',null,'source_document_id',null,'origin_conversation_id',null))$$,
  '23505', 'task_idempotency_conflict',
  'a reused create request ID with changed content is rejected'
);
select throws_ok(
  $$insert into public.tasks(workspace_id,title)
    values ('00000000-0000-4000-8000-000000009999'::uuid,'Direct write probe')$$,
  '42501', null,
  'authenticated clients cannot insert directly into tasks'
);
select throws_ok(
  $$update public.tasks set title = 'Direct update probe'
    where id = current_setting('aiask.ci.task_a')::uuid$$,
  '42501', null,
  'authenticated clients cannot update tasks directly'
);
select throws_ok(
  $$delete from public.tasks where id = current_setting('aiask.ci.task_a')::uuid$$,
  '42501', null,
  'authenticated clients cannot delete tasks directly'
);
select is(
  (select version from public.update_personal_task(
    current_setting('aiask.ci.task_a')::uuid, 1, '{"title":"Synthetic task updated"}'::jsonb)),
  2,
  'an owned task update increments the optimistic concurrency version'
);
select throws_ok(
  $$select * from public.update_personal_task(
      current_setting('aiask.ci.task_a')::uuid, 1, '{"title":"Stale update"}'::jsonb)$$,
  '40001', 'task_not_found_or_version_conflict',
  'a stale task version is rejected'
);

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select ok((select count(*) = 0 from public.tasks where id = current_setting('aiask.ci.task_a')::uuid),
  'Account B cannot read Account A task rows through RLS');
select throws_ok(
  $$select * from public.update_personal_task(
      current_setting('aiask.ci.task_a')::uuid, 2, '{"title":"Cross-account update"}'::jsonb)$$,
  '40001', 'task_not_found_or_version_conflict',
  'Account B cannot update Account A task through the RPC'
);
select throws_ok(
  $$select * from public.delete_personal_task(current_setting('aiask.ci.task_a')::uuid, 2)$$,
  '40001', 'task_not_found_or_version_conflict',
  'Account B cannot delete Account A task through the RPC'
);
select throws_ok(
  $$select * from public.create_personal_task(
      '00000000-0000-4000-8000-000000001003'::uuid,
      jsonb_build_object('title','Cross-account idea probe','description','CI-only task',
        'status','open','priority','onTrack','due_date',null,'remind_at',null,
        'reminded_at',null,'reminder_pending',false,'completed_at',null,
        'idea_id',current_setting('aiask.ci.idea_a')::uuid,
        'source_document_id',null,'origin_conversation_id',null))$$,
  '42501', 'task_reference_not_authorized',
  'Account B cannot attach Account A idea to its task'
);
select set_config(
  'aiask.ci.task_b',
  (select id::text from public.create_personal_task(
    '00000000-0000-4000-8000-000000001002'::uuid,
    jsonb_build_object('title','Synthetic account B task','description','CI-only task',
      'status','open','priority','onTrack','due_date',null,'remind_at',null,
      'reminded_at',null,'reminder_pending',false,'completed_at',null,
      'idea_id',null,'source_document_id',null,'origin_conversation_id',null)
  )),
  true
);
select ok(
  (select count(*) = 1 from public.tasks
   where id = current_setting('aiask.ci.task_b')::uuid
     and workspace_id = current_setting('aiask.ci.workspace_b')::uuid),
  'Account B can create and read its own task'
);
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select ok((select count(*) = 0 from public.tasks where id = current_setting('aiask.ci.task_b')::uuid),
  'switching back to Account A does not expose Account B task rows');

set local role anon;
select throws_ok(
  $$select * from public.tasks$$,
  '42501', null,
  'anonymous users cannot read task rows'
);
reset role;

-- The canonical payload strings and their UTF-8 SHA-256 values are synthetic.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select set_config('aiask.ci.payload_a',
  '{"sourceKey":"aiask-planner","schemaVersion":1,"title":"Imported synthetic A","description":"Synthetic import A","status":"open","priority":"onTrack","dueDate":null,"remindAt":null,"remindedAt":null,"reminderPending":false,"completedAt":null,"createdAt":"2026-12-05T00:00:00Z","updatedAt":"2026-12-05T00:00:00Z","ideaId":null,"sourceDocumentId":null,"originConversationId":null}', true);
select set_config('aiask.ci.payload_b',
  '{"sourceKey":"aiask-planner","schemaVersion":1,"title":"Imported synthetic B","description":"Synthetic import B","status":"open","priority":"onTrack","dueDate":null,"remindAt":null,"remindedAt":null,"reminderPending":false,"completedAt":null,"createdAt":"2026-12-05T00:00:00Z","updatedAt":"2026-12-05T00:00:00Z","ideaId":null,"sourceDocumentId":null,"originConversationId":null}', true);
select set_config('aiask.ci.hash_a',
  pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(current_setting('aiask.ci.payload_a'),'UTF8')),'hex'), true);
select set_config('aiask.ci.hash_b',
  pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(current_setting('aiask.ci.payload_b'),'UTF8')),'hex'), true);
select set_config('aiask.ci.manifest',
  jsonb_build_array(
    jsonb_build_object('sourceRecordId','synthetic-import-a','payloadHash',current_setting('aiask.ci.hash_a')),
    jsonb_build_object('sourceRecordId','synthetic-import-b','payloadHash',current_setting('aiask.ci.hash_b'))
  )::text, true);
select set_config('aiask.ci.batch',
  public.start_task_import_batch(current_setting('aiask.ci.manifest')::jsonb, 1, true)::text, true);
select is(
  public.start_task_import_batch(current_setting('aiask.ci.manifest')::jsonb, 1, true)::text,
  current_setting('aiask.ci.batch'),
  'restarting the same manifest returns the original import batch'
);
select throws_ok(
  $$select public.start_task_import_batch(
    jsonb_build_array(
      jsonb_build_object('sourceRecordId','duplicate-id','payloadHash',repeat('a',64)),
      jsonb_build_object('sourceRecordId','duplicate-id','payloadHash',repeat('b',64))),
    1, true)$$,
  '22023', 'task_manifest_duplicate_source_id',
  'duplicate source IDs are rejected from import manifests'
);

select set_config('aiask.ci.import_a',
  (select jsonb_build_object('target_id',target_id,'already_imported',already_imported,
                             'needs_review',needs_review,'error_code',error_code)::text
   from public.import_local_task(current_setting('aiask.ci.batch')::uuid,'synthetic-import-a',
     current_setting('aiask.ci.hash_a'),current_setting('aiask.ci.payload_a'))), true);
select set_config('aiask.ci.import_a_id', current_setting('aiask.ci.import_a')::jsonb->>'target_id', true);
select ok(
  current_setting('aiask.ci.import_a')::jsonb->>'already_imported' = 'false'
  and current_setting('aiask.ci.import_a')::jsonb->>'needs_review' = 'false'
  and current_setting('aiask.ci.import_a')::jsonb->'error_code' = 'null'::jsonb,
  'a manifest-bound synthetic task imports successfully'
);
select set_config('aiask.ci.import_a_retry',
  (select jsonb_build_object('target_id',target_id,'already_imported',already_imported,
                             'needs_review',needs_review,'error_code',error_code)::text
   from public.import_local_task(current_setting('aiask.ci.batch')::uuid,'synthetic-import-a',
     current_setting('aiask.ci.hash_a'),current_setting('aiask.ci.payload_a'))), true);
select ok(
  current_setting('aiask.ci.import_a_retry')::jsonb->>'target_id' = current_setting('aiask.ci.import_a_id')
  and current_setting('aiask.ci.import_a_retry')::jsonb->>'already_imported' = 'true',
  'an unchanged duplicate import returns the existing task without recreating it'
);
select is(
  (select version from public.update_personal_task(
    current_setting('aiask.ci.import_a_id')::uuid, 1, '{"title":"Changed synthetic target"}'::jsonb)),
  2,
  'the import target can be changed through the versioned task RPC'
);
select set_config('aiask.ci.import_a_changed',
  (select jsonb_build_object('target_id',target_id,'already_imported',already_imported,
                             'needs_review',needs_review,'error_code',error_code)::text
   from public.import_local_task(current_setting('aiask.ci.batch')::uuid,'synthetic-import-a',
     current_setting('aiask.ci.hash_a'),current_setting('aiask.ci.payload_a'))), true);
select ok(
  current_setting('aiask.ci.import_a_changed')::jsonb->>'needs_review' = 'true'
  and current_setting('aiask.ci.import_a_changed')::jsonb->>'error_code' = 'import_target_changed',
  'an import retry detects a changed target and marks it for review'
);

select set_config('aiask.ci.import_b',
  (select jsonb_build_object('target_id',target_id,'already_imported',already_imported,
                             'needs_review',needs_review,'error_code',error_code)::text
   from public.import_local_task(current_setting('aiask.ci.batch')::uuid,'synthetic-import-b',
     current_setting('aiask.ci.hash_b'),current_setting('aiask.ci.payload_b'))), true);
select set_config('aiask.ci.import_b_id', current_setting('aiask.ci.import_b')::jsonb->>'target_id', true);
select ok(current_setting('aiask.ci.import_b')::jsonb->>'needs_review' = 'false',
  'a second manifest entry imports independently');
select ok(
  (select deleted from public.delete_personal_task(current_setting('aiask.ci.import_b_id')::uuid,1)),
  'the synthetic import target can be deleted through its versioned RPC'
);
select set_config('aiask.ci.import_b_deleted',
  (select jsonb_build_object('target_id',target_id,'already_imported',already_imported,
                             'needs_review',needs_review,'error_code',error_code)::text
   from public.import_local_task(current_setting('aiask.ci.batch')::uuid,'synthetic-import-b',
     current_setting('aiask.ci.hash_b'),current_setting('aiask.ci.payload_b'))), true);
select ok(
  current_setting('aiask.ci.import_b_deleted')::jsonb->>'needs_review' = 'true'
  and current_setting('aiask.ci.import_b_deleted')::jsonb->>'error_code' = 'import_target_deleted',
  'an import retry detects a deleted target and marks it for review'
);
select is(
  public.finish_task_import_batch(current_setting('aiask.ci.batch')::uuid),
  'partial',
  'a batch with changed or deleted targets cannot be marked complete'
);

reset role;
select * from finish();
rollback;
