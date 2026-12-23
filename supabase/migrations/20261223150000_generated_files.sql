-- Files created by AIASK (Excel now; Word and PDF later). Forward-only and
-- additive: no existing table, row, or stored file is changed.
do $preflight$
begin
  if to_regclass('public.ai_conversations') is null or to_regclass('public.documents') is null
    or to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'generated_files_schema_precondition_failed';
  end if;
end
$preflight$;

-- The id is the artifact id, so saving the same workbook twice is a no-op.
-- parent_id is the previous version. It has no foreign key because the parent
-- can be saved later than its child.
create table public.generated_files (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid,
  version integer not null default 1 check (version between 1 and 10000),
  kind text not null check (kind in ('xlsx', 'docx', 'pdf')),
  title text not null check (char_length(title) between 1 and 180),
  source_label text check (source_label is null or char_length(source_label) between 1 and 400),
  file_name text not null,
  byte_size bigint not null check (byte_size between 1 and 10485760),
  storage_path text not null unique,
  conversation_id uuid references public.ai_conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  -- A deleted file keeps this marker so it is not restored from its conversation.
  deleted_at timestamptz,
  constraint generated_files_parent_is_other check (parent_id is null or parent_id <> id),
  constraint generated_files_path_matches_owner check (
    storage_path = user_id::text || '/' || id::text || '.' || kind
  ),
  constraint generated_files_name_is_plain check (
    char_length(file_name) between 1 and 240
    and position('/' in file_name) = 0 and position(chr(92) in file_name) = 0
    and lower(right(file_name, char_length(kind) + 1)) = '.' || kind
  )
);

create index generated_files_user_created_idx on public.generated_files(user_id, created_at desc);
create index generated_files_conversation_idx on public.generated_files(conversation_id);

alter table public.generated_files enable row level security;

create policy "Users can read their generated files" on public.generated_files
  for select to authenticated using (user_id = (select auth.uid()));

create policy "Users can create their generated files" on public.generated_files
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and (conversation_id is null or exists (
      select 1 from public.ai_conversations conversation
      where conversation.id = conversation_id and conversation.user_id = (select auth.uid())
    ))
  );

create policy "Users can update their generated files" on public.generated_files
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.generated_files from anon, authenticated;
grant select, insert on public.generated_files to authenticated;
grant update (title, source_label, deleted_at) on public.generated_files to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'aiask-generated-files', 'aiask-generated-files', false, 10485760,
  array[
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/pdf'
  ]::text[]
);

create policy "Users can read their generated file contents" on storage.objects
  for select to authenticated using (
    bucket_id = 'aiask-generated-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Users can save their generated file contents" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'aiask-generated-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Users can delete their generated file contents" on storage.objects
  for delete to authenticated using (
    bucket_id = 'aiask-generated-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
