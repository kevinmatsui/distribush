import "server-only";

import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/auth/session";
import { ACTIVE_WORKSPACE_COOKIE, pickActiveWorkspace, type WorkspaceSummary } from "./active";
import { listMyWorkspaces } from "./service";

/**
 * The signed-in user's workspaces and the one the UI is showing (cookie preference if still a member,
 * else the first). Returns empty for signed-out requests instead of throwing, so the shell can render.
 */
export async function getActiveWorkspace(): Promise<{ workspaces: WorkspaceSummary[]; active: WorkspaceSummary | null }> {
  const jar = await cookies();
  if (!(await getCurrentUser(jar))) return { workspaces: [], active: null };
  const workspaces = await listMyWorkspaces({ cookies: jar });
  return { workspaces, active: pickActiveWorkspace(workspaces, jar.get(ACTIVE_WORKSPACE_COOKIE)?.value) };
}
