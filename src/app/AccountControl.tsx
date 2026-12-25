"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { isSupabaseConfigured } from "../lib/supabase/config";
import { createClient } from "../lib/supabase/client";

export default function AccountControl() {
  const router = useRouter();
  const t = useTranslations();
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const client = createClient();
    let active = true;
    void client.auth.getUser()
      .then(({ data }) => { if (active) setEmail(data.user?.email ?? null); })
      .catch(() => {
        // Keep the sign-in fallback visible when the auth service cannot be reached.
      });
    const { data: listener } = client.auth.onAuthStateChange((_event, session) => setEmail(session?.user.email ?? null));
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);
  if (!isSupabaseConfigured()) return <Link className="account-link" href="/login">{t("simple.signIn")}</Link>;
  if (!email) return <Link className="account-link" href="/login">{t("simple.signIn")}</Link>;
  return <div className="account-control"><span title={email}>{email}</span><button onClick={async () => { await createClient().auth.signOut(); router.replace("/"); router.refresh(); }}>{t("shell.signOut")}</button></div>;
}
