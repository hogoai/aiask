# Proactive workflow capacity and retention

The cloud snapshot currently has two hard limits:

- Up to 100 workflow cases, task sources, and conversation sources per snapshot.
- Up to 240 KiB in the browser client, leaving margin below PostgreSQL's 256 KiB row-state limit.

The client checks these limits before sending a write. The database independently enforces the 100-item and 256 KiB limits. A capacity rejection is explicit; it does not prune question history, user feedback, active workflows, or source records. A proposed write is not reported as saved or as a confirmed question unless the authoritative save succeeds. Previously saved state remains unchanged; the latest rejected change is not confirmed.

Question history is append-only in the current state contract, and workflow accumulation can eventually reach these bounds. There is no automatic archival or compaction in this release.

## Follow-up archival design

Before enabling archival, design and review an account-scoped archive record that preserves resolved workflow cases, answers, feedback, and their original timestamps. Archival should be transactional: verify the current snapshot version and hash, write and verify the archive, then compact the active snapshot in the same transaction. Do not archive active, waiting, snoozed, or follow-up workflows.

Keep compact authoritative evidence for daily quota and duplicate prevention after archival. This must include UTC-day issuance counts and the case identity, trigger key, and source revision used for deduplication, so moving history out of the active snapshot cannot reopen a quota or permit a repeated question. Archive reads should be account-scoped and available for review. Any retention period, deletion policy, schema/RPC changes, or user-facing archive controls require separate design and approval.

Until that follow-up is implemented and tested, the system fails closed at capacity and tells the user that the latest change was not confirmed. No history is silently deleted.
