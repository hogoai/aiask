-- AIASK Proactive Workflow cloud persistence.
-- Forward-only and additive. Existing browser workflow data is not read, copied or changed.
do $preflight$
begin
  if to_regclass('public.workspaces') is null
    or to_regclass('public.workspace_members') is null
    or to_regprocedure('public.task_current_personal_workspace()') is null then
    raise exception 'proactive_workflow_schema_precondition_failed';
  end if;
  if to_regclass('public.proactive_workspace_state') is not null
    or to_regprocedure('public.save_personal_proactive_state(bigint,uuid,jsonb,boolean)') is not null
    or to_regprocedure('public.bump_proactive_workspace_state_version()') is not null then
    raise exception 'proactive_workflow_objects_already_exist';
  end if;
end;
$preflight$;

create table public.proactive_workspace_state (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  state_schema_version smallint not null default 1 check (state_schema_version = 1),
  version bigint not null default 1 check (version >= 1),
  state jsonb not null,
  request_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default pg_catalog.transaction_timestamp(),
  updated_at timestamptz not null default pg_catalog.transaction_timestamp(),
  constraint proactive_workspace_state_shape_check check (
    pg_catalog.jsonb_typeof(state) = 'object'
    and state->>'version' = '1'
    and pg_catalog.jsonb_typeof(state->'settings') = 'object'
    and pg_catalog.jsonb_typeof(state->'cases') = 'array'
    and pg_catalog.octet_length(state::text) <= 262144
  ),
  constraint proactive_workspace_state_history_check check (
    case when pg_catalog.jsonb_typeof(request_history) = 'array'
      then pg_catalog.jsonb_array_length(request_history) <= 32 else false end
  )
);

alter table public.proactive_workspace_state enable row level security;
create policy "Owners can read their personal proactive workflow"
  on public.proactive_workspace_state for select to authenticated
  using (workspace_id in (
    select w.id from public.workspaces w
    where w.kind = 'personal' and w.owner_id = (select auth.uid())
  ));

revoke all on table public.proactive_workspace_state from public, anon, authenticated;
grant select on table public.proactive_workspace_state to authenticated;

create function public.bump_proactive_workspace_state_version()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if old.version >= 9223372036854775807 then
    raise exception using errcode='22003', message='proactive_version_exhausted';
  end if;
  new.version := old.version + 1;
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$function$;

create trigger proactive_workspace_state_version_trigger
before update on public.proactive_workspace_state
for each row execute function public.bump_proactive_workspace_state_version();

create function public.save_personal_proactive_state(
  p_expected_version bigint,
  p_request_id uuid,
  p_state jsonb,
  p_preserve_legacy_question_history boolean default false
)
returns table(saved_version bigint, saved_state jsonb, idempotent boolean)
language plpgsql security definer set search_path=''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_workspace_id uuid;
  v_row public.proactive_workspace_state%rowtype;
  v_found boolean;
  v_entry jsonb;
  v_history jsonb;
  v_hash text;
  v_next_version bigint;
  v_today date;
  v_daily_limit integer;
  v_existing_questions_today bigint := 0;
  v_new_questions_today bigint := 0;
  v_question jsonb;
  v_question_at timestamptz;
