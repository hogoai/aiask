import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { HomeLink } from "../ApplicationShell";
import { isSupabaseConfigured } from "../../lib/supabase/config";
import { REGISTRATION_OPEN } from "../../lib/registration";
import LanguageSwitcher from "../LanguageSwitcher";
import LoginForm from "./LoginForm";
import "./login.css";

type Props = { searchParams: Promise<{ next?: string | string[]; error?: string | string[] }> };

function safeNext(value: string | string[] | undefined) {
  const path = Array.isArray(value) ? value[0] : value;
  return path?.startsWith("/") && !path.startsWith("//") ? path : "/home";
}

export default async function LoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const t = await getTranslations("login");
  const error = Array.isArray(params.error) ? params.error[0] : params.error;
  return <main className="auth-shell">
    <header className="auth-top"><HomeLink className="auth-brand">✳ aiask<span>.</span></HomeLink><LanguageSwitcher/><HomeLink>{t("back")}</HomeLink></header>
    <section className="auth-card"><div className="auth-kicker">{t("kicker")}</div><h1>{t("title1")}<br/><em>{t("title2")}</em></h1><p>{t(REGISTRATION_OPEN ? "introOpen" : "intro")}</p>
      <LoginForm configured={isSupabaseConfigured()} nextPath={safeNext(params.next)} errorCode={error} />
      <p><Link className="auth-tour" href="/tour">{t("tour")}</Link></p>
      <small className="auth-privacy">{t("privacy")}</small>
    </section>
  </main>;
}
