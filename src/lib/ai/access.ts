// A user-controlled preference, never an identity, workspace or RLS claim.
export const accessKey = "aiask_workspace_access_v1";
export function accessPreference(user: { user_metadata?: Record<string, unknown> }) {
  const value = user.user_metadata?.[accessKey];
  return typeof value === "boolean" ? value : null;
}
