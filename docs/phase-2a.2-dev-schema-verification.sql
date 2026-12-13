-- READ ONLY. Run in the Supabase SQL Editor only after confirming the
-- Dashboard URL contains AIASK-DEV project reference qvnmhmpebxltwegqmtpw.
-- This file has three independent SELECT query blocks. They return schema
-- metadata and aggregate counts only, never task text, IDs, user IDs, secrets,
-- credentials, or file contents. No DDL, DML, temporary objects, or state
-- changes are performed.
--
-- Blocks 1 and 3 use PostgreSQL query_to_xml with fixed, read-only SELECT text
-- so they can safely report "missing" instead of failing if a table is absent.
-- The inner query text is constant and contains no user-supplied values.

-- 1. Complete migration history (version and optional name).
with availability as (
  select
    to_regclass('supabase_migrations.schema_migrations') as history_table,
    exists (
      select 1
      from information_schema.columns
      where table_schema = 'supabase_migrations'
        and table_name = 'schema_migrations'
        and column_name = 'version'
    ) as has_version_column
),
history as (
  select case
    when history_table is null then
      jsonb_build_object('status', 'missing_table', 'versions', '[]'::jsonb)
    when not has_version_column then
      jsonb_build_object('status', 'missing_version_column', 'versions', '[]'::jsonb)
    else (
      select parsed.history_json::jsonb
      from xmltable(
        '/table/row'
        passing pg_catalog.query_to_xml(
          $migration_query$
            select coalesce(
              jsonb_agg(
                jsonb_strip_nulls(jsonb_build_object(
                  'version', to_jsonb(m)->>'version',
                  'name', to_jsonb(m)->>'name'
                ))
                order by to_jsonb(m)->>'version'
              ),
              '[]'::jsonb
            )::text as history_json
            from supabase_migrations.schema_migrations as m
          $migration_query$,
          true,
          false,
          ''
        )
        columns history_json text path 'history_json'
      ) as parsed
    )
  end as migration_history
  from availability
)
select jsonb_pretty(jsonb_build_object(
  'expected_project_reference', 'qvnmhmpebxltwegqmtpw',
  'dashboard_project_reference_must_be_verified_manually', true,
  'postgresql_version', current_setting('server_version'),
  'migration_history', migration_history
)) as migration_history_report
from history;

