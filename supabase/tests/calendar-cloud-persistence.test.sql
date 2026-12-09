begin;
select no_plan();

select ok(
  (select count(*)=9 from supabase_migrations.schema_migrations
   where version in ('0001','0002','0003','0004','0005','0006',
    '20261201202328','20261204210125','20261209120000')),
  'the Calendar persistence migration follows the complete existing chain'
);
select ok(
  (select version=1 and updated_at=created_at
      and title='Synthetic pre-upgrade Calendar event'
      and notes='Synthetic upgrade fixture'
      and starts_at='2026-04-15 07:30:00+00'::timestamptz
      and priority='attention'
      and source_local_date='2026-04-15'
      and source_local_time='09:30'
      and timezone_name='Europe/Berlin'
      and schedule_resolution_status='resolved'
   from public.calendar_events
   where id='00000000-0000-4000-8000-000000000299'::uuid),
  'an existing Calendar event survives the schema upgrade with its original values and safe version metadata'
);
select ok((select relrowsecurity from pg_catalog.pg_class where oid='public.calendar_events'::regclass),
  'Calendar row-level security remains enabled');
select ok(exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='calendar_events'
  and cmd='SELECT' and roles @> ARRAY['authenticated'::name]),
  'authenticated Calendar reads remain policy-controlled');
select ok(
  has_table_privilege('authenticated','public.calendar_events','SELECT')
  and not has_table_privilege('authenticated','public.calendar_events','INSERT')
  and not has_table_privilege('authenticated','public.calendar_events','UPDATE')
  and not has_table_privilege('authenticated','public.calendar_events','DELETE')
  and not has_table_privilege('anon','public.calendar_events','SELECT')
  and not has_table_privilege('anon','public.calendar_events','INSERT')
  and not has_table_privilege('anon','public.calendar_events','UPDATE')
  and not has_table_privilege('anon','public.calendar_events','DELETE'),
  'Calendar table grants allow authenticated reads only'
);
select ok(
  (select count(*)=5 from pg_catalog.pg_attribute a where a.attrelid='public.calendar_events'::regclass
    and a.attnum>0 and not a.attisdropped and (a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod)) in (
      ('version','integer'),('updated_at','timestamp with time zone'),('create_request_id','uuid'),
      ('create_payload_hash','text'),('source_document_id','uuid'))),
  'Calendar version, timestamps, idempotency, and source-document fields have expected types'
);
select ok(
  (select count(*)=1 from pg_catalog.pg_constraint c join pg_catalog.pg_attribute a
   on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
   where c.conrelid='public.calendar_events'::regclass and c.conname='calendar_events_source_document_fk'
     and a.attname='source_document_id' and c.contype='f' and c.confdeltype='n'),
  'source documents use a nullable same-account FK that clears the reference on source deletion'
);
select ok(
  (select count(*)=4 from pg_catalog.pg_constraint where conrelid='public.calendar_events'::regclass
    and conname in ('calendar_events_version_positive_check','calendar_events_title_length_check',
      'calendar_events_notes_length_check','calendar_events_create_hash_check'))
  and exists(select 1 from pg_catalog.pg_constraint where conrelid='public.calendar_events'::regclass and conname='calendar_task_same_workspace')
  and exists(select 1 from pg_catalog.pg_constraint where conrelid='public.calendar_events'::regclass and conname='calendar_idea_same_workspace'),
  'version, content bounds, and existing Task/Idea same-Workspace constraints remain present'
);
select ok(
  (select count(*)=3 from pg_catalog.pg_index i join pg_catalog.pg_class x on x.oid=i.indexrelid
   where i.indrelid='public.calendar_events'::regclass and x.relname in (
    'calendar_events_workspace_create_request_uidx','calendar_events_source_document_id_idx','calendar_events_workspace_local_date_idx')),
  'Calendar idempotency, source, and schedule indexes exist'
);
select ok(
  (select count(*)=7 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('create_personal_calendar_event','update_personal_calendar_event',
    'delete_personal_calendar_event','start_calendar_import_batch','import_local_calendar_event',
    'mark_local_calendar_import_failed','finish_calendar_import_batch')),
  'all Calendar write and import RPCs compile'
);
select ok(
  (select count(*)=7 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('create_personal_calendar_event','update_personal_calendar_event',
    'delete_personal_calendar_event','start_calendar_import_batch','import_local_calendar_event',
    'mark_local_calendar_import_failed','finish_calendar_import_batch')
    and p.prosecdef and coalesce(pg_catalog.array_to_string(p.proconfig,','),'') like '%search_path=""%'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
      where acl.grantee=0 and acl.privilege_type='EXECUTE')),
  'Calendar RPCs are SECURITY DEFINER with fixed empty search_path and authenticated-only execution'
);
select ok(
  exists(select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_batches'::regclass
   and conname='workspace_import_batches_task_manifest_check'
   and pg_catalog.pg_get_constraintdef(oid) like '%aiask-calendar-manifest-v1%')
  and exists(select 1 from pg_catalog.pg_constraint c join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
   where c.conrelid='public.workspace_import_items'::regclass and c.contype='c' and a.attname='record_type'
    and pg_catalog.pg_get_constraintdef(c.oid) like '%calendar_event%'),
  'shared manifest protocol accepts Calendar while the import ledger permits calendar_event records'
);
select is((select schedule_resolution_status from public.calendar_resolve_schedule('2026-03-29','02:30','Europe/Berlin')),
  'needs_review','a daylight-saving gap remains unresolved instead of inventing an instant');
