import type { memberRoleEnum } from "@/lib/db/schema";

export type WorkspaceRole = (typeof memberRoleEnum.enumValues)[number];

const RANK: Record<WorkspaceRole, number> = { viewer: 1, editor: 2, owner: 3 };

/** viewer < editor < owner */
export function hasMinRole(role: WorkspaceRole, minRole: WorkspaceRole): boolean {
  return RANK[role] >= RANK[minRole];
}