-- 2. Schema, constraints, indexes, RLS, effective grants, triggers, and
-- relevant function security properties. Missing tables appear with exists=false
-- and empty metadata arrays.
with target_tables(table_name) as (
  values
    ('tasks'),
    ('workspace_import_batches'),
    ('workspace_import_items'),
    ('documents'),
    ('ai_conversations'),
    ('ideas'),
    ('workspaces'),
    ('workspace_members')
),
table_ids as (
  select table_name, to_regclass('public.' || table_name) as relation_oid
  from target_tables
),
table_reports as (
  select
    t.table_name,
    jsonb_build_object(
      'exists', t.relation_oid is not null,
      'owner', (
        select pg_get_userbyid(c.relowner)
        from pg_class c
        where c.oid = t.relation_oid
      ),
      'rls_enabled', (
        select c.relrowsecurity
        from pg_class c
        where c.oid = t.relation_oid
      ),
      'rls_forced', (
        select c.relforcerowsecurity
        from pg_class c
        where c.oid = t.relation_oid
      ),
      'columns', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', c.column_name,
          'data_type', c.data_type,
          'udt_name', c.udt_name,
          'nullable', c.is_nullable = 'YES',
          'default', c.column_default,
          'max_length', c.character_maximum_length,
          'datetime_precision', c.datetime_precision
        ) order by c.ordinal_position)
        from information_schema.columns c
        where c.table_schema = 'public'
          and c.table_name = t.table_name
      ), '[]'::jsonb),
      'constraints', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', con.conname,
          'type', con.contype,
          'validated', con.convalidated,
          'definition', pg_get_constraintdef(con.oid)
        ) order by con.conname)
        from pg_constraint con
        where con.conrelid = t.relation_oid
      ), '[]'::jsonb),
      'indexes', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', idx.indexname,
          'definition', idx.indexdef
        ) order by idx.indexname)
        from pg_indexes idx
        where idx.schemaname = 'public'
          and idx.tablename = t.table_name
      ), '[]'::jsonb),
      'policies', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', p.policyname,
          'permissive', p.permissive,
          'roles', p.roles,
          'command', p.cmd,
          'using', p.qual,
          'with_check', p.with_check
        ) order by p.policyname)
        from pg_policies p
        where p.schemaname = 'public'
          and p.tablename = t.table_name
      ), '[]'::jsonb),
      'effective_grants', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'role', g.role_name,
          'privilege', g.privilege_name,
          'has_privilege', g.has_privilege
        ) order by g.role_name, g.privilege_name), '[]'::jsonb)
        from (
          select
            r.role_name,
            p.privilege_name,
            case
              when t.relation_oid is null then null
              else has_table_privilege(r.role_name::name, t.relation_oid, p.privilege_name)
            end as has_privilege
          from (values ('authenticated'), ('anon'), ('service_role')) as r(role_name)
          cross join (
            values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('REFERENCES'), ('TRIGGER')
          ) as p(privilege_name)
        ) as g
      ),
      'triggers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', tr.tgname,
          'enabled', case tr.tgenabled
            when 'O' then 'origin'
            when 'D' then 'disabled'
            when 'R' then 'replica'
            when 'A' then 'always'
            else tr.tgenabled::text
          end,
          'definition', pg_get_triggerdef(tr.oid, true),
          'function_schema', fn_ns.nspname,
          'function_name', fn.proname,
          'function_owner', pg_get_userbyid(fn.proowner),
          'security_definer', fn.prosecdef,
          'search_path', (
            select substring(cfg.setting from 13)
            from unnest(fn.proconfig) as cfg(setting)
            where cfg.setting like 'search_path=%'
            limit 1
          )
        ) order by tr.tgname)
        from pg_trigger tr
        join pg_class rel on rel.oid = tr.tgrelid
        join pg_namespace rel_ns on rel_ns.oid = rel.relnamespace
        join pg_proc fn on fn.oid = tr.tgfoid
        join pg_namespace fn_ns on fn_ns.oid = fn.pronamespace
        where not tr.tgisinternal
          and rel_ns.nspname = 'public'
          and rel.oid = t.relation_oid
      ), '[]'::jsonb)
    ) as metadata
  from table_ids t
),
relevant_functions as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'signature', p.oid::regprocedure::text,
    'owner', pg_get_userbyid(p.proowner),
    'security_definer', p.prosecdef,
    'search_path', (
      select substring(cfg.setting from 13)
      from unnest(p.proconfig) as cfg(setting)
      where cfg.setting like 'search_path=%'
      limit 1
    ),
    'mentions_tasks_word', coalesce(p.prosrc ~* $$\m(tasks)\M$$, false),
    'task_dml_candidate', coalesce(p.prosrc ~* $$\m(insert|update|delete|truncate)\s+(into\s+|from\s+)?(public\.)?"?tasks"?\M$$, false),
    'authenticated_can_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
    'anon_can_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
    'public_can_execute', coalesce((
      select bool_or(a.grantee = 0 and a.privilege_type = 'EXECUTE')
      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
    ), false)
  ) order by p.proname, p.oid::regprocedure::text), '[]'::jsonb) as functions
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.prokind in ('f', 'p')
    and (p.proname ilike '%task%' or p.prosrc ~* $$\m(tasks)\M$$)
)
select jsonb_pretty(jsonb_build_object(
  'expected_project_reference', 'qvnmhmpebxltwegqmtpw',
  'dashboard_project_reference_must_be_verified_manually', true,
  'postgresql_version', current_setting('server_version'),
  'tables', coalesce((
    select jsonb_object_agg(table_name, metadata)
    from table_reports
  ), '{}'::jsonb),
  'relevant_function_security', relevant_functions.functions
)) as schema_verification_report
from relevant_functions;

