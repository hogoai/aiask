"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { phrase } from "../../i18n/phrases";
import { createClient } from "../../lib/supabase/client";
import { REGISTRATION_OPEN } from "../../lib/registration";
import { RESEND_SECONDS, parseCode, rateLimited, remainingSeconds, verificationError } from "./email-otp";

export default function LoginForm({ configured, nextPath, errorCode }: { configured: boolean; nextPath: string; errorCode?: string }) {
  const t = useTranslations("login");
  const locale = useLocale();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [code, setCode] = useState("");
  const [resendSeconds, setResendSeconds] = useState(0);
  const deadlines = useRef(new Map<string, number>());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  const coolingDown = resendSeconds > 0;
  useEffect(() => {
    if (!coolingDown) return;
    const timer = window.setInterval(() => {
      const deadline = deadlines.current.get(email.trim().toLowerCase()) ?? 0;
      setResendSeconds(remainingSeconds(deadline, Date.now()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [email, coolingDown]);

  async function sendCode() {
    const normalizedEmail = email.trim();
    setMessage("");
    setIsError(false);
    if (!configured) {
      setIsError(true);
      setMessage(t("notConnected"));
      return;
    }
    if (!normalizedEmail || busy) return;
    const address = normalizedEmail.toLowerCase();
    const remaining = remainingSeconds(deadlines.current.get(address) ?? 0, Date.now());
    if (remaining > 0) {
      setStep("code");
      setResendSeconds(remaining);
      setMessage(t("checkLatest"));
      return;
    }

    function startCooldown() {
      deadlines.current.set(address, Date.now() + RESEND_SECONDS * 1000);
      setResendSeconds(RESEND_SECONDS);
    }

    setBusy(true);
    try {
      const { error } = await createClient().auth.signInWithOtp({
        email: normalizedEmail,
        options: { shouldCreateUser: true },
      });
      if (error) throw error;

      setEmail(normalizedEmail);
      setCode("");
      setStep("code");
      startCooldown();
      setMessage(t("codeSent"));
    } catch (error) {
      setIsError(true);
      if (rateLimited(error)) {
        startCooldown();
        setStep("code");
        setMessage(t("tooMany"));
      } else {
        setMessage(t("sendFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendCode();
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!code || parseCode(code) !== code) {
      setIsError(true);
      setMessage(t("enterFromEmail"));
      return;
    }

    setBusy(true);
    setMessage("");
    setIsError(false);
    try {
      const { data, error } = await createClient().auth.verifyOtp({ email: email.trim(), token: code, type: "email" });
      if (error) throw error;
      if (!data.session) throw new Error("Missing session");
      setCode("");
      window.location.replace(nextPath);
    } catch (error) {
      setIsError(true);
      setMessage(phrase(verificationError(error), locale));
    } finally {
      setBusy(false);
    }
  }

  function updateCode(value: string) {
    const digits = parseCode(value);
    setCode(digits ?? "");
    setIsError(digits === null);
    setMessage(digits === null ? t("digitsOnly") : "");
  }

  function changeEmail() {
    setStep("email");
    setCode("");
    setResendSeconds(0);
    setMessage("");
    setIsError(false);
  }

  async function googleSignIn() {
    setBusy(true); setMessage(""); setIsError(false);
    if (!configured) {
      setIsError(true);
      setMessage(t("googleSetup"));
      setBusy(false);
      return;
    }
    try {
      const callback = new URL("/auth/callback", window.location.origin); callback.searchParams.set("next", nextPath);
      const { error } = await createClient().auth.signInWithOAuth({ provider: "google", options: { redirectTo: callback.toString() } });
      if (error) throw error;
    } catch (error) { setIsError(true); setMessage(locale === "en" && error instanceof Error ? error.message : t("googleFailed")); setBusy(false); }
  }

  return <>
    {!configured && <div className="auth-setup" role="note"><b>{t("previewTitle")}</b><p>{t("previewText")}</p></div>}
    {errorCode && <p className="auth-message error" role="alert">{t(errorCode === "setup" ? "errorSetup" : errorCode === "verification" ? "errorVerification" : "errorOther")}</p>}
    {step === "email" ? <form className="auth-form" onSubmit={submitEmail}>
      <label htmlFor="auth-email">{t("email")}</label>
      <input id="auth-email" type="email" readOnly={busy} autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" />
      <button type="submit" disabled={busy}>{t(busy ? "sending" : "send")}</button>
      {REGISTRATION_OPEN && <small className="auth-form-note">{t("newHere")}</small>}
    </form> : <div className="auth-sent-card">
      <h2 id="auth-code-title">{t("checkEmail")}</h2>
      <p>{t("enterFor")} <strong>{email}</strong></p>
      <form className="auth-form auth-code-form" onSubmit={submitCode}>
        <label htmlFor="auth-code">{t("code")}</label>
        <input
          id="auth-code"
          className="auth-code-input"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]+"
          readOnly={busy}
          onPaste={event => {
            event.preventDefault();
            if (!busy) updateCode(event.clipboardData.getData("text"));
          }}
          required
          autoFocus
          value={code}
          onChange={event => updateCode(event.target.value)}
          aria-describedby="auth-code-hint"
          placeholder={t("enterCode")}
        />
        <small id="auth-code-hint" className="auth-form-note">{t("codeHint")}</small>
        <button type="submit" disabled={busy || !code}>{t(busy ? "verifying" : "verify")}</button>
      </form>
      <div className="auth-code-actions">
        <button type="button" className="auth-text-button" onClick={() => void sendCode()} disabled={busy || resendSeconds > 0}>
          {resendSeconds > 0 ? t("resendIn", { seconds: resendSeconds }) : t("resend")}
        </button>
        <button type="button" className="auth-text-button" onClick={changeEmail} disabled={busy}>{t("otherEmail")}</button>
      </div>
    </div>}
    <div className="auth-divider"><span>{t("or")}</span></div><button className="auth-google" type="button" onClick={googleSignIn} disabled={busy}>{t("google")}</button>
    {message && <p className={"auth-message " + (isError ? "error" : "")} role={isError ? "alert" : "status"}>{message}</p>}
    <small className="auth-provider-note">{t("provider")}</small>
  </>;
}
