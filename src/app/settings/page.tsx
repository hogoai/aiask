import AIDataAccess from "../AIDataAccess";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import AccountControl from "../AccountControl";
import AIPoints from "../AIPoints";

export default async function Settings() {
  const build = process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_SHA;
  const t = await getTranslations("simple");
  return <main className="app-settings">
    <Link href="/home">← Home</Link>
    <h1>Settings</h1>
    <AccountControl/>
    <AIPoints/>
    <h2>Data &amp; Privacy</h2>
    <p>{t("storageCloud")}</p>
    <p>Review browser records in <Link href="/?view=inbox">Notes</Link>, <Link href="/?view=todos">To-do</Link> or <Link href="/?view=calendar">Calendar</Link> before importing them.</p>
    <AIDataAccess settings/>
    <p>AI messages and replies are saved to your account. DeepSeek receives your message and relevant conversation history.  Confirm before sharing an attachment with DeepSeek.</p>
    <p>Home drafts and unsent attachments stay in memory while you navigate. Reloading, signing out or starting a new conversation clears them.</p>
    <h2>Reminders</h2>
    <p>Set a reminder in <Link href="/?view=todos">To-do</Link>. Keep AIASK open to receive reminders. Browser alerts also require notification permission.</p>
    {build && /^[a-f0-9]{7,64}$/i.test(build) && <small>Preview build · {build.slice(0, 8)}</small>}
  </main>;
}
