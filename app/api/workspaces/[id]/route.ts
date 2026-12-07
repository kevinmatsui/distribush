import { eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authzErrorResponse } from "@/lib/auth/errors";
import { requireWorkspace } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { auditLog, workspaces } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const noStore = { "cache-control": "no-store" };

/** Any member can read their workspace's basic details. `id` may be the workspace id or slug. */
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const ctx = await requireWorkspace(id, { cookies: req.cookies });
    return NextResponse.json({ workspace: ctx.workspace, role: ctx.role }, { headers: noStore });
  } catch (err) {
    return authzErrorResponse(err);
  }
}

const renameSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();

/** Editors and owners can rename their workspace. Audited. */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const ctx = await requireWorkspace(id, { minRole: "editor", cookies: req.cookies });

    const parsed = renameSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: noStore });
    }

    const name = parsed.data.name;
    const updated = await getDb().transaction(async (tx) => {
      const [row] = await tx
        .update(workspaces)
        .set({ name })
        .where(eq(workspaces.id, ctx.workspace.id))
        .returning({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug });
      await tx.insert(auditLog).values({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "workspace.renamed",
        entityType: "workspace",
        entityId: ctx.workspace.id,
        data: { from: ctx.workspace.name, to: name },
      });
      return row!;
    });
    return NextResponse.json({ workspace: updated, role: ctx.role }, { headers: noStore });
  } catch (err) {
    return authzErrorResponse(err);
  }
}
