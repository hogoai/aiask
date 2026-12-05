-- DRAFT ONLY — do not apply without separate deployment approval.
-- Apply after the existing 0001-0006 chain, the preserved
-- 20261201113401_tasks_cloud_persistence.sql draft, and the Office migration.
-- The earlier task draft already adds description/updated_at/source references;
-- 0003 already adds due_date and reminder columns. This migration adds bounded
-- task titles, optimistic versions, and user-confirmed task import RPCs only.
-- Calendar rows and reminders remain browser-local; this does not schedule or
-- execute reminders and never reads browser storage automatically.

do $$
begin
  if to_regclass('public.tasks') is null
     or to_regclass('public.workspaces') is null
     or to_regclass('public.workspace_members') is null
     or to_regclass('public.workspace_import_batches') is null
     or to_regclass('public.workspace_import_items') is null
     or to_regclass('public.documents') is null
     or to_regclass('public.ai_conversations') is null then
    raise exception 'Task import requires migrations 0001-0006 and the reviewed task/document migrations.';
  end if;

  if to_regclass('public.workspace_import_batches_manifest_key') is null then
    raise exception 'Task import requires the manifest index from 0006.';
  end if;

  if to_regprocedure('pg_catalog.sha256(bytea)') is null then
    raise exception 'Task import requires PostgreSQL SHA-256 support for payload verification.';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'due_date' and data_type = 'date'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'remind_at' and data_type = 'timestamp with time zone'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'reminded_at' and data_type = 'timestamp with time zone'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'reminder_pending' and data_type = 'boolean'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'description'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'updated_at'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'source_document_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks'
      and column_name = 'origin_conversation_id'
  ) then
    raise exception 'Task import prerequisites are incomplete; inspect the DEV schema before deployment.';
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_class c
    where c.oid = 'public.tasks'::regclass and c.relrowsecurity
  ) or not exists (
    select 1 from pg_class c
    where c.oid = 'public.workspace_import_batches'::regclass and c.relrowsecurity
  ) or not exists (
    select 1 from pg_class c
    where c.oid = 'public.workspace_import_items'::regclass and c.relrowsecurity
  ) or not exists (
    select 1 from pg_class c
    where c.oid = 'public.documents'::regclass and c.relrowsecurity
  ) or not exists (
    select 1 from pg_class c
    where c.oid = 'public.ai_conversations'::regclass and c.relrowsecurity
  ) then
    raise exception 'Task persistence requires RLS to remain enabled on tasks, import ledgers, documents, and conversations.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tasks'::regclass and conname = 'tasks_description_length_check'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tasks'::regclass and conname = 'tasks_source_document_id_fkey'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tasks'::regclass and conname = 'tasks_origin_conversation_id_fkey'
  ) then
    raise exception 'Task persistence requires the reviewed description and source-reference constraints.';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'tasks'
      and policyname = 'Members can create workspace tasks' and cmd = 'INSERT'
      and position('source_document_id' in coalesce(with_check, '')) > 0
      and position('origin_conversation_id' in coalesce(with_check, '')) > 0
  ) or not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'tasks'
      and policyname = 'Members can update workspace tasks' and cmd = 'UPDATE'
      and position('source_document_id' in coalesce(with_check, '')) > 0
      and position('origin_conversation_id' in coalesce(with_check, '')) > 0
  ) then
    raise exception 'Task persistence requires the reviewed owner-scoped task source policies.';
  end if;
end;
$$;
-- Keep task Idea links within the task's Workspace. The earlier task draft
-- scopes private document and conversation references to the signed-in user;
-- this also prevents cross-Workspace Idea references for multi-Workspace users.
alter policy "Members can create workspace tasks" on public.tasks
  to authenticated
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = tasks.workspace_id and m.user_id = (select auth.uid())
    )
    and (
      tasks.idea_id is null
      or exists (
        select 1 from public.ideas i
        where i.id = tasks.idea_id and i.workspace_id = tasks.workspace_id
      )
    )
    and (
      tasks.source_document_id is null
      or exists (
        select 1 from public.documents d
        where d.id = tasks.source_document_id and d.user_id = (select auth.uid())
      )
    )
    and (
      tasks.origin_conversation_id is null
      or exists (
        select 1 from public.ai_conversations c
        where c.id = tasks.origin_conversation_id and c.user_id = (select auth.uid())
      )
    )
  );

