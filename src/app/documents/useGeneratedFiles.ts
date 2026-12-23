"use client";

import { useCallback, useEffect, useState } from "react";
import { deleteGeneratedFiles, loadGeneratedFiles, renameGeneratedFiles, syncGeneratedFiles } from "../../lib/documents/generated-files-client";
import { groupGeneratedFiles, type GeneratedFile } from "../../lib/documents/generated-file-types";

type State = { ownerId: string; files: GeneratedFile[]; syncing: boolean; error: string };

/** Lists files created by AIASK and moves older conversation workbooks into the library. */
export function useGeneratedFiles(ownerId: string | null) {
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    if (!ownerId) return;
    let active = true;
    void (async () => {
      let files: GeneratedFile[] = [];
      try {
        let result = await loadGeneratedFiles(ownerId);
        files = result.files;
        if (active) setState({ ownerId, files, syncing: result.pending > 0, error: "" });
        while (active && result.pending > 0) {
          result = await syncGeneratedFiles(ownerId);
          files = result.files;
          const more = result.pending > 0 && Boolean(result.saved);
          if (active) setState({ ownerId, files, syncing: more, error: "" });
          if (!more) break;
        }
      } catch (reason) {
        if (active) setState({ ownerId, files, syncing: false, error: reason instanceof Error ? reason.message : "Files created by AIASK are unavailable right now." });
      }
    })();
    return () => { active = false; };
  }, [ownerId]);

  const remove = useCallback(async (ids: string[]) => {
    if (!ownerId) return;
    await deleteGeneratedFiles(ownerId, ids);
    setState(current => current?.ownerId === ownerId ? { ...current, files: current.files.filter(file => !ids.includes(file.id)) } : current);
  }, [ownerId]);

  const rename = useCallback(async (ids: string[], title: string) => {
    if (!ownerId) return;
    const saved = await renameGeneratedFiles(ownerId, ids, title);
    setState(current => current?.ownerId === ownerId ? { ...current, files: current.files.map(file => ids.includes(file.id) ? { ...file, title: saved } : file) } : current);
  }, [ownerId]);

  const current = state?.ownerId === ownerId ? state : null;
  return {
    groups: groupGeneratedFiles(current?.files ?? []),
    loading: Boolean(ownerId) && !current,
    syncing: current?.syncing ?? false,
    error: current?.error ?? "",
    remove,
    rename,
  };
}
