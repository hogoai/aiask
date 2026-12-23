-- AIASK Calendar cloud persistence. Forward-only, additive; no local data is read or changed.
do $preflight$
begin
  if to_regclass('public.calendar_events') is null or to_regclass('public.tasks') is null
    or to_regclass('public.ideas') is null or to_regclass('public.documents') is null
    or to_regclass('public.workspace_import_batches') is null or to_regclass('public.workspace_import_items') is null
    or to_regprocedure('public.task_current_personal_workspace()') is null
    or pg_catalog.to_regprocedure('pg_catalog.sha256(bytea)') is null then
    raise exception 'calendar_schema_precondition_failed';
  end if;
  if exists(
    select 1 from (values
      ('calendar_events','id'),('calendar_events','workspace_id'),('calendar_events','task_id'),('calendar_events','idea_id'),
      ('calendar_events','title'),('calendar_events','starts_at'),('calendar_events','notes'),('calendar_events','created_at'),
      ('calendar_events','priority'),('calendar_events','source_local_date'),('calendar_events','source_local_time'),
      ('calendar_events','timezone_name'),('calendar_events','schedule_resolution_status'),
      ('tasks','id'),('tasks','workspace_id'),('ideas','id'),('ideas','workspace_id'),
      ('documents','id'),('documents','user_id'),
      ('workspace_import_batches','id'),('workspace_import_batches','workspace_id'),('workspace_import_batches','initiated_by'),
      ('workspace_import_batches','source'),('workspace_import_batches','source_schema_version'),('workspace_import_batches','manifest_hash'),
      ('workspace_import_batches','manifest_entries'),('workspace_import_batches','manifest_protocol'),('workspace_import_batches','manifest_violation'),
      ('workspace_import_batches','status'),('workspace_import_items','workspace_id'),('workspace_import_items','batch_id'),
      ('workspace_import_items','source_key'),('workspace_import_items','source_record_id'),('workspace_import_items','record_type'),
      ('workspace_import_items','payload_hash'),('workspace_import_items','status'),('workspace_import_items','target_id'),
      ('workspace_import_items','target_version')
    ) req(table_name,column_name)
    where not exists(
      select 1 from pg_catalog.pg_attribute a
      where a.attrelid=pg_catalog.to_regclass('public.'||req.table_name)
        and a.attname=req.column_name and a.attnum>0 and not a.attisdropped
    )
  ) then raise exception 'calendar_schema_shape_precondition_failed'; end if;
  if not exists(select 1 from pg_catalog.pg_class where oid='public.calendar_events'::regclass and relrowsecurity)
    or not exists(select 1 from pg_catalog.pg_constraint where conrelid='public.calendar_events'::regclass and conname='calendar_task_same_workspace' and contype='f')
    or not exists(select 1 from pg_catalog.pg_constraint where conrelid='public.calendar_events'::regclass and conname='calendar_idea_same_workspace' and contype='f') then
    raise exception 'calendar_security_or_relationship_precondition_failed';
  end if;
  if not exists(
    select 1 from pg_catalog.pg_constraint c join pg_catalog.pg_attribute a
      on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
    where c.conrelid='public.workspace_import_items'::regclass and c.contype='c' and a.attname='record_type'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%calendar_event%'
  ) then raise exception 'calendar_import_ledger_precondition_failed'; end if;
  if not exists(
    select 1 from pg_catalog.pg_index i
    where i.indexrelid=pg_catalog.to_regclass('public.workspace_import_batches_manifest_key')
      and i.indrelid='public.workspace_import_batches'::regclass and i.indisunique
      and pg_catalog.replace(pg_catalog.lower(pg_catalog.replace(pg_catalog.pg_get_indexdef(i.indexrelid),pg_catalog.chr(34),'')),' ','')
        like '%(workspace_id,source,manifest_hash)where(manifest_hashisnotnull)%'
  ) or not exists(
    select 1 from pg_catalog.pg_constraint
    where conrelid='public.workspace_import_items'::regclass and conname='workspace_import_items_source_record_key'
      and contype='u' and pg_catalog.pg_get_constraintdef(oid)='UNIQUE (workspace_id, source_key, record_type, source_record_id)'
  ) then raise exception 'calendar_import_ledger_uniqueness_precondition_failed'; end if;
  if exists(select 1 from public.calendar_events where title is null or char_length(btrim(title)) not between 1 and 300
    or notes is not null and char_length(notes)>1000 or priority is not null and priority not in ('urgent','attention','onTrack')
    or schedule_resolution_status not in ('resolved','needs_review')) then
    raise exception 'calendar_existing_data_incompatible';
  end if;
end;
$preflight$;

