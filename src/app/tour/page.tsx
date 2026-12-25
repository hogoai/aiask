import type { Metadata } from "next";
import TourExperience from "./TourExperience";
import { isTourView } from "./tour-data";
import styles from "./tour.module.css";

export const metadata: Metadata = {
  title: "Look inside AIASK — no account needed",
  description: "Try the AIASK chat, Calendar, To-do, Notes, Files and Workspace with example content. No account needed.",
};

export default async function TourPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const { view } = await searchParams;
  const initial = isTourView(view) ? view : "home";
  return <main className={styles.page}>
    <header><h1>Look inside AIASK.</h1><p>Click through every part of it. No account needed.</p></header>
    <TourExperience key={initial} initial={initial}/>
  </main>;
}
