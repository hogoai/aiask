"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "../lib/supabase/client";
import { isSupabaseConfigured } from "../lib/supabase/config";

type Usage = { enabled: boolean; unlimited: boolean; plan: string; paused: boolean; limit: number; used: number; resetsAt: string };

/** This month's AI points. With `low` it appears only when few points are left. Without the usage tables it stays hidden. */
export default function AIPoints({ low = false }: { low?: boolean }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    let active = true;
    const client = createClient();
    void Promise.all([client.rpc("my_ai_usage"), low ? null : client.rpc("admin_status")]).then(([mine, status]) => {
      if (!active) return;
      if (!mine.error && mine.data) setUsage(mine.data as Usage);
      setAdmin(status?.data?.admin === true);
    }).catch(() => { /* Points are extra information. The page works without them. */ });
    return () => { active = false; };
  }, [low]);

  const left = usage ? Math.max(0, usage.limit - usage.used) : 0;
  const reset = usage ? new Date(usage.resetsAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }) : "";
  if (low) {
    if (!usage?.enabled || usage.unlimited || usage.paused || left > usage.limit * 0.2) return null;
    return <p className="app-points-low" role="status">{left ? `${left} AI points left this month.` : "No AI points left this month."} New points on {reset}. <Link href="/settings">Details</Link></p>;
  }
  return <>
    {usage?.enabled && <section aria-labelledby="ai-points">
      <h2 id="ai-points">AI points</h2>
      {usage.paused ? <p>AI is paused for this account.</p>
        : usage.unlimited ? <p>{usage.used.toLocaleString("en")} points used this month. Administrators have no monthly limit.</p>
          : <><p><strong>{left.toLocaleString("en")}</strong> of {usage.limit.toLocaleString("en")} points left · {usage.plan} plan</p>
            <meter min={0} max={usage.limit || 1} value={left} aria-label="AI points left"/>
            <p>New points on {reset}. A short question usually costs a few points. Presentations, documents and photos cost more. Failed requests are free.</p></>}
    </section>}
    {admin && <p><Link href="/admin">Administration</Link></p>}
  </>;
}