alter table public.calendar_events add column if not exists version integer;
alter table public.calendar_events add column if not exists updated_at timestamptz;
alter table public.calendar_events add column if not exists create_request_id uuid;
alter table public.calendar_events add column if not exists create_payload_hash text;
alter table public.calendar_events add column if not exists source_document_id uuid;
update public.calendar_events set updated_at=created_at where updated_at is null;
update public.calendar_events set version=1 where version is null;
alter table public.calendar_events alter column version set default 1, alter column version set not null,
  alter column updated_at set default pg_catalog.transaction_timestamp(), alter column updated_at set not null;

alter table public.calendar_events add constraint calendar_events_version_positive_check check(version>=1) not valid;
alter table public.calendar_events add constraint calendar_events_title_length_check
 check(char_length(btrim(title,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) between 1 and 300) not valid;
alter table public.calendar_events add constraint calendar_events_notes_length_check check(notes is null or char_length(notes)<=1000) not valid;
alter table public.calendar_events add constraint calendar_events_create_hash_check check(create_payload_hash is null or create_payload_hash~'^[0-9a-f]{64}$') not valid;
alter table public.calendar_events add constraint calendar_events_source_document_fk
 foreign key(source_document_id) references public.documents(id) on delete set null not valid;
alter table public.calendar_events validate constraint calendar_events_version_positive_check;
alter table public.calendar_events validate constraint calendar_events_title_length_check;
alter table public.calendar_events validate constraint calendar_events_notes_length_check;
alter table public.calendar_events validate constraint calendar_events_create_hash_check;
alter table public.calendar_events validate constraint calendar_events_source_document_fk;
create unique index calendar_events_workspace_create_request_uidx on public.calendar_events(workspace_id,create_request_id) where create_request_id is not null;
create index calendar_events_source_document_id_idx on public.calendar_events(source_document_id) where source_document_id is not null;
create index calendar_events_workspace_local_date_idx on public.calendar_events(workspace_id,source_local_date,starts_at);

alter table public.workspace_import_batches drop constraint if exists workspace_import_batches_task_manifest_check;
alter table public.workspace_import_batches add constraint workspace_import_batches_task_manifest_check
 check((manifest_protocol is null and manifest_entries is null)
   or (manifest_protocol in ('aiask-task-manifest-v1','aiask-calendar-manifest-v1') and pg_catalog.jsonb_typeof(manifest_entries)='array')) not valid;
alter table public.workspace_import_batches validate constraint workspace_import_batches_task_manifest_check;

create function public.calendar_set_updated_at() returns trigger language plpgsql security definer set search_path=''
as $fn$ begin
 if old.version>=2147483647 then raise exception using errcode='22003',message='calendar_version_exhausted'; end if;
 new.updated_at:=pg_catalog.clock_timestamp(); new.version:=old.version+1; return new;
end $fn$;
create trigger calendar_events_set_updated_at before update on public.calendar_events for each row execute function public.calendar_set_updated_at();

create function public.calendar_parse_write_payload(p jsonb,p_partial boolean) returns public.calendar_events
language plpgsql security definer set search_path=''
as $fn$
declare e public.calendar_events%rowtype; k text; n integer;
 allowed constant text[]:=array['title','notes','priority','source_local_date','source_local_time','timezone_name','idea_id','task_id','source_document_id'];
begin
 if p is null or pg_catalog.jsonb_typeof(p) is distinct from 'object' then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 select count(*) into n from pg_catalog.jsonb_object_keys(p);
 if n=0 or (not p_partial and (n<>9 or not(p ?& allowed))) then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 for k in select x from pg_catalog.jsonb_object_keys(p) x loop
   if k<>all(allowed) then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
   if pg_catalog.jsonb_typeof(p->k) not in ('string','null') then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 end loop;
 begin select * into e from pg_catalog.jsonb_populate_record(null::public.calendar_events,p);
 exception when others then raise exception using errcode='22023',message='calendar_invalid_input'; end;
 if p?'title' and (e.title is null or char_length(btrim(e.title,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) not between 1 and 300)
   or p?'notes' and char_length(coalesce(e.notes,''))>1000
   or p?'priority' and e.priority not in ('urgent','attention','onTrack')
   or p?'source_local_date' and (e.source_local_date is null or e.source_local_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
   or p?'source_local_time' and e.source_local_time is not null and e.source_local_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$'
   or p?'timezone_name' and e.timezone_name is not null and char_length(e.timezone_name)>100
   or exists(select 1 from unnest(array[e.idea_id::text,e.task_id::text,e.source_document_id::text]) q(v)
     where q.v is not null and q.v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then
   raise exception using errcode='22023',message='calendar_invalid_input';
 end if;
 if e.source_local_date is not null then begin perform e.source_local_date::date; exception when others then raise exception using errcode='22023',message='calendar_invalid_input'; end; end if;
 if e.source_local_time is not null then begin perform e.source_local_time::time; exception when others then raise exception using errcode='22023',message='calendar_invalid_input'; end; end if;
 return e;
end $fn$;

create function public.calendar_resolve_schedule(p_date text,p_time text,p_zone text)
returns table(starts_at timestamptz,schedule_resolution_status text)
language plpgsql stable security definer set search_path=''
as $fn$
declare local_dt timestamp without time zone; candidates timestamptz[]; n integer;
begin
 starts_at:=null; schedule_resolution_status:='needs_review';
 if p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or p_zone is null or char_length(p_zone)>100
   or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_zone) then return next; return; end if;
 begin local_dt:=p_date::date+p_time::time; exception when others then return next; return; end;
 select pg_catalog.array_agg(distinct candidate) into candidates from (
   select ((local_dt-((sample at time zone p_zone)-(sample at time zone 'UTC'))) at time zone 'UTC') candidate
   from pg_catalog.generate_series((local_dt at time zone 'UTC')-interval '36 hours',(local_dt at time zone 'UTC')+interval '36 hours',interval '3 hours') as gs(sample)
 ) q where candidate at time zone p_zone=local_dt;
 n:=coalesce(pg_catalog.cardinality(candidates),0);
 if n=1 then starts_at:=candidates[1]; schedule_resolution_status:='resolved'; end if;
 return next;
end $fn$;

create function public.calendar_assert_reference_ownership(w uuid,u uuid,i uuid,t uuid,d uuid)
returns void language plpgsql security definer set search_path=''
as $fn$ begin
 if i is not null and not exists(select 1 from public.ideas where id=i and workspace_id=w)
   or t is not null and not exists(select 1 from public.tasks where id=t and workspace_id=w)
   or d is not null and not exists(select 1 from public.documents where id=d and user_id=u) then
   raise exception using errcode='42501',message='calendar_reference_not_authorized';
 end if;
end $fn$;

create function public.calendar_event_write_hash(e public.calendar_events) returns text
language sql immutable security definer set search_path=''
as $fn$ select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
 'title',e.title,'notes',coalesce(e.notes,''),'priority',e.priority,'source_local_date',e.source_local_date,
 'source_local_time',e.source_local_time,'timezone_name',e.timezone_name,'idea_id',e.idea_id,'task_id',e.task_id,
 'source_document_id',e.source_document_id)::text,'UTF8')),'hex') $fn$;

