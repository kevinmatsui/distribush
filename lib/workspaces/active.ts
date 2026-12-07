import type { WorkspaceRole } from "@/lib/auth/roles";

/**
 * Which workspace the shell and settings pages show. The cookie only stores a preference (a workspace id);
 * it never grants anything: every read and write re-checks membership with requireWorkspace().
 */
export const ACTIVE_WORKSPACE_COOKIE = "de_active_workspace";

export type WorkspaceSummary = { id: string; name: string; slug: string; role: WorkspaceRole };

/** The cookie's workspace if the user is a member of it, else their first workspace, else null. */
export function pickActiveWorkspace<T extends Pick<WorkspaceSummary, "id">>(
  memberships: readonly T[],
  cookieValue: string | undefined,
): T | null {
  return memberships.find((w) => w.id === cookieValue) ?? memberships[0] ?? null;
}
