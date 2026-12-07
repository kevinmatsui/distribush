import "server-only";

import { randomBytes } from "node:crypto";
import { and, asc, count, eq } from "drizzle-orm";
import { forbidden } from "@/lib/auth/errors";
import { type CookieReader, requireUser } from "@/lib/auth/session";
import { requireWorkspace, type WorkspaceContext } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { accounts, angles, auditLog, brands, posts, products, workspaceMembers, workspaces } from "@/lib/db/schema";
import type { WorkspaceSummary } from "./active";
import {
  accountSchema,
  type ActionResult,
  brandSchema,
  createWorkspaceSchema,
  invalid,
  productSchema,
  SLUG_MAX,
  slugify,
  updateWorkspaceSchema,
} from "./schemas";

/**
 * Workspace settings (T05). Every exported function authorizes itself first (SPEC security 6):
 * 401 unless signed in and allowlisted, 404 unless a member of the workspace, 403 below the needed role.
 * Authz failures throw AuthzError; validation failures return `{ ok: false, fieldErrors }` and write nothing.
 * Every write is recorded in audit_log in the same transaction.
 *
 * Roles: any member reads; editors edit the brand, products and accounts and rename the workspace;
 * only owners change the budget or currency.
 */

type Opts = { cookies?: CookieReader };
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** Postgres error code from a driver error, possibly wrapped by drizzle. */
function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === "string" ? code : undefined;
}
const UNIQUE_VIOLATION = "23505";

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

async function writeAudit(
  tx: Tx,
  ctx: Pick<WorkspaceContext, "user"> & { workspace: { id: string } },
  action: string,
  entity: { type: string; id: string },
  data: Record<string, unknown> = {},
) {
  await tx.insert(auditLog).values({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action,
    entityType: entity.type,
    entityId: entity.id,
    data,
  });
}

/** The workspace's primary brand (oldest). Workspaces have one brand profile in this phase. */
async function primaryBrand(tx: Tx | ReturnType<typeof getDb>, workspaceId: string) {
  const [row] = await tx
    .select()
    .from(brands)
    .where(eq(brands.workspaceId, workspaceId))
    .orderBy(asc(brands.createdAt), asc(brands.id))
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------- workspaces

/** Workspaces the signed-in user belongs to, by name. */
export async function listMyWorkspaces(opts: Opts = {}): Promise<WorkspaceSummary[]> {
  const user = await requireUser(opts.cookies);
  return getDb()
    .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, user.id))
    .orderBy(asc(workspaces.name), asc(workspaces.id));
}

const randomSuffix = () => randomBytes(4).toString("hex").slice(0, 6);

/**
 * Any allowlisted user can create a workspace (one per factory business); the creator becomes its owner
 * and it starts with a brand profile named after it. A blank slug is derived from the name, with a random
 * suffix if taken; an explicit slug that's taken is a field error.
 */
export async function createWorkspace(input: unknown, opts: Opts = {}): Promise<ActionResult<{ id: string; slug: string }>> {
  const user = await requireUser(opts.cookies);
  const parsed = createWorkspaceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { name } = parsed.data;

  const explicit = parsed.data.slug;
  const base = slugify(name);
  const candidates = explicit
    ? [explicit]
    : [
        ...(base ? [base] : []),
        ...Array.from({ length: 5 }, () => `${(base || "workspace").slice(0, SLUG_MAX - 7)}-${randomSuffix()}`),
      ];

  for (const slug of candidates) {
    try {
      const id = await getDb().transaction(async (tx) => {
        const [ws] = await tx.insert(workspaces).values({ name, slug }).returning({ id: workspaces.id });
        await tx.insert(workspaceMembers).values({ workspaceId: ws!.id, userId: user.id, role: "owner" });
        const [brand] = await tx.insert(brands).values({ workspaceId: ws!.id, name }).returning({ id: brands.id });
        const ctx = { user, workspace: { id: ws!.id } };
        await writeAudit(tx, ctx, "workspace.created", { type: "workspace", id: ws!.id }, { name, slug });
        await writeAudit(tx, ctx, "brand.created", { type: "brand", id: brand!.id }, { name });
        return ws!.id;
      });
      return { ok: true, data: { id, slug } };
    } catch (err) {
      if (pgCode(err) !== UNIQUE_VIOLATION) throw err;
    }
  }
  if (explicit) {
    return { ok: false, error: "Please fix the highlighted fields.", fieldErrors: { slug: ["That slug is taken"] } };
  }
  return { ok: false, error: "Couldn't pick a unique slug. Enter one yourself." };
}