create function public.create_personal_calendar_event(p_request_id uuid,p_event jsonb)
returns setof public.calendar_events language plpgsql security definer set search_path=''
as $fn$
declare u uuid:=(select auth.uid()); w uuid; e public.calendar_events%rowtype; saved public.calendar_events%rowtype; sched record; h text;
begin
 if u is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_request_id is null then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 w:=public.task_current_personal_workspace(); e:=public.calendar_parse_write_payload(p_event,false);
 perform public.calendar_assert_reference_ownership(w,u,e.idea_id,e.task_id,e.source_document_id);
 select * into sched from public.calendar_resolve_schedule(e.source_local_date,e.source_local_time,e.timezone_name);
 e.starts_at:=sched.starts_at; e.schedule_resolution_status:=sched.schedule_resolution_status; h:=public.calendar_event_write_hash(e);
 insert into public.calendar_events(workspace_id,task_id,idea_id,source_document_id,title,notes,priority,starts_at,source_local_date,source_local_time,timezone_name,schedule_resolution_status,version,create_request_id,create_payload_hash)
 values(w,e.task_id,e.idea_id,e.source_document_id,e.title,nullif(e.notes,''),e.priority,e.starts_at,e.source_local_date,e.source_local_time,e.timezone_name,e.schedule_resolution_status,1,p_request_id,h)
 on conflict(workspace_id,create_request_id) where create_request_id is not null do nothing returning * into saved;
 if not found then
  select * into saved from public.calendar_events where workspace_id=w and create_request_id=p_request_id for update;
  if not found or saved.create_payload_hash is distinct from h then raise exception using errcode='23505',message='calendar_idempotency_conflict'; end if;
 end if;
 return next saved;
end $fn$;

create function public.update_personal_calendar_event(p_event_id uuid,p_expected_version integer,p_changes jsonb)
returns setof public.calendar_events language plpgsql security definer set search_path=''
as $fn$
declare u uuid:=(select auth.uid()); w uuid; oldrow public.calendar_events%rowtype; e public.calendar_events%rowtype;
 p public.calendar_events%rowtype; payload jsonb; sched record;
