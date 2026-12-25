import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { usageLimitsActive } from "../../lib/ai/usage";
import { isSupabaseConfigured } from "../../lib/supabase/config";
import { createClient } from "../../lib/supabase/server";
import AdminConsole from "./AdminConsole";
import AdminVerification from "./AdminVerification";
import "./admin.css";

export const metadata: Metadata = { title: "Administration — AIASK", robots: { index: false, follow: false } };

// The page only decides what to show. Every admin function checks the account and the second factor again in the database.
export default async function AdminPage() {
  if (!isSupabaseConfigured()) notFound();
  const supabase = await createClient();
  const { data } = await supabase.rpc("admin_status");
  if (data?.admin !== true) notFound();
  return <main className="admin">
    <h1>Administration</h1>
    {data.verified === true ? <AdminConsole limitsActive={await usageLimitsActive(supabase)}/> : <AdminVerification/>}
  </main>;
}