begin
  if v_user_id is null then
    raise exception using errcode='28000', message='proactive_auth_required';
  end if;
  if p_expected_version is null or p_expected_version < 0 or p_request_id is null
    or p_preserve_legacy_question_history is null
    or (p_preserve_legacy_question_history and p_expected_version <> 0)
    or p_state is null or pg_catalog.jsonb_typeof(p_state) is distinct from 'object'
    or p_state->>'version' is distinct from '1'
    or p_state->>'ownerId' is distinct from v_user_id::text then
    raise exception using errcode='42501', message='proactive_state_not_authorized';
  end if;
  if pg_catalog.octet_length(p_state::text) > 262144 then
    raise exception using errcode='22023', message='proactive_state_capacity_reached';
  end if;
  if pg_catalog.jsonb_typeof(p_state->'settings') is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_state->'cases') is distinct from 'array' then
    raise exception using errcode='22023', message='proactive_state_invalid';
  end if;
  if pg_catalog.jsonb_array_length(p_state->'cases') > 100 then
    raise exception using errcode='22023', message='proactive_state_capacity_reached';
  end if;
  if pg_catalog.jsonb_typeof(p_state->'settings'->'enabled') is distinct from 'boolean'
    or pg_catalog.jsonb_typeof(p_state->'settings'->'timeZone') is distinct from 'string'
    or pg_catalog.jsonb_typeof(p_state->'settings'->'maxVisibleQuestions') is distinct from 'number'
    or coalesce(p_state->'settings'->>'maxVisibleQuestions' ~ '^[1-3]$',false) is not true
    or (p_state->'settings' ? 'maxQuestionsPerDay'
      and (pg_catalog.jsonb_typeof(p_state->'settings'->'maxQuestionsPerDay') is distinct from 'number'
        or coalesce(p_state->'settings'->>'maxQuestionsPerDay' ~ '^[1-3]$',false) is not true))
    or not exists(select 1 from pg_catalog.pg_timezone_names tz where tz.name=p_state->'settings'->>'timeZone') then
    raise exception using errcode='22023', message='proactive_state_invalid';
  end if;
  v_daily_limit := coalesce((p_state->'settings'->>'maxQuestionsPerDay')::integer,1);
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    where pg_catalog.jsonb_typeof(c.value) is distinct from 'object'
      or c.value->>'ownerId' is distinct from v_user_id::text
      or nullif(c.value->>'id','') is null
      or nullif(c.value->>'sourceType','') is null
      or nullif(c.value->>'sourceId','') is null
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    group by c.value->>'id' having count(*) > 1
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    group by c.value->>'sourceType', c.value->>'sourceId' having count(*) > 1
  ) then
    raise exception using errcode='22023', message='proactive_state_invalid';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    where pg_catalog.jsonb_typeof(c.value->'memory') is distinct from 'object'
      or pg_catalog.jsonb_typeof(c.value->'memory'->'questions') is distinct from 'array'
  ) or exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    where pg_catalog.jsonb_typeof(q.value) is distinct from 'object'
      or nullif(q.value->>'id','') is null
      or nullif(q.value->>'text','') is null
      or nullif(q.value->>'triggerKey','') is null
      or nullif(q.value->>'sourceRevision','') is null
      or coalesce(q.value->>'askedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$',false) is not true
  ) or exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    group by q.value->>'id' having count(*) > 1
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    where c.value ? 'currentQuestion' and c.value->'currentQuestion' <> 'null'::jsonb
      and (pg_catalog.jsonb_typeof(c.value->'currentQuestion') is distinct from 'object'
        or not exists (
          select 1 from pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
          where q.value=c.value->'currentQuestion'
        )
        or c.value->'currentQuestion'->>'triggerKey' is distinct from c.value->>'triggerKey'
        or c.value->'currentQuestion'->>'sourceRevision' is distinct from c.value#>>'{sourceSnapshot,revision}')
  ) then
    raise exception using errcode='22023', message='proactive_state_invalid';
  end if;
  for v_question in
    select q.value
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
  loop
    begin
      v_question_at := (v_question->>'askedAt')::timestamptz;
    exception when others then
      raise exception using errcode='22023', message='proactive_state_invalid';
    end;
  end loop;
  if p_state ? 'taskSources' then
    if pg_catalog.jsonb_typeof(p_state->'taskSources') is distinct from 'array' then
      raise exception using errcode='22023', message='proactive_state_invalid';
    end if;
    if pg_catalog.jsonb_array_length(p_state->'taskSources') > 100 then
      raise exception using errcode='22023', message='proactive_state_capacity_reached';
    end if;
    if exists(select 1 from pg_catalog.jsonb_array_elements(p_state->'taskSources') as s(value)
        where pg_catalog.jsonb_typeof(s.value) is distinct from 'object'
          or s.value->>'ownerId' is distinct from v_user_id::text) then
      raise exception using errcode='42501', message='proactive_state_not_authorized';
    end if;
  end if;
  if p_state ? 'teamSources' then
    if pg_catalog.jsonb_typeof(p_state->'teamSources') is distinct from 'array' then
      raise exception using errcode='22023', message='proactive_state_invalid';
    end if;
    if pg_catalog.jsonb_array_length(p_state->'teamSources') > 100 then
      raise exception using errcode='22023', message='proactive_state_capacity_reached';
    end if;
  end if;

  v_workspace_id := public.task_current_personal_workspace();
  v_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'state',p_state,
      'preserve_legacy_question_history',p_preserve_legacy_question_history
    )::text,'UTF8')),'hex');
  -- Serialize first-write races as well as updates; compare-and-swap still rejects stale clients.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_workspace_id::text,0));
  select * into v_row from public.proactive_workspace_state s
    where s.workspace_id = v_workspace_id for update;
  v_found := found;

  if v_found then
    select entry.value into v_entry
      from pg_catalog.jsonb_array_elements(v_row.request_history) as entry(value)
      where entry.value->>'request_id' = p_request_id::text limit 1;
    if v_entry is not null then
      if v_entry->>'payload_hash' is distinct from v_hash then
        raise exception using errcode='23505', message='proactive_idempotency_conflict';
      end if;
      return query select v_row.version, v_row.state, true;
      return;
    end if;
    if v_row.version <> p_expected_version then
      raise exception using errcode='40001', message='proactive_version_conflict';
    end if;
    v_next_version := v_row.version + 1;
  else
    if p_expected_version <> 0 then
      raise exception using errcode='40001', message='proactive_version_conflict';
    end if;
    v_next_version := 1;
  end if;

  -- UTC calendar days are shared by every device and do not change when a user
  -- edits their display/scheduling time zone.
  v_today := (pg_catalog.transaction_timestamp() at time zone 'UTC')::date;

  -- Question history is append-only: otherwise a caller could remove or retimestamp
  -- a question and evade the shared daily limit from another device.
  if v_found and exists (
    select 1
    from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
    cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
    where not exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_state->'cases') as new_case(value)
      cross join lateral pg_catalog.jsonb_array_elements(new_case.value->'memory'->'questions') as new_question(value)
      where new_case.value->>'id'=old_case.value->>'id'
        and new_question.value->>'id'=old_question.value->>'id'
        and new_question.value->>'askedAt'=old_question.value->>'askedAt'
        and new_question.value->>'text'=old_question.value->>'text'
        and new_question.value->>'triggerKey'=old_question.value->>'triggerKey'
        and new_question.value->>'sourceRevision'=old_question.value->>'sourceRevision'
    )
  ) then
    raise exception using errcode='22023', message='proactive_question_history_is_immutable';
  end if;

  if v_found and exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    where not exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
      cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
      where old_case.value->>'id'=c.value->>'id'
        and old_question.value->>'id'=q.value->>'id'
    )
      and (q.value->>'triggerKey' is distinct from c.value->>'triggerKey'
        or q.value->>'sourceRevision' is distinct from c.value#>>'{sourceSnapshot,revision}')
  ) then
    raise exception using errcode='22023', message='proactive_question_source_mismatch';
  end if;

  if not v_found and not p_preserve_legacy_question_history and exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    group by c.value->>'id',q.value->>'triggerKey',q.value->>'sourceRevision'
    having count(*) > 1
  ) then
    raise exception using errcode='22023', message='proactive_duplicate_question';
  end if;

  if v_found and (
    exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
      cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
      where not exists (
        select 1
        from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
        cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
        where old_case.value->>'id'=c.value->>'id'
          and old_question.value->>'id'=q.value->>'id'
      ) and exists (
        select 1
        from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
        cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
        where old_case.value->>'id'=c.value->>'id'
          and old_question.value->>'triggerKey'=q.value->>'triggerKey'
          and old_question.value->>'sourceRevision'=q.value->>'sourceRevision'
      )
    )
    or exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
      cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
      where not exists (
        select 1
        from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
        cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
        where old_case.value->>'id'=c.value->>'id'
          and old_question.value->>'id'=q.value->>'id'
      )
      and exists (
        select 1
        from pg_catalog.jsonb_array_elements(p_state->'cases') as other_case(value)
        cross join lateral pg_catalog.jsonb_array_elements(other_case.value->'memory'->'questions') as other_question(value)
        where other_case.value->>'id'=c.value->>'id'
          and other_question.value->>'id'<>q.value->>'id'
          and other_question.value->>'triggerKey'=q.value->>'triggerKey'
          and other_question.value->>'sourceRevision'=q.value->>'sourceRevision'
          and not exists (
            select 1
            from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
            cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
            where old_case.value->>'id'=other_case.value->>'id'
              and old_question.value->>'id'=other_question.value->>'id'
          )
      )
    )
  ) then
    raise exception using errcode='22023', message='proactive_duplicate_question';
  end if;

  if v_found then
    select pg_catalog.count(*) into v_existing_questions_today
    from pg_catalog.jsonb_array_elements(v_row.state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    where ((q.value->>'askedAt')::timestamptz at time zone 'UTC')::date = v_today;
  end if;

  -- New question timestamps must belong to the database's current UTC date.
  -- Explicit imports into an empty row may retain historical questions.
  if not (not v_found and p_preserve_legacy_question_history) and exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
    cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
    where not exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
      cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
      where old_question.value->>'id'=q.value->>'id'
    )
      and ((q.value->>'askedAt')::timestamptz at time zone 'UTC')::date <> v_today
  ) then
    raise exception using errcode='22023', message='proactive_question_timestamp_invalid';
  end if;

  select pg_catalog.count(*) into v_new_questions_today
  from pg_catalog.jsonb_array_elements(p_state->'cases') as c(value)
  cross join lateral pg_catalog.jsonb_array_elements(c.value->'memory'->'questions') as q(value)
  where ((q.value->>'askedAt')::timestamptz at time zone 'UTC')::date = v_today
    and (not v_found or not exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_row.state->'cases') as old_case(value)
      cross join lateral pg_catalog.jsonb_array_elements(old_case.value->'memory'->'questions') as old_question(value)
      where old_question.value->>'id'=q.value->>'id'
    ));

  if not (not v_found and p_preserve_legacy_question_history)
    and v_new_questions_today > pg_catalog.greatest(v_daily_limit::bigint - v_existing_questions_today, 0::bigint) then
    raise exception using errcode='22023', message='proactive_daily_question_limit';
  end if;

  if v_found then
    v_entry := pg_catalog.jsonb_build_object('request_id',p_request_id,'payload_hash',v_hash,'version',v_next_version);
    select coalesce(pg_catalog.jsonb_agg(x.value order by x.ordinality),'[]'::jsonb) into v_history
      from (
        select h.value, h.ordinality
        from pg_catalog.jsonb_array_elements(v_row.request_history || pg_catalog.jsonb_build_array(v_entry)) with ordinality as h(value,ordinality)
        order by h.ordinality desc limit 32
      ) as x;
    update public.proactive_workspace_state set state=p_state, request_history=v_history
      where workspace_id=v_workspace_id returning * into v_row;
  else
    v_entry := pg_catalog.jsonb_build_object('request_id',p_request_id,'payload_hash',v_hash,'version',1);
    insert into public.proactive_workspace_state(workspace_id,state_schema_version,version,state,request_history)
      values(v_workspace_id,1,1,p_state,pg_catalog.jsonb_build_array(v_entry)) returning * into v_row;
  end if;
  return query select v_row.version, v_row.state, false;
