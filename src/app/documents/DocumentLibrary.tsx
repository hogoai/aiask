"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { useInterfaceText } from "../../i18n/client";
import { dateLocales } from "../../i18n/config";
import { documentKind, explanationText, fieldName } from "../../i18n/document-fields";
import { ArrowLeft, ArrowRight, CalendarDays, Camera, Check, Copy, Download, FileText, ImageIcon, ImagePlus, LoaderCircle, Search, Sparkles, Trash2, UploadCloud, X } from "lucide-react";
import { createClient } from "../../lib/supabase/client";
import { isSupabaseConfigured } from "../../lib/supabase/config";
import { hasValidSignature } from "../../lib/documents/signature";
import { documentMimeType, safeFileName, savePrivateCapture } from "../../lib/documents/capture";
import { localPhotoTitle, suggestedDocumentTitle } from "../../lib/documents/titles";
import { listPrivateDocuments } from "../../lib/documents/client";
import { extractDocumentText } from "../../lib/documents/extract";
import OfficeDocumentPreview from "./OfficeDocumentPreview";
import GeneratedFileItem from "./GeneratedFileItem";
import { useGeneratedFiles } from "./useGeneratedFiles";
import {
  DOCUMENT_BUCKET,
  DOCUMENT_CLASSIFICATIONS,
  MAX_DOCUMENT_BYTES,
  isLegacyWordDocument,
  isOfficeDocumentMimeType,
  supportsDocumentTextExtraction,
  type DocumentClassification,
  type DocumentRecord,
} from "../../lib/documents/types";
import type { PartnerResponse } from "../../lib/ai/contracts";
import "./documents.css";

const LIBRARY_FILTERS = { all: "All", uploaded: "Uploaded", created: "Created by AIASK" } as const;
type LibraryFilter = keyof typeof LIBRARY_FILTERS;

const subscribeToClientMount = () => () => {};
const getClientMountSnapshot = () => true;
const getServerMountSnapshot = () => false;

