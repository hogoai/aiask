import { DOCUMENT_BUCKET, MAX_DOCUMENT_BYTES } from "../documents/types";
import { hasValidSignature } from "../documents/signature";
import type { createClient } from "../supabase/client";

type Client = ReturnType<typeof createClient>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function photoPath(owner: string, note: string) {
  if (!uuid.test(owner) || !uuid.test(note)) throw new Error("Invalid private note reference.");
  return owner + "/notes/" + note;
}

export async function checkPhoto(file: File) {
  if (!file.size || file.size > MAX_DOCUMENT_BYTES) throw new Error("Choose an image up to 10 MB.");
  const type = file.type;
  if ((type !== "image/jpeg" && type !== "image/png" && type !== "image/webp") || !await hasValidSignature(file, type))
    throw new Error("Choose a JPEG, PNG or WebP photo. Export HEIC as JPEG first.");
}

export async function listPhotoIds(client: Client, owner: string) {
  const ids = new Set<string>();
  const bucket = client.storage.from(DOCUMENT_BUCKET);
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await bucket.list(owner + "/notes", { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error || !data) throw new Error("Private photos could not be loaded.");
    for (const row of data) if (uuid.test(row.name)) ids.add(row.name);
    if (data.length < 100) return ids;
  }
}

export async function uploadPhoto(client: Client, owner: string, note: string, file: File) {
  await checkPhoto(file);
  const bucket = client.storage.from(DOCUMENT_BUCKET);
  const path = photoPath(owner, note);
  const { error } = await bucket.upload(path, file, { contentType: file.type, upsert: false });
  if (!error) return;
  // A lost response can leave the immutable original in Storage. Only accept an exact replay.
  const { data } = await bucket.download(path);
  if (data && data.size === file.size) {
    const original = new Uint8Array(await data.arrayBuffer());
    if (new Uint8Array(await file.arrayBuffer()).every((b, i) => original[i] === b)) return;
  }
  throw new Error("The photo could not be uploaded. Check your connection and retry.");
}

export async function removePhoto(client: Client, owner: string, note: string) {
  const { error } = await client.storage.from(DOCUMENT_BUCKET).remove([photoPath(owner, note)]);
  if (error) throw new Error("The photo could not be deleted. Try again.");
}
