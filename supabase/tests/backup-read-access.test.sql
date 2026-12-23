begin;
select no_plan();

select is((select count(*)::integer from pg_catalog.pg_class
  where relnamespace='public'::regnamespace and relkind in ('r','p') and not has_table_privilege('service_role',oid,'SELECT')),
  0, 'the backup role can read every table');
create table public.synthetic_backup_probe (id integer primary key);
select ok(has_table_privilege('service_role','public.synthetic_backup_probe','SELECT'),
  'the backup role can read tables added later');
select ok(not has_table_privilege('anon','public.generated_files','SELECT'),
  'visitors still cannot read private tables');

select * from finish();
rollback;
