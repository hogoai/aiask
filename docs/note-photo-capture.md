# Quick Capture and file conversations

## Storage and recovery

No migration, new bucket, public URL or service key is required. The personal Workspace owns the existing idea row. Each note has at most one original object in aiask-private-documents at `<auth.uid()>/notes/<idea UUID>`. Existing Storage RLS checks the first path segment for list, download, insert and delete. The Notes list displays attachments only for the current account's returned ideas. No attachment contents enter localStorage, the Notes table, Calendar, exports or general Workspace snapshots.

The current schema requires a nonempty body. A photo without typed text uses the English caption “Photo note”. Save creates the row before uploading. The user can retry in the same page using the existing UUID. The original is never overwritten. After an ambiguous transfer, matching bytes count as success. Leaving during a failed transfer can leave a text-only note. Deleting the photo retains the note. Deleting a note removes the object after deleting the row. These are separate operations. If storage cleanup fails, the error is surfaced and an orphan can remain private. Verify the owner and deleted UUID before any manual cleanup.

Roll back application code to the previous version to hide the attachment UI. Existing text remains readable and the private originals remain stored. Do not delete the bucket. Older code will not clean up photo objects when deleting notes.

## Sharing and validation

Only explicit Selected Note sharing sends the photo to DeepSeek. The option starts off, remains visible for follow-ups and resets on scope changes. Server-side checks use the authenticated user's personal Workspace and fetch fresh note text and original bytes. Answers remain in normal AI conversation history. Use non-sensitive fixtures until third-party processing and transfer review is complete. Demo supports local text only.

Run node --test tests/note-photos.test.cjs tests/document-vision.test.cjs for synthetic fixtures and mocked account, storage and model responses. For device acceptance use a non-sensitive JPEG, PNG or WebP under 10 MiB. Verify camera and gallery, cancellation, portrait orientation, keyboard and preview. Check text-only, photo-only and combined captures, reload from a second device, attempt access from a different account, interrupt upload and retry, and delete an attachment and an entire note. Verify no provider traffic on save and one selected source on each opted-in turn. Test repeated retries after a lost response and inspect conversation row counts without logging content.