select is((select schedule_resolution_status from public.calendar_resolve_schedule('2026-04-15','09:30','Europe/Berlin')),
  'resolved','an unambiguous local wall time resolves with its supplied timezone');
select is((select schedule_resolution_status from public.calendar_resolve_schedule('2026-04-15','09:30',null)),
  'needs_review','a missing timezone never defaults to UTC');

insert into auth.users
  (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
  ('00000000-0000-4000-8000-000000000101','authenticated','authenticated','calendar-ci-a@example.invalid','',pg_catalog.now(),'{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb),
  ('00000000-0000-4000-8000-000000000102','authenticated','authenticated','calendar-ci-b@example.invalid','',pg_catalog.now(),'{"provider":"email","providers":["email"]}'::jsonb,'{}'::jsonb);

select set_config('aiask.calendar.workspace_a',(select id::text from public.workspaces where owner_id='00000000-0000-4000-8000-000000000101' and kind='personal'),true);
select set_config('aiask.calendar.workspace_b',(select id::text from public.workspaces where owner_id='00000000-0000-4000-8000-000000000102' and kind='personal'),true);
insert into public.ideas(workspace_id,body) values(current_setting('aiask.calendar.workspace_a')::uuid,'Calendar CI idea');
select set_config('aiask.calendar.idea_a',(select id::text from public.ideas where workspace_id=current_setting('aiask.calendar.workspace_a')::uuid and body='Calendar CI idea'),true);
insert into public.tasks(workspace_id,title)
values(current_setting('aiask.calendar.workspace_a')::uuid,'Calendar CI linked task'),
      (current_setting('aiask.calendar.workspace_b')::uuid,'Other account task');
select set_config('aiask.calendar.task_a',(select id::text from public.tasks where workspace_id=current_setting('aiask.calendar.workspace_a')::uuid and title='Calendar CI linked task'),true);
insert into public.documents(user_id,title,classification,note_text)
values('00000000-0000-4000-8000-000000000101','Calendar CI source','Note & Idea','Synthetic metadata only'),
      ('00000000-0000-4000-8000-000000000102','Other account source','Note & Idea','Synthetic metadata only');
select set_config('aiask.calendar.document_a',(select id::text from public.documents where user_id='00000000-0000-4000-8000-000000000101' and title='Calendar CI source'),true);
select set_config('aiask.calendar.document_b',(select id::text from public.documents where user_id='00000000-0000-4000-8000-000000000102' and title='Other account source'),true);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000101","role":"authenticated"}',true);
select ok(auth.uid()='00000000-0000-4000-8000-000000000101'::uuid,'synthetic Account A JWT is recognized');
select set_config('aiask.calendar.event_a',(select id::text from public.create_personal_calendar_event(
  '00000000-0000-4000-8000-000000000111'::uuid,
  jsonb_build_object('title','Calendar CI event','notes',' Synthetic ','priority','attention',
   'source_local_date','2026-04-15','source_local_time','09:30','timezone_name','Europe/Berlin',
    'idea_id',current_setting('aiask.calendar.idea_a'),'task_id',current_setting('aiask.calendar.task_a'),
    'source_document_id',current_setting('aiask.calendar.document_a')))),true);
select ok((select count(*)=1 from public.calendar_events where id=current_setting('aiask.calendar.event_a')::uuid
  and version=1 and schedule_resolution_status='resolved' and starts_at is not null and notes=' Synthetic '
  and task_id=current_setting('aiask.calendar.task_a')::uuid and idea_id=current_setting('aiask.calendar.idea_a')::uuid
  and source_document_id=current_setting('aiask.calendar.document_a')::uuid),
  'Account A creates and reads a Calendar event with same-Workspace Task, Idea, and same-account Document links');
select is((select id::text from public.create_personal_calendar_event(
  '00000000-0000-4000-8000-000000000111'::uuid,
  jsonb_build_object('title','Calendar CI event','notes',' Synthetic ','priority','attention',
   'source_local_date','2026-04-15','source_local_time','09:30','timezone_name','Europe/Berlin',
    'idea_id',current_setting('aiask.calendar.idea_a'),'task_id',current_setting('aiask.calendar.task_a'),
    'source_document_id',current_setting('aiask.calendar.document_a')))),
  current_setting('aiask.calendar.event_a'),'an identical create retry returns the original event');
select throws_ok(
  $$select * from public.create_personal_calendar_event('00000000-0000-4000-8000-000000000111'::uuid,
   jsonb_build_object('title','Different','notes','Synthetic','priority','attention','source_local_date','2026-04-15',
    'source_local_time','09:30','timezone_name','Europe/Berlin','idea_id',current_setting('aiask.calendar.idea_a'),
    'task_id',null,'source_document_id',null))$$,
  '23505','calendar_idempotency_conflict','reusing a create request with different content is denied');
select throws_ok(
  $$insert into public.calendar_events(workspace_id,title) values(current_setting('aiask.calendar.workspace_a')::uuid,'Direct write')$$,
  '42501',null,'authenticated clients cannot insert Calendar rows directly');
select throws_ok(
  $$update public.calendar_events set title='Direct update' where id=current_setting('aiask.calendar.event_a')::uuid$$,
  '42501',null,'authenticated clients cannot update Calendar rows directly');
select throws_ok(
  $$delete from public.calendar_events where id=current_setting('aiask.calendar.event_a')::uuid$$,
  '42501',null,'authenticated clients cannot delete Calendar rows directly');
select is((select version from public.update_personal_calendar_event(current_setting('aiask.calendar.event_a')::uuid,1,'{"title":"Updated event"}')),
  2,'an authorized Calendar edit advances the database version');
select throws_ok(
  $$select * from public.update_personal_calendar_event(current_setting('aiask.calendar.event_a')::uuid,1,'{"title":"Stale"}')$$,
  '40001','calendar_not_found_or_version_conflict','a stale Calendar edit is rejected');
select set_config('aiask.calendar.unresolved_a',(select jsonb_build_object('version',version,'schedule_resolution_status',schedule_resolution_status,
  'source_local_date',source_local_date,'source_local_time',source_local_time)::text
  from public.create_personal_calendar_event('00000000-0000-4000-8000-000000000112'::uuid,
   jsonb_build_object('title','Local unresolved event','notes','','priority','onTrack','source_local_date','2026-04-16',
    'source_local_time','09:30','timezone_name',null,'idea_id',null,'task_id',null,'source_document_id',null))),true);
select ok(current_setting('aiask.calendar.unresolved_a')::jsonb->>'schedule_resolution_status'='needs_review'
  and current_setting('aiask.calendar.unresolved_a')::jsonb->>'source_local_date'='2026-04-16'
  and current_setting('aiask.calendar.unresolved_a')::jsonb->>'source_local_time'='09:30',
  'local date and time are retained when the timezone is unresolved');

select set_config('aiask.calendar.payload',
 '{"sourceKey":"aiask-planner","schemaVersion":1,"title":"Imported synthetic event","description":"Calendar import CI","scheduledDate":"2026-04-17","scheduledTime":null,"priority":"onTrack","timezoneName":null,"ideaSourceRecordId":null,"taskSourceRecordId":null,"sourceDocumentId":null}',true);
select set_config('aiask.calendar.payload_hash',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(current_setting('aiask.calendar.payload'),'UTF8')),'hex'),true);
select set_config('aiask.calendar.batch',(select public.start_calendar_import_batch(
 jsonb_build_array(jsonb_build_object('sourceRecordId','synthetic-calendar-ci-001','payloadHash',current_setting('aiask.calendar.payload_hash'))),1,true)::text),true);