begin
 if u is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_event_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 w:=public.task_current_personal_workspace();
 select * into oldrow from public.calendar_events where id=p_event_id and workspace_id=w for update;
 if not found or oldrow.version<>p_expected_version then raise exception using errcode='40001',message='calendar_not_found_or_version_conflict'; end if;
 p:=public.calendar_parse_write_payload(p_changes,true);
 payload:=pg_catalog.jsonb_build_object('title',oldrow.title,'notes',coalesce(oldrow.notes,''),'priority',oldrow.priority,
  'source_local_date',oldrow.source_local_date,'source_local_time',oldrow.source_local_time,'timezone_name',oldrow.timezone_name,
  'idea_id',oldrow.idea_id,'task_id',oldrow.task_id,'source_document_id',oldrow.source_document_id)||p_changes;
 e:=public.calendar_parse_write_payload(payload,false);
 perform public.calendar_assert_reference_ownership(w,u,e.idea_id,e.task_id,e.source_document_id);
 if p_changes?'source_local_date' or p_changes?'source_local_time' or p_changes?'timezone_name' then
  select * into sched from public.calendar_resolve_schedule(e.source_local_date,e.source_local_time,e.timezone_name);
  e.starts_at:=sched.starts_at; e.schedule_resolution_status:=sched.schedule_resolution_status;
 else e.starts_at:=oldrow.starts_at; e.schedule_resolution_status:=oldrow.schedule_resolution_status; end if;
 update public.calendar_events set title=e.title,notes=nullif(e.notes,''),priority=e.priority,
  source_local_date=e.source_local_date,source_local_time=e.source_local_time,timezone_name=e.timezone_name,
  starts_at=e.starts_at,schedule_resolution_status=e.schedule_resolution_status,idea_id=e.idea_id,task_id=e.task_id,source_document_id=e.source_document_id
 where id=p_event_id and workspace_id=w and version=p_expected_version returning * into oldrow;
 if not found then raise exception using errcode='40001',message='calendar_not_found_or_version_conflict'; end if;
 return next oldrow;
end $fn$;

create function public.delete_personal_calendar_event(p_event_id uuid,p_expected_version integer)
returns boolean language plpgsql security definer set search_path=''
as $fn$ declare w uuid; begin
 if (select auth.uid()) is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_event_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='calendar_invalid_input'; end if;
 w:=public.task_current_personal_workspace();
 delete from public.calendar_events where id=p_event_id and workspace_id=w and version=p_expected_version;
 if not found then raise exception using errcode='40001',message='calendar_not_found_or_version_conflict'; end if;
 return true;
end $fn$;


create function public.calendar_manifest_entry_hash(p_entries jsonb,p_source_record_id text)
returns text language sql immutable security definer set search_path=''
as $fn$ select e.value->>'payloadHash' from pg_catalog.jsonb_array_elements(p_entries) e(value)
 where e.value->>'sourceRecordId'=p_source_record_id limit 1 $fn$;

create function public.start_calendar_import_batch(p_manifest_entries jsonb,p_source_schema_version integer,p_confirmed boolean)
returns uuid language plpgsql security definer set search_path=''
as $fn$
declare u uuid:=(select auth.uid()); w uuid; entries jsonb; body text; h text; bid uuid; stored jsonb; protocol text;
begin
 if u is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_confirmed is not true then raise exception using errcode='42501',message='calendar_import_confirmation_required'; end if;
 if p_source_schema_version is distinct from 1 or p_manifest_entries is null or pg_catalog.jsonb_typeof(p_manifest_entries) is distinct from 'array'
  or pg_catalog.jsonb_array_length(p_manifest_entries)>5000 or pg_catalog.pg_column_size(p_manifest_entries)>2097152 then
  raise exception using errcode='22023',message='calendar_manifest_invalid'; end if;
 if exists(select 1 from pg_catalog.jsonb_array_elements(p_manifest_entries) e(value)
   where case when pg_catalog.jsonb_typeof(e.value)='object' then
     (select count(*) from pg_catalog.jsonb_object_keys(e.value))<>2
      or not(e.value ?& array['sourceRecordId','payloadHash']) or char_length(btrim(e.value->>'sourceRecordId')) not between 1 and 200
      or (e.value->>'payloadHash') !~ '^[0-9a-f]{64}$'
    else true end) then
  raise exception using errcode='22023',message='calendar_manifest_invalid'; end if;
 if (select count(*)<>count(distinct ((e.value->>'sourceRecordId') collate "C")) from pg_catalog.jsonb_array_elements(p_manifest_entries) e(value)) then
  raise exception using errcode='22023',message='calendar_manifest_duplicate_source_id'; end if;
 select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('sourceRecordId',e.value->>'sourceRecordId','payloadHash',e.value->>'payloadHash')
  order by (e.value->>'sourceRecordId') collate "C"),'[]'::jsonb) into entries from pg_catalog.jsonb_array_elements(p_manifest_entries) e(value);
 select coalesce(pg_catalog.string_agg(pg_catalog.octet_length(e.value->>'sourceRecordId')::text||':'||(e.value->>'sourceRecordId')||':'||(e.value->>'payloadHash')||E'\n',''
  order by (e.value->>'sourceRecordId') collate "C"),'') into body from pg_catalog.jsonb_array_elements(entries) e(value);
 h:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('aiask-calendar'||E'\n'||'1'||E'\n'||body,'UTF8')),'hex');
 w:=public.task_current_personal_workspace();
 insert into public.workspace_import_batches(workspace_id,initiated_by,source,source_schema_version,manifest_hash,manifest_entries,manifest_protocol,status)
 values(w,u,'browser_local_storage',1,h,entries,'aiask-calendar-manifest-v1','importing')
 on conflict(workspace_id,source,manifest_hash) where manifest_hash is not null
 do update set manifest_violation=false,status=case when public.workspace_import_batches.status='completed' then 'completed' else 'importing' end,
  updated_at=pg_catalog.transaction_timestamp()
 where public.workspace_import_batches.initiated_by=u
 returning id,manifest_entries,manifest_protocol into bid,stored,protocol;
 if bid is null then raise exception using errcode='42501',message='calendar_import_manifest_not_authorized'; end if;
 if protocol is distinct from 'aiask-calendar-manifest-v1' or stored is distinct from entries then raise exception using errcode='23505',message='calendar_manifest_hash_collision'; end if;
 return bid;
