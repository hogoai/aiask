import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import TourExperience from "./TourExperience";
import { isTourView } from "./tour-data";
import styles from "./tour.module.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("tourTitle"), description: t("tourDescription") };
}

export default async function TourPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const { view } = await searchParams;
  const t = await getTranslations("tour");
  const initial = isTourView(view) ? view : "home";
  return <main className={styles.page}>
    <header><h1>{t("title")}</h1><p>{t("text")}</p></header>
    <TourExperience key={initial} initial={initial}/>
  </main>;
}