select throws_ok(
 $$select public.start_calendar_import_batch('[]'::jsonb,1,false)$$,
 '42501','calendar_import_confirmation_required','Calendar import batch creation requires explicit confirmation');
select set_config('aiask.calendar.import_result',
 (select jsonb_build_object('target_id',target_id,'target_version',target_version,'status',status,'error_code',error_code)::text
  from public.import_local_calendar_event(current_setting('aiask.calendar.batch')::uuid,'synthetic-calendar-ci-001',
   current_setting('aiask.calendar.payload_hash'),current_setting('aiask.calendar.payload'))),true);
select is(current_setting('aiask.calendar.import_result')::jsonb->>'status','imported',
 'a manifest-confirmed Calendar event imports through the shared ledger');
select set_config('aiask.calendar.import_retry',
 (select jsonb_build_object('target_id',target_id,'target_version',target_version,'status',status)::text
  from public.import_local_calendar_event(current_setting('aiask.calendar.batch')::uuid,'synthetic-calendar-ci-001',
   current_setting('aiask.calendar.payload_hash'),current_setting('aiask.calendar.payload'))),true);
select is(current_setting('aiask.calendar.import_retry')::jsonb->>'status','already_imported',
 'retrying an unchanged import returns the existing event rather than creating a duplicate');