end $fn$;

create function public.import_local_calendar_event(p_batch_id uuid,p_source_record_id text,p_payload_hash text,p_canonical_payload text)
returns table(target_id uuid,target_version integer,status text,error_code text)
language plpgsql security definer set search_path=''
as $fn$
declare u uuid:=(select auth.uid()); w uuid; b public.workspace_import_batches%rowtype; expected text;
 payload jsonb; canonical text; actual text; item public.workspace_import_items%rowtype;
 e public.calendar_events%rowtype; saved public.calendar_events%rowtype; sched record; err text;
 task_source text; idea_source text; task_ref uuid; idea_ref uuid;
begin
 if u is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_batch_id is null or p_source_record_id is null or char_length(btrim(p_source_record_id)) not between 1 and 200
  or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$' or p_canonical_payload is null or pg_catalog.octet_length(p_canonical_payload)>32768 then
  raise exception using errcode='22023',message='calendar_import_envelope_invalid'; end if;
 w:=public.task_current_personal_workspace();
 select batch.* into b from public.workspace_import_batches as batch where batch.id=p_batch_id and batch.workspace_id=w and batch.initiated_by=u
  and batch.source='browser_local_storage' and batch.manifest_protocol='aiask-calendar-manifest-v1' and batch.status in ('importing','partial','completed') for update;
 if not found then raise exception using errcode='42501',message='calendar_import_batch_not_authorized'; end if;
 expected:=public.calendar_manifest_entry_hash(b.manifest_entries,p_source_record_id);
 if expected is null then
  update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
  return query select null::uuid,null::integer,'needs_review'::text,'manifest_record_unexpected'::text; return;
 end if;
 insert into public.workspace_import_items(workspace_id,batch_id,source_key,source_record_id,record_type,payload_hash,status)
 values(w,p_batch_id,'aiask-planner',p_source_record_id,'calendar_event',expected,'pending')
 on conflict(workspace_id,source_key,record_type,source_record_id) do nothing;
 select * into item from public.workspace_import_items where workspace_id=w and source_key='aiask-planner'
  and record_type='calendar_event' and source_record_id=p_source_record_id for update;
 begin payload:=p_canonical_payload::jsonb; exception when others then payload:=null; end;
 if payload is null then
  err:='canonical_payload_invalid';
 elsif pg_catalog.jsonb_typeof(payload) is distinct from 'object' then
  err:='canonical_payload_invalid';
 elsif (select count(*) from pg_catalog.jsonb_object_keys(payload))<>11
   or not(payload ?& array['sourceKey','schemaVersion','title','description','scheduledDate','scheduledTime','priority','timezoneName','ideaSourceRecordId','taskSourceRecordId','sourceDocumentId'])
   or exists(select 1 from pg_catalog.jsonb_object_keys(payload) k(key) where k.key<>all(array[
    'sourceKey','schemaVersion','title','description','scheduledDate','scheduledTime','priority','timezoneName','ideaSourceRecordId','taskSourceRecordId','sourceDocumentId']::text[])) then
  err:='canonical_payload_invalid';
 else
  canonical:='{"sourceKey":'||(payload->'sourceKey')::text||',"schemaVersion":'||(payload->'schemaVersion')::text||
   ',"title":'||(payload->'title')::text||',"description":'||(payload->'description')::text||
   ',"scheduledDate":'||(payload->'scheduledDate')::text||',"scheduledTime":'||coalesce((payload->'scheduledTime')::text,'null')||
   ',"priority":'||(payload->'priority')::text||',"timezoneName":'||coalesce((payload->'timezoneName')::text,'null')||
   ',"ideaSourceRecordId":'||coalesce((payload->'ideaSourceRecordId')::text,'null')||
   ',"taskSourceRecordId":'||coalesce((payload->'taskSourceRecordId')::text,'null')||
   ',"sourceDocumentId":'||coalesce((payload->'sourceDocumentId')::text,'null')||'}';
  actual:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_canonical_payload,'UTF8')),'hex');
  if p_canonical_payload is distinct from canonical or payload->>'sourceKey' is distinct from 'aiask-planner'
    or payload->>'schemaVersion' is distinct from '1' or actual is distinct from p_payload_hash or expected is distinct from p_payload_hash then
   err:='manifest_payload_mismatch';
  elsif payload->>'scheduledTime' is not null and pg_catalog.jsonb_typeof(payload->'scheduledTime') is distinct from 'string'
    or payload->>'timezoneName' is not null and pg_catalog.jsonb_typeof(payload->'timezoneName') is distinct from 'string'
    or payload->>'ideaSourceRecordId' is not null and pg_catalog.jsonb_typeof(payload->'ideaSourceRecordId') is distinct from 'string'
    or payload->>'taskSourceRecordId' is not null and pg_catalog.jsonb_typeof(payload->'taskSourceRecordId') is distinct from 'string'
    or payload->>'sourceDocumentId' is not null and pg_catalog.jsonb_typeof(payload->'sourceDocumentId') is distinct from 'string' then err:='canonical_payload_invalid';
  end if;
 end if;
 if err is null then
  begin
   e:=public.calendar_parse_write_payload(pg_catalog.jsonb_build_object('title',payload->'title','notes',payload->'description',
    'priority',payload->'priority','source_local_date',payload->'scheduledDate','source_local_time',payload->'scheduledTime',
    'timezone_name',payload->'timezoneName','idea_id',null,'task_id',null,'source_document_id',payload->'sourceDocumentId'),false);
   task_source:=nullif(payload->>'taskSourceRecordId',''); idea_source:=nullif(payload->>'ideaSourceRecordId','');
   if task_source is not null then
    select i.target_id into task_ref from public.workspace_import_items i join public.tasks t on t.id=i.target_id and t.workspace_id=w
     where i.workspace_id=w and i.source_key='aiask-planner' and i.record_type='task' and i.source_record_id=task_source and i.status='imported';
    if task_ref is null and task_source ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and exists(select 1 from public.tasks where id=task_source::uuid and workspace_id=w) then task_ref:=task_source::uuid; end if;
    if task_ref is null then err:='calendar_task_reference_not_imported'; end if;
   end if;
   if idea_source is not null then
    select i.target_id into idea_ref from public.workspace_import_items i join public.ideas x on x.id=i.target_id and x.workspace_id=w
     where i.workspace_id=w and i.source_key='aiask-idea-box' and i.record_type='idea' and i.source_record_id=idea_source and i.status='imported';
    if idea_ref is null and idea_source ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and exists(select 1 from public.ideas where id=idea_source::uuid and workspace_id=w) then idea_ref:=idea_source::uuid; end if;
    if idea_ref is null then err:='calendar_idea_reference_not_imported'; end if;
   end if;
   e.task_id:=task_ref; e.idea_id:=idea_ref;
   perform public.calendar_assert_reference_ownership(w,u,e.idea_id,e.task_id,e.source_document_id);
   select * into sched from public.calendar_resolve_schedule(e.source_local_date,e.source_local_time,e.timezone_name);
   e.starts_at:=sched.starts_at; e.schedule_resolution_status:=sched.schedule_resolution_status;
  exception when sqlstate '22023' then err:='calendar_import_payload_invalid';
   when sqlstate '42501' then err:='calendar_reference_not_authorized';
   when foreign_key_violation or check_violation then err:='calendar_constraints_rejected';
   when others then err:='calendar_import_payload_invalid';
  end;
 end if;
 if item.status='imported' then
  if item.payload_hash is distinct from expected or item.target_id is null or err is not null then err:=coalesce(err,'source_payload_changed');
  else
   select * into saved from public.calendar_events where id=item.target_id and workspace_id=w for update;
   if not found then err:='import_target_deleted';
   elsif saved.version is distinct from item.target_version or saved.title is distinct from e.title
    or saved.notes is distinct from nullif(e.notes,'') or saved.priority is distinct from e.priority
    or saved.source_local_date is distinct from e.source_local_date or saved.source_local_time is distinct from e.source_local_time
    or saved.timezone_name is distinct from e.timezone_name or saved.idea_id is distinct from e.idea_id
    or saved.task_id is distinct from e.task_id or saved.source_document_id is distinct from e.source_document_id then err:='import_target_changed';
   else
    update public.workspace_import_items set batch_id=p_batch_id,updated_at=pg_catalog.transaction_timestamp() where id=item.id;
    return query select saved.id,saved.version,'already_imported'::text,null::text; return;
   end if;
  end if;
 elsif item.status in ('needs_review','skipped') then
  return query select item.target_id,item.target_version,'needs_review'::text,coalesce(item.last_error_code,'needs_review'); return;
 elsif item.payload_hash is not null and item.payload_hash is distinct from expected then err:='source_payload_changed'; end if;
 if err is not null then
  update public.workspace_import_items set batch_id=p_batch_id,status='needs_review',last_error_code=err,updated_at=pg_catalog.transaction_timestamp() where id=item.id;
  update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
  return query select item.target_id,item.target_version,'needs_review'::text,err; return;
 end if;
 if b.status='completed' then
  update public.workspace_import_items set status='needs_review',last_error_code='completed_batch_missing_record',updated_at=pg_catalog.transaction_timestamp() where id=item.id;
  update public.workspace_import_batches set manifest_violation=true,status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
  return query select item.target_id,item.target_version,'needs_review'::text,'completed_batch_missing_record'::text; return;
 end if;
 insert into public.calendar_events(workspace_id,task_id,idea_id,source_document_id,title,notes,priority,starts_at,
  source_local_date,source_local_time,timezone_name,schedule_resolution_status,version)
 values(w,e.task_id,e.idea_id,e.source_document_id,e.title,nullif(e.notes,''),e.priority,e.starts_at,
  e.source_local_date,e.source_local_time,e.timezone_name,e.schedule_resolution_status,1) returning * into saved;
 update public.workspace_import_items set batch_id=p_batch_id,target_id=saved.id,target_version=saved.version,payload_hash=expected,
  status='imported',last_error_code=null,imported_at=pg_catalog.transaction_timestamp(),updated_at=pg_catalog.transaction_timestamp() where id=item.id;
 update public.workspace_import_batches set status='importing',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
 return query select saved.id,saved.version,'imported'::text,null::text;
