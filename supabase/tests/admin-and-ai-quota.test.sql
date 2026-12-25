begin;
select no_plan();

-- Disposable database only. Every row below is synthetic and rolled back.
insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-4000-8000-0000000000c1','authenticated','authenticated','quota-admin@example.invalid','',now(),'{}','{}'),
  ('00000000-0000-4000-8000-0000000000d1','authenticated','authenticated','quota-user@example.invalid','',now(),'{}','{}');
insert into public.admin_users (user_id) values ('00000000-0000-4000-8000-0000000000c1');
create temporary table held (id uuid);
grant select, insert, delete on held to authenticated;

select ok(not exists(select 1 from pg_catalog.pg_class where relnamespace='public'::regnamespace
  and relname in ('admin_users','admin_audit_log','ai_plans','ai_settings','ai_accounts','ai_usage_events')
  and (not relrowsecurity or has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE'))),
  'signed-in users and visitors cannot reach the new tables directly');
select ok(not exists(select 1 from pg_catalog.pg_proc where pronamespace='public'::regnamespace
  and (proname like 'admin\_%' or proname like 'ai\_%' or proname='my_ai_usage') and has_function_privilege('anon',oid,'EXECUTE')),
  'visitors cannot call any of the new functions');

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000d1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000d1","role":"authenticated","aal":"aal2"}',true);

select throws_ok($$select public.ai_begin_request('synthetic-key','chat')$$, '42501', 'usage_key_rejected', 'nothing is metered before a key is set');
select is(public.my_ai_usage() ->> 'enabled', 'false', 'points stay hidden before a key is set');
reset role;
update public.ai_settings set usage_key_hash=encode(sha256('synthetic-key'),'hex');
update public.ai_plans set monthly_points=5, requests_per_window=4 where id='free';
set local role authenticated;

select throws_ok($$select public.ai_begin_request('wrong','chat')$$, '42501', 'usage_key_rejected', 'a wrong key is refused');
insert into held select (public.ai_begin_request('synthetic-key','chat') ->> 'id')::uuid;
select is((public.my_ai_usage() ->> 'used')::integer, 1, 'one point is held while a request runs');
select throws_ok($$select public.ai_finish_request('wrong',(select id from held),'chat',true,null,0,0,0,0)$$, '42501', 'usage_key_rejected',
  'a user cannot reduce their own usage');
-- 10000 input tokens at $0.30 and 1000 output tokens at $1.20 per million cost $0.0042.
select is(public.ai_finish_request('synthetic-key',(select id from held),'slides',false,'synthetic',2,10000,0,1000), 5, 'points follow the estimated cost');
select is(public.ai_finish_request('synthetic-key',(select id from held),'slides',false,'synthetic',2,10000,0,1000), null, 'a request is counted once');
select is(public.ai_begin_request('synthetic-key','chat') ->> 'reason', 'points', 'the monthly points are a limit');

reset role;
update public.ai_plans set monthly_points=100 where id='free';
set local role authenticated;
delete from held;
insert into held select (public.ai_begin_request('synthetic-key','chat') ->> 'id')::uuid;
select is(public.ai_finish_request('synthetic-key',(select id from held),'chat',true,'synthetic',1,10000,4000,0), 0, 'a failed request is free for the user');
select ok((public.ai_begin_request('synthetic-key','chat') ->> 'allowed')::boolean
  and (public.ai_begin_request('synthetic-key','chat') ->> 'allowed')::boolean, 'requests below the short-term limit pass');
select is(public.ai_begin_request('synthetic-key','chat') ->> 'reason', 'rate', 'the short-term limit applies');

select is(public.admin_status() ->> 'admin', 'false', 'an ordinary user is not an administrator');
select throws_ok($$select public.admin_overview()$$, '42501', 'admin_required', 'an ordinary user cannot open the overview');
select throws_ok($$select public.admin_list_users('',0)$$, '42501', 'admin_required', 'an ordinary user cannot list accounts');
select throws_ok($$select public.admin_update_account('00000000-0000-4000-8000-0000000000d1','pro',9999,false)$$, '42501', 'admin_required',
  'an ordinary user cannot change a plan');
select throws_ok($$select public.admin_update_plan('free',9999,10)$$, '42501', 'admin_required', 'an ordinary user cannot change limits');
select throws_ok($$select public.admin_update_settings(1,1,1,1,1)$$, '42501', 'admin_required', 'an ordinary user cannot change settings');
select throws_ok($$select public.admin_list_audit()$$, '42501', 'admin_required', 'an ordinary user cannot read the activity log');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000c1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}',true);
select throws_ok($$select public.admin_overview()$$, '42501', 'admin_second_factor_required', 'an administrator needs a second factor');
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal2"}',true);
select is((public.admin_overview() #>> '{month,points}')::integer, 7, 'the overview adds up points');
-- $0.0042, and 6000 input tokens at $0.30 with 4000 cached tokens at $0.006.
select is((public.admin_overview() #>> '{month,cost}')::integer, 4200 + 1824, 'the overview adds up costs, including failed requests');
select is(public.admin_list_users('QUOTA-USER',0) #>> '{users,0,email}', 'quota-user@example.invalid', 'accounts can be found by email');
select is((public.admin_list_users('%',0) ->> 'total')::integer, 0, 'the search text is taken literally');
select lives_ok($$select public.admin_update_account('00000000-0000-4000-8000-0000000000d1','pro',50,true)$$, 'an administrator can change an account');
select throws_ok($$select public.admin_update_account('00000000-0000-4000-8000-0000000000c1','pro',0,true)$$, '22023', 'cannot_pause_yourself',
  'administrators cannot pause themselves');
select throws_ok($$select public.admin_update_account('00000000-0000-4000-8000-0000000000d1','pro',-1,false)$$, '23514', null, 'negative points are refused');
select lives_ok($$select public.admin_update_settings(6000,1000,300000,6000,1200000)$$, 'an administrator can change the budget');
select is(jsonb_array_length(public.admin_list_audit()), 2, 'every successful change is logged once');
select is(public.admin_list_audit() #>> '{1,details,before,plan}', 'free', 'the log keeps the earlier value');
select is(public.ai_begin_request('synthetic-key','chat') ->> 'reason', 'budget', 'the budget stops everyone');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000d1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000d1","role":"authenticated"}',true);
select is(public.ai_begin_request('synthetic-key','chat') ->> 'reason', 'paused', 'a paused account cannot use AI');
select is((public.my_ai_usage() ->> 'limit')::integer, 3050, 'extra points are added to the plan');

select * from finish();
rollback;
