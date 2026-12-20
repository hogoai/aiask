import { additionalDetails } from "./presentation";
import { isPartnerResponse, type PartnerResponse, type PartnerRole } from "./contracts";

export type ConversationMessageRole = "user" | "assistant";
export type ConversationMessageKind = "idea" | "follow_up" | "structured_response";
export type ConversationMessageStatus = "pending" | "completed" | "failed" | "save_failed";

export type ConversationMessage = {
  id: string;
  role: ConversationMessageRole;
  content: string;
  kind: ConversationMessageKind;
  status: ConversationMessageStatus;
  createdAt: string;
  metadata: Record<string, unknown>;
};

export type ConversationListItem = {
  id: string;
  title: string;
  ideaId: string | null;
  projectId: string | null;
  partnerRole: PartnerRole;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AIConversation = ConversationListItem & { messages: ConversationMessage[] };

export function titleFromIdea(idea: string) {
  const title = idea.replace(/\s+/g, " ").trim();
  return title.length > 120 ? `${title.slice(0, 117).trimEnd()}…` : title || "AI Partner conversation";
}

export function formatPartnerResponse(response: PartnerResponse) {
  return [response.perspective, additionalDetails(response)].filter(Boolean).join("\n\n");
}

export { isPartnerResponse };