end $fn$;

create function public.mark_local_calendar_import_failed(p_batch_id uuid,p_source_record_id text,p_payload_hash text,p_error_code text)
returns void language plpgsql security definer set search_path=''
as $fn$ declare w uuid; b public.workspace_import_batches%rowtype; expected text;
begin
 if (select auth.uid()) is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 if p_batch_id is null or p_source_record_id is null or char_length(btrim(p_source_record_id)) not between 1 and 200
  or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$' or p_error_code is null or p_error_code not in ('import_failed','verification_failed') then
  raise exception using errcode='22023',message='calendar_import_envelope_invalid'; end if;
 w:=public.task_current_personal_workspace();
 select * into b from public.workspace_import_batches where id=p_batch_id and workspace_id=w and initiated_by=(select auth.uid())
  and manifest_protocol='aiask-calendar-manifest-v1' for update;
 if not found then raise exception using errcode='42501',message='calendar_import_batch_not_authorized'; end if;
 expected:=public.calendar_manifest_entry_hash(b.manifest_entries,p_source_record_id);
 if expected is distinct from p_payload_hash then raise exception using errcode='42501',message='calendar_manifest_payload_mismatch'; end if;
 update public.workspace_import_items set status=case when p_error_code='verification_failed' and status='imported' then 'needs_review' else 'failed' end,last_error_code=p_error_code,updated_at=pg_catalog.transaction_timestamp()
 where workspace_id=w and batch_id=p_batch_id and source_key='aiask-planner' and record_type='calendar_event'
  and source_record_id=p_source_record_id and payload_hash=p_payload_hash
  and (status in ('pending','failed') or (status='imported' and p_error_code='verification_failed'));
 if not found then raise exception using errcode='42501',message='calendar_import_item_not_retryable'; end if;
 update public.workspace_import_batches set status='partial',manifest_violation=manifest_violation or p_error_code='verification_failed',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id;
