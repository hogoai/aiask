import Link from "next/link";
import { HomeLink } from "../ApplicationShell";
import { isSupabaseConfigured } from "../../lib/supabase/config";
import { REGISTRATION_OPEN } from "../../lib/registration";
import LoginForm from "./LoginForm";
import "./login.css";

type Props = { searchParams: Promise<{ next?: string | string[]; error?: string | string[] }> };

function safeNext(value: string | string[] | undefined) {
  const path = Array.isArray(value) ? value[0] : value;
  return path?.startsWith("/") && !path.startsWith("//") ? path : "/home";
}

export default async function LoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const error = Array.isArray(params.error) ? params.error[0] : params.error;
  return <main className="auth-shell">
    <header className="auth-top"><HomeLink className="auth-brand">✳ aiask<span>.</span></HomeLink><HomeLink>Back to home</HomeLink></header>
    <section className="auth-card"><div className="auth-kicker">YOUR PERSONAL AI PARTNER</div><h1>Make room for<br/><em>what matters.</em></h1><p>{REGISTRATION_OPEN ? "Sign in or create an account to continue to your private workspace." : "Sign in to continue to your private workspace. New accounts are not open yet."}</p>
      <LoginForm configured={isSupabaseConfigured()} nextPath={safeNext(params.next)} errorCode={error} />
      <p><Link className="auth-tour" href="/tour">Look inside AIASK first, without an account</Link></p>
      <small className="auth-privacy">Existing browser demo data is not uploaded or migrated when you sign in.</small>
    </section>
  </main>;
}
