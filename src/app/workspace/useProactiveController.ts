"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createProactiveController, type ProactiveSnapshot } from "../../lib/proactive/controller";
import { createCloudWorkflowSession } from "../../lib/proactive/cloud-storage";
import { PLANNER_KEY } from "../../lib/workspace/browser-records";
import { WORKFLOW_UPDATED, type WorkflowSessionToken, type WorkflowStorageResult } from "../../lib/proactive/storage";
import type { UnifiedWorkspaceData } from "../../lib/workspace/unified-data";

export function useProactiveController(ownerId: string, workspaceData: UnifiedWorkspaceData) {
  const [controller] = useState(() => createProactiveController({
    getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value),
  }, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", session: createCloudWorkflowSession({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }), preserveLegacyPreferences: false }));
  const [view, setView] = useState<ProactiveSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef(false);
  const pending = useRef(false);
  const refreshing = useRef(false);
  const refreshRequested = useRef(false);
  const epoch = useRef(0);

  const refresh = useCallback(async () => {
    if (!lifetime.current) return;
    if (pending.current || refreshing.current) { refreshRequested.current = true; return; }
    const requestEpoch = epoch.current;
    refreshing.current = true;
    try {
      do {
        refreshRequested.current = false;
        const loaded = await controller.load();
        if (!lifetime.current || epoch.current !== requestEpoch) return;
        if (loaded.status !== "ready") { setView(loaded); break; }
        const result = await controller.refresh(loaded.token);
        if (lifetime.current && epoch.current === requestEpoch) setView(result.status === "ready" || result.status === "version_conflict" ? controller.snapshot() : result);
      } while (refreshRequested.current && lifetime.current && epoch.current === requestEpoch && !pending.current);
    } finally {
      if (epoch.current === requestEpoch) {
        refreshing.current = false;
        if (refreshRequested.current && !pending.current && lifetime.current) void refresh();
      }
    }
  }, [controller]);

  useEffect(() => {
    lifetime.current = true;
    epoch.current++;
    pending.current = false;
    refreshing.current = false;
    refreshRequested.current = false;
    controller.setAccount({ status: "ready", userId: ownerId });
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PLANNER_KEY) void refresh();
    };
    const onVisible = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener(WORKFLOW_UPDATED, onVisible);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(onVisible, 60_000);
    void refresh();
    return () => {
      lifetime.current = false;
      refreshRequested.current = false;
      controller.setWorkspaceData(null);
      controller.setAccount({ status: "unavailable" });
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(WORKFLOW_UPDATED, onVisible);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [controller, ownerId, refresh]);

  useEffect(() => {
    const scopedData = workspaceData.ownerId === ownerId ? workspaceData : null;
    controller.setWorkspaceData(scopedData);
    if (lifetime.current) void refresh();
  }, [controller, ownerId, refresh, workspaceData]);

  useEffect(() => {
    if (view?.status !== "ready" || !view.state.settings.enabled) return;
    const earliest = view.state.cases.map(item => item.nextFollowUpAt).filter((value): value is string => Boolean(value))
      .map(Date.parse).filter(value => value > Date.now()).sort((a, b) => a - b)[0];
    if (!earliest) return;
    const timer = window.setTimeout(() => void refresh(), Math.min(2_147_483_647, Math.max(1, earliest - Date.now())));
    return () => window.clearTimeout(timer);
  }, [view, refresh]);

  const run = useCallback(async (action: (token: WorkflowSessionToken) => Promise<WorkflowStorageResult>, message = "Workflow updated.") => {
    if (!lifetime.current || pending.current) return false;
    const requestEpoch = epoch.current;
    const before = controller.snapshot();
    if (before.status !== "ready") { setView(before); return false; }
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await action(before.token);
      if (!lifetime.current || epoch.current !== requestEpoch) return false;
      if (result.status !== "ready") {
        setView(controller.snapshot());
        setNotice(result.status === "version_conflict" ? "This workflow changed on another device. The latest saved version is loaded; review it before continuing."
          : result.status === "size_limit" ? "The latest change was not confirmed because workflow history reached its safe storage limit. No saved data was removed."
            : result.status === "invalid_update" ? "This task or workflow changed. Review the source and try again."
              : result.status === "account_changed" ? "The signed-in account changed. Reload the Workspace before continuing."
                : "The workflow could not be saved. Your previous data is preserved.");
        return false;
      }
      setView(controller.snapshot());
      setNotice(message);
      return true;
    } catch (error) {
      if (lifetime.current && epoch.current === requestEpoch) setNotice(error instanceof Error && error.message === "ambiguous_local_time"
        ? "This time occurs twice when clocks change. Choose a different local time."
        : error instanceof Error && error.message === "nonexistent_local_time" ? "This local time does not exist when clocks change. Choose another time."
        : "Choose a valid future time and review the task before continuing.");
      return false;
    } finally {
      if (epoch.current === requestEpoch) {
        pending.current = false;
        if (lifetime.current) { setBusy(false); void refresh(); }
      }
    }
  }, [controller, refresh]);
  return { controller, view, busy, notice, setNotice, run, refresh };
}
