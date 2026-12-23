"use client";

import { useEffect, useRef, useState } from "react";
import { useApplication } from "./ApplicationShell";
import "./ai-access.css";

export default function AIDataAccess({ settings = false }) {
  const { owner } = useApplication();
  return owner ? <Preference key={owner} owner={owner} settings={settings}/> : null;
}

function Preference({ owner, settings }: { owner: string; settings: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [enabled, setEnabled] = useState<boolean | null>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/ai/access", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) setEnabled(data.enabled);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!settings && enabled === null) dialog.current?.showModal();
  }, [enabled, settings]);
  async function save(value: boolean) {
    setBusy(true);
    try {
      const result = await fetch("/api/ai/access", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUserId: owner, enabled: value }),
      });
      if (!result.ok || (await result.json()).enabled !== value) throw Error();
      setEnabled(value);
      setFailed(false);
      dialog.current?.close();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const content = <>
    <h3 id="access-title">{settings ? "AI Data Access" : "AI-powered Workspace"}</h3>
    {enabled === true ? <p>On · Relevant workspace records may be shared with DeepSeek. Revoking stops future automatic access.</p> : <>
      <p>AIASK uses information from your workspace, including notes, documents, calendar events, tasks and conversations, to provide personalized assistance and proactive insights.</p>
      <p>Relevant information may be processed by our AI service provider, DeepSeek.</p>
      <p>You can manage or revoke AI data access at any time in Settings.</p>
    </>}
    {failed && <p role="alert">Could not verify access. Reload Settings and try again.</p>}
    {enabled === undefined ? !failed && "Checking access…" : <div>
      <button disabled={busy} onClick={() => save(!enabled)}>{enabled ? "Revoke access" : "Allow access"}</button>
      {enabled === null && <button disabled={busy} onClick={() => save(false)}>Decline</button>}
      {enabled === false && <small>Off · General chat is available.</small>}
    </div>}
  </>;
  return settings ? <section className="ai-access">{content}</section>
    : <dialog className="ai-access" aria-labelledby="access-title" ref={dialog}>{content}</dialog>;
}