-- 3. Aggregate task compatibility checks. If public.tasks is missing, this
-- returns status=missing_table. Optional task columns return null counts when
-- absent. No task values or identifiers are returned.
with availability as (
  select to_regclass('public.tasks') as tasks_table
),
aggregate_report as (
  select case
    when tasks_table is null then
      jsonb_build_object('status', 'missing_table')
    else (
      select parsed.task_json::jsonb
      from xmltable(
        '/table/row'
        passing pg_catalog.query_to_xml(
          $task_query$
            select jsonb_build_object(
              'status', 'available',
              'task_rows', count(*),
              'optional_columns', jsonb_build_object(
                'due_at', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_at'
                ),
                'due_date', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_date'
                ),
                'title', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'title'
                ),
                'description', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'description'
                ),
                'status', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'status'
                ),
                'completed_at', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'completed_at'
                ),
                'remind_at', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'remind_at'
                ),
                'reminded_at', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'reminded_at'
                ),
                'reminder_pending', exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'reminder_pending'
                )
              ),
              'counts', jsonb_build_object(
                'rows_with_due_at', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_at'
                ) then count(*) filter (where to_jsonb(t)->>'due_at' is not null) else null end,
                'rows_with_due_date', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_date'
                ) then count(*) filter (where to_jsonb(t)->>'due_date' is not null) else null end,
                'rows_with_both_due_fields', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'due_at'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'due_date'
                ) then count(*) filter (
                  where to_jsonb(t)->>'due_at' is not null
                    and to_jsonb(t)->>'due_date' is not null
                ) else null end,
                'rows_with_due_at_only', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'due_at'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'due_date'
                ) then count(*) filter (
                  where to_jsonb(t)->>'due_at' is not null
                    and to_jsonb(t)->>'due_date' is null
                ) else null end,
                'blank_title_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'title'
                ) then count(*) filter (
                  where btrim(coalesce(to_jsonb(t)->>'title', ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') = ''
                ) else null end,
                'title_over_240_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'title'
                ) then count(*) filter (
                  where char_length(to_jsonb(t)->>'title') > 240
                ) else null end,
                'description_over_4000_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'description'
                ) then count(*) filter (
                  where char_length(to_jsonb(t)->>'description') > 4000
                ) else null end,
                'nonstandard_status_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'status'
                ) then count(*) filter (
                  where to_jsonb(t)->>'status' is not null
                    and to_jsonb(t)->>'status' not in ('open', 'done')
                ) else null end,
                'done_without_completed_at_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'status'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'completed_at'
                ) then count(*) filter (
                  where to_jsonb(t)->>'status' = 'done'
                    and to_jsonb(t)->>'completed_at' is null
                ) else null end,
                'open_with_completed_at_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'status'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks' and column_name = 'completed_at'
                ) then count(*) filter (
                  where to_jsonb(t)->>'status' = 'open'
                    and to_jsonb(t)->>'completed_at' is not null
                ) else null end,
                'pending_without_remind_at_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'reminder_pending'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'remind_at'
                ) then count(*) filter (
                  where to_jsonb(t)->>'reminder_pending' = 'true'
                    and to_jsonb(t)->>'remind_at' is null
                ) else null end,
                'reminded_without_remind_at_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'reminded_at'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'remind_at'
                ) then count(*) filter (
                  where to_jsonb(t)->>'reminded_at' is not null
                    and to_jsonb(t)->>'remind_at' is null
                ) else null end,
                'done_with_pending_reminder_rows', case when exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'status'
                ) and exists (
                  select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tasks'
                    and column_name = 'reminder_pending'
                ) then count(*) filter (
                  where to_jsonb(t)->>'status' = 'done'
                    and to_jsonb(t)->>'reminder_pending' = 'true'
                ) else null end
              )
            )::text as task_json
            from public.tasks as t
          $task_query$,
          true,
          false,
          ''
        )
        columns task_json text path 'task_json'
      ) as parsed
    )
  end as aggregate_data
  from availability
)
select jsonb_pretty(jsonb_build_object(
  'expected_project_reference', 'qvnmhmpebxltwegqmtpw',
  'dashboard_project_reference_must_be_verified_manually', true,
  'aggregate_task_data_compatibility', aggregate_data
)) as aggregate_verification_report
from aggregate_report;