end $fn$;

create function public.finish_calendar_import_batch(p_batch_id uuid) returns text
language plpgsql security definer set search_path=''
as $fn$ declare w uuid; b public.workspace_import_batches%rowtype; expected integer; items integer; valid integer;
begin
 if (select auth.uid()) is null then raise exception using errcode='28000',message='calendar_auth_required'; end if;
 w:=public.task_current_personal_workspace();
 select * into b from public.workspace_import_batches where id=p_batch_id and workspace_id=w and initiated_by=(select auth.uid())
  and source='browser_local_storage' and manifest_protocol='aiask-calendar-manifest-v1' for update;
 if not found then raise exception using errcode='42501',message='calendar_import_batch_not_authorized'; end if;
 expected:=pg_catalog.jsonb_array_length(b.manifest_entries);
 select count(*) into items from public.workspace_import_items where batch_id=p_batch_id and workspace_id=w and source_key='aiask-planner' and record_type='calendar_event';
 select count(*) into valid from pg_catalog.jsonb_array_elements(b.manifest_entries) e(value)
  join public.workspace_import_items i on i.batch_id=p_batch_id and i.workspace_id=w and i.source_key='aiask-planner' and i.record_type='calendar_event'
   and i.source_record_id=e.value->>'sourceRecordId' and i.payload_hash=e.value->>'payloadHash' and i.status='imported' and i.target_id is not null and i.target_version is not null
  join public.calendar_events c on c.id=i.target_id and c.workspace_id=w and c.version=i.target_version;
 if items=expected and valid=expected and not b.manifest_violation then
  update public.workspace_import_batches set status='completed',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id; return 'completed';
 end if;
 update public.workspace_import_batches set status='partial',updated_at=pg_catalog.transaction_timestamp() where id=p_batch_id; return 'partial';
