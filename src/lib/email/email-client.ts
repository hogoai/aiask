import type { EmailContent, EmailSnapshot } from "./email-contracts";

const running = new Map<string, Promise<void>>();
const waiting = new Map<string, () => void>();

async function store({ draft }: EmailSnapshot, content: EmailContent) {
  const response = await fetch(`/api/ai/conversations/${encodeURIComponent(draft.conversationId)}/email`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, keepalive: JSON.stringify(content).length < 20_000,
    body: JSON.stringify({ message: draft.requestMessageId, draft: draft.id, content }), signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The changes could not be saved.");
}

/** Save edits one after another, so an older text can never replace a newer one. */
export function saveEmailEdit(snapshot: EmailSnapshot, content: EmailContent) {
  const id = snapshot.draft.id;
  waiting.delete(id);
  const next = (running.get(id) ?? Promise.resolve()).catch(() => {}).then(() => store(snapshot, content));
  running.set(id, next);
  void next.catch(() => {}).then(() => { if (running.get(id) === next) running.delete(id); });
  return next;
}

/** Register an edit that is saved after a short pause, or at once by settleEmailEdits. */
export function queueEmailEdit(id: string, save: () => void) {
  waiting.set(id, save);
}
export function dropQueuedEmailEdit(id: string) {
  waiting.delete(id);
}

/** Wait until every edit is stored. The assistant then continues from what the user sees. */
export async function settleEmailEdits() {
  for (const save of [...waiting.values()]) save();
  await Promise.all(running.values());
}