select is((select version from public.update_personal_calendar_event(
 (current_setting('aiask.calendar.import_result')::jsonb->>'target_id')::uuid,1,'{"title":"Edited after import"}')),
 2,'updating an imported target changes its database version');
select set_config('aiask.calendar.changed_retry',
 (select jsonb_build_object('status',status,'error_code',error_code)::text
  from public.import_local_calendar_event(current_setting('aiask.calendar.batch')::uuid,'synthetic-calendar-ci-001',
   current_setting('aiask.calendar.payload_hash'),current_setting('aiask.calendar.payload'))),true);
select ok(current_setting('aiask.calendar.changed_retry')::jsonb->>'status'='needs_review'
  and current_setting('aiask.calendar.changed_retry')::jsonb->>'error_code'='import_target_changed'
  and (select title='Edited after import' from public.calendar_events where id=(current_setting('aiask.calendar.import_result')::jsonb->>'target_id')::uuid),
  'a changed cloud target is preserved and the local import is marked for review');
select is(public.finish_calendar_import_batch(current_setting('aiask.calendar.batch')::uuid),'partial',
  'a batch with a changed target cannot be marked complete');

select set_config('aiask.calendar.tampered_payload',replace(current_setting('aiask.calendar.payload'),
  'Imported synthetic event','Tampered synthetic event'),true);
