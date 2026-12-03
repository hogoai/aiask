import { getCurrentPersonalWorkspace } from "./server";
import type { NoteType } from "./browser-records";

export const MAX_AUTHORIZED_WORKSPACE_IDEAS = 500;

export type AuthorizedWorkspaceIdea = {
  id: string;
  text: string;
  type: NoteType;
  status: "Saved" | "In progress" | "Done";
  nextStep?: string;
  progressUpdatedAt?: string;
  createdAt: string;
  updatedAt?: string;
};

export async function getAuthorizedWorkspaceIdeas() {
  const { supabase, workspace, userId, userEmail } = await getCurrentPersonalWorkspace();
  const countResult = await supabase.from("ideas")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspace.id);
  if (countResult.error || countResult.count === null) {
    throw countResult.error ?? new Error("Workspace note count was unavailable.");
  }

  if (countResult.count > MAX_AUTHORIZED_WORKSPACE_IDEAS) {
    return {
      userId,
      userEmail,
      workspace: { id: workspace.id, name: workspace.name },
      notes: [] as AuthorizedWorkspaceIdea[],
      totalCount: countResult.count,
      complete: false,
    };
  }

  const selectIdeas = (includeType: boolean) => supabase.from("ideas")
    .select(includeType
      ? "id,workspace_id,body,status,next_step,note_type,progress_updated_at,created_at,updated_at"
      : "id,workspace_id,body,status,next_step,progress_updated_at,created_at,updated_at")
    .eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false })
    .limit(MAX_AUTHORIZED_WORKSPACE_IDEAS + 1);
  let { data, error } = await selectIdeas(true);
  if (error && (error.code === "42703" || error.code === "PGRST204" || error.message?.includes("note_type"))) {
    ({ data, error } = await selectIdeas(false));
  }
  if (error) throw error;

  const rows = (data ?? []) as unknown as {
    id: string;
    workspace_id: string;
    body: string;
    status: string;
    note_type?: string | null;
    next_step: string | null;
    progress_updated_at: string | null;
    created_at: string;
    updated_at: string;
  }[];
  if (rows.length > MAX_AUTHORIZED_WORKSPACE_IDEAS || rows.some(row => row.workspace_id !== workspace.id)) {
    throw new Error("Workspace notes changed while they were loading.");
  }
  const notes: AuthorizedWorkspaceIdea[] = rows.map(row => ({
    id: row.id,
    text: row.body,
    type: row.note_type === "Quick Note" || row.note_type === "Reflection" || row.note_type === "Action Item" ? row.note_type : "Idea",
    status: row.status === "in_progress" ? "In progress" : row.status === "done" ? "Done" : "Saved",
    ...(row.next_step ? { nextStep: row.next_step } : {}),
    ...(row.progress_updated_at ? { progressUpdatedAt: row.progress_updated_at } : {}),
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  }));

  return {
    userId,
    userEmail,
    workspace: { id: workspace.id, name: workspace.name },
    notes,
    totalCount: notes.length,
    complete: true,
  };
}
