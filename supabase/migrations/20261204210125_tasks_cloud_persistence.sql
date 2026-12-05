-- AIASK V0.1 Phase 2A.3.2 — canonical task schema and secure RPCs.
-- DRAFT ONLY: not executed. Replaces the archived 20261201113401 and
-- 20261204120000 task drafts. Apply only through the normal ordered migration
-- workflow after separate approval. This migration never reads browser storage.

do $preflight$
declare v_type text; v_bad boolean; v_rel regclass;
begin
  if to_regclass('public.tasks') is null or to_regclass('public.workspaces') is null
     or to_regclass('public.workspace_members') is null or to_regclass('public.ideas') is null
     or to_regclass('public.documents') is null or to_regclass('public.ai_conversations') is null
     or to_regclass('public.workspace_import_batches') is null
     or to_regclass('public.workspace_import_items') is null then
    raise exception 'task_schema_precondition_failed';
  end if;
  if to_regclass('public.workspaces_one_personal_per_owner_uidx') is null
     or not exists (
        select 1 from pg_catalog.pg_index i
        where i.indexrelid=to_regclass('public.workspace_import_batches_manifest_key')
          and i.indrelid='public.workspace_import_batches'::regclass and i.indisunique
          and pg_catalog.replace(pg_catalog.lower(pg_catalog.replace(pg_catalog.pg_get_indexdef(i.indexrelid),pg_catalog.chr(34),'')),' ','')
              like '%(workspace_id,source,manifest_hash)where(manifest_hashisnotnull)%'
      )
     or not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_items'::regclass and conname='workspace_import_items_batch_workspace_fk')
     or not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_items'::regclass and conname='workspace_import_items_source_record_key' and contype='u' and pg_catalog.pg_get_constraintdef(oid)='UNIQUE (workspace_id, source_key, record_type, source_record_id)') then
    raise exception 'task_import_ledger_precondition_failed';
  end if;
  if pg_catalog.to_regprocedure('pg_catalog.sha256(bytea)') is null then
    raise exception 'task_sha256_precondition_failed';
  end if;
  foreach v_rel in array array[
    'public.tasks'::regclass,'public.workspace_import_batches'::regclass,
    'public.workspace_import_items'::regclass,'public.documents'::regclass,
    'public.ai_conversations'::regclass
  ] loop
    if not exists (select 1 from pg_catalog.pg_class where oid=v_rel and relrowsecurity) then
      raise exception 'task_rls_precondition_failed';
    end if;
  end loop;

  -- Verify the live baseline and preserve date-only and legacy timestamp values.
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='workspace_id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='idea_id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='title' and udt_name='text')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='due_at' and udt_name='timestamptz')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='due_date' and udt_name='date')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='status' and udt_name='text')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='priority' and udt_name='text')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='remind_at' and udt_name='timestamptz')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='reminded_at' and udt_name='timestamptz')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='reminder_pending' and udt_name='bool')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='completed_at' and udt_name='timestamptz')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='created_at' and udt_name='timestamptz')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='documents' and column_name='user_id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='ai_conversations' and column_name='user_id' and udt_name='uuid') then
    raise exception 'task_existing_column_type_mismatch';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name=any(array['id','workspace_id','title','status','priority','created_at']) and is_nullable<>'NO') then
    raise exception 'task_existing_nullability_mismatch';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='documents' and column_name='id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='documents' and column_name='user_id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='ai_conversations' and column_name='id' and udt_name='uuid')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='ai_conversations' and column_name='user_id' and udt_name='uuid') then
    raise exception 'task_source_owner_schema_precondition_failed';
  end if;
  foreach v_type in array array['description:text','updated_at:timestamptz','source_document_id:uuid','origin_conversation_id:uuid','version:int4','create_request_id:uuid'] loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks'
      and column_name=split_part(v_type,':',1) and udt_name<>split_part(v_type,':',2)) then
      raise exception 'task_optional_column_type_mismatch';
    end if;
  end loop;
  foreach v_type in array array['manifest_entries:jsonb','manifest_protocol:text','manifest_violation:bool'] loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='workspace_import_batches'
      and column_name=split_part(v_type,':',1) and udt_name<>split_part(v_type,':',2)) then
      raise exception 'task_import_batch_optional_column_type_mismatch';
    end if;
  end loop;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='workspace_import_items'
      and column_name='target_version' and udt_name<>'int4') then
    raise exception 'task_import_item_optional_column_type_mismatch';
  end if;
  if exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass
      and conname in ('tasks_title_length_check','tasks_description_length_check','tasks_version_positive_check',
        'tasks_source_document_id_fkey','tasks_origin_conversation_id_fkey'))
     or exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_batches'::regclass
        and conname='workspace_import_batches_task_manifest_check')
     or exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_items'::regclass
        and conname='workspace_import_items_target_version_check') then
    raise exception 'task_constraint_name_conflict';
  end if;
  if exists (select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='i' and c.relname=any(array[
        'tasks_workspace_status_due_date_idx','tasks_source_document_id_idx',
        'tasks_origin_conversation_id_idx','tasks_workspace_create_request_uidx'])) then
    raise exception 'task_index_name_conflict';
  end if;
  if exists (select 1 from pg_catalog.pg_trigger where tgrelid='public.tasks'::regclass
      and tgname='set_task_updated_at' and not tgisinternal) then
    raise exception 'task_trigger_name_conflict';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=any(array[
        'set_task_updated_at','task_current_personal_workspace','task_assert_reference_ownership',
        'task_parse_write_payload','create_personal_task','update_personal_task','delete_personal_task',
        'task_manifest_entry_hash','start_task_import_batch','import_local_task',
        'mark_local_task_import_failed','finish_task_import_batch'])) then
    raise exception 'task_function_name_conflict';
  end if;
  if exists (select 1 from public.tasks t left join public.ideas i on i.id=t.idea_id
      where t.idea_id is not null and i.workspace_id is distinct from t.workspace_id) then
    raise exception 'task_existing_idea_reference_incompatible';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='source_document_id') then
    execute 'select exists(select 1 from public.tasks t join public.workspaces w on w.id=t.workspace_id left join public.documents d on d.id=t.source_document_id where t.source_document_id is not null and d.user_id is distinct from w.owner_id)' into v_bad;
    if v_bad then raise exception 'task_existing_document_reference_incompatible'; end if;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='origin_conversation_id') then
    execute 'select exists(select 1 from public.tasks t join public.workspaces w on w.id=t.workspace_id left join public.ai_conversations c on c.id=t.origin_conversation_id where t.origin_conversation_id is not null and c.user_id is distinct from w.owner_id)' into v_bad;
    if v_bad then raise exception 'task_existing_conversation_reference_incompatible'; end if;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='create_request_id') then
    execute 'select exists(select 1 from public.tasks where create_request_id is not null group by workspace_id,create_request_id having count(*)>1)' into v_bad;
    if v_bad then raise exception 'task_existing_idempotency_key_duplicate'; end if;
  end if;
  if exists (select 1 from public.tasks where status not in ('open','done') or priority not in ('urgent','attention','onTrack')) then
    raise exception 'task_existing_enum_data_incompatible';
  end if;
  if exists (select 1 from public.tasks where title is null or char_length(btrim(title,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) not between 1 and 240) then
    raise exception 'task_existing_title_data_incompatible';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='description') then
    execute 'select exists(select 1 from public.tasks where description is null or char_length(description)>4000)' into v_bad;
    if v_bad then raise exception 'task_existing_description_data_incompatible'; end if;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='updated_at') then
    execute 'select exists(select 1 from public.tasks where updated_at is null)' into v_bad;
    if v_bad then raise exception 'task_existing_updated_at_data_incompatible'; end if;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='version') then
    execute 'select exists(select 1 from public.tasks where version is null or version<1)' into v_bad;
    if v_bad then raise exception 'task_existing_version_data_incompatible'; end if;
  end if;
  if exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass
      and conname in ('tasks_title_length_check','tasks_description_length_check','tasks_version_positive_check') and contype<>'c')
     or exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass
      and conname in ('tasks_source_document_id_fkey','tasks_origin_conversation_id_fkey') and contype<>'f') then
    raise exception 'task_constraint_name_conflict';
  end if;
