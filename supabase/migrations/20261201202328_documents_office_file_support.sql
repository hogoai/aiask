-- Allow common Microsoft Excel and Word document formats in the private
-- Letters & Documents library. This keeps the existing private bucket and
-- 10 MB per-file limit unchanged.

alter table public.documents
  drop constraint if exists documents_file_metadata_complete;

alter table public.documents
  add constraint documents_file_metadata_complete check (
    (storage_path is null and file_name is null and mime_type is null and byte_size is null
      and classification = 'Note & Idea' and nullif(btrim(note_text), '') is not null)
    or
    (storage_path is not null and file_name is not null and char_length(file_name) between 1 and 240
      and mime_type is not null and byte_size is not null and mime_type in (
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ) and byte_size between 1 and 10485760)
  );

update storage.buckets
set allowed_mime_types = array[
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]::text[]
where id = 'aiask-private-documents';
