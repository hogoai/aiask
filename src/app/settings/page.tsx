import AIDataAccess from "../AIDataAccess";
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import AccountControl from "../AccountControl";
import AIPoints from "../AIPoints";
import LanguageSetting from "./LanguageSetting";

export default async function Settings() {
  const build = process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_SHA;
  const t = await getTranslations();
  const links = {
    notes: (text: ReactNode) => <Link href="/?view=inbox">{text}</Link>,
    todos: (text: ReactNode) => <Link href="/?view=todos">{text}</Link>,
    calendar: (text: ReactNode) => <Link href="/?view=calendar">{text}</Link>,
  };
  return <main className="app-settings">
    <Link href="/home">← {t("settings.home")}</Link>
    <h1>{t("settings.title")}</h1>
    <AccountControl/>
    <h2>{t("language.label")}</h2>
    <LanguageSetting/>
    <AIPoints/>
    <h2>{t("settings.data")}</h2>
    <p>{t("simple.storageCloud")}</p>
    <p>{t.rich("settings.review", links)}</p>
    <AIDataAccess settings/>
    <p>{t("settings.messages")}</p>
    <p>{t("settings.drafts")}</p>
    <h2>{t("settings.reminders")}</h2>
    <p>{t.rich("settings.reminderText", links)}</p>
    {build && /^[a-f0-9]{7,64}$/i.test(build) && <small>Preview build · {build.slice(0, 8)}</small>}
  </main>;
}
