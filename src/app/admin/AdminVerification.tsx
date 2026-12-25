"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../../lib/supabase/client";

type Setup = { id: string; qr: string; secret: string };

export default function AdminVerification() {
  const router = useRouter();
  const [factor, setFactor] = useState<string | null>();
  const [setup, setSetup] = useState<Setup>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let active = true;
    void createClient().auth.mfa.listFactors().then(({ data, error }) => {
      if (!active) return;
      if (error) setProblem("Your sign-in protection could not be checked. Reload the page.");
      else setFactor(data.totp.find(item => item.status === "verified")?.id ?? null);
    });
    return () => { active = false; };
  }, []);

  async function start() {
    setBusy(true);
    setProblem("");
    const { mfa } = createClient().auth;
    // An earlier setup that was never finished blocks a new one.
    const { data: existing } = await mfa.listFactors();
    for (const item of existing?.all ?? []) if (item.status === "unverified") await mfa.unenroll({ factorId: item.id });
    const { data, error } = await mfa.enroll({ factorType: "totp", friendlyName: "AIASK administration", issuer: "AIASK" });
    if (error || !data) setProblem("Setup could not be started. Try again.");
    else setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    setBusy(false);
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    const factorId = setup?.id ?? factor;
    if (!factorId) return;
    setBusy(true);
    setProblem("");
    const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    if (error) {
      setProblem("That code was not accepted. Enter the current code from your app.");
      setCode("");
    } else router.refresh();
    setBusy(false);
  }

  return <section className="admin-panel">
    <h2>{factor === null ? "Set up a second factor" : "Confirm it's you"}</h2>
    {factor === undefined && !problem && <p role="status">Checking…</p>}
    {factor === null && !setup && <>
      <p>Administration needs a code from an authenticator app, in addition to your email sign-in. Install an app such as Google Authenticator or Microsoft Authenticator on your phone first.</p>
      <button className="admin-primary" disabled={busy} onClick={() => void start()}>Start setup</button>
    </>}
    {setup && <>
      <p>Scan this code with your authenticator app. Then enter the six digits it shows.</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from Supabase, nothing to optimise */}
      <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200}/>
      <details><summary>Can&apos;t scan it?</summary><p>Enter this key in the app: <code>{setup.secret}</code></p></details>
    </>}
    {(setup || factor) && <form onSubmit={event => void verify(event)}>
      <label>Six-digit code<input value={code} onChange={event => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{6}\s*" required/></label>
      <button className="admin-primary" disabled={busy}>Confirm</button>
    </form>}
    {problem && <p role="alert" className="admin-problem">{problem}</p>}
  </section>;
}
