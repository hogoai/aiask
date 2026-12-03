-- AIASK V0.1 Phase 1: authenticated Notes & Ideas persistence and explicit
-- browser-local import. Apply after 0001-0005. This migration does not read,
-- copy, or delete browser data; imports run only after explicit user consent.

alter table public.ideas
  add column if not exists note_type text not null default 'Idea';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ideas'::regclass
      and conname = 'ideas_note_type_check'
  ) then
    alter table public.ideas
      add constraint ideas_note_type_check
      check (note_type in ('Quick Note', 'Idea', 'Reflection', 'Action Item'));
  end if;
end;
$$;

-- A stable manifest lets a user retry a partially completed import without
-- creating a second batch. Item uniqueness remains the record-level guard.
create unique index if not exists workspace_import_batches_manifest_key
  on public.workspace_import_batches(workspace_id, source, manifest_hash)
  where manifest_hash is not null;

create or replace function public.start_idea_import_batch(
  p_manifest_hash text,
  p_source_schema_version integer default 1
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
    raise exception 'Sign in to import browser notes.' using errcode = '28000';
  end if;
  if p_manifest_hash is null or p_manifest_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'The local note manifest is invalid.' using errcode = '22023';
  end if;
  if p_source_schema_version is null or p_source_schema_version < 1 then
    raise exception 'The local note schema version is invalid.' using errcode = '22023';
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
    updated_at = now()
  returning id into v_batch_id;

  return v_batch_id;
end;
$$;

create or replace function public.import_local_idea(
  p_batch_id uuid,
  p_source_record_id text,
  p_payload_hash text,
  p_preferred_idea_id uuid,
  p_body text,
  p_status text,
  p_next_step text,
  p_note_type text,
  p_progress_updated_at timestamptz,
  p_created_at timestamptz,
  p_updated_at timestamptz
)
returns table (target_id uuid, already_imported boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
  v_batch_workspace_id uuid;
  v_existing public.workspace_import_items%rowtype;
  v_idea_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to import browser notes.' using errcode = '28000';
  end if;
  if p_source_record_id is null or char_length(p_source_record_id) not between 1 and 200
     or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$'
     or p_body is null
     or p_status not in ('saved', 'in_progress', 'done')
     or p_note_type not in ('Quick Note', 'Idea', 'Reflection', 'Action Item')
     or p_created_at is null or p_updated_at is null then
    raise exception 'The local note is invalid.' using errcode = '22023';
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

  select b.workspace_id into v_batch_workspace_id
  from public.workspace_import_batches b
  where b.id = p_batch_id
    and b.initiated_by = v_user_id
    and b.source = 'browser_local_storage'
    and b.status in ('importing', 'partial')
  for update;
  if v_batch_workspace_id is distinct from v_workspace_id then
    raise exception 'The confirmed import batch does not belong to this account.' using errcode = '42501';
  end if;

  select i.* into v_existing
  from public.workspace_import_items i
  where i.workspace_id = v_workspace_id
    and i.source_key = 'aiask-idea-box'
    and i.record_type = 'idea'
    and i.source_record_id = p_source_record_id
  for update;

  if found and v_existing.status = 'imported' and v_existing.target_id is not null then
    return query select v_existing.target_id, true;
    return;
  end if;

  -- A previous import may have written the note but failed its read-back
  -- verification. Reuse that target on retry instead of inserting a duplicate.
  if found and v_existing.status = 'needs_review' and v_existing.target_id is not null then
    update public.workspace_import_items i
    set batch_id = p_batch_id,
        status = 'imported',
        last_error_code = null,
        updated_at = now()
    where i.id = v_existing.id;
    return query select v_existing.target_id, true;
    return;
  end if;

  if not found then
    insert into public.workspace_import_items
      (workspace_id, batch_id, source_key, source_record_id, record_type, payload_hash, status)
    values
      (v_workspace_id, p_batch_id, 'aiask-idea-box', p_source_record_id, 'idea', p_payload_hash, 'pending');
  else
    update public.workspace_import_items i
    set batch_id = p_batch_id,
        payload_hash = p_payload_hash,
        status = 'pending',
        last_error_code = null,
        updated_at = now()
    where i.id = v_existing.id;
  end if;

  begin
    if p_preferred_idea_id is not null then
      insert into public.ideas
        (id, workspace_id, body, status, next_step, note_type, progress_updated_at, created_at, updated_at)
      values
        (p_preferred_idea_id, v_workspace_id, p_body, p_status, p_next_step, p_note_type,
          p_progress_updated_at, p_created_at, p_updated_at)
      returning id into v_idea_id;
    else
      insert into public.ideas
        (workspace_id, body, status, next_step, note_type, progress_updated_at, created_at, updated_at)
      values
        (v_workspace_id, p_body, p_status, p_next_step, p_note_type,
          p_progress_updated_at, p_created_at, p_updated_at)
      returning id into v_idea_id;
    end if;
  exception when unique_violation then
    insert into public.ideas
      (workspace_id, body, status, next_step, note_type, progress_updated_at, created_at, updated_at)
    values
      (v_workspace_id, p_body, p_status, p_next_step, p_note_type,
        p_progress_updated_at, p_created_at, p_updated_at)
    returning id into v_idea_id;
  end;

  update public.workspace_import_items i
  set target_id = v_idea_id,
      payload_hash = p_payload_hash,
      status = 'imported',
      last_error_code = null,
      imported_at = now(),
      updated_at = now()
  where i.workspace_id = v_workspace_id
    and i.source_key = 'aiask-idea-box'
    and i.record_type = 'idea'
    and i.source_record_id = p_source_record_id;

  update public.workspace_import_batches b
  set status = 'importing', updated_at = now()
  where b.id = p_batch_id;

  return query select v_idea_id, false;
end;
$$;

create or replace function public.mark_local_idea_import_failed(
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
    raise exception 'Sign in to update browser import status.' using errcode = '28000';
  end if;
  if p_source_record_id is null or char_length(p_source_record_id) not between 1 and 200
     or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'The local note import status is invalid.' using errcode = '22023';
  end if;
  if p_error_code is null or p_error_code not in ('import_failed', 'verification_failed') then
    raise exception 'The import error code is invalid.' using errcode = '22023';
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
  ) then
    raise exception 'The confirmed import batch does not belong to this account.' using errcode = '42501';
  end if;

  insert into public.workspace_import_items
    (workspace_id, batch_id, source_key, source_record_id, record_type, payload_hash, status, last_error_code)
  values
    (v_workspace_id, p_batch_id, 'aiask-idea-box', p_source_record_id, 'idea', p_payload_hash, 'failed', p_error_code)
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
    updated_at = now();
end;
$$;

create or replace function public.finish_idea_import_batch(p_batch_id uuid)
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
    raise exception 'Sign in to finish the browser note import.' using errcode = '28000';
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

  if not exists (
    select 1 from public.workspace_import_batches b
    where b.id = p_batch_id and b.workspace_id = v_workspace_id
      and b.initiated_by = v_user_id and b.source = 'browser_local_storage'
      and b.status in ('importing', 'partial')
  ) then
    raise exception 'The confirmed import batch does not belong to this account.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.workspace_import_items i
    where i.batch_id = p_batch_id and i.status in ('pending', 'failed', 'needs_review')
  ) then
    v_status := 'partial';
  else
    v_status := 'completed';
  end if;
  update public.workspace_import_batches b
  set status = v_status, updated_at = now()
  where b.id = p_batch_id;
  return v_status;
end;
$$;

revoke all on function public.start_idea_import_batch(text, integer) from public, anon;
revoke all on function public.import_local_idea(uuid, text, text, uuid, text, text, text, text, timestamptz, timestamptz, timestamptz) from public, anon;
revoke all on function public.mark_local_idea_import_failed(uuid, text, text, text) from public, anon;
revoke all on function public.finish_idea_import_batch(uuid) from public, anon;
grant execute on function public.start_idea_import_batch(text, integer) to authenticated;
grant execute on function public.import_local_idea(uuid, text, text, uuid, text, text, text, text, timestamptz, timestamptz, timestamptz) to authenticated;
grant execute on function public.mark_local_idea_import_failed(uuid, text, text, text) to authenticated;
grant execute on function public.finish_idea_import_batch(uuid) to authenticated;
