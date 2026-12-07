import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { SEED_IDS, SEED_WORKSPACE_SLUG, seedDemo } from "@/lib/db/seed";

// Runs against a real Postgres (migrated in tests/global-setup.ts).
describe.runIf(!!process.env.DATABASE_URL)("data model constraints", () => {
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  const createdWorkspaces: string[] = [];

  /** Postgres error code of a failed query (drizzle wraps the driver error in `cause`). */
  async function pgErrorCode(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      return e.cause?.code ?? e.code;
    }
    return undefined;
  }

  async function makeWorkspace() {
    const [ws] = await db
      .insert(schema.workspaces)
      .values({ name: "Test WS", slug: `test-${randomUUID().slice(0, 8)}` })
      .returning();
    createdWorkspaces.push(ws!.id);
    const [brand] = await db.insert(schema.brands).values({ workspaceId: ws!.id, name: "Test brand" }).returning();
    return { ws: ws!, brand: brand! };
  }

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
  });

  afterAll(async () => {
    for (const id of createdWorkspaces) {
      await db.delete(schema.workspaces).where(eq(schema.workspaces.id, id));
    }
    await client.end({ timeout: 5 });
  });

  it("creates every SPEC table", async () => {
    const rows = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const tables = new Set(rows.map((r) => r.table_name));
    for (const t of [
      "users",
      "workspaces",
      "workspace_members",
      "brands",
      "products",
      "sources",
      "signals",
      "complaints",
      "formats",
      "angles",
      "content_items",
      "assets",
      "accounts",
      "posts",
      "metric_snapshots",
      "experiments",
      "creators",
      "creator_briefs",
      "clip_campaigns",
      "clip_submissions",
      "payout_ledger",
      "threads",
      "tracking_links",
      "promo_codes",
      "conversions",
      "ai_calls",
      "audit_log",
      "auth_accounts",
      "auth_sessions",
      "auth_verification_tokens",
    ]) {
      expect(tables, `missing table ${t}`).toContain(t);
    }
  });

  it("rejects accounts not owned by the brand (no sockpuppets, SPEC security 3)", async () => {
    const { ws, brand } = await makeWorkspace();
    const code = await pgErrorCode(
      db.insert(schema.accounts).values({
        workspaceId: ws.id,
        brandId: brand.id,
        platform: "tiktok",
        handle: "@not-ours",
        ownedByBrand: false,
      }),
    );
    expect(code).toBe("23514"); // check_violation
  });

  it("dedupes signals by url within a workspace but allows the same url in another workspace", async () => {
    const a = await makeWorkspace();
    const b = await makeWorkspace();
    const url = `https://signals.example.com/${randomUUID()}`;
    await db.insert(schema.signals).values({ workspaceId: a.ws.id, platform: "reddit", url });
    expect(await pgErrorCode(db.insert(schema.signals).values({ workspaceId: a.ws.id, platform: "reddit", url }))).toBe(
      "23505",
    ); // unique_violation
    await expect(db.insert(schema.signals).values({ workspaceId: b.ws.id, platform: "reddit", url })).resolves.toBeDefined();
  });

  it("rejects invalid enum values", async () => {
    const { ws } = await makeWorkspace();
    const code = await pgErrorCode(
      db.execute(
        sql`insert into content_items (workspace_id, kind, status) values (${ws.id}, 'script', 'published_everywhere')`,
      ),
    );
    expect(code).toBe("22P02"); // invalid_text_representation (bad enum label)
    const kindCode = await pgErrorCode(
      db.execute(sql`insert into content_items (workspace_id, kind) values (${ws.id}, 'deepfake')`),
    );
    expect(kindCode).toBe("22P02");
  });

  it("defaults new content to draft with disclosure fields present", async () => {
    const { ws } = await makeWorkspace();
    const [item] = await db.insert(schema.contentItems).values({ workspaceId: ws.id, kind: "slideshow" }).returning();
    expect(item!.status).toBe("draft");
    expect(item!.disclosure).toEqual({ aiGenerated: false, paidPartnership: false });
    expect(item!.claimsCheck).toBeNull();
  });

  it("stores money as integer cents and rejects negative amounts", async () => {
    const { ws } = await makeWorkspace();
    // Every *_cents column must be an integer type (CLAUDE.md: money in integer cents).
    const cols = await db.execute<{ column_name: string; data_type: string }>(
      sql`select column_name, data_type from information_schema.columns
          where table_schema = 'public' and column_name like '%_cents'`,
    );
    expect(cols.length).toBeGreaterThan(0);
    for (const c of cols) expect(c.data_type, c.column_name).toBe("integer");

    const negative = await pgErrorCode(
      db.insert(schema.clipCampaigns).values({ workspaceId: ws.id, name: "neg", ratePer1kViewsCents: -1, capCents: 100 }),
    );
    expect(negative).toBe("23514");
  });

  it("requires a non-empty paid disclosure on clip campaigns and creator briefs", async () => {
    const { ws } = await makeWorkspace();
    expect(
      await pgErrorCode(
        db
          .insert(schema.clipCampaigns)
          .values({ workspaceId: ws.id, name: "x", ratePer1kViewsCents: 100, capCents: 100, disclosureText: "  " }),
      ),
    ).toBe("23514");
    expect(
      await pgErrorCode(db.insert(schema.creatorBriefs).values({ workspaceId: ws.id, title: "b", disclosureText: "" })),
    ).toBe("23514");
  });

  it("makes conversion idempotency keys unique per workspace", async () => {
    const { ws } = await makeWorkspace();
    const row = { workspaceId: ws.id, event: "signup" as const, idempotencyKey: "evt_1", occurredAt: new Date() };
    await db.insert(schema.conversions).values(row);
    expect(await pgErrorCode(db.insert(schema.conversions).values(row))).toBe("23505");
  });

  it("enforces tracking link slug format and global uniqueness", async () => {
    const a = await makeWorkspace();
    const b = await makeWorkspace();
    const slug = `s${randomUUID().slice(0, 8)}`;
    await db.insert(schema.trackingLinks).values({ workspaceId: a.ws.id, slug, destinationUrl: "https://example.com" });
    expect(
      await pgErrorCode(
        db.insert(schema.trackingLinks).values({ workspaceId: b.ws.id, slug, destinationUrl: "https://example.com" }),
      ),
    ).toBe("23505");
    expect(
      await pgErrorCode(
        db.insert(schema.trackingLinks).values({ workspaceId: a.ws.id, slug: "../evil", destinationUrl: "https://x.test" }),
      ),
    ).toBe("23514");
  });

  it("keeps complaint intensity within 0..1", async () => {
    const { ws } = await makeWorkspace();
    expect(
      await pgErrorCode(db.insert(schema.complaints).values({ workspaceId: ws.id, clusterLabel: "x", intensity: 1.5 })),
    ).toBe("23514");
  });

  it("cascades workspace deletion to owned rows", async () => {
    const { ws, brand } = await makeWorkspace();
    await db.insert(schema.products).values({ workspaceId: ws.id, brandId: brand.id, name: "P" });
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
    const left = await db.select().from(schema.brands).where(eq(schema.brands.workspaceId, ws.id));
    expect(left).toHaveLength(0);
  });

  it("refuses to delete content that has a recorded post (restrict)", async () => {
    const { ws, brand } = await makeWorkspace();
    const [acct] = await db
      .insert(schema.accounts)
      .values({ workspaceId: ws.id, brandId: brand.id, platform: "youtube", handle: "@ours" })
      .returning();
    const [item] = await db.insert(schema.contentItems).values({ workspaceId: ws.id, kind: "script" }).returning();
    await db.insert(schema.posts).values({ workspaceId: ws.id, contentItemId: item!.id, accountId: acct!.id });
    expect(await pgErrorCode(db.delete(schema.contentItems).where(eq(schema.contentItems.id, item!.id)))).toBe("23503");
  });

  it("seed is idempotent and creates one fake demo workspace", async () => {
    await seedDemo(db);
    await seedDemo(db);
    const ws = await db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, SEED_WORKSPACE_SLUG));
    expect(ws).toHaveLength(1);
    const signals = await db.select().from(schema.signals).where(eq(schema.signals.workspaceId, SEED_IDS.workspace));
    expect(signals).toHaveLength(3);
    for (const s of signals) expect(new URL(s.url).hostname.endsWith("example.com")).toBe(true);
    const content = await db
      .select()
      .from(schema.contentItems)
      .where(eq(schema.contentItems.workspaceId, SEED_IDS.workspace));
    expect(content).toHaveLength(1);
    expect(content[0]!.disclosure).toMatchObject({ aiGenerated: false, paidPartnership: false });
    const members = await db
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.workspaceId, SEED_IDS.workspace));
    expect(members).toHaveLength(1);
  });
});
