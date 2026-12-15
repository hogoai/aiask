import type { Metadata } from "next";
import PartnersExperience from "./PartnersExperience";
import { normalizePartnerRole } from "../../lib/ai/contracts";

export const metadata: Metadata = {
  title: "AI Partner — AIASK",
  description: "Ask AI Partner a question, explore an idea or plan your next step.",
};

export default async function PartnersPage({ searchParams }: { searchParams: Promise<{ conversationId?: string; partner?: string; ideaId?: string; documentContext?: string; documentId?: string }> }) {
  const params = await searchParams;
  const conversationId = typeof params.conversationId === "string" && /^[0-9a-f-]{36}$/i.test(params.conversationId) ? params.conversationId : undefined;
  const partnerId = normalizePartnerRole(params.partner) ?? undefined;
  const ideaId = typeof params.ideaId === "string" && params.ideaId.length <= 200 ? params.ideaId : undefined;
  const documentId = typeof params.documentId === "string" && /^[0-9a-f-]{36}$/i.test(params.documentId) ? params.documentId : undefined;
  return <PartnersExperience initialConversationId={conversationId} initialPartnerId={partnerId} initialIdeaId={ideaId} initialDocumentContext={params.documentContext === "1"} initialDocumentContextId={documentId} />;
}
