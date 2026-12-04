-- READ ONLY. Before running this in Supabase SQL Editor, check the Dashboard
-- project URL/reference is AIASK-DEV: qvnmhmpebxltwegqmtpw. Do not rely on the
-- environment badge: verify the project reference in the URL.
-- No query below returns task titles, descriptions, IDs, owner IDs, or content.

-- A. PostgreSQL version and presence of migration metadata.
select
  current_setting('server_version') as postgresql_version,
  to_regclass('supabase_migrations.schema_migrations') is not null as migration_history_table_exists;

-- B. Actual public.tasks columns and PostgreSQL types.
select column_name, data_type, udt_name, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'tasks'
order by ordinal_position;

-- C. Task indexes and constraints; definitions contain schema rules only.
select indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename = 'tasks'
order by indexname;

select conname, contype, convalidated, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.tasks'::regclass
order by conname;

-- D. RLS state and task policies, including explicit policy predicates.
select c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
where c.oid = 'public.tasks'::regclass;

select policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'tasks'
order by policyname;

-- E. Aggregate-only task counts; do not select task content or identifiers.
select
  count(*) as task_rows,
  count(*) filter (where due_at is not null) as rows_with_legacy_due_at,
  count(*) filter (where due_date is not null) as rows_with_date_only_due_date,
  count(*) filter (where due_at is not null and due_date is not null) as rows_with_both_due_fields
from public.tasks;

-- F. Import ledger table existence, RLS state, and constraints.
select
  to_regclass('public.workspace_import_batches') is not null as import_batches_exist,
  to_regclass('public.workspace_import_items') is not null as import_items_exist;

select c.relname as table_name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('workspace_import_batches', 'workspace_import_items')
order by c.relname;

select conrelid::regclass as table_name, conname, contype, convalidated, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in (
  to_regclass('public.workspace_import_batches'),
  to_regclass('public.workspace_import_items')
)
order by conrelid::regclass::text, conname;

-- G. Run this separately only if query A confirms the history table exists.
-- The CLI has historically recorded these short migration versions in AIASK-DEV.
with expected(version) as (
  values ('0001'), ('0002'), ('0003'), ('0004'), ('0005'), ('0006')
)
select expected.version, (history.version is not null) as applied
from expected
left join supabase_migrations.schema_migrations history
  on history.version = expected.version
order by expected.version;
