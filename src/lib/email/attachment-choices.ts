/** Which files the user chose for a draft. Only ids are kept, in this browser. */
export type AttachmentChoice = { draftId: string; conversationId: string; version: number; fileIds: string[] };
type Draft = { id: string; conversationId: string; version: number; fileIds?: string[]; newFileIds?: string[] };

const KEY = "aiask-email-attachments";
const LIMIT = 40;
let inMemory: AttachmentChoice[] = [];

function isChoice(value: unknown): value is AttachmentChoice {
  const item = value as AttachmentChoice | null;
  return typeof item === "object" && item !== null && typeof item.draftId === "string" && typeof item.conversationId === "string" &&
    Number.isSafeInteger(item.version) && Array.isArray(item.fileIds) && item.fileIds.every(id => typeof id === "string");
}
function read() {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "null");
    if (Array.isArray(stored)) return stored.filter(isChoice);
  } catch { /* The choices of this visit still work. */ }
  return inMemory;
}

/** The files of this draft, or else those of the version before it and the ones the message asked for. */
export function chosenFileIds({ id, conversationId, version, fileIds = [], newFileIds = [] }: Draft): string[] {
  const choices = read();
  const own = choices.find(item => item.draftId === id);
  if (own) return own.fileIds;
  const before = choices.filter(item => item.conversationId === conversationId && item.version < version)
    .sort((a, b) => b.version - a.version)[0]?.fileIds;
  return before ? [...new Set([...before, ...newFileIds])] : fileIds;
}

export function rememberFileIds({ id, conversationId, version }: Draft, fileIds: string[]) {
  inMemory = [...read().filter(item => item.draftId !== id), { draftId: id, conversationId, version, fileIds }].slice(-LIMIT);
  try { window.localStorage.setItem(KEY, JSON.stringify(inMemory)); } catch { /* Kept for this visit only. */ }
}
