"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useInterfaceText } from "../../i18n/client";
import { useWorkspaceAccount } from "./useWorkspaceAccount";
import { createClient } from "../../lib/supabase/client";
import { createProactiveController } from "../../lib/proactive/controller";
import { createCloudWorkflowSession } from "../../lib/proactive/cloud-storage";
import { isObject, type PlannerTodo } from "../../lib/workspace/browser-records";
import { isInstant } from "../../lib/proactive/rules";
import { captureCreatedTaskAfterVerification, TASK_CREATED_EVENT } from "../../lib/proactive/creation";
import type { UnifiedWorkspaceData } from "../../lib/workspace/unified-data";

export default function TaskCreationBridge({ workspaceData }: { workspaceData: UnifiedWorkspaceData }) {
  const account = useWorkspaceAccount();
  return account.status === "ready" && account.userId ? <ScopedCreationBridge key={account.userId} ownerId={account.userId} workspaceData={workspaceData} /> : null;
}

function ScopedCreationBridge({ ownerId, workspaceData }: { ownerId: string; workspaceData: UnifiedWorkspaceData }) {
  const { tx, say } = useInterfaceText();
  const [notice, setNotice] = useState("");
  const [pendingCloudTaskId, setPendingCloudTaskId] = useState<string | null>(null);
  const controller = useMemo(() => createProactiveController({
    getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value),
  }, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", session: createCloudWorkflowSession({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }), preserveLegacyPreferences: false }), []);
  const cloudTaskConfirmed = pendingCloudTaskId !== null && workspaceData.mode === "cloud" && workspaceData.ownerId === ownerId
    && workspaceData.collections.tasks.status === "ready" && workspaceData.collections.tasks.ownerId === ownerId
    && workspaceData.collections.tasks.records.some(task => task.id === pendingCloudTaskId);
  const visibleNotice = cloudTaskConfirmed
    ? "Your cloud task is available in this account. Review it in Proactive Insights if you want to connect a check-in."
    : notice;
  useEffect(() => {
    let active = true;
    controller.setAccount({ status: "ready", userId: ownerId });
    const onCreated = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (!isObject(detail) || !isObject(detail.record) || typeof detail.record.id !== "string" || typeof detail.record.title !== "string" || !isInstant(detail.createdAt)) return;
      if (detail.sourceOrigin === "authenticated_cloud") {
        setPendingCloudTaskId(detail.record.id);
        return;
      }
      const source = { record: { ...detail.record } as PlannerTodo, createdAt: detail.createdAt };
      void (async () => {
        try {
          const loaded = await controller.load();
          if (!active || loaded.status !== "ready") throw new Error("Cloud workflow storage is unavailable.");
          const result = await captureCreatedTaskAfterVerification(controller, source, async () => {
            const { data: { user }, error } = await createClient().auth.getUser();
            return active && !error && user?.id === ownerId ? user.id : null;
          });
          if (active) setNotice(result.status === "ready" ? "Your new task is connected for proactive follow-up."
            : "The task is saved locally. Review its ownership in Proactive Insights before connecting it.");
        } catch { if (active) setNotice("The task is saved locally. Cloud follow-up is unavailable; no browser workflow was substituted."); }
      })();
    };
    window.addEventListener(TASK_CREATED_EVENT, onCreated);
    return () => { active = false; controller.setWorkspaceData(null); controller.setAccount({ status: "unavailable" }); window.removeEventListener(TASK_CREATED_EVENT, onCreated); };
  }, [controller, ownerId]);

  useEffect(() => { controller.setWorkspaceData(workspaceData.ownerId === ownerId ? workspaceData : null); }, [controller, ownerId, workspaceData]);
  return visibleNotice ? <p className="planner-sync-notice" role="status">{say(visibleNotice)} <Link href="/workspace">{tx("insights.openMyWorkspace")}</Link></p> : null;
}