export type WorkspaceSettings = Awaited<ReturnType<typeof getWorkspaceSettings>>;

/** Everything the settings page shows. Any member. */
export async function getWorkspaceSettings(ref: string, opts: Opts = {}) {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies });
  const db = getDb();
  const [ws] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      monthlyBudgetCents: workspaces.monthlyBudgetCents,
      currency: workspaces.currency,
    })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.workspace.id));
  const brand = await primaryBrand(db, ctx.workspace.id);
  const productRows = await db
    .select({ id: products.id, name: products.name, wedge: products.wedge, url: products.url })
    .from(products)
    .where(eq(products.workspaceId, ctx.workspace.id))
    .orderBy(asc(products.createdAt), asc(products.id));
  const accountRows = await db
    .select({ id: accounts.id, platform: accounts.platform, handle: accounts.handle, ownedByBrand: accounts.ownedByBrand })
    .from(accounts)
    .where(eq(accounts.workspaceId, ctx.workspace.id))
    .orderBy(asc(accounts.platform), asc(accounts.handle));

  return {
    role: ctx.role,
    workspace: ws!,
    brand: brand && {
      id: brand.id,
      name: brand.name,
      voice: brand.voice,
      audience: brand.audience,
      mascotNotes: brand.mascotNotes,
      approvedClaims: brand.approvedClaims,
      bannedClaims: brand.bannedClaims,
    },
    products: productRows,
    accounts: accountRows,
  };
}

/** Editors rename; changing the budget or currency needs owner (and is audited as a budget change). */
export async function updateWorkspace(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  const parsed = updateWorkspaceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const next = parsed.data;

  await getDb().transaction(async (tx) => {
    const [cur] = await tx
      .select({ name: workspaces.name, monthlyBudgetCents: workspaces.monthlyBudgetCents, currency: workspaces.currency })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.workspace.id))
      .for("update");
    const budgetChanged = cur!.monthlyBudgetCents !== next.monthlyBudgetCents || cur!.currency !== next.currency;
    if (budgetChanged && ctx.role !== "owner") throw forbidden();

    await tx.update(workspaces).set(next).where(eq(workspaces.id, ctx.workspace.id));
    const entity = { type: "workspace", id: ctx.workspace.id };
    if (cur!.name !== next.name) {
      await writeAudit(tx, ctx, "workspace.updated", entity, { from: { name: cur!.name }, to: { name: next.name } });
    }
    if (budgetChanged) {
      await writeAudit(tx, ctx, "workspace.budget_changed", entity, {
        from: { monthlyBudgetCents: cur!.monthlyBudgetCents, currency: cur!.currency },
        to: { monthlyBudgetCents: next.monthlyBudgetCents, currency: next.currency },
      });
    }
  });
  return { ok: true, data: undefined };
}

// ---------------------------------------------------------------- brand

/** Save the brand profile (creates it if the workspace has none). Editors and owners. */
export async function saveBrand(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  const parsed = brandSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const values = parsed.data;

  const id = await getDb().transaction(async (tx) => {
    const existing = await primaryBrand(tx, ctx.workspace.id);
    if (existing) {
      await tx
        .update(brands)
        .set(values)
        .where(and(eq(brands.id, existing.id), eq(brands.workspaceId, ctx.workspace.id)));
      await writeAudit(tx, ctx, "brand.updated", { type: "brand", id: existing.id }, {
        changed: Object.keys(values).filter(
          (k) => JSON.stringify(existing[k as keyof typeof values]) !== JSON.stringify(values[k as keyof typeof values]),
        ),
      });
      return existing.id;
    }
    const [row] = await tx
      .insert(brands)
      .values({ ...values, workspaceId: ctx.workspace.id })
      .returning({ id: brands.id });
    await writeAudit(tx, ctx, "brand.created", { type: "brand", id: row!.id }, { name: values.name });
    return row!.id;
  });
  return { ok: true, data: { id } };
}

// ---------------------------------------------------------------- products

export async function createProduct(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { name, wedge, url } = parsed.data;

  const id = await getDb().transaction(async (tx) => {
    const brand = await primaryBrand(tx, ctx.workspace.id);
    const [row] = await tx
      .insert(products)
      .values({ workspaceId: ctx.workspace.id, brandId: brand?.id ?? null, name, wedge, url: url ?? null })
      .returning({ id: products.id });
    await writeAudit(tx, ctx, "product.created", { type: "product", id: row!.id }, { name });
    return row!.id;
  });
  return { ok: true, data: { id } };
}

