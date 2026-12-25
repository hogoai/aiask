"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useApplication } from "./ApplicationShell";
import "./ai-access.css";

export default function AIDataAccess({ settings = false }) {
  const { owner } = useApplication();
  return owner ? <Preference key={owner} owner={owner} settings={settings}/> : null;
}

function Preference({ owner, settings }: { owner: string; settings: boolean }) {
  const t = useTranslations("access");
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
    <h3 id="access-title">{t(settings ? "settingsTitle" : "title")}</h3>
    {enabled === true ? <p>{t("on")}</p> : <>
      <p>{t("uses")}</p>
      <p>{t("provider")}</p>
      <p>{t("manage")}</p>
    </>}
    {failed && <p role="alert">{t("failed")}</p>}
    {enabled === undefined ? !failed && t("checking") : <div>
      <button disabled={busy} onClick={() => save(!enabled)}>{t(enabled ? "revoke" : "allow")}</button>
      {enabled === null && <button disabled={busy} onClick={() => save(false)}>{t("decline")}</button>}
      {enabled === false && <small>{t("off")}</small>}
    </div>}
  </>;
  return settings ? <section className="ai-access">{content}</section>
    : <dialog className="ai-access" aria-labelledby="access-title" ref={dialog}>{content}</dialog>;
}
