begin;
select no_plan();

-- Disposable database only. Every row below is synthetic and rolled back.
select ok(exists(select 1 from supabase_migrations.schema_migrations where version='20261223150000'),
  'the generated files migration is recorded');
select ok((select relrowsecurity from pg_catalog.pg_class where oid='public.generated_files'::regclass),
  'row-level security is enabled');
select ok((select not public and file_size_limit=10485760 from storage.buckets where id='aiask-generated-files'),
  'the generated files bucket is private and size-limited');
select ok(not has_table_privilege('anon','public.generated_files','SELECT')
  and not has_table_privilege('authenticated','public.generated_files','DELETE')
  and not has_column_privilege('authenticated','public.generated_files','user_id','UPDATE')
  and not has_column_privilege('authenticated','public.generated_files','storage_path','UPDATE')
  and has_column_privilege('authenticated','public.generated_files','deleted_at','UPDATE'),
  'grants are limited to reading, creating and marking own files');

select ok(exists(select 1 from supabase_migrations.schema_migrations where version='20261224090000')
  and (select cardinality(allowed_mime_types)=4 and 'application/vnd.openxmlformats-officedocument.presentationml.presentation'=any(allowed_mime_types)
    from storage.buckets where id='aiask-generated-files'),
  'the bucket accepts PowerPoint in addition to the earlier file types');

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-4000-8000-0000000000a1','authenticated','authenticated','generated-a@example.invalid','',now(),'{}','{}'),
  ('00000000-0000-4000-8000-0000000000b1','authenticated','authenticated','generated-b@example.invalid','',now(),'{}','{}');
insert into public.ai_conversations (id, user_id, title, partner_role) values
  ('00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000a1','Synthetic A','guide'),
  ('00000000-0000-4000-8000-0000000000b2','00000000-0000-4000-8000-0000000000b1','Synthetic B','guide');

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000a1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}',true);

select lives_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path,conversation_id)
  values ('00000000-0000-4000-8000-0000000000a3','00000000-0000-4000-8000-0000000000a1','xlsx','Synthetic','AIASK-table-20261223.xlsx',10,
    '00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a3.xlsx','00000000-0000-4000-8000-0000000000a2')$$,
  'an owner can save a generated file');
select lives_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path)
  values ('00000000-0000-4000-8000-0000000000a7','00000000-0000-4000-8000-0000000000a1','pptx','Synthetic slides','Slides.pptx',10,
    '00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a7.pptx')$$,
  'an owner can save a presentation');
select throws_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path)
  values ('00000000-0000-4000-8000-0000000000a8','00000000-0000-4000-8000-0000000000a1','exe','Synthetic','a.exe',10,
    '00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a8.exe')$$,
  '23514', null, 'other file types are still refused');
select throws_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path)
  values ('00000000-0000-4000-8000-0000000000a4','00000000-0000-4000-8000-0000000000b1','xlsx','Synthetic','a.xlsx',10,
    '00000000-0000-4000-8000-0000000000b1/00000000-0000-4000-8000-0000000000a4.xlsx')$$,
  '42501', null, 'a file cannot be saved for another account');
select throws_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path,conversation_id)
  values ('00000000-0000-4000-8000-0000000000a5','00000000-0000-4000-8000-0000000000a1','xlsx','Synthetic','a.xlsx',10,
    '00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a5.xlsx','00000000-0000-4000-8000-0000000000b2')$$,
  '42501', null, 'a file cannot be linked to another account''s conversation');
select throws_ok($$insert into public.generated_files (id,user_id,kind,title,file_name,byte_size,storage_path)
  values ('00000000-0000-4000-8000-0000000000a6','00000000-0000-4000-8000-0000000000a1','xlsx','Synthetic','a.xlsx',10,
    '00000000-0000-4000-8000-0000000000b1/00000000-0000-4000-8000-0000000000a6.xlsx')$$,
  '23514', null, 'the storage path must belong to the owner');
select lives_ok($$insert into storage.objects (bucket_id,name)
  values ('aiask-generated-files','00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a3.xlsx')$$,
  'an owner can store file contents in their folder');
select throws_ok($$insert into storage.objects (bucket_id,name)
  values ('aiask-generated-files','00000000-0000-4000-8000-0000000000b1/00000000-0000-4000-8000-0000000000a3.xlsx')$$,
  '42501', null, 'file contents cannot be stored in another account''s folder');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000b1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}',true);
select is((select count(*)::integer from public.generated_files), 0, 'another account cannot see the file');
select is((select count(*)::integer from storage.objects where bucket_id='aiask-generated-files'), 0,
  'another account cannot see the file contents');

reset role;
delete from public.ai_conversations where id='00000000-0000-4000-8000-0000000000a2';
select ok((select conversation_id is null and deleted_at is null from public.generated_files where id='00000000-0000-4000-8000-0000000000a3'),
  'a generated file survives the deletion of its conversation');

select * from finish();
rollback;
