"use client";

import { Camera, Paperclip, ImageIcon, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createClient } from "../lib/supabase/client";
import { DOCUMENT_BUCKET } from "../lib/documents/types";
import { checkPhoto, listPhotoIds, photoPath, removePhoto } from "../lib/workspace/note-photo";

export function useNotePhotos(owner: string | null, reload: number) {
  const [index, setIndex] = useState<{ owner: string; ids: Set<string> }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let active = true;
    void listPhotoIds(createClient(), owner).then(ids => {
      if (active) { setIndex({ owner, ids }); setFailed(false); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [owner, reload, attempt]);
  function refresh() { setAttempt(n => n + 1); }
  return { has: (id: string) => index?.owner === owner && index.ids.has(id), failed, refresh };
}

function PhotoPreview({ image }: { image: Blob }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(image);
    const element = ref.current;
    if (element) element.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={ref} alt="Note photo" />;
}

export function PhotoPicker({ file, busy, onChange, onDocument }: { onDocument?: (file: File) => void; file?: File; busy: boolean; onChange: (file?: File) => void }) {
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  async function pick(image?: File) {
    if (!image) return;
    setChecking(true);
    setError("");
    try { await checkPhoto(image); onChange(image); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to open this photo."); }
    finally { setChecking(false); }
  }
  return <div className="note-photo">
    {file ? <><PhotoPreview image={file}/><button type="button" disabled={busy} onClick={() => onChange()}><Trash2 size={16}/>Remove image</button></>
      : (["Photo", "Gallery"] as const).map(label => <label key={label}>
        {label === "Photo" ? <Camera size={17}/> : <ImageIcon size={17}/>}{label}
        <input type="file" aria-label={label} accept="image/jpeg,image/png,image/webp" capture={label === "Photo" ? "environment" : undefined}
          disabled={busy || checking} onChange={event => { void pick(event.target.files?.[0]); event.target.value = ""; }}/>
      </label>)}
    {!file && onDocument && <label><Paperclip size={17}/>File
      <input type="file" aria-label="File" accept=".pdf,.doc,.docx,.xls,.xlsx" disabled={busy || checking} onChange={event => {
        const selected = event.target.files?.[0];
        event.target.value = "";
        if (!selected) return;
        if (!/\.(pdf|docx?|xlsx?)$/i.test(selected.name)) { setError("Use Gallery for photos, or choose a PDF or Office document."); return; }
        onDocument(selected);
      }}/>
    </label>}
    <small>Private · No AI analysis on save</small>
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function SavedPhoto({ owner, id, refresh }: { owner: string; id: string; refresh: () => void }) {
  const [image, setImage] = useState<Blob>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function act(remove: boolean) {
    if (busy || (remove && !window.confirm("Delete the original photo? The note text will stay."))) return;
    setBusy(true);
    setError("");
    try {
      if (remove) {
        await removePhoto(createClient(), owner, id);
        setImage(undefined);
        refresh();
      } else {
        const { data, error } = await createClient().storage.from(DOCUMENT_BUCKET).download(photoPath(owner, id));
        if (error || !data) throw new Error();
        setImage(data);
      }
    } catch { setError("Photo unavailable. Try again."); }
    finally { setBusy(false); }
  }
  return <div className="note-photo saved-photo">
    <button type="button" disabled={busy} onClick={() => image ? setImage(undefined) : void act(false)}><ImageIcon size={16}/>{image ? "Hide photo" : "View photo"}</button>
    <button type="button" disabled={busy} onClick={() => void act(true)}>Delete photo</button>
    {error && <span role="alert">{error}</span>}
    {image && <PhotoPreview image={image}/>}
  </div>;
}