alter policy "Members can update workspace tasks" on public.tasks
  to authenticated
  using (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = tasks.workspace_id and m.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = tasks.workspace_id and m.user_id = (select auth.uid())
    )
    and (
      tasks.idea_id is null
      or exists (
        select 1 from public.ideas i
        where i.id = tasks.idea_id and i.workspace_id = tasks.workspace_id
      )
    )
    and (
      tasks.source_document_id is null
      or exists (
        select 1 from public.documents d
        where d.id = tasks.source_document_id and d.user_id = (select auth.uid())
      )
    )
    and (
      tasks.origin_conversation_id is null
      or exists (
        select 1 from public.ai_conversations c
        where c.id = tasks.origin_conversation_id and c.user_id = (select auth.uid())
      )
    )
  );
alter table public.tasks
  add column if not exists version integer not null default 1;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tasks'::regclass
      and conname = 'tasks_version_positive_check'
  ) then
    alter table public.tasks
      add constraint tasks_version_positive_check
      check (version >= 1) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tasks'::regclass
      and conname = 'tasks_title_length_check'
  ) then
    -- NOT VALID preserves pre-existing rows while enforcing the rule for all
    -- new or updated rows. Existing violations require a reviewed data fix.
    alter table public.tasks
      add constraint tasks_title_length_check
      check (char_length(btrim(title)) between 1 and 240) not valid;
  end if;
end;
$$;

comment on column public.tasks.due_date is
  'Canonical date-only task deadline. Do not convert legacy due_at timestamps implicitly.';
comment on column public.tasks.version is
  'Atomic optimistic-concurrency version; advanced by the task update trigger.';

create or replace function public.set_task_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  new.version := old.version + 1;
  return new;
end;
$$;

drop trigger if exists set_task_updated_at on public.tasks;
create trigger set_task_updated_at
  before update on public.tasks
  for each row execute function public.set_task_updated_at();