select set_config('aiask.calendar.tampered_batch',(select public.start_calendar_import_batch(
 jsonb_build_array(jsonb_build_object('sourceRecordId','synthetic-calendar-tampered-001','payloadHash',current_setting('aiask.calendar.payload_hash'))),1,true)::text),true);
select set_config('aiask.calendar.tampered_result',
 (select jsonb_build_object('status',status,'error_code',error_code)::text
  from public.import_local_calendar_event(current_setting('aiask.calendar.tampered_batch')::uuid,'synthetic-calendar-tampered-001',
   current_setting('aiask.calendar.payload_hash'),current_setting('aiask.calendar.tampered_payload'))),true);
select ok(current_setting('aiask.calendar.tampered_result')::jsonb->>'status'='needs_review'
  and current_setting('aiask.calendar.tampered_result')::jsonb->>'error_code'='manifest_payload_mismatch'
  and not exists(select 1 from public.calendar_events where title='Tampered synthetic event'),
  'a payload changed after manifest confirmation is rejected without creating a Calendar event');
select is(public.finish_calendar_import_batch(current_setting('aiask.calendar.tampered_batch')::uuid),'partial',
  'a payload hash mismatch remains an incomplete review batch');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000102","role":"authenticated"}',true);
select is((select count(*) from public.calendar_events where id=current_setting('aiask.calendar.event_a')::uuid),0::bigint,
  'Account B cannot read Account A Calendar rows through RLS');
select throws_ok(
 $$select * from public.update_personal_calendar_event(current_setting('aiask.calendar.event_a')::uuid,2,'{"title":"Cross-account"}')$$,
 '40001','calendar_not_found_or_version_conflict','Account B cannot update Account A Calendar events');
select throws_ok(
 $$select public.delete_personal_calendar_event(current_setting('aiask.calendar.event_a')::uuid,2)$$,
 '40001','calendar_not_found_or_version_conflict','Account B cannot delete Account A Calendar events');
select throws_ok(
 $$select * from public.import_local_calendar_event(current_setting('aiask.calendar.batch')::uuid,
   'synthetic-calendar-ci-001',current_setting('aiask.calendar.payload_hash'),current_setting('aiask.calendar.payload'))$$,
 '42501','calendar_import_batch_not_authorized','Account B cannot import into Account A Calendar batches');
select throws_ok(
 $$select * from public.create_personal_calendar_event('00000000-0000-4000-8000-000000000113'::uuid,
  jsonb_build_object('title','Cross-account link','notes','','priority','onTrack','source_local_date','2026-04-18',
   'source_local_time',null,'timezone_name',null,'idea_id',current_setting('aiask.calendar.idea_a'),'task_id',null,'source_document_id',null))$$,
 '42501','calendar_reference_not_authorized','cross-account Idea associations are rejected');
select throws_ok(
 $$select * from public.create_personal_calendar_event('00000000-0000-4000-8000-000000000114'::uuid,
  jsonb_build_object('title','Cross-account task link','notes','','priority','onTrack','source_local_date','2026-04-18',
   'source_local_time',null,'timezone_name',null,'idea_id',null,'task_id',current_setting('aiask.calendar.task_a'),
   'source_document_id',null))$$,
 '42501','calendar_reference_not_authorized','cross-account or foreign-Workspace Task associations are rejected');
select throws_ok(
 $$select * from public.create_personal_calendar_event('00000000-0000-4000-8000-000000000115'::uuid,
  jsonb_build_object('title','Cross-account document link','notes','','priority','onTrack','source_local_date','2026-04-18',
   'source_local_time',null,'timezone_name',null,'idea_id',null,'task_id',null,
   'source_document_id',current_setting('aiask.calendar.document_a')))$$,
 '42501','calendar_reference_not_authorized','cross-account source Documents are rejected');

reset role;
delete from public.documents where id=current_setting('aiask.calendar.document_a')::uuid;
select ok((select source_document_id is null and version=3 from public.calendar_events
  where id=current_setting('aiask.calendar.event_a')::uuid),
  'deleting an associated source Document clears its link and advances the event version');

select * from finish();
rollback;