end;
$function$;

revoke all on function public.bump_proactive_workspace_state_version() from public, anon, authenticated;
revoke all on function public.save_personal_proactive_state(bigint,uuid,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.save_personal_proactive_state(bigint,uuid,jsonb,boolean) to authenticated;

do $privileges$
begin
  if pg_catalog.has_table_privilege('anon','public.proactive_workspace_state','select')
    or pg_catalog.has_table_privilege('authenticated','public.proactive_workspace_state','insert')
    or pg_catalog.has_table_privilege('authenticated','public.proactive_workspace_state','update')
    or pg_catalog.has_table_privilege('authenticated','public.proactive_workspace_state','delete')
    or pg_catalog.has_table_privilege('anon','public.proactive_workspace_state','insert')
    or pg_catalog.has_table_privilege('anon','public.proactive_workspace_state','update')
    or pg_catalog.has_table_privilege('anon','public.proactive_workspace_state','delete')
    or pg_catalog.has_function_privilege('anon','public.save_personal_proactive_state(bigint,uuid,jsonb,boolean)','execute')
    or exists(select 1 from pg_catalog.pg_proc p
      where p.oid='public.save_personal_proactive_state(bigint,uuid,jsonb,boolean)'::regprocedure
        and exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
          where acl.grantee=0 and acl.privilege_type='EXECUTE'))
    or not pg_catalog.has_table_privilege('authenticated','public.proactive_workspace_state','select')
    or not pg_catalog.has_function_privilege('authenticated','public.save_personal_proactive_state(bigint,uuid,jsonb,boolean)','execute') then
    raise exception 'proactive_workspace_privileges_invalid';
  end if;
end;
$privileges$;