-- The canonical JSON text is hashed byte-for-byte both here and by Web Crypto
-- in the browser. The RPC only starts a batch after explicit user confirmation.
create or replace function public.start_task_import_batch(
  p_manifest_hash text,
  p_source_schema_version integer,
  p_confirmed boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
  v_batch_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to import browser tasks.' using errcode = '28000';
  end if;
  if p_confirmed is not true then
    raise exception 'Explicit confirmation is required before importing browser tasks.' using errcode = '42501';
  end if;
  if p_manifest_hash is null or p_manifest_hash !~ '^[0-9a-f]{64}$'
     or p_source_schema_version is null or p_source_schema_version < 1 then
    raise exception 'The task import manifest is invalid.' using errcode = '22023';
  end if;

  select w.id into v_workspace_id
  from public.workspaces w
  join public.workspace_members m
    on m.workspace_id = w.id and m.user_id = v_user_id and m.role = 'owner'
  where w.owner_id = v_user_id and w.kind = 'personal'
  limit 1;
  if v_workspace_id is null then
    raise exception 'The signed-in account has no verified personal Workspace.' using errcode = '42501';
  end if;

  insert into public.workspace_import_batches
    (workspace_id, initiated_by, source, source_schema_version, manifest_hash, status)
  values
    (v_workspace_id, v_user_id, 'browser_local_storage', p_source_schema_version, p_manifest_hash, 'importing')
  on conflict (workspace_id, source, manifest_hash) where manifest_hash is not null
  do update set
    status = case
      when public.workspace_import_batches.status = 'completed' then 'completed'
      else 'importing'
    end,
    updated_at = pg_catalog.transaction_timestamp()
  where public.workspace_import_batches.initiated_by = v_user_id
  returning id into v_batch_id;

  if v_batch_id is null then
    raise exception 'The task import manifest belongs to another account.' using errcode = '42501';
  end if;
  return v_batch_id;
end;
$$;

create or replace function public.import_local_task(
  p_batch_id uuid,
  p_source_record_id text,
  p_payload_hash text,
  p_canonical_payload text
)
returns table (target_id uuid, already_imported boolean, needs_review boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
  v_batch_workspace_id uuid;
  v_batch_status text;
  v_existing public.workspace_import_items%rowtype;
  v_payload jsonb;
  v_actual_hash text;
  v_error_code text;
  v_title text;
  v_description text;
  v_status text;
  v_priority text;
  v_due_date date;
  v_remind_at timestamptz;
  v_reminded_at timestamptz;
  v_reminder_pending boolean;
  v_completed_at timestamptz;
  v_created_at timestamptz;
  v_updated_at timestamptz;
  v_idea_id uuid;
  v_source_document_id uuid;
  v_origin_conversation_id uuid;
  v_target_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to import browser tasks.' using errcode = '28000';
  end if;
  if p_batch_id is null
     or p_source_record_id is null
     or char_length(p_source_record_id) not between 1 and 200
     or p_payload_hash is null
     or p_payload_hash !~ '^[0-9a-f]{64}$'
     or p_canonical_payload is null
     or octet_length(p_canonical_payload) > 16384 then
    raise exception 'The local task import envelope is invalid.' using errcode = '22023';
  end if;

  v_actual_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_canonical_payload, 'UTF8')),
    'hex'
  );

  select w.id into v_workspace_id
  from public.workspaces w
  join public.workspace_members m
    on m.workspace_id = w.id and m.user_id = v_user_id and m.role = 'owner'
  where w.owner_id = v_user_id and w.kind = 'personal'
  limit 1;
  if v_workspace_id is null then
    raise exception 'The signed-in account has no verified personal Workspace.' using errcode = '42501';
  end if;

  select b.workspace_id, b.status into v_batch_workspace_id, v_batch_status
  from public.workspace_import_batches b
  where b.id = p_batch_id and b.initiated_by = v_user_id
    and b.source = 'browser_local_storage'
  for update;
  if v_batch_workspace_id is distinct from v_workspace_id
     or v_batch_status not in ('importing', 'partial', 'completed') then
    raise exception 'The task import batch does not belong to this account.' using errcode = '42501';
  end if;

  select i.* into v_existing
  from public.workspace_import_items i
  where i.workspace_id = v_workspace_id
    and i.source_key = 'aiask-planner'
    and i.record_type = 'task'
    and i.source_record_id = p_source_record_id
  for update;

  if not found then
    if v_batch_status = 'completed' then
      raise exception 'A completed task import batch cannot accept new records.' using errcode = '42501';
    end if;
    insert into public.workspace_import_items
      (workspace_id, batch_id, source_key, source_record_id, record_type, payload_hash, status)
    values
      (v_workspace_id, p_batch_id, 'aiask-planner', p_source_record_id, 'task', v_actual_hash, 'pending')
    on conflict (workspace_id, source_key, record_type, source_record_id) do nothing;

    select i.* into v_existing
    from public.workspace_import_items i
    where i.workspace_id = v_workspace_id
      and i.source_key = 'aiask-planner'
      and i.record_type = 'task'
      and i.source_record_id = p_source_record_id
    for update;
  end if;

  if v_existing.status = 'imported' then
    if v_existing.payload_hash = v_actual_hash and p_payload_hash = v_actual_hash then
      return query select v_existing.target_id, true, false;
      return;
    end if;
    update public.workspace_import_items i
    set batch_id = p_batch_id, status = 'needs_review',
        payload_hash = v_actual_hash, last_error_code = 'source_payload_changed',
        updated_at = pg_catalog.transaction_timestamp()
    where i.id = v_existing.id;
    update public.workspace_import_batches b
    set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
    where b.id = p_batch_id;
    return query select v_existing.target_id, true, true;
    return;
  end if;

  if v_existing.status = 'needs_review' or v_existing.status = 'skipped' then
    return query select v_existing.target_id, false, true;
    return;
  end if;

  if v_existing.payload_hash is not null and v_existing.payload_hash <> v_actual_hash then
    update public.workspace_import_items i
    set batch_id = p_batch_id, status = 'needs_review',
        payload_hash = v_actual_hash, last_error_code = 'source_payload_changed',
        updated_at = pg_catalog.transaction_timestamp()
    where i.id = v_existing.id;
    update public.workspace_import_batches b
    set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
    where b.id = p_batch_id;
    return query select v_existing.target_id, false, true;
    return;
  end if;

  if p_payload_hash <> v_actual_hash then
    update public.workspace_import_items i
    set batch_id = p_batch_id, status = 'needs_review',
        payload_hash = v_actual_hash, last_error_code = 'payload_hash_mismatch',
        updated_at = pg_catalog.transaction_timestamp()
    where i.id = v_existing.id;
    update public.workspace_import_batches b
    set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
    where b.id = p_batch_id;
    return query select null::uuid, false, true;
    return;
  end if;

  if v_batch_status = 'completed' then
    raise exception 'A completed task import batch cannot accept new records.' using errcode = '42501';
  end if;

  update public.workspace_import_items i
  set batch_id = p_batch_id, status = 'pending', payload_hash = v_actual_hash,
      last_error_code = null, updated_at = pg_catalog.transaction_timestamp()
  where i.id = v_existing.id;

  begin
    v_payload := p_canonical_payload::jsonb;
  exception when invalid_text_representation then
    v_payload := null;
  end;

  if v_payload is null
     or pg_catalog.jsonb_typeof(v_payload) is distinct from 'object'
     or not (v_payload ?& array[
       'sourceKey', 'schemaVersion', 'title', 'description', 'status', 'priority',
       'dueDate', 'remindAt', 'remindedAt', 'reminderPending', 'completedAt',
       'createdAt', 'updatedAt', 'ideaId', 'sourceDocumentId', 'originConversationId'
     ])
     or exists (
       select 1 from pg_catalog.jsonb_object_keys(v_payload) as item(key)
       where item.key <> all (array[
         'sourceKey', 'schemaVersion', 'title', 'description', 'status', 'priority',
         'dueDate', 'remindAt', 'remindedAt', 'reminderPending', 'completedAt',
         'createdAt', 'updatedAt', 'ideaId', 'sourceDocumentId', 'originConversationId'
       ]::text[])
     ) then
    v_error_code := 'unsupported_task_payload';
  elsif v_payload->>'sourceKey' is distinct from 'aiask-planner'
     or pg_catalog.jsonb_typeof(v_payload->'schemaVersion') is distinct from 'number'
     or v_payload->>'schemaVersion' is distinct from '1' then
    v_error_code := 'unsupported_task_schema';
  elsif pg_catalog.jsonb_typeof(v_payload->'title') is distinct from 'string'
     or pg_catalog.jsonb_typeof(v_payload->'description') is distinct from 'string'
     or pg_catalog.jsonb_typeof(v_payload->'status') is distinct from 'string'
     or pg_catalog.jsonb_typeof(v_payload->'priority') is distinct from 'string'
     or (pg_catalog.jsonb_typeof(v_payload->'dueDate') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'dueDate') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'remindAt') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'remindAt') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'remindedAt') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'remindedAt') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'reminderPending') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'reminderPending') is distinct from 'boolean')
     or (pg_catalog.jsonb_typeof(v_payload->'completedAt') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'completedAt') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'createdAt') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'createdAt') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'updatedAt') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'updatedAt') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'ideaId') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'ideaId') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'sourceDocumentId') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'sourceDocumentId') is distinct from 'string')
     or (pg_catalog.jsonb_typeof(v_payload->'originConversationId') is distinct from 'null' and pg_catalog.jsonb_typeof(v_payload->'originConversationId') is distinct from 'string') then
    v_error_code := 'invalid_task_field_type';
  end if;

  if v_error_code is null then
    v_title := v_payload->>'title';
    v_description := v_payload->>'description';
    v_status := v_payload->>'status';
    v_priority := v_payload->>'priority';

    if char_length(btrim(v_title)) not between 1 and 240
       or char_length(v_description) > 4000
       or v_status not in ('open', 'done')
       or v_priority not in ('urgent', 'attention', 'onTrack') then
      v_error_code := 'task_contract_rejected';
    end if;

    if v_error_code is null and (
      (pg_catalog.jsonb_typeof(v_payload->'dueDate') = 'string' and (v_payload->>'dueDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      or ((v_payload->>'remindAt') is not null and (v_payload->>'remindAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$')
      or ((v_payload->>'remindedAt') is not null and (v_payload->>'remindedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$')
      or ((v_payload->>'completedAt') is not null and (v_payload->>'completedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$')
      or ((v_payload->>'createdAt') is not null and (v_payload->>'createdAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$')
      or ((v_payload->>'updatedAt') is not null and (v_payload->>'updatedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$')
      or ((v_payload->>'ideaId') is not null and (v_payload->>'ideaId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$')
      or ((v_payload->>'sourceDocumentId') is not null and (v_payload->>'sourceDocumentId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$')
      or ((v_payload->>'originConversationId') is not null and (v_payload->>'originConversationId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$')
    ) then
      v_error_code := 'invalid_task_reference_or_time';
    end if;
  end if;

  if v_error_code is null then
    begin
      if pg_catalog.jsonb_typeof(v_payload->'dueDate') = 'string' then v_due_date := (v_payload->>'dueDate')::date; end if;
      if pg_catalog.jsonb_typeof(v_payload->'remindAt') = 'string' then v_remind_at := (v_payload->>'remindAt')::timestamptz; end if;
      if pg_catalog.jsonb_typeof(v_payload->'remindedAt') = 'string' then v_reminded_at := (v_payload->>'remindedAt')::timestamptz; end if;
      if pg_catalog.jsonb_typeof(v_payload->'completedAt') = 'string' then v_completed_at := (v_payload->>'completedAt')::timestamptz; end if;
      if pg_catalog.jsonb_typeof(v_payload->'createdAt') = 'string' then v_created_at := (v_payload->>'createdAt')::timestamptz; end if;
      if pg_catalog.jsonb_typeof(v_payload->'updatedAt') = 'string' then v_updated_at := (v_payload->>'updatedAt')::timestamptz; end if;
      if pg_catalog.jsonb_typeof(v_payload->'ideaId') = 'string' then v_idea_id := (v_payload->>'ideaId')::uuid; end if;
      if pg_catalog.jsonb_typeof(v_payload->'sourceDocumentId') = 'string' then v_source_document_id := (v_payload->>'sourceDocumentId')::uuid; end if;
      if pg_catalog.jsonb_typeof(v_payload->'originConversationId') = 'string' then v_origin_conversation_id := (v_payload->>'originConversationId')::uuid; end if;
      if pg_catalog.jsonb_typeof(v_payload->'reminderPending') = 'boolean' then v_reminder_pending := (v_payload->>'reminderPending')::boolean; end if;
    exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
      v_error_code := 'invalid_task_reference_or_time';
    end;
  end if;

  if v_error_code is null and v_idea_id is not null and not exists (
    select 1 from public.ideas i where i.id = v_idea_id and i.workspace_id = v_workspace_id
  ) then
    v_error_code := 'invalid_idea_reference';
  end if;
  if v_error_code is null and v_source_document_id is not null and not exists (
    select 1 from public.documents d where d.id = v_source_document_id and d.user_id = v_user_id
  ) then
    v_error_code := 'invalid_document_reference';
  end if;
  if v_error_code is null and v_origin_conversation_id is not null and not exists (
    select 1 from public.ai_conversations c where c.id = v_origin_conversation_id and c.user_id = v_user_id
  ) then
    v_error_code := 'invalid_conversation_reference';
  end if;

  if v_error_code is not null then
    update public.workspace_import_items i
    set status = 'needs_review', last_error_code = v_error_code,
        updated_at = pg_catalog.transaction_timestamp()
    where i.id = v_existing.id;
    update public.workspace_import_batches b
    set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
    where b.id = p_batch_id;
    return query select null::uuid, false, true;
    return;
  end if;

  v_created_at := coalesce(v_created_at, pg_catalog.transaction_timestamp());
  v_updated_at := coalesce(v_updated_at, v_created_at);

  begin
    insert into public.tasks
      (workspace_id, idea_id, title, description, due_date, remind_at, reminded_at,
       reminder_pending, status, priority, completed_at, source_document_id,
       origin_conversation_id, created_at, updated_at)
    values
      (v_workspace_id, v_idea_id, v_title, v_description, v_due_date, v_remind_at,
       v_reminded_at, v_reminder_pending, v_status, v_priority, v_completed_at,
       v_source_document_id, v_origin_conversation_id, v_created_at, v_updated_at)
    returning id into v_target_id;
  exception when foreign_key_violation or check_violation then
    v_error_code := 'task_constraints_rejected';
  end;

  if v_error_code is not null then
    update public.workspace_import_items i
    set status = 'needs_review', last_error_code = v_error_code,
        updated_at = pg_catalog.transaction_timestamp()
    where i.id = v_existing.id;
    update public.workspace_import_batches b
    set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
    where b.id = p_batch_id;
    return query select null::uuid, false, true;
    return;
  end if;

  update public.workspace_import_items i
  set target_id = v_target_id, payload_hash = v_actual_hash,
      status = 'imported', last_error_code = null,
      imported_at = pg_catalog.transaction_timestamp(), updated_at = pg_catalog.transaction_timestamp()
  where i.id = v_existing.id;
  update public.workspace_import_batches b
  set status = 'importing', updated_at = pg_catalog.transaction_timestamp()
  where b.id = p_batch_id;

  return query select v_target_id, false, false;
end;
$$;

create or replace function public.mark_local_task_import_failed(
  p_batch_id uuid,
  p_source_record_id text,
  p_payload_hash text,
  p_error_code text default 'import_failed'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to update browser task import status.' using errcode = '28000';
  end if;
  if p_source_record_id is null or char_length(p_source_record_id) not between 1 and 200
     or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$'
     or p_error_code is null or p_error_code not in ('import_failed', 'verification_failed') then
    raise exception 'The task import status is invalid.' using errcode = '22023';
  end if;

  select w.id into v_workspace_id
  from public.workspaces w
  join public.workspace_members m
    on m.workspace_id = w.id and m.user_id = v_user_id and m.role = 'owner'
  where w.owner_id = v_user_id and w.kind = 'personal'
  limit 1;
  if v_workspace_id is null or not exists (
    select 1 from public.workspace_import_batches b
    where b.id = p_batch_id and b.workspace_id = v_workspace_id
      and b.initiated_by = v_user_id and b.source = 'browser_local_storage'
      and b.status in ('importing', 'partial')
  ) then
    raise exception 'The task import batch does not belong to this account.' using errcode = '42501';
  end if;

  insert into public.workspace_import_items
    (workspace_id, batch_id, source_key, source_record_id, record_type, payload_hash, status, last_error_code)
  values
    (v_workspace_id, p_batch_id, 'aiask-planner', p_source_record_id, 'task', p_payload_hash, 'failed', p_error_code)
  on conflict (workspace_id, source_key, record_type, source_record_id)
  do update set
    batch_id = excluded.batch_id,
    payload_hash = excluded.payload_hash,
    status = case
      when public.workspace_import_items.status = 'imported' and excluded.last_error_code = 'verification_failed' then 'needs_review'
      when public.workspace_import_items.status = 'imported' then 'imported'
      else 'failed'
    end,
    last_error_code = case
      when public.workspace_import_items.status = 'imported' and excluded.last_error_code = 'verification_failed' then excluded.last_error_code
      when public.workspace_import_items.status = 'imported' then null
      else excluded.last_error_code
    end,
    updated_at = pg_catalog.transaction_timestamp();

  update public.workspace_import_batches b
  set status = 'partial', updated_at = pg_catalog.transaction_timestamp()
  where b.id = p_batch_id;
end;
$$;

create or replace function public.finish_task_import_batch(p_batch_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
  v_status text;
begin
  if v_user_id is null then
    raise exception 'Sign in to finish the browser task import.' using errcode = '28000';
  end if;
  select w.id into v_workspace_id
  from public.workspaces w
  join public.workspace_members m
    on m.workspace_id = w.id and m.user_id = v_user_id and m.role = 'owner'
  where w.owner_id = v_user_id and w.kind = 'personal'
  limit 1;
  if v_workspace_id is null then
    raise exception 'The signed-in account has no verified personal Workspace.' using errcode = '42501';
  end if;

  perform 1 from public.workspace_import_batches b
  where b.id = p_batch_id and b.workspace_id = v_workspace_id
    and b.initiated_by = v_user_id and b.source = 'browser_local_storage'
    and b.status in ('importing', 'partial', 'completed')
  for update;
  if not found then
    raise exception 'The task import batch does not belong to this account.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.workspace_import_items i
    where i.batch_id = p_batch_id and i.workspace_id = v_workspace_id
      and i.status in ('pending', 'failed', 'needs_review')
  ) then
    v_status := 'partial';
  else
    v_status := 'completed';
  end if;
  update public.workspace_import_batches b
  set status = v_status, updated_at = pg_catalog.transaction_timestamp()
  where b.id = p_batch_id;
  return v_status;
end;
$$;

revoke all on function public.start_task_import_batch(text, integer, boolean) from public, anon;
revoke all on function public.import_local_task(uuid, text, text, text) from public, anon;
revoke all on function public.mark_local_task_import_failed(uuid, text, text, text) from public, anon;
revoke all on function public.finish_task_import_batch(uuid) from public, anon;
grant execute on function public.start_task_import_batch(text, integer, boolean) to authenticated;
grant execute on function public.import_local_task(uuid, text, text, text) to authenticated;
grant execute on function public.mark_local_task_import_failed(uuid, text, text, text) to authenticated;
grant execute on function public.finish_task_import_batch(uuid) to authenticated;

comment on function public.import_local_task(uuid, text, text, text) is
  'Atomically imports a user-confirmed aiask-planner task; validates its exact UTF-8 SHA-256 and owner-scoped references.';
