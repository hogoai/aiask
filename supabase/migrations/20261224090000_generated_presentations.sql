-- Allow PowerPoint files made by AIASK. Forward-only: no row or stored file is changed.
do $preflight$
begin
  if to_regclass('public.generated_files') is null
    or not exists (select 1 from storage.buckets where id = 'aiask-generated-files')
    or not exists (select 1 from pg_catalog.pg_constraint
      where conrelid = to_regclass('public.generated_files') and conname = 'generated_files_kind_check') then
    raise exception 'generated_presentations_schema_precondition_failed';
  end if;
end
$preflight$;

alter table public.generated_files drop constraint generated_files_kind_check;
alter table public.generated_files add constraint generated_files_kind_check
  check (kind in ('xlsx', 'docx', 'pdf', 'pptx'));

update storage.buckets
set allowed_mime_types = array_append(allowed_mime_types, 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
where id = 'aiask-generated-files'
  and not ('application/vnd.openxmlformats-officedocument.presentationml.presentation' = any (allowed_mime_types));
