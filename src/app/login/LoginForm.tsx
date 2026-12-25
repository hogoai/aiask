"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createClient } from "../../lib/supabase/client";
import { REGISTRATION_OPEN } from "../../lib/registration";
import { RESEND_SECONDS, parseCode, rateLimited, remainingSeconds, verificationError } from "./email-otp";

export default function LoginForm({ configured, nextPath, errorCode }: { configured: boolean; nextPath: string; errorCode?: string }) {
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
      setMessage("No code was sent. Connect this project to Supabase first, then restart the development server.");
      return;
    }
    if (!normalizedEmail || busy) return;
    const address = normalizedEmail.toLowerCase();
    const remaining = remainingSeconds(deadlines.current.get(address) ?? 0, Date.now());
    if (remaining > 0) {
      setStep("code");
      setResendSeconds(remaining);
      setMessage("Check your latest email before requesting another code.");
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
      setMessage("A new verification code is on its way. Enter it below to continue.");
    } catch (error) {
      setIsError(true);
      if (rateLimited(error)) {
        startCooldown();
        setStep("code");
        setMessage("Too many requests. Check your latest email or wait before requesting another code.");
      } else {
        setMessage("We couldn't send a code. Check the email address and try again.");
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
      setMessage("Enter the verification code from your email.");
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
      setMessage(verificationError(error));
    } finally {
      setBusy(false);
    }
  }

  function updateCode(value: string) {
    const digits = parseCode(value);
    setCode(digits ?? "");
    setIsError(digits === null);
    setMessage(digits === null ? "Enter only the digits from your email." : "");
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
      setMessage("Google sign-in is unavailable until Supabase is connected and its Google provider is enabled.");
      setBusy(false);
      return;
    }
    try {
      const callback = new URL("/auth/callback", window.location.origin); callback.searchParams.set("next", nextPath);
      const { error } = await createClient().auth.signInWithOAuth({ provider: "google", options: { redirectTo: callback.toString() } });
      if (error) throw error;
    } catch (error) { setIsError(true); setMessage(error instanceof Error ? error.message : "Google sign-in is not available."); setBusy(false); }
  }

  return <>
    {!configured && <div className="auth-setup" role="note"><b>Preview mode — account service not connected</b><p>You can view the sign-in form, but no code can be sent and no account can be created until Supabase is configured. Setup instructions are in the project README.</p></div>}
    {errorCode && <p className="auth-message error" role="alert">{errorCode === "setup" ? "Authentication setup is incomplete." :
      errorCode === "verification" ? "Your session could not be verified. Check your connection, then sign in again." :
        "Sign-in could not be completed. Please try again."}</p>}
    {step === "email" ? <form className="auth-form" onSubmit={submitEmail}>
      <label htmlFor="auth-email">EMAIL ADDRESS</label>
      <input id="auth-email" type="email" readOnly={busy} autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" />
      <button type="submit" disabled={busy}>{busy ? "Sending…" : "Send verification code"}</button>
      {REGISTRATION_OPEN && <small className="auth-form-note">New to AIASK? You can create an account by entering the code and verifying your email.</small>}
    </form> : <div className="auth-sent-card">
      <h2 id="auth-code-title">Check your email</h2>
      <p>Enter the verification code for <strong>{email}</strong>.</p>
      <form className="auth-form auth-code-form" onSubmit={submitCode}>
        <label htmlFor="auth-code">VERIFICATION CODE</label>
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
          placeholder="Enter code"
        />
        <small id="auth-code-hint" className="auth-form-note">Enter or paste the verification code from your latest email.</small>
        <button type="submit" disabled={busy || !code}>{busy ? "Verifying…" : "Verify and continue"}</button>
      </form>
      <div className="auth-code-actions">
        <button type="button" className="auth-text-button" onClick={() => void sendCode()} disabled={busy || resendSeconds > 0}>
          {resendSeconds > 0 ? "Resend code in " + resendSeconds + "s" : "Resend code"}
        </button>
        <button type="button" className="auth-text-button" onClick={changeEmail} disabled={busy}>Use a different email</button>
      </div>
    </div>}
    <div className="auth-divider"><span>OR</span></div><button className="auth-google" type="button" onClick={googleSignIn} disabled={busy}>Continue with Google</button>
    {message && <p className={"auth-message " + (isError ? "error" : "")} role={isError ? "alert" : "status"}>{message}</p>}
    <small className="auth-provider-note">Email sign-in uses a one-time code. Google also requires enabling the Google provider in Supabase.</small>
  </>;
}