end $fn$;

revoke all privileges on table public.calendar_events from public,anon,authenticated;
grant select on table public.calendar_events to authenticated;
do $columns$
declare cols text; privilege text;
begin
 select pg_catalog.string_agg(pg_catalog.format('%I',attname),',') into cols from pg_catalog.pg_attribute
  where attrelid='public.calendar_events'::regclass and attnum>0 and not attisdropped;
 foreach privilege in array array['select','insert','update','references'] loop
  execute pg_catalog.format('revoke %s (%s) on table public.calendar_events from public,anon,authenticated',privilege,cols);
 end loop;
end $columns$;

revoke all on function public.calendar_set_updated_at() from public,anon,authenticated;
revoke all on function public.calendar_parse_write_payload(jsonb,boolean) from public,anon,authenticated;
revoke all on function public.calendar_resolve_schedule(text,text,text) from public,anon,authenticated;
revoke all on function public.calendar_assert_reference_ownership(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.calendar_event_write_hash(public.calendar_events) from public,anon,authenticated;
revoke all on function public.calendar_manifest_entry_hash(jsonb,text) from public,anon,authenticated;
revoke all on function public.create_personal_calendar_event(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.update_personal_calendar_event(uuid,integer,jsonb) from public,anon,authenticated;
revoke all on function public.delete_personal_calendar_event(uuid,integer) from public,anon,authenticated;
revoke all on function public.start_calendar_import_batch(jsonb,integer,boolean) from public,anon,authenticated;
revoke all on function public.import_local_calendar_event(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.mark_local_calendar_import_failed(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.finish_calendar_import_batch(uuid) from public,anon,authenticated;
grant execute on function public.create_personal_calendar_event(uuid,jsonb) to authenticated;
grant execute on function public.update_personal_calendar_event(uuid,integer,jsonb) to authenticated;
grant execute on function public.delete_personal_calendar_event(uuid,integer) to authenticated;
grant execute on function public.start_calendar_import_batch(jsonb,integer,boolean) to authenticated;
grant execute on function public.import_local_calendar_event(uuid,text,text,text) to authenticated;
grant execute on function public.mark_local_calendar_import_failed(uuid,text,text,text) to authenticated;
grant execute on function public.finish_calendar_import_batch(uuid) to authenticated;

do $security_check$
begin
 if pg_catalog.has_table_privilege('authenticated','public.calendar_events','insert')
  or pg_catalog.has_table_privilege('authenticated','public.calendar_events','update')
  or pg_catalog.has_table_privilege('authenticated','public.calendar_events','delete')
  or pg_catalog.has_table_privilege('anon','public.calendar_events','select')
  or pg_catalog.has_table_privilege('anon','public.calendar_events','insert')
  or pg_catalog.has_table_privilege('anon','public.calendar_events','update')
  or pg_catalog.has_table_privilege('anon','public.calendar_events','delete') then
  raise exception 'calendar_effective_grant_postcondition_failed';
 end if;
end $security_check$;