export async function updateProduct(
  ref: string,
  productId: string,
  input: unknown,
  opts: Opts = {},
): Promise<ActionResult> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  await ctx.assertInWorkspace(products, productId);
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { name, wedge, url } = parsed.data;

  await getDb().transaction(async (tx) => {
    await tx
      .update(products)
      .set({ name, wedge, url: url ?? null })
      .where(and(eq(products.id, productId), eq(products.workspaceId, ctx.workspace.id)));
    await writeAudit(tx, ctx, "product.updated", { type: "product", id: productId }, { name });
  });
  return { ok: true, data: undefined };
}

/** Deleting a product would cascade to its angles (and their content), so it's refused while any exist. */
export async function deleteProduct(ref: string, productId: string, opts: Opts = {}): Promise<ActionResult> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  await ctx.assertInWorkspace(products, productId);

  return getDb().transaction(async (tx): Promise<ActionResult> => {
    const [{ n }] = (await tx
      .select({ n: count() })
      .from(angles)
      .where(and(eq(angles.productId, productId), eq(angles.workspaceId, ctx.workspace.id)))) as [{ n: number }];
    if (n > 0) {
      return { ok: false, error: `This product has ${plural(n, "angle")}. Discard them before deleting the product.` };
    }
    const [row] = await tx
      .delete(products)
      .where(and(eq(products.id, productId), eq(products.workspaceId, ctx.workspace.id)))
      .returning({ name: products.name });
    await writeAudit(tx, ctx, "product.deleted", { type: "product", id: productId }, { name: row?.name });
    return { ok: true, data: undefined };
  });
}

// ---------------------------------------------------------------- owned accounts

const duplicateHandle = (): ActionResult<never> => ({
  ok: false,
  error: "Please fix the highlighted fields.",
  fieldErrors: { handle: ["This handle is already added for that platform"] },
});

/** Add a brand-owned handle (SPEC security 3). The owner must confirm the brand owns it. */
export async function createAccount(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { platform, handle } = parsed.data;

  try {
    const id = await getDb().transaction(async (tx) => {
      let brandId = (await primaryBrand(tx, ctx.workspace.id))?.id;
      if (!brandId) {
        const [created] = await tx
          .insert(brands)
          .values({ workspaceId: ctx.workspace.id, name: ctx.workspace.name })
          .returning({ id: brands.id });
        brandId = created!.id;
        await writeAudit(tx, ctx, "brand.created", { type: "brand", id: brandId }, { name: ctx.workspace.name });
      }
      const [row] = await tx
        .insert(accounts)
        .values({ workspaceId: ctx.workspace.id, brandId, platform, handle, ownedByBrand: true })
        .returning({ id: accounts.id });
      await writeAudit(tx, ctx, "account.created", { type: "account", id: row!.id }, { platform, handle });
      return row!.id;
    });
    return { ok: true, data: { id } };
  } catch (err) {
    if (pgCode(err) === UNIQUE_VIOLATION) return duplicateHandle();
    throw err;
  }
}

export async function updateAccount(
  ref: string,
  accountId: string,
  input: unknown,
  opts: Opts = {},
): Promise<ActionResult> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  await ctx.assertInWorkspace(accounts, accountId);
  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { platform, handle } = parsed.data;

  try {
    await getDb().transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({ platform, handle })
        .where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, ctx.workspace.id)));
      await writeAudit(tx, ctx, "account.updated", { type: "account", id: accountId }, { platform, handle });
    });
    return { ok: true, data: undefined };
  } catch (err) {
    if (pgCode(err) === UNIQUE_VIOLATION) return duplicateHandle();
    throw err;
  }
}

/** Accounts with recorded posts are kept (posts reference them; the FK is RESTRICT). */
export async function deleteAccount(ref: string, accountId: string, opts: Opts = {}): Promise<ActionResult> {
  const ctx = await requireWorkspace(ref, { minRole: "editor", cookies: opts.cookies });
  await ctx.assertInWorkspace(accounts, accountId);

  return getDb().transaction(async (tx): Promise<ActionResult> => {
    const [{ n }] = (await tx
      .select({ n: count() })
      .from(posts)
      .where(and(eq(posts.accountId, accountId), eq(posts.workspaceId, ctx.workspace.id)))) as [{ n: number }];
    if (n > 0) return { ok: false, error: `This account has ${plural(n, "recorded post")}, so it can't be deleted.` };
    const [row] = await tx
      .delete(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, ctx.workspace.id)))
      .returning({ platform: accounts.platform, handle: accounts.handle });
    await writeAudit(tx, ctx, "account.deleted", { type: "account", id: accountId }, { ...row });
    return { ok: true, data: undefined };
  });
}
