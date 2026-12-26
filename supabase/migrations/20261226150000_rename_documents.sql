-- An uploaded file can get another title. Every other column stays as it was saved:
-- the grant names one column, and the policy limits it to the user's own rows.

grant update (title) on public.documents to authenticated;

drop policy if exists "Users can rename their documents" on public.documents;
create policy "Users can rename their documents" on public.documents
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
