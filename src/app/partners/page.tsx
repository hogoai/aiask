import { redirect } from "next/navigation";

/** AIASK has one chat, on Home. Old links and bookmarks continue there. */
export default async function PartnersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  for (const key of ["conversationId", "documentId", "ideaId"]) {
    const value = params[key];
    if (typeof value === "string" && value && value.length <= 200) redirect(`/home?${key}=${encodeURIComponent(value)}`);
  }
  redirect("/home");
}
