import "server-only";
import { DOCUMENT_BUCKET, MAX_DOCUMENT_BYTES } from "../documents/types";
import { DocumentError, visualSource } from "../documents/visual-source";
import { analyzeParts } from "../documents/vision";
import type { PartnerFollowUpMessage } from "../ai/contracts";
import { photoPath } from "./note-photo";
import { getCurrentPersonalWorkspace } from "./server";

export async function discussNotePhoto(owner: string, id: string, question: string, history: PartnerFollowUpMessage[], serverZone?: string) {
  const { supabase, workspace, userId } = await getCurrentPersonalWorkspace();
  if (owner !== userId) throw new DocumentError(409, "Account changed. Open the note again.");
  const { data: note, error } = await supabase.from("ideas").select("id,body")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (error || note?.id !== id) throw new DocumentError(404, "The selected note is unavailable.");
  const { data, error: readError } = await supabase.storage.from(DOCUMENT_BUCKET).download(photoPath(owner, id));
  if (readError || !data || !data.size || data.size > MAX_DOCUMENT_BYTES || !["image/jpeg", "image/png", "image/webp"].includes(data.type))
    throw new DocumentError(422, "This note’s photo is unavailable. Reopen the note or send text only.");
  const parts = await visualSource(Buffer.from(await data.arrayBuffer()), data.type, question).catch(() => {
    throw new DocumentError(422, "The selected note’s photo could not be decoded.");
  });
  const reply = await analyzeParts([...parts, { label: "Selected note", text: note.body.slice(0, 8000) }],
    question, { serverZone }, history, true);
  return { ...reply, notesActions: [] };
}
