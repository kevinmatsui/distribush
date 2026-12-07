import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../helpers/auth";

/**
 * T05: workspace, brand profile, products and owned accounts.
 * Real Postgres, real session rows. Proves every entry point checks the allowlist, membership (404 for
 * non-members), role (viewer read-only, owner-only budget) and validates input before writing.
 */
const emails = {
  owner: uniqueEmail("t05-owner"), // owner of A
  editor: uniqueEmail("t05-editor"), // editor of A
  viewer: uniqueEmail("t05-viewer"), // viewer of A
  other: uniqueEmail("t05-other"), // owner of B only
  outsider: uniqueEmail("t05-outsider"), // NOT allowlisted, but owner of A with a valid session
  fresh: uniqueEmail("t05-fresh"), // allowlisted, no workspaces yet
};
process.env.ALLOWED_EMAILS = [emails.owner, emails.editor, emails.viewer, emails.other, emails.fresh].join(",");

describe.runIf(!!process.env.DATABASE_URL)("workspace settings (T05)", async () => {
  const svc = await import("@/lib/workspaces/service");
  const { sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  let A: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let B: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  const tokens: Record<keyof typeof emails, string> = {
    owner: "",
    editor: "",
    viewer: "",
    other: "",
    outsider: "",
    fresh: "",
  };
  const created: string[] = [];
  let cookieName: string;

  const as = (who: keyof typeof emails) => ({ cookies: cookieJar(cookieName, tokens[who]) });
  const anon = { cookies: cookieJar("nope", undefined) };

  const brandInput = {
    name: "Fake Co",
    voice: "Dry, plain-spoken",
    audience: "Freelancers",
    mascotNotes: "Paperclip, always labeled as animated",
    approvedClaims: "Free for up to 5 clients\nSends reminders automatically",
    bannedClaims: "Guaranteed to get you paid",
  };
  const productInput = { name: "Fake Invoicer", wedge: "Chases late invoices", url: "https://fake.example.com" };
  const accountInput = { platform: "tiktok", handle: "@FakeCo.T05", ownedByBrand: "on" };

  const audit = (workspaceId: string, action: string) =>
    db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.workspaceId, workspaceId), eq(schema.auditLog.action, action)));

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);

    const users = Object.fromEntries(
      await Promise.all(Object.entries(emails).map(async ([k, e]) => [k, await fx.user(e)] as const)),
    ) as unknown as Record<keyof typeof emails, { id: string }>;
    A = await fx.workspace("T05 A");
    B = await fx.workspace("T05 B");
    await fx.member(A.ws.id, users.owner.id, "owner");
    await fx.member(A.ws.id, users.editor.id, "editor");
    await fx.member(A.ws.id, users.viewer.id, "viewer");
    await fx.member(A.ws.id, users.outsider.id, "owner");
    await fx.member(B.ws.id, users.other.id, "owner");
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tokens[k] = await fx.session(users[k].id);
  });

  afterAll(async () => {
    if (created.length) await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, created));
    await fx?.cleanup();
    await client?.end({ timeout: 5 });
    await closeDb();
  });

  // ---------------------------------------------------------------- authz matrix

  describe("authz: every entry point", () => {
    /** Each call targets workspace A. */
    const calls: [string, (opts: Parameters<typeof svc.getWorkspaceSettings>[1]) => Promise<unknown>][] = [
      ["getWorkspaceSettings", (o) => svc.getWorkspaceSettings(A.ws.id, o)],
      ["updateWorkspace", (o) => svc.updateWorkspace(A.ws.id, { name: "x", monthlyBudgetCents: "1", currency: "USD" }, o)],
      ["saveBrand", (o) => svc.saveBrand(A.ws.id, brandInput, o)],
      ["createProduct", (o) => svc.createProduct(A.ws.id, productInput, o)],
      ["updateProduct", (o) => svc.updateProduct(A.ws.id, "00000000-0000-4000-8000-000000000000", productInput, o)],
      ["deleteProduct", (o) => svc.deleteProduct(A.ws.id, "00000000-0000-4000-8000-000000000000", o)],
      ["createAccount", (o) => svc.createAccount(A.ws.id, accountInput, o)],
      ["updateAccount", (o) => svc.updateAccount(A.ws.id, "00000000-0000-4000-8000-000000000000", accountInput, o)],
      ["deleteAccount", (o) => svc.deleteAccount(A.ws.id, "00000000-0000-4000-8000-000000000000", o)],
    ];

    it.each(calls)("%s: 401 without a session", async (_n, call) => {
      await expect(call(anon)).rejects.toMatchObject({ status: 401 });
    });

    it.each(calls)("%s: 401 for a non-allowlisted member", async (_n, call) => {
      await expect(call(as("outsider"))).rejects.toMatchObject({ status: 401 });
    });

    it.each(calls)("%s: 404 for a member of another workspace", async (_n, call) => {
      await expect(call(as("other"))).rejects.toMatchObject({ status: 404 });
    });

    it.each(calls.filter(([n]) => n !== "getWorkspaceSettings"))("%s: 403 for a viewer", async (_n, call) => {
      await expect(call(as("viewer"))).rejects.toMatchObject({ status: 403 });
    });

    it("createWorkspace and listMyWorkspaces: 401 without an allowlisted session", async () => {
      await expect(svc.createWorkspace({ name: "x" }, anon)).rejects.toMatchObject({ status: 401 });
      await expect(svc.createWorkspace({ name: "x" }, as("outsider"))).rejects.toMatchObject({ status: 401 });
      await expect(svc.listMyWorkspaces(as("outsider"))).rejects.toMatchObject({ status: 401 });
    });

    it("nothing was written by any rejected call", async () => {
      const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, A.ws.id));
      expect(ws!.name).toBe("T05 A");
      expect(await db.select().from(schema.products).where(eq(schema.products.workspaceId, A.ws.id))).toEqual([]);
      expect(await db.select().from(schema.accounts).where(eq(schema.accounts.workspaceId, A.ws.id))).toEqual([]);
      const [brand] = await db.select().from(schema.brands).where(eq(schema.brands.id, A.brand.id));
      expect(brand!.voice).toBe("");
    });
  });

  // ---------------------------------------------------------------- workspaces

  describe("workspaces", () => {
    it("lets any allowlisted user create a workspace; they become owner and get a brand", async () => {
      const r = await svc.createWorkspace({ name: "  Fresh Biz  " }, as("fresh"));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      created.push(r.data.id);
      expect(r.data.slug).toMatch(/^fresh-biz(-[a-z0-9]+)?$/);

      const list = await svc.listMyWorkspaces(as("fresh"));
      expect(list).toEqual([{ id: r.data.id, name: "Fresh Biz", slug: r.data.slug, role: "owner" }]);

      const settings = await svc.getWorkspaceSettings(r.data.id, as("fresh"));
      expect(settings.brand).toMatchObject({ name: "Fresh Biz", approvedClaims: [], bannedClaims: [] });
      expect(settings.workspace).toMatchObject({ monthlyBudgetCents: 0, currency: "USD" });

      expect(await audit(r.data.id, "workspace.created")).toHaveLength(1);
      // Not visible to anyone else.
      await expect(svc.getWorkspaceSettings(r.data.id, as("owner"))).rejects.toMatchObject({ status: 404 });
    });

    it("derives a unique slug when the name's slug is taken, and rejects a taken explicit slug", async () => {
      const first = await svc.createWorkspace({ name: "Dup Name T05", slug: `dup-${A.ws.slug}` }, as("fresh"));
      expect(first.ok).toBe(true);
      if (first.ok) created.push(first.data.id);

      const again = await svc.createWorkspace({ name: "Other", slug: `dup-${A.ws.slug}` }, as("fresh"));
      expect(again).toMatchObject({ ok: false, fieldErrors: { slug: [expect.stringMatching(/taken/)] } });

      const derived1 = await svc.createWorkspace({ name: `Derived ${A.ws.slug}` }, as("fresh"));
      const derived2 = await svc.createWorkspace({ name: `Derived ${A.ws.slug}` }, as("fresh"));
      expect(derived1.ok && derived2.ok).toBe(true);
      if (derived1.ok && derived2.ok) {
        created.push(derived1.data.id, derived2.data.id);
        expect(derived1.data.slug).not.toBe(derived2.data.slug);
        expect(derived2.data.slug.startsWith(`derived-${A.ws.slug}`)).toBe(true);
      }

      const unicode = await svc.createWorkspace({ name: "日本" }, as("fresh"));
      expect(unicode.ok).toBe(true);
      if (unicode.ok) {
        created.push(unicode.data.id);
        expect(unicode.data.slug).toMatch(/^workspace-[a-z0-9]+$/);
      }
    });

    it("returns field errors for invalid input without writing", async () => {
      const r = await svc.createWorkspace({ name: "", slug: "Bad Slug" }, as("fresh"));
      expect(r).toMatchObject({ ok: false, fieldErrors: { name: expect.any(Array), slug: expect.any(Array) } });
    });

    it("lists only the caller's workspaces", async () => {
      const ids = (await svc.listMyWorkspaces(as("owner"))).map((w) => w.id);
      expect(ids).toContain(A.ws.id);
      expect(ids).not.toContain(B.ws.id);
    });

    it("lets an editor rename but not change the budget (owner only)", async () => {
      const rename = await svc.updateWorkspace(
        A.ws.id,
        { name: "T05 A renamed", monthlyBudgetCents: "0", currency: "USD" },
        as("editor"),
      );
      expect(rename.ok).toBe(true);
      await expect(
        svc.updateWorkspace(A.ws.id, { name: "T05 A renamed", monthlyBudgetCents: "100", currency: "USD" }, as("editor")),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        svc.updateWorkspace(A.ws.id, { name: "T05 A renamed", monthlyBudgetCents: "0", currency: "EUR" }, as("editor")),
      ).rejects.toMatchObject({ status: 403 });
      const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, A.ws.id));
      expect(ws).toMatchObject({ name: "T05 A renamed", monthlyBudgetCents: 0, currency: "USD" });
    });

    it("lets the owner change the budget in integer cents and audits it", async () => {
      const r = await svc.updateWorkspace(
        A.ws.id,
        { name: "T05 A", monthlyBudgetCents: "1,250.50", currency: "EUR" },
        as("owner"),
      );
      expect(r.ok).toBe(true);
      const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, A.ws.id));
      expect(ws).toMatchObject({ name: "T05 A", monthlyBudgetCents: 125_050, currency: "EUR" });

      const [entry] = await audit(A.ws.id, "workspace.budget_changed");
      expect(entry!.data).toEqual({
        from: { monthlyBudgetCents: 0, currency: "USD" },
        to: { monthlyBudgetCents: 125_050, currency: "EUR" },
      });
      expect(entry!.actorUserId).toBeTruthy();
      expect(await audit(A.ws.id, "workspace.updated")).not.toHaveLength(0);
    });

    it("validates workspace edits", async () => {
      const r = await svc.updateWorkspace(A.ws.id, { name: "", monthlyBudgetCents: "-5", currency: "ZZZ" }, as("owner"));
      expect(r).toMatchObject({
        ok: false,
        fieldErrors: { name: expect.any(Array), monthlyBudgetCents: expect.any(Array), currency: expect.any(Array) },
      });
    });
  });

  // ---------------------------------------------------------------- brand

  describe("brand profile", () => {
    it("lets an editor save voice, audience, mascot notes, approved and banned claims", async () => {
      const r = await svc.saveBrand(A.ws.id, brandInput, as("editor"));
      expect(r.ok).toBe(true);
      const { brand } = await svc.getWorkspaceSettings(A.ws.id, as("viewer"));
      expect(brand).toMatchObject({
        id: A.brand.id,
        name: "Fake Co",
        voice: "Dry, plain-spoken",
        audience: "Freelancers",
        mascotNotes: "Paperclip, always labeled as animated",
        approvedClaims: ["Free for up to 5 clients", "Sends reminders automatically"],
        bannedClaims: ["Guaranteed to get you paid"],
      });
      const [entry] = await audit(A.ws.id, "brand.updated");
      expect(entry).toMatchObject({ entityType: "brand", entityId: A.brand.id });
    });

    it("rejects a claim on both lists and leaves the brand unchanged", async () => {
      const r = await svc.saveBrand(
        A.ws.id,
        { ...brandInput, voice: "changed", bannedClaims: "free for up to 5 clients" },
        as("owner"),
      );
      expect(r).toMatchObject({ ok: false, fieldErrors: { bannedClaims: expect.any(Array) } });
      const [brand] = await db.select().from(schema.brands).where(eq(schema.brands.id, A.brand.id));
      expect(brand!.voice).toBe("Dry, plain-spoken");
    });

    it("never touches another workspace's brand", async () => {
      const [b] = await db.select().from(schema.brands).where(eq(schema.brands.id, B.brand.id));
      expect(b!.voice).toBe("");
    });

    it("creates the brand when a workspace has none yet", async () => {
      const [ws] = await db.insert(schema.workspaces).values({ name: "No brand", slug: `t05-nb-${Date.now()}` }).returning();
      created.push(ws!.id);
      const [owner] = await db.select().from(schema.users).where(eq(schema.users.email, emails.owner));
      await db.insert(schema.workspaceMembers).values({ workspaceId: ws!.id, userId: owner!.id, role: "owner" });
      expect((await svc.getWorkspaceSettings(ws!.id, as("owner"))).brand).toBeNull();
      expect((await svc.saveBrand(ws!.id, brandInput, as("owner"))).ok).toBe(true);
      expect((await svc.getWorkspaceSettings(ws!.id, as("owner"))).brand).toMatchObject({ name: "Fake Co" });
      // Accounts need a brand too; adding one to a fresh workspace works.
      expect((await svc.createAccount(ws!.id, accountInput, as("owner"))).ok).toBe(true);
    });
  });

  // ---------------------------------------------------------------- products

  describe("products", () => {
    let productId = "";

    it("creates, lists and edits a product", async () => {
      const r = await svc.createProduct(A.ws.id, productInput, as("editor"));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      productId = r.data.id;

      const upd = await svc.updateProduct(A.ws.id, productId, { name: "Fake Invoicer 2", wedge: "Faster", url: "" }, as("editor"));
      expect(upd.ok).toBe(true);
      const { products } = await svc.getWorkspaceSettings(A.ws.id, as("viewer"));
      expect(products).toEqual([
        expect.objectContaining({ id: productId, name: "Fake Invoicer 2", wedge: "Faster", url: null }),
      ]);
      expect(await audit(A.ws.id, "product.created")).toHaveLength(1);
      expect(await audit(A.ws.id, "product.updated")).toHaveLength(1);
    });

    it("validates product input", async () => {
      const r = await svc.createProduct(A.ws.id, { name: "", wedge: "", url: "javascript:alert(1)" }, as("editor"));
      expect(r).toMatchObject({ ok: false, fieldErrors: { name: expect.any(Array), url: expect.any(Array) } });
    });

    it("cannot edit or delete another workspace's product through workspace A (404)", async () => {
      const [bProduct] = await db
        .insert(schema.products)
        .values({ workspaceId: B.ws.id, name: "B product" })
        .returning();
      await expect(svc.updateProduct(A.ws.id, bProduct!.id, productInput, as("owner"))).rejects.toMatchObject({
        status: 404,
      });
      await expect(svc.deleteProduct(A.ws.id, bProduct!.id, as("owner"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.updateProduct(A.ws.id, "not-a-uuid", productInput, as("owner"))).rejects.toMatchObject({
        status: 404,
      });
      const [still] = await db.select().from(schema.products).where(eq(schema.products.id, bProduct!.id));
      expect(still!.name).toBe("B product");
    });

    it("refuses to delete a product that has angles (would cascade), then deletes once it has none", async () => {
      const [angle] = await db
        .insert(schema.angles)
        .values({ workspaceId: A.ws.id, productId, hookIdea: "h", rationale: "r", rank: 1 })
        .returning();
      const blocked = await svc.deleteProduct(A.ws.id, productId, as("editor"));
      expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/has 1 angle\./) });
      await db.delete(schema.angles).where(eq(schema.angles.id, angle!.id));

      expect((await svc.deleteProduct(A.ws.id, productId, as("editor"))).ok).toBe(true);
      expect((await svc.getWorkspaceSettings(A.ws.id, as("owner"))).products).toEqual([]);
      expect(await audit(A.ws.id, "product.deleted")).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------- accounts

  describe("owned accounts", () => {
    let accountId = "";

    it("adds a brand-owned account with a normalized handle", async () => {
      const r = await svc.createAccount(A.ws.id, accountInput, as("editor"));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      accountId = r.data.id;
      const { accounts } = await svc.getWorkspaceSettings(A.ws.id, as("viewer"));
      expect(accounts).toEqual([
        expect.objectContaining({ id: accountId, platform: "tiktok", handle: "@fakeco.t05", ownedByBrand: true }),
      ]);
      expect(await audit(A.ws.id, "account.created")).toHaveLength(1);
    });

    it("requires the ownership confirmation", async () => {
      const r = await svc.createAccount(A.ws.id, { platform: "x", handle: "fakeco" }, as("editor"));
      expect(r).toMatchObject({ ok: false, fieldErrors: { ownedByBrand: expect.any(Array) } });
    });

    it("rejects a duplicate handle on the same platform (any casing) with a field error", async () => {
      const r = await svc.createAccount(A.ws.id, { ...accountInput, handle: "FAKECO.T05" }, as("editor"));
      expect(r).toMatchObject({ ok: false, fieldErrors: { handle: [expect.stringMatching(/already/)] } });
      // Same handle on another platform is fine.
      const other = await svc.createAccount(A.ws.id, { ...accountInput, platform: "instagram" }, as("editor"));
      expect(other.ok).toBe(true);
      if (other.ok) {
        const dupEdit = await svc.updateAccount(A.ws.id, other.data.id, accountInput, as("editor"));
        expect(dupEdit).toMatchObject({ ok: false, fieldErrors: { handle: [expect.stringMatching(/already/)] } });
        expect((await svc.deleteAccount(A.ws.id, other.data.id, as("editor"))).ok).toBe(true);
      }
    });

    it("edits an account", async () => {
      const r = await svc.updateAccount(A.ws.id, accountId, { platform: "youtube", handle: "FakeCoTube", ownedByBrand: "on" }, as("editor"));
      expect(r.ok).toBe(true);
      const [row] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
      expect(row).toMatchObject({ platform: "youtube", handle: "@fakecotube", brandId: A.brand.id });
      expect(await audit(A.ws.id, "account.updated")).toHaveLength(1);
    });

    it("cannot edit or delete another workspace's account through workspace A (404)", async () => {
      const [bAccount] = await db
        .insert(schema.accounts)
        .values({ workspaceId: B.ws.id, brandId: B.brand.id, platform: "x", handle: "@b-only" })
        .returning();
      await expect(svc.updateAccount(A.ws.id, bAccount!.id, accountInput, as("owner"))).rejects.toMatchObject({
        status: 404,
      });
      await expect(svc.deleteAccount(A.ws.id, bAccount!.id, as("owner"))).rejects.toMatchObject({ status: 404 });
      const [still] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, bAccount!.id));
      expect(still!.handle).toBe("@b-only");
    });

    it("refuses to delete an account that has recorded posts", async () => {
      const [item] = await db
        .insert(schema.contentItems)
        .values({ workspaceId: A.ws.id, kind: "script", title: "t", body: {} })
        .returning();
      const [post] = await db
        .insert(schema.posts)
        .values({ workspaceId: A.ws.id, contentItemId: item!.id, accountId })
        .returning();
      const r = await svc.deleteAccount(A.ws.id, accountId, as("editor"));
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/1 recorded post,/) });
      await db.delete(schema.posts).where(eq(schema.posts.id, post!.id));
      await db.delete(schema.contentItems).where(eq(schema.contentItems.id, item!.id));

      expect((await svc.deleteAccount(A.ws.id, accountId, as("editor"))).ok).toBe(true);
      expect(await audit(A.ws.id, "account.deleted")).not.toHaveLength(0);
    });
  });
});
