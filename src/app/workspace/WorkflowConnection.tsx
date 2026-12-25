"use client";

import { createContext, useContext, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useInterfaceText } from "../../i18n/client";
import type { AIConversation, ConversationMessage } from "../../lib/ai/conversations";
import { PARTNER_ROLE_IDS } from "../../lib/ai/contracts";
import { isObject } from "../../lib/workspace/browser-records";
import { createProactiveController } from "../../lib/proactive/controller";
import { createCloudWorkflowSession } from "../../lib/proactive/cloud-storage";
import { WORKFLOW_UPDATED } from "../../lib/proactive/storage";
import { createClient } from "../../lib/supabase/client";
import type { UnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { useWorkspaceAccount } from "./useWorkspaceAccount";
import "./workflow-connection.css";

type SourceLink = { type: "calendar" | "conversation"; id: string };

function isPartnerRole(value: unknown): value is AIConversation["partnerRole"] {
  return typeof value === "string" && PARTNER_ROLE_IDS.some(role => role === value);
}

function parseConversation(value: unknown, id: string): AIConversation | null {
  if (!isObject(value) || !isObject(value.conversation)) return null;
  const conversation = value.conversation;
  if (conversation.id !== id || typeof conversation.title !== "string" ||
    (conversation.ideaId !== null && typeof conversation.ideaId !== "string") ||
    (conversation.projectId !== null && typeof conversation.projectId !== "string") ||
    !isPartnerRole(conversation.partnerRole) || typeof conversation.isFavorite !== "boolean" ||
    typeof conversation.createdAt !== "string" || typeof conversation.updatedAt !== "string" ||
    !Array.isArray(conversation.messages)) return null;
  const messages: ConversationMessage[] = [];
  for (const message of conversation.messages) {
    if (!isObject(message) || typeof message.id !== "string" ||
      (message.role !== "user" && message.role !== "assistant") || typeof message.content !== "string" ||
      !["idea", "follow_up", "structured_response"].includes(String(message.kind)) ||
      !["pending", "completed", "failed", "save_failed"].includes(String(message.status)) ||
      typeof message.createdAt !== "string" || !isObject(message.metadata)) return null;
    messages.push({
      id: message.id, role: message.role, content: message.content,
      kind: message.kind as ConversationMessage["kind"], status: message.status as ConversationMessage["status"],
      createdAt: message.createdAt, metadata: message.metadata,
    });
  }
  return {
    id: conversation.id, title: conversation.title,
    ideaId: conversation.ideaId, projectId: conversation.projectId,
    partnerRole: conversation.partnerRole, isFavorite: conversation.isFavorite,
    createdAt: conversation.createdAt, updatedAt: conversation.updatedAt, messages,
  };
}

const storageError = "Cloud workflow storage is unavailable. No browser workflow was used.";
const CalendarErrors = createContext<((update: (count: number) => number) => void) | null>(null);

export function CalendarWorkflowStatus({ children }: { children: ReactNode }) {
  const { say } = useInterfaceText();
  const [failures, setFailures] = useState(0);
  return <CalendarErrors.Provider value={setFailures}>
    {failures > 0 && <p className="calendar-workflow-status" role="status">{say(storageError)}</p>}
    {children}
  </CalendarErrors.Provider>;
}

export function WorkflowConnect({ type, id, workspaceData }: SourceLink & { workspaceData?: UnifiedWorkspaceData }) {
  const { tx } = useInterfaceText();
  const account = useWorkspaceAccount();
  if (account.status !== "ready" || !account.userId) {
    return <span className="workflow-connect"><Link href="/login?next=%2Fworkspace">{tx("insights.signInToLink")}</Link></span>;
  }
  return <OwnedWorkflowConnect key={`${account.userId}:${type}:${id}`} ownerId={account.userId} type={type} id={id} workspaceData={workspaceData} />;
}

function OwnedWorkflowConnect({ ownerId, type, id, workspaceData }: SourceLink & { ownerId: string; workspaceData?: UnifiedWorkspaceData }) {
  const { tx, say } = useInterfaceText();
  const controller = useMemo(() => createProactiveController({
    getItem: key => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
  }, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", session: createCloudWorkflowSession({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }), preserveLegacyPreferences: false }), []);
  const alive = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const reportFailure = useContext(CalendarErrors);
  const sharedError = type === "calendar" && message === storageError && reportFailure;
  useEffect(() => {
    if (!sharedError) return;
    sharedError(count => count + 1);
    return () => sharedError(count => count - 1);
  }, [sharedError]);

  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);

  useEffect(() => {
    alive.current = true;
    controller.setAccount({ status: "ready", userId: ownerId });
    void controller.load().then(result => {
      if (alive.current && result.status !== "ready") setMessage(storageError);
    });
    return () => {
      alive.current = false;
      controller.setWorkspaceData(null);
      controller.setAccount({ status: "unavailable" });
    };
  }, [controller, ownerId]);

  useEffect(() => {
    controller.setWorkspaceData(workspaceData?.ownerId === ownerId ? workspaceData : null);
  }, [controller, ownerId, workspaceData]);

  async function connect() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await createClient().auth.getUser();
      if (!alive.current || error || data.user?.id !== ownerId) throw new Error("Account changed. Reopen this page.");
      const loaded = await controller.load();
      if (!alive.current || loaded.status !== "ready") throw new Error(storageError);
      const before = controller.snapshot();
      if (before.status !== "ready") throw new Error(storageError);
      if (type === "calendar") {
        if (!ownershipConfirmed) throw new Error("Confirm that this Calendar event belongs to you before linking it.");
        const result = await controller.connectCalendar(before.token, id, ownershipConfirmed);
        if (result.status !== "ready") throw new Error("Could not connect this follow-up.");
      } else {
        const response = await fetch(`/api/ai/conversations/${encodeURIComponent(id)}`);
        const payload: unknown = await response.json();
        const conversation = parseConversation(payload, id);
        if (!response.ok || !conversation) throw new Error("This AI Partner conversation could not be connected.");
        const { data: verified, error: verifyError } = await createClient().auth.getUser();
        if (!alive.current || verifyError || verified.user?.id !== ownerId) throw new Error("Account changed. Reopen this page.");
        const result = await controller.connectConversation(before.token, conversation);
        if (result.status !== "ready") throw new Error("This AI Partner conversation could not be connected.");
      }
      if (!alive.current) return;
      setMessage("Connected. Continue in My Workspace.");
      window.dispatchEvent(new Event(WORKFLOW_UPDATED));
    } catch (error) {
      if (alive.current) setMessage(error instanceof Error ? error.message : "Could not connect this follow-up.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return <span className="workflow-connect">
    {type === "calendar" && <label><input type="checkbox" checked={ownershipConfirmed} disabled={busy} onChange={event => setOwnershipConfirmed(event.target.checked)} /> {tx("insights.eventMine")}</label>}
    <button type="button" disabled={busy || (type === "calendar" && !ownershipConfirmed)} onClick={() => void connect()}>{busy ? tx("insights.connecting") : tx("insights.link", { type })}</button>
    {message && !sharedError && <small role="status">{say(message)}{message.startsWith("Connected") && <> <Link href="/workspace">{tx("insights.openWorkspace")}</Link></>}</small>}
  </span>;
}