end;
$preflight$;

alter table public.tasks
  add column if not exists description text not null default '',
  add column if not exists updated_at timestamptz not null default pg_catalog.transaction_timestamp(),
  add column if not exists source_document_id uuid,
  add column if not exists origin_conversation_id uuid,
  add column if not exists version integer not null default 1,
  add column if not exists create_request_id uuid;
alter table public.tasks alter column description set default '', alter column description set not null,
  alter column updated_at set default pg_catalog.transaction_timestamp(), alter column updated_at set not null,
  alter column version set default 1, alter column version set not null;

do $constraints$
begin
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_title_length_check') then
    alter table public.tasks add constraint tasks_title_length_check check(char_length(btrim(title,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) between 1 and 240) not valid;
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_description_length_check') then
    alter table public.tasks add constraint tasks_description_length_check check(char_length(description)<=4000) not valid;
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_version_positive_check') then
    alter table public.tasks add constraint tasks_version_positive_check check(version>=1) not valid;
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_source_document_id_fkey') then
    alter table public.tasks add constraint tasks_source_document_id_fkey foreign key(source_document_id) references public.documents(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_origin_conversation_id_fkey') then
    alter table public.tasks add constraint tasks_origin_conversation_id_fkey foreign key(origin_conversation_id) references public.ai_conversations(id) on delete set null not valid;
  end if;
end;
$constraints$;
alter table public.tasks validate constraint tasks_title_length_check;
alter table public.tasks validate constraint tasks_description_length_check;
alter table public.tasks validate constraint tasks_version_positive_check;
alter table public.tasks validate constraint tasks_source_document_id_fkey;
alter table public.tasks validate constraint tasks_origin_conversation_id_fkey;

create index tasks_workspace_status_due_date_idx on public.tasks(workspace_id,status,due_date) where status='open';
create index tasks_source_document_id_idx on public.tasks(source_document_id) where source_document_id is not null;
create index tasks_origin_conversation_id_idx on public.tasks(origin_conversation_id) where origin_conversation_id is not null;
create unique index tasks_workspace_create_request_uidx on public.tasks(workspace_id,create_request_id) where create_request_id is not null;

comment on column public.tasks.due_date is 'Date-only task deadline. Legacy due_at is preserved independently; never convert implicitly.';
comment on column public.tasks.description is 'Task description, limited to 4000 Unicode code points.';
comment on column public.tasks.version is 'Optimistic concurrency token. Each successful logical task update advances it exactly once.';
comment on column public.tasks.create_request_id is 'Opaque idempotency key for secure task creation.';
comment on column public.tasks.source_document_id is 'Optional private document reference; file content and title are not copied.';
comment on column public.tasks.origin_conversation_id is 'Optional owner-authorized source conversation reference.';

alter table public.workspace_import_batches add column if not exists manifest_entries jsonb, add column if not exists manifest_protocol text, add column if not exists manifest_violation boolean not null default false;
alter table public.workspace_import_items add column if not exists target_version integer;
do $ledger_constraints$
begin
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_batches'::regclass and conname='workspace_import_batches_task_manifest_check') then
    alter table public.workspace_import_batches add constraint workspace_import_batches_task_manifest_check
      check((manifest_protocol is null and manifest_entries is null) or
        (manifest_protocol='aiask-task-manifest-v1' and pg_catalog.jsonb_typeof(manifest_entries)='array')) not valid;
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint where conrelid='public.workspace_import_items'::regclass and conname='workspace_import_items_target_version_check') then
    alter table public.workspace_import_items add constraint workspace_import_items_target_version_check check(target_version is null or target_version>=1) not valid;
  end if;
end;
$ledger_constraints$;
alter table public.workspace_import_batches validate constraint workspace_import_batches_task_manifest_check;
alter table public.workspace_import_items validate constraint workspace_import_items_target_version_check;

create function public.set_task_updated_at()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if old.version>=2147483647 then raise exception using errcode='22003',message='task_version_exhausted'; end if;
  new.updated_at:=pg_catalog.clock_timestamp();
  new.version:=old.version+1;
  return new;
end;
$function$;
create trigger set_task_updated_at before update on public.tasks for each row execute function public.set_task_updated_at();

create function public.task_current_personal_workspace()
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_user_id uuid:=(select auth.uid()); v_workspace_id uuid;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  select w.id into v_workspace_id from public.workspaces w
  join public.workspace_members m on m.workspace_id=w.id and m.user_id=v_user_id and m.role='owner'
  where w.owner_id=v_user_id and w.kind='personal';
  if v_workspace_id is null then raise exception using errcode='42501',message='task_personal_workspace_unavailable'; end if;
  return v_workspace_id;
end;
$function$;

create function public.task_assert_reference_ownership(p_workspace_id uuid,p_user_id uuid,p_idea_id uuid,p_document_id uuid,p_conversation_id uuid)
returns void language plpgsql security definer set search_path=''
as $function$
begin
  if p_idea_id is not null and not exists(select 1 from public.ideas i where i.id=p_idea_id and i.workspace_id=p_workspace_id)
     or p_document_id is not null and not exists(select 1 from public.documents d where d.id=p_document_id and d.user_id=p_user_id)
     or p_conversation_id is not null and not exists(select 1 from public.ai_conversations c where c.id=p_conversation_id and c.user_id=p_user_id) then
    raise exception using errcode='42501',message='task_reference_not_authorized';
  end if;
end;
$function$;

-- Strict input parser. The RPC accepts only task fields, never owner/workspace/id/version.
create function public.task_parse_write_payload(p_payload jsonb,p_partial boolean)
returns public.tasks language plpgsql security definer set search_path=''
as $function$
declare
  v_task public.tasks%rowtype; v_key text; v_type text; v_key_count integer;
  v_allowed constant text[]:=array['title','description','status','priority','due_date','remind_at','reminded_at','reminder_pending','completed_at','idea_id','source_document_id','origin_conversation_id'];
begin
  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode='22023',message='task_invalid_input';
  end if;
  select count(*) into v_key_count from pg_catalog.jsonb_object_keys(p_payload);
  if v_key_count=0 or (not p_partial and
      (v_key_count<>pg_catalog.array_length(v_allowed,1) or not(p_payload ?& v_allowed))) then
    raise exception using errcode='22023',message='task_invalid_input';
  end if;
  for v_key in select k from pg_catalog.jsonb_object_keys(p_payload) as keys(k) loop
    if v_key<>all(v_allowed) then raise exception using errcode='22023',message='task_invalid_input'; end if;
    v_type:=pg_catalog.jsonb_typeof(p_payload->v_key);
    if v_key in ('title','description','status','priority') and v_type is distinct from 'string' then
      raise exception using errcode='22023',message='task_invalid_input';
    elsif v_key='reminder_pending' and v_type not in ('boolean','null') then
      raise exception using errcode='22023',message='task_invalid_input';
    elsif v_key in ('due_date','remind_at','reminded_at','completed_at','idea_id','source_document_id','origin_conversation_id')
      and v_type not in ('string','null') then
      raise exception using errcode='22023',message='task_invalid_input';
    end if;
  end loop;
  if p_payload ? 'due_date' and pg_catalog.jsonb_typeof(p_payload->'due_date')='string'
     and (p_payload->>'due_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode='22023',message='task_invalid_input';
  end if;
  if exists(select 1 from unnest(array[p_payload->>'remind_at',p_payload->>'reminded_at',p_payload->>'completed_at']) x(value)
    where value is not null and value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$')
     or exists(select 1 from unnest(array[p_payload->>'idea_id',p_payload->>'source_document_id',p_payload->>'origin_conversation_id']) x(value)
    where value is not null and value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then
    raise exception using errcode='22023',message='task_invalid_input';
  end if;
  begin
    select * into v_task from pg_catalog.jsonb_populate_record(null::public.tasks,p_payload);
  exception when others then raise exception using errcode='22023',message='task_invalid_input';
  end;
  if p_payload ? 'title' and (v_task.title is null or char_length(btrim(v_task.title,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) not between 1 and 240)
     or p_payload ? 'description' and (v_task.description is null or char_length(v_task.description)>4000)
     or p_payload ? 'status' and v_task.status not in ('open','done')
     or p_payload ? 'priority' and v_task.priority not in ('urgent','attention','onTrack') then
    raise exception using errcode='22023',message='task_invalid_input';
  end if;
  return v_task;
end;
$function$;

create function public.create_personal_task(p_request_id uuid,p_task jsonb)
returns setof public.tasks language plpgsql security definer set search_path=''
as $function$
declare v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_input public.tasks%rowtype; v_saved public.tasks%rowtype;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_request_id is null then raise exception using errcode='22023',message='task_invalid_input'; end if;
  v_workspace_id:=public.task_current_personal_workspace();
  v_input:=public.task_parse_write_payload(p_task,false);
  perform public.task_assert_reference_ownership(v_workspace_id,v_user_id,v_input.idea_id,v_input.source_document_id,v_input.origin_conversation_id);
  insert into public.tasks(workspace_id,idea_id,title,description,due_date,remind_at,reminded_at,reminder_pending,status,priority,completed_at,source_document_id,origin_conversation_id,create_request_id)
  values(v_workspace_id,v_input.idea_id,v_input.title,v_input.description,v_input.due_date,v_input.remind_at,v_input.reminded_at,v_input.reminder_pending,v_input.status,v_input.priority,v_input.completed_at,v_input.source_document_id,v_input.origin_conversation_id,p_request_id)
  on conflict(workspace_id,create_request_id) where create_request_id is not null do nothing returning * into v_saved;
  if not found then
    select * into v_saved from public.tasks where workspace_id=v_workspace_id and create_request_id=p_request_id for update;
    if not found or v_saved.idea_id is distinct from v_input.idea_id or v_saved.title is distinct from v_input.title
      or v_saved.description is distinct from v_input.description or v_saved.due_date is distinct from v_input.due_date
      or v_saved.remind_at is distinct from v_input.remind_at or v_saved.reminded_at is distinct from v_input.reminded_at
      or v_saved.reminder_pending is distinct from v_input.reminder_pending or v_saved.status is distinct from v_input.status
      or v_saved.priority is distinct from v_input.priority or v_saved.completed_at is distinct from v_input.completed_at
      or v_saved.source_document_id is distinct from v_input.source_document_id or v_saved.origin_conversation_id is distinct from v_input.origin_conversation_id then
      raise exception using errcode='23505',message='task_idempotency_conflict';
    end if;
  end if;
  return next v_saved;
end;
$function$;

create function public.update_personal_task(p_task_id uuid,p_expected_version integer,p_changes jsonb)
returns setof public.tasks language plpgsql security definer set search_path=''
as $function$
declare
  v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_patch public.tasks%rowtype;
  v_current public.tasks%rowtype; v_saved public.tasks%rowtype;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_task_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='task_invalid_input'; end if;
  v_workspace_id:=public.task_current_personal_workspace();
  v_patch:=public.task_parse_write_payload(p_changes,true);
  select * into v_current from public.tasks where id=p_task_id and workspace_id=v_workspace_id for update;
  if not found or v_current.version<>p_expected_version then raise exception using errcode='40001',message='task_not_found_or_version_conflict'; end if;
  perform public.task_assert_reference_ownership(v_workspace_id,v_user_id,
    case when p_changes?'idea_id' then v_patch.idea_id else v_current.idea_id end,
    case when p_changes?'source_document_id' then v_patch.source_document_id else v_current.source_document_id end,
    case when p_changes?'origin_conversation_id' then v_patch.origin_conversation_id else v_current.origin_conversation_id end);
  update public.tasks t set
    idea_id=case when p_changes?'idea_id' then v_patch.idea_id else t.idea_id end,
    title=case when p_changes?'title' then v_patch.title else t.title end,
    description=case when p_changes?'description' then v_patch.description else t.description end,
    due_date=case when p_changes?'due_date' then v_patch.due_date else t.due_date end,
    remind_at=case when p_changes?'remind_at' then v_patch.remind_at else t.remind_at end,
    reminded_at=case when p_changes?'reminded_at' then v_patch.reminded_at else t.reminded_at end,
    reminder_pending=case when p_changes?'reminder_pending' then v_patch.reminder_pending else t.reminder_pending end,
    status=case when p_changes?'status' then v_patch.status else t.status end,
    priority=case when p_changes?'priority' then v_patch.priority else t.priority end,
    completed_at=case when p_changes?'completed_at' then v_patch.completed_at else t.completed_at end,
    source_document_id=case when p_changes?'source_document_id' then v_patch.source_document_id else t.source_document_id end,
    origin_conversation_id=case when p_changes?'origin_conversation_id' then v_patch.origin_conversation_id else t.origin_conversation_id end
  where t.id=p_task_id and t.workspace_id=v_workspace_id and t.version=p_expected_version returning t.* into v_saved;
  if not found then raise exception using errcode='40001',message='task_not_found_or_version_conflict'; end if;
  return next v_saved;
end;
$function$;

create function public.delete_personal_task(p_task_id uuid,p_expected_version integer)
returns table(task_id uuid,deleted boolean,deleted_version integer)
language plpgsql security definer set search_path=''
as $function$
declare v_workspace_id uuid; v_task_id uuid; v_version integer;
begin
  if (select auth.uid()) is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_task_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='task_invalid_input'; end if;
  v_workspace_id:=public.task_current_personal_workspace();
  delete from public.tasks t where t.id=p_task_id and t.workspace_id=v_workspace_id and t.version=p_expected_version returning t.id,t.version into v_task_id,v_version;
  if not found then raise exception using errcode='40001',message='task_not_found_or_version_conflict'; end if;
  return query select v_task_id,true,v_version;
end;
$function$;

-- Manifest protocol is mirrored in contracts.ts: UTF-8 byte sorting, then
-- byteLength:sourceRecordId:lowercasePayloadHash<LF>, prefixed by source/schema.
create function public.task_manifest_entry_hash(p_entries jsonb,p_source_record_id text)
returns text language sql immutable security definer set search_path=''
as $function$
  select e.value->>'payloadHash' from pg_catalog.jsonb_array_elements(p_entries) as e(value)
  where e.value->>'sourceRecordId'=p_source_record_id limit 1
$function$;

create function public.start_task_import_batch(p_manifest_entries jsonb,p_source_schema_version integer,p_confirmed boolean)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare
  v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_entries jsonb;
  v_body text; v_hash text; v_batch_id uuid; v_stored jsonb; v_protocol text;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_confirmed is not true then raise exception using errcode='42501',message='task_import_confirmation_required'; end if;
  if p_source_schema_version is distinct from 1 or p_manifest_entries is null
     or pg_catalog.jsonb_typeof(p_manifest_entries) is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_manifest_entries)>5000
     or pg_catalog.pg_column_size(p_manifest_entries)>2097152 then
    raise exception using errcode='22023',message='task_manifest_invalid';
  end if;
  if exists(select 1 from pg_catalog.jsonb_array_elements(p_manifest_entries) as e(value)
    where case when pg_catalog.jsonb_typeof(e.value) is distinct from 'object' then true
      else (select count(*) from pg_catalog.jsonb_object_keys(e.value))<>2
        or pg_catalog.jsonb_typeof(e.value->'sourceRecordId') is distinct from 'string'
        or pg_catalog.jsonb_typeof(e.value->'payloadHash') is distinct from 'string'
        or char_length(btrim(e.value->>'sourceRecordId')) not between 1 and 200
        or (e.value->>'payloadHash') !~ '^[0-9a-f]{64}$' end) then
    raise exception using errcode='22023',message='task_manifest_invalid';
  end if;
  if (select count(*)<>count(distinct ((e.value->>'sourceRecordId') collate "C"))
      from pg_catalog.jsonb_array_elements(p_manifest_entries) as e(value)) then
    raise exception using errcode='22023',message='task_manifest_duplicate_source_id';
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'sourceRecordId',e.value->>'sourceRecordId','payloadHash',e.value->>'payloadHash')
      order by (e.value->>'sourceRecordId') collate "C"),'[]'::jsonb) into v_entries
  from pg_catalog.jsonb_array_elements(p_manifest_entries) as e(value);
  select coalesce(pg_catalog.string_agg(pg_catalog.octet_length(e.value->>'sourceRecordId')::text||':'||(e.value->>'sourceRecordId')||':'||(e.value->>'payloadHash')||E'\n',''
      order by (e.value->>'sourceRecordId') collate "C"),'') into v_body
  from pg_catalog.jsonb_array_elements(v_entries) as e(value);
  v_hash:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('aiask-planner'||E'\n'||'1'||E'\n'||v_body,'UTF8')),'hex');
  v_workspace_id:=public.task_current_personal_workspace();
  insert into public.workspace_import_batches(workspace_id,initiated_by,source,source_schema_version,manifest_hash,manifest_entries,manifest_protocol,status)
  values(v_workspace_id,v_user_id,'browser_local_storage',1,v_hash,v_entries,'aiask-task-manifest-v1','importing')
  on conflict(workspace_id,source,manifest_hash) where manifest_hash is not null
  do update set manifest_violation=false,status=case when public.workspace_import_batches.status='completed' then 'completed' else 'importing' end,
    updated_at=pg_catalog.transaction_timestamp()
  where public.workspace_import_batches.initiated_by=v_user_id
  returning id,manifest_entries,manifest_protocol into v_batch_id,v_stored,v_protocol;
  if v_batch_id is null then raise exception using errcode='42501',message='task_import_manifest_not_authorized'; end if;
  if v_protocol is distinct from 'aiask-task-manifest-v1' or v_stored is distinct from v_entries then
    raise exception using errcode='23505',message='task_manifest_hash_collision';
  end if;
  return v_batch_id;
