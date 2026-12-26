begin;
select no_plan();

-- Disposable database only. Every row below is synthetic and rolled back.
select ok(exists(select 1 from supabase_migrations.schema_migrations where version='20261226150000'),
  'the rename migration is recorded');
select ok(has_column_privilege('authenticated','public.documents','title','UPDATE')
  and not has_column_privilege('authenticated','public.documents','user_id','UPDATE')
  and not has_column_privilege('authenticated','public.documents','storage_path','UPDATE')
  and not has_column_privilege('authenticated','public.documents','note_text','UPDATE')
  and not has_column_privilege('anon','public.documents','title','UPDATE'),
  'only the title can be changed, and only by signed-in users');

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-4000-8000-0000000000c1','authenticated','authenticated','rename-a@example.invalid','',now(),'{}','{}'),
  ('00000000-0000-4000-8000-0000000000d1','authenticated','authenticated','rename-b@example.invalid','',now(),'{}','{}');
insert into public.documents (id, user_id, title, classification, note_text) values
  ('00000000-0000-4000-8000-0000000000c2','00000000-0000-4000-8000-0000000000c1','Synthetic A','Note & Idea','Synthetic'),
  ('00000000-0000-4000-8000-0000000000d2','00000000-0000-4000-8000-0000000000d1','Synthetic B','Note & Idea','Synthetic');

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000c1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated"}',true);

select lives_ok($$update public.documents set title='Renamed' where id='00000000-0000-4000-8000-0000000000c2'$$,
  'an owner can rename a file');
select is((select title from public.documents where id='00000000-0000-4000-8000-0000000000c2'),'Renamed','the new title is stored');
select lives_ok($$update public.documents set title='Stolen' where id='00000000-0000-4000-8000-0000000000d2'$$,
  'renaming the file of somebody else reaches no row');
select throws_ok($$update public.documents set title='' where id='00000000-0000-4000-8000-0000000000c2'$$,
  '23514',null,'a title cannot be empty');
select throws_ok($$update public.documents set note_text='Changed' where id='00000000-0000-4000-8000-0000000000c2'$$,
  '42501',null,'the content cannot be changed');

reset role;
select is((select title from public.documents where id='00000000-0000-4000-8000-0000000000d2'),'Synthetic B','the other file kept its title');

select * from finish();
rollback;
