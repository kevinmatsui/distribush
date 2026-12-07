import "server-only";

import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { workspaceMembers, workspaces } from "@/lib/db/schema";
import { forbidden, notFound } from "./errors";
import { hasMinRole, type WorkspaceRole } from "./roles";
import { type CookieReader, requireUser, type SessionUser } from "./session";

const uuid = z.string().uuid();
const slug = z
  .string()
  .max(100)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** A workspace-owned table: has a uuid `id` and a `workspaceId` column. */
export type WorkspaceScopedTable = PgTable & { id: AnyPgColumn; workspaceId: AnyPgColumn };

export type WorkspaceContext = {
  user: SessionUser;
  workspace: { id: string; name: string; slug: string };
  role: WorkspaceRole;
  /** Throws 404 unless every id is a row of `table` in this workspace. */
  assertInWorkspace(table: WorkspaceScopedTable, ids: string | readonly string[]): Promise<void>;
};

export type RequireWorkspaceOptions = {
  /** Minimum role; defaults to "viewer" (any member). */
  minRole?: WorkspaceRole;
  /** Cookie source; defaults to `cookies()` from next/headers. Route handlers pass `req.cookies`. */
  cookies?: CookieReader;
};

/**
 * Authorize the current request for one workspace (SPEC security 6):
 * - 401 unless signed in with an allowlisted email,
 * - 404 unless the workspace exists AND the user is a member (non-members can't probe existence),
 * - 403 if the member's role is below `minRole`.
 * `ref` is a workspace id (uuid) or slug.
 */
export async function requireWorkspace(ref: string, opts: RequireWorkspaceOptions = {}): Promise<WorkspaceContext> {
  const user = await requireUser(opts.cookies);

  let match: SQL;
  if (uuid.safeParse(ref).success) match = eq(workspaces.id, ref);
  else if (slug.safeParse(ref).success) match = eq(workspaces.slug, ref);
  else throw notFound();

  const [row] = await getDb()
    .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug, role: workspaceMembers.role })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, user.id)),
    )
    .where(match)
    .limit(1);
  if (!row) throw notFound();
  if (!hasMinRole(row.role, opts.minRole ?? "viewer")) throw forbidden();

  const workspace = { id: row.id, name: row.name, slug: row.slug };
  return {
    user,
    workspace,
    role: row.role,
    assertInWorkspace: (table, ids) => assertInWorkspace(workspace.id, table, ids),
  };
}

/**
 * Foreign keys are not workspace-scoped (a content item could reference another workspace's angle).
 * Call this before using any id taken from user input to reference another row: it throws 404 unless
 * every id belongs to `table` within the given workspace. Malformed ids are a 404 too, never a DB error.
 */
export async function assertInWorkspace(
  workspace: string | Pick<WorkspaceContext, "workspace">,
  table: WorkspaceScopedTable,
  ids: string | readonly string[],
): Promise<void> {
  const workspaceId = typeof workspace === "string" ? workspace : workspace.workspace.id;
  const wanted = [...new Set(typeof ids === "string" ? [ids] : ids)];
  if (wanted.length === 0) return;
  if (!wanted.every((id) => uuid.safeParse(id).success)) throw notFound();

  const found = await getDb()
    .select({ id: table.id })
    .from(table as PgTable)
    .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, wanted)));
  if (found.length !== wanted.length) throw notFound();
}