end;
$function$;

create function public.import_local_task(p_batch_id uuid,p_source_record_id text,p_payload_hash text,p_canonical_payload text)
returns table(target_id uuid,already_imported boolean,needs_review boolean,error_code text)
language plpgsql security definer set search_path=''
as $function$
declare
  v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_batch public.workspace_import_batches%rowtype;
  v_expected text; v_actual text; v_payload jsonb; v_canonical text; v_existing public.workspace_import_items%rowtype;
  v_input public.tasks%rowtype; v_saved public.tasks%rowtype; v_error text;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_batch_id is null or p_source_record_id is null or char_length(btrim(p_source_record_id)) not between 1 and 200
     or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$'
     or p_canonical_payload is null or pg_catalog.octet_length(p_canonical_payload)>32768 then
    raise exception using errcode='22023',message='task_import_envelope_invalid';
  end if;
  v_workspace_id:=public.task_current_personal_workspace();
  select * into v_batch from public.workspace_import_batches b
  where b.id=p_batch_id and b.workspace_id=v_workspace_id and b.initiated_by=v_user_id
    and b.source='browser_local_storage' and b.manifest_protocol='aiask-task-manifest-v1'
    and b.manifest_entries is not null and b.status in ('importing','partial','completed') for update;
  if not found then raise exception using errcode='42501',message='task_import_batch_not_authorized'; end if;
  v_expected:=public.task_manifest_entry_hash(v_batch.manifest_entries,p_source_record_id);
  if v_expected is null then
    update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
    return query select null::uuid,false,true,'manifest_record_unexpected'::text; return;
  end if;

  insert into public.workspace_import_items(workspace_id,batch_id,source_key,source_record_id,record_type,payload_hash,status)
  values(v_workspace_id,p_batch_id,'aiask-planner',p_source_record_id,'task',v_expected,'pending')
  on conflict(workspace_id,source_key,record_type,source_record_id) do nothing;
  select * into v_existing from public.workspace_import_items i
  where i.workspace_id=v_workspace_id and i.source_key='aiask-planner' and i.record_type='task'
    and i.source_record_id=p_source_record_id for update;

  begin v_payload:=p_canonical_payload::jsonb; exception when others then v_payload:=null; end;
  if v_payload is null or pg_catalog.jsonb_typeof(v_payload) is distinct from 'object' then
    v_error:='canonical_payload_invalid';
  elsif (select count(*) from pg_catalog.jsonb_object_keys(v_payload))<>16
     or not(v_payload ?& array['sourceKey','schemaVersion','title','description','status','priority','dueDate','remindAt','remindedAt','reminderPending','completedAt','createdAt','updatedAt','ideaId','sourceDocumentId','originConversationId'])
     or exists(select 1 from pg_catalog.jsonb_object_keys(v_payload) as k(key)
       where k.key<>all(array['sourceKey','schemaVersion','title','description','status','priority','dueDate','remindAt','remindedAt','reminderPending','completedAt','createdAt','updatedAt','ideaId','sourceDocumentId','originConversationId']::text[])) then
    v_error:='canonical_payload_invalid';
  else
    v_canonical:='{"sourceKey":'||(v_payload->'sourceKey')::text||
      ',"schemaVersion":'||(v_payload->'schemaVersion')::text||',"title":'||(v_payload->'title')::text||
      ',"description":'||(v_payload->'description')::text||',"status":'||(v_payload->'status')::text||
      ',"priority":'||(v_payload->'priority')::text||',"dueDate":'||coalesce((v_payload->'dueDate')::text,'null')||
      ',"remindAt":'||coalesce((v_payload->'remindAt')::text,'null')||',"remindedAt":'||coalesce((v_payload->'remindedAt')::text,'null')||
      ',"reminderPending":'||coalesce((v_payload->'reminderPending')::text,'null')||',"completedAt":'||coalesce((v_payload->'completedAt')::text,'null')||
      ',"createdAt":'||coalesce((v_payload->'createdAt')::text,'null')||',"updatedAt":'||coalesce((v_payload->'updatedAt')::text,'null')||
      ',"ideaId":'||coalesce((v_payload->'ideaId')::text,'null')||',"sourceDocumentId":'||coalesce((v_payload->'sourceDocumentId')::text,'null')||
      ',"originConversationId":'||coalesce((v_payload->'originConversationId')::text,'null')||'}';
    v_actual:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_canonical_payload,'UTF8')),'hex');
    if p_canonical_payload is distinct from v_canonical or v_payload->>'sourceKey' is distinct from 'aiask-planner'
       or v_payload->>'schemaVersion' is distinct from '1' or v_actual is distinct from p_payload_hash
       or p_payload_hash is distinct from v_expected then v_error:='manifest_payload_mismatch'; end if;
  end if;

  if v_error is null then
    begin
      v_input:=public.task_parse_write_payload(pg_catalog.jsonb_build_object(
        'title',v_payload->'title','description',v_payload->'description','status',v_payload->'status','priority',v_payload->'priority',
        'due_date',v_payload->'dueDate','remind_at',v_payload->'remindAt','reminded_at',v_payload->'remindedAt',
        'reminder_pending',v_payload->'reminderPending','completed_at',v_payload->'completedAt','idea_id',v_payload->'ideaId',
        'source_document_id',v_payload->'sourceDocumentId','origin_conversation_id',v_payload->'originConversationId'),false);
      if pg_catalog.jsonb_typeof(v_payload->'createdAt') not in ('string','null')
         or pg_catalog.jsonb_typeof(v_payload->'updatedAt') not in ('string','null')
         or (v_payload->>'createdAt') is not null and (v_payload->>'createdAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
         or (v_payload->>'updatedAt') is not null and (v_payload->>'updatedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
        v_error:='task_import_payload_invalid';
      else
        begin
          v_input.created_at:=coalesce((v_payload->>'createdAt')::timestamptz,pg_catalog.transaction_timestamp());
          v_input.updated_at:=coalesce((v_payload->>'updatedAt')::timestamptz,v_input.created_at);
        exception when others then v_error:='task_import_payload_invalid'; end;
      end if;
    exception when sqlstate '22023' then v_error:='task_import_payload_invalid'; end;
  end if;
  if v_error is null then
    begin perform public.task_assert_reference_ownership(v_workspace_id,v_user_id,v_input.idea_id,v_input.source_document_id,v_input.origin_conversation_id);
    exception when sqlstate '42501' then v_error:='task_reference_not_authorized'; end;
  end if;

  if v_existing.status='imported' then
    if v_existing.payload_hash is distinct from v_expected or v_existing.target_id is null or v_error is not null then
      v_error:=coalesce(v_error,'source_payload_changed');
    else
      select * into v_saved from public.tasks t where t.id=v_existing.target_id and t.workspace_id=v_workspace_id for update;
      if not found then v_error:='import_target_deleted';
      elsif v_saved.version is distinct from v_existing.target_version or v_saved.title is distinct from v_input.title
        or v_saved.description is distinct from v_input.description or v_saved.status is distinct from v_input.status
        or v_saved.priority is distinct from v_input.priority or v_saved.due_date is distinct from v_input.due_date
        or v_saved.remind_at is distinct from v_input.remind_at or v_saved.reminded_at is distinct from v_input.reminded_at
        or v_saved.reminder_pending is distinct from v_input.reminder_pending or v_saved.completed_at is distinct from v_input.completed_at
        or v_saved.due_at is not null or v_saved.create_request_id is not null or v_saved.idea_id is distinct from v_input.idea_id or v_saved.source_document_id is distinct from v_input.source_document_id
        or v_saved.origin_conversation_id is distinct from v_input.origin_conversation_id
        or v_saved.created_at is distinct from v_input.created_at or v_saved.updated_at is distinct from v_input.updated_at then
        v_error:='import_target_changed';
      else
        update public.workspace_import_items set batch_id=p_batch_id,updated_at=pg_catalog.transaction_timestamp() where id=v_existing.id;
        return query select v_existing.target_id,true,false,null::text; return;
      end if;
    end if;
  elsif v_existing.status in ('needs_review','skipped') then
    return query select v_existing.target_id,false,true,coalesce(v_existing.last_error_code,'needs_review'); return;
  elsif v_existing.payload_hash is not null and v_existing.payload_hash is distinct from v_expected then
    v_error:='source_payload_changed';
  end if;

  if v_error is not null then
    update public.workspace_import_items set batch_id=p_batch_id,status='needs_review',last_error_code=v_error,updated_at=pg_catalog.transaction_timestamp() where id=v_existing.id;
    update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
    return query select v_existing.target_id,false,true,v_error; return;
  end if;
  if v_batch.status='completed' then
    update public.workspace_import_items set batch_id=p_batch_id,status='needs_review',
      last_error_code='completed_batch_missing_record',updated_at=pg_catalog.transaction_timestamp()
      where id=v_existing.id;
    update public.workspace_import_batches set manifest_violation=true,status='partial',
      updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
    return query select v_existing.target_id,false,true,'completed_batch_missing_record'::text; return;
  end if;

  begin
    insert into public.tasks(workspace_id,idea_id,title,description,due_date,remind_at,reminded_at,reminder_pending,status,priority,completed_at,source_document_id,origin_conversation_id,created_at,updated_at,version)
    values(v_workspace_id,v_input.idea_id,v_input.title,v_input.description,v_input.due_date,v_input.remind_at,v_input.reminded_at,
      v_input.reminder_pending,v_input.status,v_input.priority,v_input.completed_at,v_input.source_document_id,v_input.origin_conversation_id,
      v_input.created_at,v_input.updated_at,1) returning * into v_saved;
  exception when foreign_key_violation or check_violation then v_error:='task_constraints_rejected'; end;
  if v_error is not null then
    update public.workspace_import_items set batch_id=p_batch_id,status='needs_review',last_error_code=v_error,updated_at=pg_catalog.transaction_timestamp() where id=v_existing.id;
    update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
    return query select null::uuid,false,true,v_error; return;
  end if;
  update public.workspace_import_items set batch_id=p_batch_id,target_id=v_saved.id,target_version=v_saved.version,payload_hash=v_expected,
    status='imported',last_error_code=null,imported_at=pg_catalog.transaction_timestamp(),updated_at=pg_catalog.transaction_timestamp()
    where id=v_existing.id;
  update public.workspace_import_batches set status='importing',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
  return query select v_saved.id,false,false,null::text;
end;
$function$;

create function public.mark_local_task_import_failed(p_batch_id uuid,p_source_record_id text,p_payload_hash text,p_error_code text)
returns void language plpgsql security definer set search_path=''
as $function$
declare v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_batch public.workspace_import_batches%rowtype;
  v_expected text; v_existing public.workspace_import_items%rowtype;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  if p_batch_id is null or p_source_record_id is null or char_length(btrim(p_source_record_id)) not between 1 and 200
    or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$'
    or p_error_code is null or p_error_code not in ('import_failed','verification_failed') then raise exception using errcode='22023',message='task_import_envelope_invalid'; end if;
  v_workspace_id:=public.task_current_personal_workspace();
  select * into v_batch from public.workspace_import_batches b where b.id=p_batch_id and b.workspace_id=v_workspace_id
    and b.initiated_by=v_user_id and b.source='browser_local_storage' and b.manifest_protocol='aiask-task-manifest-v1'
    and b.status in ('importing','partial') for update;
  if not found then raise exception using errcode='42501',message='task_import_batch_not_authorized'; end if;
  v_expected:=public.task_manifest_entry_hash(v_batch.manifest_entries,p_source_record_id);
  if v_expected is null or v_expected<>p_payload_hash then raise exception using errcode='22023',message='task_manifest_payload_mismatch'; end if;
  insert into public.workspace_import_items(workspace_id,batch_id,source_key,source_record_id,record_type,payload_hash,status,last_error_code)
    values(v_workspace_id,p_batch_id,'aiask-planner',p_source_record_id,'task',v_expected,'failed',p_error_code)
    on conflict(workspace_id,source_key,record_type,source_record_id) do nothing;
  select * into v_existing from public.workspace_import_items where workspace_id=v_workspace_id and source_key='aiask-planner'
    and record_type='task' and source_record_id=p_source_record_id for update;
  if v_existing.status='imported' and p_error_code='verification_failed' then
    update public.workspace_import_items set batch_id=p_batch_id,status='needs_review',last_error_code=p_error_code,updated_at=pg_catalog.transaction_timestamp() where id=v_existing.id;
  elsif v_existing.status<>'imported' then
    update public.workspace_import_items set batch_id=p_batch_id,payload_hash=v_expected,status='failed',last_error_code=p_error_code,updated_at=pg_catalog.transaction_timestamp() where id=v_existing.id;
  end if;
  update public.workspace_import_batches set status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
end;
$function$;

create function public.finish_task_import_batch(p_batch_id uuid)
returns text language plpgsql security definer set search_path=''
as $function$
declare v_user_id uuid:=(select auth.uid()); v_workspace_id uuid; v_batch public.workspace_import_batches%rowtype;
  v_expected integer; v_items integer; v_valid integer; v_status text;
begin
  if v_user_id is null then raise exception using errcode='28000',message='task_auth_required'; end if;
  v_workspace_id:=public.task_current_personal_workspace();
  select * into v_batch from public.workspace_import_batches b where b.id=p_batch_id and b.workspace_id=v_workspace_id
    and b.initiated_by=v_user_id and b.source='browser_local_storage' and b.manifest_protocol='aiask-task-manifest-v1' for update;
  if not found then raise exception using errcode='42501',message='task_import_batch_not_authorized'; end if;
  v_expected:=pg_catalog.jsonb_array_length(v_batch.manifest_entries);
  select count(*) into v_items from public.workspace_import_items i where i.batch_id=p_batch_id and i.workspace_id=v_workspace_id
    and i.source_key='aiask-planner' and i.record_type='task';
  select count(*) into v_valid from pg_catalog.jsonb_array_elements(v_batch.manifest_entries) e(value)
    join public.workspace_import_items i on i.batch_id=p_batch_id and i.workspace_id=v_workspace_id
      and i.source_key='aiask-planner' and i.record_type='task' and i.source_record_id=e.value->>'sourceRecordId'
      and i.payload_hash=e.value->>'payloadHash' and i.status='imported' and i.target_id is not null and i.target_version is not null
    join public.tasks t on t.id=i.target_id and t.workspace_id=v_workspace_id and t.version=i.target_version;
  if v_items=v_expected and v_valid=v_expected and not v_batch.manifest_violation then v_status:='completed'; else v_status:='partial'; end if;
  update public.workspace_import_batches set status=v_status,updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
  return v_status;
end;
$function$;

-- Revoke table-level and column-level mutation privileges, including inherited
-- grants. RLS stays enabled; authenticated SELECT is retained.
revoke all privileges on table public.tasks from public,anon,authenticated;
grant select on table public.tasks to authenticated;
do $privileges$
declare v_cols text; v_priv text; v_col record;
begin
  select pg_catalog.string_agg(pg_catalog.format('%I',attname),',') into v_cols
  from pg_catalog.pg_attribute where attrelid='public.tasks'::regclass and attnum>0 and not attisdropped;
  foreach v_priv in array array['select','insert','update','references'] loop
    execute pg_catalog.format('revoke %s (%s) on table public.tasks from public,anon,authenticated',v_priv,v_cols);
  end loop;
  if pg_catalog.has_table_privilege('authenticated','public.tasks','insert')
    or pg_catalog.has_table_privilege('authenticated','public.tasks','update')
    or pg_catalog.has_table_privilege('authenticated','public.tasks','delete')
    or pg_catalog.has_table_privilege('authenticated','public.tasks','truncate')
    or pg_catalog.has_table_privilege('anon','public.tasks','insert')
    or pg_catalog.has_table_privilege('anon','public.tasks','update')
    or pg_catalog.has_table_privilege('anon','public.tasks','delete')
    or pg_catalog.has_table_privilege('anon','public.tasks','truncate')
    or pg_catalog.has_table_privilege('authenticated','public.tasks','references')
    or pg_catalog.has_table_privilege('authenticated','public.tasks','trigger')
    or pg_catalog.has_table_privilege('anon','public.tasks','references')
    or pg_catalog.has_table_privilege('anon','public.tasks','trigger')
    or pg_catalog.has_table_privilege('anon','public.tasks','select')
    or not pg_catalog.has_table_privilege('authenticated','public.tasks','select') then
    raise exception 'task_effective_privilege_precondition_failed';
  end if;
  for v_col in select attname from pg_catalog.pg_attribute where attrelid='public.tasks'::regclass and attnum>0 and not attisdropped loop
    if pg_catalog.has_column_privilege('anon','public.tasks',v_col.attname,'select')
      or pg_catalog.has_column_privilege('authenticated','public.tasks',v_col.attname,'insert')
      or pg_catalog.has_column_privilege('authenticated','public.tasks',v_col.attname,'update')
      or pg_catalog.has_column_privilege('anon','public.tasks',v_col.attname,'insert')
      or pg_catalog.has_column_privilege('anon','public.tasks',v_col.attname,'update')
      or pg_catalog.has_column_privilege('authenticated','public.tasks',v_col.attname,'references')
      or pg_catalog.has_column_privilege('anon','public.tasks',v_col.attname,'references') then
      raise exception 'task_effective_column_privilege_precondition_failed';
    end if;
  end loop;
end;
$privileges$;

revoke all on function public.set_task_updated_at() from public,anon,authenticated;
revoke all on function public.task_current_personal_workspace() from public,anon,authenticated;
revoke all on function public.task_assert_reference_ownership(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.task_parse_write_payload(jsonb,boolean) from public,anon,authenticated;
revoke all on function public.task_manifest_entry_hash(jsonb,text) from public,anon,authenticated;
revoke all on function public.create_personal_task(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.update_personal_task(uuid,integer,jsonb) from public,anon,authenticated;
revoke all on function public.delete_personal_task(uuid,integer) from public,anon,authenticated;
revoke all on function public.start_task_import_batch(jsonb,integer,boolean) from public,anon,authenticated;
revoke all on function public.import_local_task(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.mark_local_task_import_failed(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.finish_task_import_batch(uuid) from public,anon,authenticated;
grant execute on function public.create_personal_task(uuid,jsonb) to authenticated;
grant execute on function public.update_personal_task(uuid,integer,jsonb) to authenticated;
grant execute on function public.delete_personal_task(uuid,integer) to authenticated;
grant execute on function public.start_task_import_batch(jsonb,integer,boolean) to authenticated;
grant execute on function public.import_local_task(uuid,text,text,text) to authenticated;
grant execute on function public.mark_local_task_import_failed(uuid,text,text,text) to authenticated;
grant execute on function public.finish_task_import_batch(uuid) to authenticated;

-- Validate effective function privileges, including inherited role grants.
do $function_privileges$
begin
  if exists (
    select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=any(array[
      'set_task_updated_at','task_current_personal_workspace','task_assert_reference_ownership',
      'task_parse_write_payload','task_manifest_entry_hash','create_personal_task','update_personal_task',
      'delete_personal_task','start_task_import_batch','import_local_task',
      'mark_local_task_import_failed','finish_task_import_batch'])
      and (pg_catalog.has_function_privilege('anon',p.oid,'execute')
        or exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
          where acl.grantee=0 and acl.privilege_type='EXECUTE'))
  ) then raise exception 'task_anon_or_public_function_execute_precondition_failed'; end if;

  if exists (
    select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=any(array[
      'set_task_updated_at','task_current_personal_workspace','task_assert_reference_ownership',
      'task_parse_write_payload','task_manifest_entry_hash'])
      and pg_catalog.has_function_privilege('authenticated',p.oid,'execute')
  ) then raise exception 'task_helper_function_execute_precondition_failed'; end if;

  if exists (
    select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=any(array[
      'create_personal_task','update_personal_task','delete_personal_task','start_task_import_batch',
      'import_local_task','mark_local_task_import_failed','finish_task_import_batch'])
      and not pg_catalog.has_function_privilege('authenticated',p.oid,'execute')
  ) then raise exception 'task_authenticated_function_execute_precondition_failed'; end if;
end;
$function_privileges$;