function readableSize(bytes: number | null) {
  if (!bytes) return "Text note";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error
    ? error.message
    : error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  if (/could not find the table ['"]?public\.documents['"]? in the schema cache/i.test(message)) {
    return "Private document storage is not set up in Supabase yet. Apply migration 0005_private_documents.sql, then reload this page.";
  }
  return message || fallback;
}

function parseApiError(value: unknown) {
  if (value && typeof value === "object" && "error" in value && value.error && typeof value.error === "object" && "message" in value.error && typeof value.error.message === "string") {
    return value.error.message;
  }
  return "The document could not be explained right now.";
}

function suggestionKey(documentId: string, value: string) {
  let hash = 2166136261;
  for (const char of value.trim().replace(/\s+/g, " ")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `${documentId}:${(hash >>> 0).toString(36)}`;
}

function PrivateDocumentImage({ src, alt }: { src: string; alt: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- Signed private URLs stay in this browser and bypass Next's image optimizer.
  return <img src={src} alt={alt} />;
}

export default function DocumentLibrary({
  openCapture = false,
  openDocumentId,
  initialFilter = "all",
  ownerId,
  authState,
  onContinueCalendarDraft,
}: {
  openCapture?: boolean;
  openDocumentId?: string;
  initialFilter?: LibraryFilter;
  ownerId: string | null;
  authState: "loading" | "ready" | "unavailable";
  onContinueCalendarDraft?: (draft: { title: string; description: string; sourceDocument: { id: string; title: string } }) => void;
}) {
  const { tx, say, locale } = useInterfaceText();
  const clientMounted = useSyncExternalStore(subscribeToClientMount, getClientMountSnapshot, getServerMountSnapshot);
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const captureRequestId = useRef<string | null>(null);
  const selectedFileIdentity = useRef<string | null>(null);
  const captureAutoTitle = useRef<string | null>(null);
  const addingFiles = useRef(false);
  const capturePreviewObjectUrl = useRef<string | null>(null);
  const supabaseConfigured = isSupabaseConfigured();
  const [accountReady, setAccountReady] = useState(!supabaseConfigured || (!ownerId && authState !== "loading"));
  const [userId, setUserId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [loading, setLoading] = useState(supabaseConfigured && (Boolean(ownerId) || authState === "loading"));
  const [captureOpen, setCaptureOpen] = useState(openCapture);
  const [classification, setClassification] = useState<DocumentClassification>("Document");
  const [captureOrigin, setCaptureOrigin] = useState<"camera" | "gallery" | "upload" | null>(null);
  const [title, setTitle] = useState("");
  const [noteText, setNoteText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  /** Files saved together with the first one. Each keeps its id, so a retry never saves it twice. */
  const [moreFiles, setMoreFiles] = useState<Array<{ file: File; id: string; photo: boolean }>>([]);
  const [saving, setSaving] = useState(false);
  const [busyMessage, setBusyMessage] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>(initialFilter);
  const generated = useGeneratedFiles(supabaseConfigured ? ownerId : null);
  const [preview, setPreview] = useState<{
    document: DocumentRecord;
    url?: string;
    file?: File;
    loading?: boolean;
    renderFailed?: boolean;
    failureMessage?: string;
  } | null>(null);
  const [extracted, setExtracted] = useState<Record<string, { text: string; method: string }>>({});
  const [extractionStatus, setExtractionStatus] = useState<{ id: string; message: string } | null>(null);
  const [explanations, setExplanations] = useState<Record<string, PartnerResponse & { fields: Record<string, string>; hasSuggestion: boolean }>>({});
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem("aiask-dismissed-document-suggestions");
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(-100) : [];
    } catch {
      return [];
    }
  });
  const [explainBusyId, setExplainBusyId] = useState<string | null>(null);
  const automaticPreviewId = useRef<string | null>(null);
  const previewRequestId = useRef(0);
  const previewObjectUrl = useRef<string | null>(null);

  const clearPreviewObjectUrl = useCallback(() => {
    if (previewObjectUrl.current) URL.revokeObjectURL(previewObjectUrl.current);
    previewObjectUrl.current = null;
  }, []);

  const closePreview = useCallback(() => {
    previewRequestId.current += 1;
    clearPreviewObjectUrl();
    setPreview(null);
  }, [clearPreviewObjectUrl]);

  useEffect(() => () => {
    previewRequestId.current += 1;
    clearPreviewObjectUrl();
    if (capturePreviewObjectUrl.current) URL.revokeObjectURL(capturePreviewObjectUrl.current);
  }, [clearPreviewObjectUrl]);

  const openPreview = useCallback(async (document: DocumentRecord) => {
    const requestId = ++previewRequestId.current;
    clearPreviewObjectUrl();
    setError("");
    if (!document.storage_path) { setPreview({ document }); return; }

    if (isOfficeDocumentMimeType(document.mime_type)) {
      setPreview({ document, loading: true });
      const storage = createClient().storage.from(DOCUMENT_BUCKET);
      if (isLegacyWordDocument(document.mime_type, document.file_name)) {
        try {
          const { data, error: urlError } = await storage.createSignedUrl(
            document.storage_path,
            300,
            { download: document.file_name ?? true },
          );
          if (requestId === previewRequestId.current) {
            setPreview({ document, url: data?.signedUrl, renderFailed: true, failureMessage: "Save a copy as .docx or PDF to preview it online." });
          }
          if (urlError) throw urlError;
        } catch (previewError) {
          if (requestId === previewRequestId.current) {
            setPreview({ document, renderFailed: true, failureMessage: `Save a copy as .docx or PDF to preview it online. ${errorMessage(previewError, "")}` });
          }
        }
        return;
      }

      try {
        const { data, error: downloadError } = await storage.download(document.storage_path);
        if (requestId !== previewRequestId.current) return;
        if (downloadError || !data) throw downloadError ?? new Error("The private Office file could not be opened.");
        const url = URL.createObjectURL(data);
        previewObjectUrl.current = url;
        const mimeType = document.mime_type;
        if (!mimeType) throw new Error("This file has no recognized Office format.");
        const file = new File([data], safeFileName(document.file_name ?? document.title), { type: mimeType });
        if (!(await hasValidSignature(file, mimeType))) throw new Error("The stored file no longer matches its declared type.");
        if (requestId !== previewRequestId.current) return;
        setPreview({ document, file, url });
      } catch (previewError) {
        if (requestId !== previewRequestId.current) return;
        let url = previewObjectUrl.current ?? undefined;
        if (!url) {
          const { data } = await storage.createSignedUrl(document.storage_path, 300, { download: document.file_name ?? true }).catch(() => ({ data: null }));
          url = data?.signedUrl;
        }
        if (requestId === previewRequestId.current) {
          setPreview({ document, url, renderFailed: true, failureMessage: errorMessage(previewError, "The Office preview could not be loaded.") });
        }
      }
      return;
    }

    try {
      const { data, error: urlError } = await createClient().storage.from(DOCUMENT_BUCKET).createSignedUrl(document.storage_path, 300);
      if (urlError || !data?.signedUrl) throw urlError ?? new Error("A private preview link could not be created.");
      if (requestId === previewRequestId.current) setPreview({ document, url: data.signedUrl });
    } catch (previewError) {
      if (requestId === previewRequestId.current) setError(errorMessage(previewError, "This document could not be previewed."));
    }
  }, [clearPreviewObjectUrl]);

  useEffect(() => {
    let active = true;
    if (!supabaseConfigured || !ownerId) return () => { active = false; };
    void (async () => {
      try {
        const data = await listPrivateDocuments(ownerId);
        if (!active) return;
        setUserId(ownerId);
        setDocuments(data);
        setError("");
      } catch (loadError) {
        if (active) {
          setUserId(null);
          setDocuments([]);
          setError(errorMessage(loadError, "Your files could not be loaded."));
        }
      } finally {
        if (active) { setAccountReady(true); setLoading(false); }
      }
    })();

    return () => {
      active = false;
    };
  }, [ownerId, authState, supabaseConfigured, clearPreviewObjectUrl]);

  useEffect(() => {
    if (!openDocumentId || loading || !userId || userId !== ownerId) return;
    const document = documents.find(item => item.id === openDocumentId);
    if (!document && automaticPreviewId.current !== openDocumentId) {
      automaticPreviewId.current = openDocumentId;
      setNotice("That source document is no longer in your private library. Any linked To-do or Calendar entry was kept.");
      return;
    }
    if (document && automaticPreviewId.current !== openDocumentId) {
      automaticPreviewId.current = openDocumentId;
      void openPreview(document);
    }
  }, [openDocumentId, loading, userId, ownerId, documents, openPreview]);

  async function saveCapture(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const mimeType = file ? documentMimeType(file) : null;
    if (!file && (classification !== "Note & Idea" || !noteText.trim())) {
      setError("Choose a photo or file. To save text only, choose Note & Idea and add a note.");
      return;
    }
    if (!userId || userId !== ownerId || !isSupabaseConfigured()) { setError("Sign in and connect Supabase to save private documents."); return; }
    if (file && (!mimeType || file.size < 1 || file.size > MAX_DOCUMENT_BYTES)) {
      setError("Choose a PDF, JPEG, PNG, WebP, Excel (.xls or .xlsx), or Word (.doc or .docx) file up to 10 MB.");
      return;
    }
    setSaving(true);
    setBusyMessage(file ? "Saving to your private library…" : "Saving your note…");
    const requestId = captureRequestId.current ?? crypto.randomUUID();
    captureRequestId.current = requestId;
    const total = moreFiles.length + 1;
    let saved = 0;
    try {
      const defaultTitle = captureOrigin === "camera" ? localPhotoTitle() : "";
      const firstTitle = title.trim() || defaultTitle;
      // A title typed by the user, or the date of a photo, is numbered. Other files keep their own names.
      const typed = Boolean(title.trim()) && title.trim() !== captureAutoTitle.current;
      for (const [index, item] of [{ file, id: requestId, photo: captureOrigin === "camera" }, ...moreFiles].entries()) {
        if (total > 1) setBusyMessage(tx("files.savingNumber", { number: index + 1, total: total }));
        const data = await savePrivateCapture(userId, item.file, classification,
          index === 0 ? firstTitle : typed || item.photo ? `${(typed ? firstTitle : localPhotoTitle()).slice(0, 174)} (${index + 1})` : "", noteText, item.id);
        saved++;
        setDocuments(previous => [data as DocumentRecord, ...previous.filter(document => document.id !== data.id)]);
      }
      setMoreFiles([]);
      setTitle("");
      captureAutoTitle.current = null;
      setNoteText("");
      setFile(null);
      if (capturePreviewObjectUrl.current) URL.revokeObjectURL(capturePreviewObjectUrl.current);
      capturePreviewObjectUrl.current = null;
      setFilePreviewUrl(null);
      setClassification("Document");
      setCaptureOrigin(null);
      captureRequestId.current = null;
      selectedFileIdentity.current = null;
      if (fileInput.current) fileInput.current.value = "";
      if (cameraInput.current) cameraInput.current.value = "";
      if (galleryInput.current) galleryInput.current.value = "";
      setCaptureOpen(false);
      setNotice(total > 1 ? tx("files.savedMany", { total: total }) : "Saved to your private Files.");
    } catch (saveError) {
      setError((saved ? tx("files.savedPart", { saved: saved, total: total }) + " " : "") + errorMessage(saveError, "This capture could not be saved."));
    } finally {
      setSaving(false);
      setBusyMessage("");
    }
  }

  function handleFileSelection(event: ChangeEvent<HTMLInputElement>) {
    const picked = [...event.target.files ?? []];
    event.currentTarget.value = "";
    if (!picked.length) return;
    const wrongType = picked.find(item => !documentMimeType(item));
    if (wrongType) { setError(tx("files.wrongType", { name: wrongType.name })); return; }
    const wrongSize = picked.find(item => item.size < 1 || item.size > MAX_DOCUMENT_BYTES);
    if (wrongSize) { setError(tx("files.wrongSize", { name: wrongSize.name })); return; }
    const adding = addingFiles.current && Boolean(file);
    const extra = (adding ? picked : picked.slice(1)).map(item => ({ file: item, id: crypto.randomUUID(), photo: event.currentTarget.id === "document-camera" }));
    const list = [...(adding ? moreFiles : []), ...extra];
    if (list.length > 19) { setError("Save up to 20 files at a time."); return; }
    setMoreFiles(list);
    if (adding) { setError(""); return; }
    const selected = picked[0];
    const identity = `${selected.name}\u0000${selected.size}\u0000${selected.lastModified}\u0000${selected.type}`;
    if (selectedFileIdentity.current !== identity) captureRequestId.current = null;
    selectedFileIdentity.current = identity;
    if (capturePreviewObjectUrl.current) URL.revokeObjectURL(capturePreviewObjectUrl.current);
    capturePreviewObjectUrl.current = selected.type.startsWith("image/") ? URL.createObjectURL(selected) : null;
    setFilePreviewUrl(capturePreviewObjectUrl.current);
    setFile(selected);
    const origin = event.currentTarget.id === "document-camera" ? "camera"
      : event.currentTarget.id === "document-gallery" ? "gallery" : "upload";
    setCaptureOrigin(origin);
    const suggestedTitle = origin === "camera" ? localPhotoTitle() : selected.name.replace(/\.[^.]+$/, "").slice(0, 180);
    if (!title.trim() || title.trim() === captureAutoTitle.current) {
      setTitle(suggestedTitle);
      captureAutoTitle.current = suggestedTitle;
    }
    setError("");
  }

  function removeCaptureFile() {
    setMoreFiles([]);
    setFile(null);
    setCaptureOrigin(null);
    if (capturePreviewObjectUrl.current) URL.revokeObjectURL(capturePreviewObjectUrl.current);
    capturePreviewObjectUrl.current = null;
    setFilePreviewUrl(null);
    selectedFileIdentity.current = null;
    captureRequestId.current = null;
    if (fileInput.current) fileInput.current.value = "";
    if (cameraInput.current) cameraInput.current.value = "";
    if (galleryInput.current) galleryInput.current.value = "";
    setError("");
  }

  async function deleteDocument(document: DocumentRecord) {
    if (!window.confirm(tx("files.confirmDelete", { title: document.title }))) return;
    setError("");
    const client = createClient();
    try {
      if (document.storage_path) {
        const { error: removeError } = await client.storage.from(DOCUMENT_BUCKET).remove([document.storage_path]);
        if (removeError) throw removeError;
      }
      const { error: deleteError } = await client.from("documents").delete().eq("id", document.id).eq("user_id", userId);
      if (deleteError) throw deleteError;
      setDocuments(previous => previous.filter(item => item.id !== document.id));
      setPreview(current => current?.document.id === document.id ? null : current);
      setNotice("Document deleted.");
    } catch (deleteError) {
      setError(errorMessage(deleteError, "The document could not be deleted."));
    }
  }

  async function getExtractedText(document: DocumentRecord) {
    if (extracted[document.id]) return extracted[document.id];
    if (isLegacyWordDocument(document.mime_type, document.file_name)) {
      throw new Error("This legacy .doc file can’t be read here. Save it as .docx or PDF, then try again.");
    }
    if (!supportsDocumentTextExtraction(document.mime_type, document.file_name)) throw new Error("Text extraction is not available for this file type.");
    if (!document.storage_path || !document.mime_type) throw new Error("This note has no attached file to scan.");
    setExtractionStatus({ id: document.id, message: "Opening the private file…" });
    const { data, error: downloadError } = await createClient().storage.from(DOCUMENT_BUCKET).download(document.storage_path);
    if (downloadError || !data) throw downloadError ?? new Error("The private file could not be opened.");
    if (data.size < 1 || data.size > MAX_DOCUMENT_BYTES) throw new Error("This file is outside the supported size limit.");
    const localFile = new File([data], document.file_name ?? document.title, { type: document.mime_type });
    if (!(await hasValidSignature(localFile, document.mime_type))) throw new Error("The stored file no longer matches its declared type.");
    const result = await extractDocumentText(localFile, message => setExtractionStatus({ id: document.id, message }));
    setExtracted(previous => ({ ...previous, [document.id]: result }));
    setExtractionStatus(null);
    return result;
  }

  async function extractText(document: DocumentRecord) {
    setError("");
    try {
      await getExtractedText(document);
      setNotice("Text extracted on this device. It has not been saved to the library.");
    } catch (extractError) {
      setError(errorMessage(extractError, "Text extraction could not be completed."));
    } finally {
      setExtractionStatus(null);
    }
  }

  async function explainDocument(document: DocumentRecord) {
    setError("");
    setExplainBusyId(document.id);
    try {
      const response = await fetch("/api/documents/explain", {
        method: "POST",
        headers: { "X-AIASK-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: document.id, expectedUserId: userId, readOriginal: true }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(parseApiError(payload));
      if (!payload || typeof payload !== "object" || !("explanation" in payload) || !payload.explanation || typeof payload.explanation !== "object") {
        throw new Error("The AI explanation was incomplete.");
      }
      setExplanations(previous => ({ ...previous, [document.id]: payload.explanation as (typeof explanations)[string] }));
    } catch (explainError) {
      setError(errorMessage(explainError, "The document could not be explained."));
    } finally {
      setExplainBusyId(null);
      setExtractionStatus(null);
    }
  }

  async function copySuggestedTitle(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Suggested title copied.");
    } catch {
      setError("The title could not be copied. Select and copy the suggested text instead.");
    }
  }

  function sendToPlanner(document: DocumentRecord, nextStep: string, destination: "todos" | "calendar" | "link") {
    try {
      if (destination === "calendar" && onContinueCalendarDraft) {
        onContinueCalendarDraft({
          title: nextStep.trim().slice(0, 240),
          description: "",
          sourceDocument: { id: document.id, title: document.title.slice(0, 180) },
        });
        return;
      }
      const key = destination === "calendar" ? "aiask-document-calendar-draft" : "aiask-document-todo-draft";
      window.localStorage.setItem(key, JSON.stringify({
        title: nextStep.trim().slice(0, 240),
        description: "",
        sourceDocumentId: document.id,
        sourceDocumentTitle: document.title.slice(0, 180),
      }));
      window.dispatchEvent(new Event("aiask:handoff-change"));
      router.push(destination === "calendar" ? "/?view=calendar&continueCalendar=1" : destination === "link" ? "/?view=todos&continue=1&linkDocument=1" : "/?view=todos&continue=1");
    } catch {
      setError("The draft could not be opened. Check this browser’s local storage and try again.");
    }
  }

  function dismissSuggestion(document: DocumentRecord, nextStep: string) {
    const key = suggestionKey(document.id, nextStep);
    const next = [...new Set([...dismissedSuggestions, key])].slice(-100);
    setDismissedSuggestions(next);
    try { window.localStorage.setItem("aiask-dismissed-document-suggestions", JSON.stringify(next)); }
    catch { setError("This suggestion was dismissed for this page only because browser storage is unavailable."); }
  }

  function discussWithTeam(document: DocumentRecord) {
    router.push(`/home?documentId=${encodeURIComponent(document.id)}`);
  }

  const currentDocuments = userId === ownerId ? documents : [];
  const currentPreview = userId === ownerId ? preview : null;

  const handleOfficePreviewFailure = useCallback((documentId: string, message: string) => {
    setPreview(current => current?.document.id === documentId
      ? { ...current, file: undefined, loading: false, renderFailed: true, failureMessage: message }
      : current);
  }, []);
  const search = query.trim().toLowerCase();
  const visibleDocuments = filter === "created" ? [] : currentDocuments.filter(document => `${document.title} ${document.classification} ${document.file_name ?? ""}`.toLowerCase().includes(search));
  const visibleGenerated = filter === "uploaded" ? [] : generated.groups.filter(({ latest }) => `${latest.title} ${latest.fileName} ${latest.sourceLabel ?? ""}`.toLowerCase().includes(search));
  const counts: Record<LibraryFilter, number> = { all: currentDocuments.length + generated.groups.length, uploaded: currentDocuments.length, created: generated.groups.length };
  const entries = [
    ...visibleDocuments.map(document => ({ date: Date.parse(document.created_at), document, group: undefined })),
    ...visibleGenerated.map(group => ({ date: Date.parse(group.latest.createdAt), document: undefined, group })),
  ].sort((a, b) => b.date - a.date);
  const libraryLoading = filter === "created" ? generated.loading : loading;

  async function removeGenerated(ids: string[]) {
    await generated.remove(ids);
    setNotice("File deleted.");
  }

  return <main className="documents-page wrap" translate="no">
    <button className="planner-back" type="button" onClick={() => router.push(userId ? "/home" : "/")}><ArrowLeft size={14}/> {tx("common.home")}</button>
    <header className="documents-heading">
      <div><div className="section-kicker">{tx("files.kicker")}</div><h1>{tx("files.title")}<em>.</em></h1><p>{tx("files.lead")}</p></div>
      <button type="button" className="button button-dark" onClick={() => { setError(""); setCaptureOpen(true); }} disabled={!userId || userId !== ownerId}><ImagePlus size={15}/> {tx("files.capture")}</button>
    </header>

    {!isSupabaseConfigured() && <div className="documents-message" role="status">{tx("files.notConnected")}</div>}
    {isSupabaseConfigured() && accountReady && !userId && !error && <div className="documents-message" role="status">{tx("files.signIn")}</div>}
    {notice && <div className="documents-message success" role="status"><Check size={15}/>{say(notice)}<button type="button" onClick={() => setNotice("")} aria-label={tx("common.dismiss")}><X size={14}/></button></div>}
    {error && <div className="documents-message error" role="alert">{say(error)}<button type="button" onClick={() => setError("")} aria-label={tx("common.dismiss")}><X size={14}/></button></div>}

    <section className="documents-panel" aria-labelledby="documents-list-title">
      <div className="documents-toolbar"><div><div className="section-kicker">{tx("files.libraryKicker")}</div><h2 id="documents-list-title">{tx("files.saved")} <span>{counts[filter]}</span></h2></div>
        <label className="documents-search"><Search size={15}/><span className="sr-only">{tx("files.searchLabel")}</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder={tx("files.search")} /></label>
      </div>
      {userId && userId === ownerId && <div className="documents-filters" role="group" aria-label={tx("files.filter")}>
        {(Object.keys(LIBRARY_FILTERS) as LibraryFilter[]).map(key => <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{say(LIBRARY_FILTERS[key])} <span>{counts[key]}</span></button>)}
      </div>}
      {filter !== "uploaded" && generated.syncing && <p className="documents-sync" role="status">{tx("files.addingEarlier")}</p>}
      {filter !== "uploaded" && generated.error && <p className="documents-sync" role="alert">{say(generated.error)}</p>}
      {libraryLoading ? <p className="documents-empty" role="status">{tx("files.loadingLibrary")}</p>
        : filter === "created" && !counts.created ? generated.error || generated.syncing ? null : <div className="documents-empty"><span className="documents-empty-icon"><Sparkles size={21}/></span><h3>{tx("files.noneCreated")}</h3><p>{tx("files.noneCreatedHint")}</p></div>
        : entries.length === 0 ? <div className="documents-empty"><span className="documents-empty-icon"><FileText size={21}/></span><h3>{counts[filter] ? tx("files.noMatch") : tx("files.ready")}</h3><p>{counts[filter] ? tx("files.tryOther") : tx("files.readyHint")}</p>{userId === ownerId && userId && <button type="button" className="button button-outline-light" onClick={() => setCaptureOpen(true)}>{tx("files.start")} <ArrowRight size={14}/></button>}</div>
        : <div className="documents-list">{entries.map(({ document, group }) => {
          if (group) return <GeneratedFileItem key={group.latest.familyId} group={group} onDelete={removeGenerated} onRename={generated.rename} />;
          const explanation = explanations[document.id];
          const titleSuggestion = explanation ? documentKind(suggestedDocumentTitle(explanation.fields), locale) : "";
          const extraction = extracted[document.id];
          const canExtract = supportsDocumentTextExtraction(document.mime_type, document.file_name);
          const needsWordConversion = isLegacyWordDocument(document.mime_type, document.file_name);
          return <article className="document-item" key={document.id}>
            <button type="button" className="document-open" onClick={() => void openPreview(document)} aria-label={tx("files.previewOf", { title: document.title })}>
              <span className="document-icon">{document.mime_type?.startsWith("image/") ? <ImagePlus size={18}/> : <FileText size={18}/>}</span>
              <span className="document-copy"><strong>{document.title}</strong><span>{say(document.classification)} · {document.created_at ? new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium" }).format(new Date(document.created_at)) : ""}</span><small>{document.file_name ? `${document.file_name} · ${readableSize(document.byte_size)}` : tx("files.textNote")}</small></span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <div className="document-actions">
              {document.storage_path && needsWordConversion && <p className="document-extraction-hint" role="note">{tx("files.legacyDoc")}</p>}
              {document.storage_path && <button type="button" onClick={() => void openPreview(document)}><ImageIcon size={13}/><span>{tx("files.viewOriginal")}</span></button>}
              {document.storage_path && canExtract && <button type="button" onClick={() => void extractText(document)} disabled={extractionStatus?.id === document.id || explainBusyId === document.id}><Search size={13}/><span>{extractionStatus?.id === document.id ? extractionStatus.message : extraction ? tx("files.extracted") : tx("files.extract")}</span></button>}
              {document.storage_path && canExtract && <button type="button" onClick={() => void explainDocument(document)} disabled={explainBusyId === document.id || extractionStatus?.id === document.id}>{explainBusyId === document.id ? <LoaderCircle className="documents-spinner" size={13}/> : <Sparkles size={13}/>}<span>{tx("files.explain")}</span></button>}
              {document.storage_path && canExtract && <button type="button" onClick={() => discussWithTeam(document)}><Sparkles size={13}/><span>{tx("files.discuss")}</span></button>}
              <button type="button" className="document-delete" onClick={() => void deleteDocument(document)}><Trash2 size={13}/><span>{tx("common.delete")}</span></button>
            </div>
            {document.storage_path && canExtract && <small className="document-sharing">{tx("files.explainPrivacy")}</small>}
            {extraction && <details className="document-extracted"><summary>{tx("files.showText", { method: extraction.method })}</summary><pre>{extraction.text}</pre></details>}
            {explanation && <div className="document-explanation"><div className="document-explanation-title"><Sparkles size={14}/>{tx("common.partner")}</div><p>{explanationText(explanation.perspective, locale)}</p>
              {Object.keys(explanation.fields).length > 0 && <dl className="document-fields">{Object.entries(explanation.fields).map(([field, value]) => <div key={field}><dt>{fieldName(field, locale)}</dt><dd>{field === "document type" ? documentKind(value, locale) : value}</dd></div>)}</dl>}
              {explanation.questions.length > 0 && <div><strong>{tx("files.questions")}</strong><ul>{explanation.questions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
              {explanation.risks.length > 0 && <div><strong>{tx("files.uncertain")}</strong><ul>{explanation.risks.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
              {titleSuggestion && <div className="document-title-suggestion"><div><strong>{tx("files.suggestedTitle")}</strong><span>{titleSuggestion}</span><small>{tx("files.titleUnchanged")}</small></div><button type="button" onClick={() => void copySuggestedTitle(titleSuggestion)}><Copy size={13}/>{tx("files.copyTitle")}</button></div>}
              <div className="document-next-step"><strong>{tx("common.partner")}</strong><p>{tx("files.askHint")}</p></div>
              {explanation.hasSuggestion && explanation.nextStep && !dismissedSuggestions.includes(suggestionKey(document.id, explanation.nextStep)) && <div className="document-next-step"><strong>{tx("files.nextStep")}</strong><p>{explanation.nextStep}</p><div><button type="button" onClick={() => sendToPlanner(document, explanation.nextStep, "todos")}>{tx("files.createTodo")}</button><button type="button" onClick={() => sendToPlanner(document, explanation.nextStep, "calendar")}><CalendarDays size={13}/>{tx("files.addCalendar")}</button><button type="button" onClick={() => sendToPlanner(document, explanation.nextStep, "link")}>{tx("files.linkTask")}</button><button type="button" onClick={() => dismissSuggestion(document, explanation.nextStep)}>{tx("files.dismissSuggestion")}</button></div><small>{tx("files.suggestionHint")}</small></div>}
            </div>}
          </article>;
        })}</div>}
    </section>

    {clientMounted && captureOpen && userId === ownerId && createPortal(<div className="modal-backdrop documents-modal-backdrop" onClick={() => !saving && setCaptureOpen(false)}><section className="documents-capture-modal" role="dialog" aria-modal="true" aria-labelledby="documents-capture-title" onClick={event => event.stopPropagation()}>
      <button type="button" className="modal-close" onClick={() => !saving && setCaptureOpen(false)} aria-label={tx("common.close")}><X size={18}/></button>
      <span className="modal-symbol"><UploadCloud size={20}/></span><div className="section-kicker">{tx("files.captureKicker")}</div><h2 id="documents-capture-title">{tx("files.captureTitle")}</h2><p className="modal-copy">{tx("files.captureLead")}</p>
      <form id="document-capture-form" onSubmit={saveCapture}>
        {!file ? <>
          <div className="documents-file-choices" role="group" aria-label={tx("files.chooseSource")}>
            <button type="button" onClick={() => { addingFiles.current = false; cameraInput.current?.click(); }} disabled={saving}><Camera size={17}/>{tx("files.camera")}</button>
            <button type="button" onClick={() => { addingFiles.current = false; galleryInput.current?.click(); }} disabled={saving}><ImageIcon size={17}/>{tx("files.gallery")}</button>
            <button type="button" onClick={() => { addingFiles.current = false; fileInput.current?.click(); }} disabled={saving}><UploadCloud size={17}/>{tx("files.upload")}</button>
          </div>
          <small className="documents-capture-hint">{tx("files.cameraHint")}</small>
        </> : <div className="documents-file-preview">
          {file.type.startsWith("image/") && filePreviewUrl
            ? <PrivateDocumentImage src={filePreviewUrl} alt={tx("files.previewOf", { title: safeFileName(file.name) })} />
            : <span className="documents-file-preview-icon"><FileText size={23}/></span>}
          <div className="documents-file-preview-meta"><strong>{safeFileName(file.name)}</strong><small>{readableSize(file.size)}</small></div>
          {!moreFiles.length && file.type.startsWith("image/") && <button type="button" onClick={() => { addingFiles.current = false; cameraInput.current?.click(); }} disabled={saving}><Camera size={15}/>{tx("files.retake")}</button>}
          {!moreFiles.length && <button type="button" onClick={() => { addingFiles.current = false; (file.type.startsWith("image/") ? galleryInput : fileInput).current?.click(); }} disabled={saving}><UploadCloud size={15}/>{file.type.startsWith("image/") ? tx("files.replace") : tx("files.replaceFile")}</button>}
          <button type="button" className="documents-remove-file" onClick={removeCaptureFile} disabled={saving}><X size={15}/>{moreFiles.length ? tx("files.removeAll") : tx("files.removeOne")}</button>
          {moreFiles.length > 0 && <ul className="documents-more-files" aria-label={tx("files.moreToSave")}>{moreFiles.map(item => <li key={item.id}>
            <span>{safeFileName(item.file.name)}</span><small>{readableSize(item.file.size)}</small>
            <button type="button" aria-label={tx("files.removeNamed", { name: safeFileName(item.file.name) })} onClick={() => setMoreFiles(list => list.filter(other => other.id !== item.id))} disabled={saving}><X size={14}/></button>
          </li>)}</ul>}
          <div className="documents-add-files">
            {captureOrigin === "camera" && <button type="button" onClick={() => { addingFiles.current = true; cameraInput.current?.click(); }} disabled={saving}><Camera size={15}/>{tx("files.anotherPhoto")}</button>}
            <button type="button" onClick={() => { addingFiles.current = true; fileInput.current?.click(); }} disabled={saving}><UploadCloud size={15}/>{tx("files.addMore")}</button>
          </div>
        </div>}
        <input ref={fileInput} className="documents-picker-input" id="document-file" type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,.doc,.docx,.xls,.xlsx" onChange={handleFileSelection} tabIndex={-1} aria-hidden="true" disabled={saving} />
        <input ref={galleryInput} className="documents-picker-input" id="document-gallery" type="file" multiple accept="image/*" onChange={handleFileSelection} tabIndex={-1} aria-hidden="true" disabled={saving} />
        <input ref={cameraInput} className="documents-picker-input" id="document-camera" type="file" accept="image/*" capture="environment" onChange={handleFileSelection} tabIndex={-1} aria-hidden="true" disabled={saving} />
        <details className="documents-capture-classification"><summary>{tx("files.classification")}</summary>
          <label htmlFor="document-classification">{tx("files.classificationLabel")}</label><select id="document-classification" value={classification} onChange={event => setClassification(event.target.value as DocumentClassification)}>{DOCUMENT_CLASSIFICATIONS.map(value => <option key={value} value={value}>{say(value)}</option>)}</select>
          <small>{tx("files.classificationHint")}</small>
        </details>
        <label htmlFor="document-title">{tx("common.title")} <span>{tx("common.optional")}</span></label><input id="document-title" maxLength={180} value={title} onChange={event => { setTitle(event.target.value); if (event.target.value.trim() !== captureAutoTitle.current) captureAutoTitle.current = null; }} placeholder={tx("files.titleHint")} />
        <label htmlFor="document-note">{tx("files.note")} <span>{tx("common.optional")}</span></label><textarea id="document-note" maxLength={4000} value={noteText} onChange={event => setNoteText(event.target.value)} placeholder={tx("files.noteHint")} rows={5}/>
        <p className="documents-privacy-note">{tx("files.privacy")}</p>
        {!accountReady && <p className="documents-auth-help" role="status">{tx("files.checkingSignIn")}</p>}
        {accountReady && (!userId || userId !== ownerId) && !error && isSupabaseConfigured() && <div className="documents-auth-help" role="status"><p>{tx("files.signInToSave")}</p><button type="button" onClick={() => router.push(`/login?next=${encodeURIComponent("/?view=documents&captureDocument=1")}`)}>{tx("files.signInContinue")} <ArrowRight size={13}/></button></div>}
        {error && <p className="storage-error" role="alert">{say(error)}</p>}
      </form>
      <div className="form-foot"><span>{tx("files.maxSize")}</span><button className="button button-dark" type="submit" form="document-capture-form" disabled={saving || !userId || userId !== ownerId || (!file && (classification !== "Note & Idea" || !noteText.trim())) || Boolean(file && (!documentMimeType(file) || file.size < 1 || file.size > MAX_DOCUMENT_BYTES))}>{saving ? say(busyMessage) || tx("common.saving") : moreFiles.length ? tx("files.saveMany", { count: moreFiles.length + 1 }) : tx("files.save")}<ArrowRight size={14}/></button></div>
    </section></div>, document.body)}

    {currentPreview && <div className="modal-backdrop" onClick={closePreview}><section className="document-preview-modal" role="dialog" aria-modal="true" aria-label={tx("files.previewOf", { title: currentPreview.document.title })} onClick={event => event.stopPropagation()}>
      <header><div><div className="section-kicker">{say(currentPreview.document.classification)}</div><h2>{currentPreview.document.title}</h2></div><div className="document-preview-header-actions">
        {isOfficeDocumentMimeType(currentPreview.document.mime_type) && currentPreview.url && <a className="button button-outline-light" href={currentPreview.url} download={currentPreview.document.file_name ?? currentPreview.document.title}><Download size={14}/>{tx("files.download")}</a>}
        <button type="button" onClick={closePreview} aria-label={tx("files.closePreview")}><X size={18}/></button>
      </div></header>
      {currentPreview.document.note_text && <p className="document-preview-note">{currentPreview.document.note_text}</p>}
      {currentPreview.url && currentPreview.document.mime_type?.startsWith("image/") && <PrivateDocumentImage src={currentPreview.url} alt={currentPreview.document.title} />}
      {currentPreview.url && currentPreview.document.mime_type === "application/pdf" && <iframe title={tx("files.pdfPreview", { title: currentPreview.document.title })} src={currentPreview.url} />}
      {isOfficeDocumentMimeType(currentPreview.document.mime_type) && currentPreview.loading && <div className="document-local-preview-status" role="status"><LoaderCircle className="documents-spinner" size={17}/><span>{(currentPreview.document.byte_size ?? 0) > 5 * 1024 * 1024 ? tx("files.largeOffice") : tx("files.loadingOffice")}</span></div>}
      {currentPreview.file && !currentPreview.renderFailed && <OfficeDocumentPreview
        key={currentPreview.document.id}
        file={currentPreview.file}
        fileName={currentPreview.document.file_name ?? currentPreview.document.title}
        mimeType={currentPreview.document.mime_type ?? ""}
        onFailure={message => handleOfficePreviewFailure(currentPreview.document.id, message)}
      />}
      {currentPreview.renderFailed && isOfficeDocumentMimeType(currentPreview.document.mime_type) && <div className="document-office-download">
        <p>{isLegacyWordDocument(currentPreview.document.mime_type, currentPreview.document.file_name)
          ? "Save a copy as .docx or PDF to preview it online."
          : "This Office file could not be displayed in the browser. You can download the original file and open it in a compatible app."}</p>
        {currentPreview.failureMessage && !isLegacyWordDocument(currentPreview.document.mime_type, currentPreview.document.file_name) && <small>{say(currentPreview.failureMessage)}</small>}
      </div>}
      {!currentPreview.document.storage_path && !currentPreview.url && <p>{tx("files.textOnly")}</p>}
    </section></div>}
  </main>;
}
