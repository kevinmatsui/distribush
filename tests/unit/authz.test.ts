import { and, desc, eq } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../helpers/auth";

/**
 * SPEC security 6: every route checks the user is allowlisted and a member of the workspace.
 * These tests run against a real Postgres with real session rows (the same shape Auth.js writes).
 */
const emails = {
  alice: uniqueEmail("alice"), // allowlisted, owner of A
  bob: uniqueEmail("bob"), // allowlisted, viewer of B
  mallory: uniqueEmail("mallory"), // NOT allowlisted, but owner of A with a valid session
};
// Mixed case and padding on purpose: the allowlist is case-insensitive and trimmed.
process.env.ALLOWED_EMAILS = ` ${emails.alice.toUpperCase()} ,${emails.bob}`;

describe.runIf(!!process.env.DATABASE_URL)("workspace authz", async () => {
  const { requireUser, sessionCookieName } = await import("@/lib/auth/session");
  const { requireWorkspace, assertInWorkspace } = await import("@/lib/auth/workspace");
  const route = await import("@/app/api/workspaces/[id]/route");
  const { middleware } = await import("@/middleware");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  let A: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let B: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  const tokens = { alice: "", bob: "", mallory: "", expired: "" };
  let cookieName: string;

  const jar = (token: string | undefined) => cookieJar(cookieName, token);
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const req = (path: string, token?: string, init: { method?: string; body?: unknown } = {}) =>
    new NextRequest(new URL(path, "http://localhost:3000"), {
      method: init.method ?? "GET",
      headers: {
        ...(token ? { cookie: `${cookieName}=${token}` } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);

    const alice = await fx.user(emails.alice);
    const bob = await fx.user(emails.bob);
    const mallory = await fx.user(emails.mallory);
    A = await fx.workspace("Workspace A");
    B = await fx.workspace("Workspace B");
    await fx.member(A.ws.id, alice.id, "owner");
    await fx.member(B.ws.id, bob.id, "viewer");
    await fx.member(A.ws.id, mallory.id, "owner");

    tokens.alice = await fx.session(alice.id);
    tokens.bob = await fx.session(bob.id);
    tokens.mallory = await fx.session(mallory.id);
    tokens.expired = await fx.session(alice.id, { expiresInMs: -60_000 });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await client?.end({ timeout: 5 });
    await closeDb();
  });

  describe("requireUser", () => {
    it("returns the user for a valid session of an allowlisted email (case-insensitive)", async () => {
      const user = await requireUser(jar(tokens.alice));
      expect(user.email).toBe(emails.alice);
    });

    it.each([
      ["no cookie", undefined],
      ["an unknown token", "not-a-real-session-token"],
      ["an empty token", ""],
    ])("rejects %s with 401", async (_label, token) => {
      await expect(requireUser(jar(token))).rejects.toMatchObject({ status: 401 });
    });

    it("rejects an expired session with 401", async () => {
      await expect(requireUser(jar(tokens.expired))).rejects.toMatchObject({ status: 401 });
    });

    it("rejects a non-allowlisted user even with a valid session", async () => {
      await expect(requireUser(jar(tokens.mallory))).rejects.toMatchObject({ status: 401 });
    });
  });

  describe("requireWorkspace", () => {
    it("lets a member into their workspace by id and by slug", async () => {
      const byId = await requireWorkspace(A.ws.id, { cookies: jar(tokens.alice) });
      expect(byId.workspace).toMatchObject({ id: A.ws.id, name: "Workspace A" });
      expect(byId.role).toBe("owner");
      const bySlug = await requireWorkspace(A.ws.slug, { cookies: jar(tokens.alice) });
      expect(bySlug.workspace.id).toBe(A.ws.id);
    });

    it("hides another workspace from a member of A (404, by id and by slug)", async () => {
      await expect(requireWorkspace(B.ws.id, { cookies: jar(tokens.alice) })).rejects.toMatchObject({ status: 404 });
      await expect(requireWorkspace(B.ws.slug, { cookies: jar(tokens.alice) })).rejects.toMatchObject({ status: 404 });
      await expect(requireWorkspace(A.ws.id, { cookies: jar(tokens.bob) })).rejects.toMatchObject({ status: 404 });
    });

    it("returns 404 for unknown and malformed references", async () => {
      for (const ref of ["00000000-0000-4000-8000-00000000dead", "no-such-slug", "", "../etc", "x".repeat(500)]) {
        await expect(requireWorkspace(ref, { cookies: jar(tokens.alice) })).rejects.toMatchObject({ status: 404 });
      }
    });

    it("rejects a non-allowlisted member with 401 even though membership exists", async () => {
      await expect(requireWorkspace(A.ws.id, { cookies: jar(tokens.mallory) })).rejects.toMatchObject({ status: 401 });
    });

    it("enforces minRole with 403 for members below it", async () => {
      await expect(
        requireWorkspace(B.ws.id, { minRole: "editor", cookies: jar(tokens.bob) }),
      ).rejects.toMatchObject({ status: 403 });
      const ok = await requireWorkspace(B.ws.id, { minRole: "viewer", cookies: jar(tokens.bob) });
      expect(ok.role).toBe("viewer");
      const owner = await requireWorkspace(A.ws.id, { minRole: "owner", cookies: jar(tokens.alice) });
      expect(owner.role).toBe("owner");
    });
  });

  describe("assertInWorkspace (FKs are not workspace-scoped)", () => {
    it("accepts ids of rows in the caller's workspace", async () => {
      const ctx = await requireWorkspace(A.ws.id, { cookies: jar(tokens.alice) });
      await expect(assertInWorkspace(ctx, schema.brands, A.brand.id)).resolves.toBeUndefined();
      await expect(ctx.assertInWorkspace(schema.brands, [A.brand.id, A.brand.id])).resolves.toBeUndefined();
      await expect(ctx.assertInWorkspace(schema.brands, [])).resolves.toBeUndefined();
    });

    it("rejects a row from another workspace with 404, alone or mixed in", async () => {
      const ctx = await requireWorkspace(A.ws.id, { cookies: jar(tokens.alice) });
      await expect(ctx.assertInWorkspace(schema.brands, B.brand.id)).rejects.toMatchObject({ status: 404 });
      await expect(ctx.assertInWorkspace(schema.brands, [A.brand.id, B.brand.id])).rejects.toMatchObject({
        status: 404,
      });
    });

    it("rejects unknown and malformed ids with 404 (no DB error leaks)", async () => {
      const ctx = await requireWorkspace(A.ws.id, { cookies: jar(tokens.alice) });
      await expect(
        ctx.assertInWorkspace(schema.brands, "00000000-0000-4000-8000-00000000dead"),
      ).rejects.toMatchObject({ status: 404 });
      await expect(ctx.assertInWorkspace(schema.brands, "'; drop table brands; --")).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe("GET /api/workspaces/[id]", () => {
    it("returns the workspace name to a member", async () => {
      const res = await route.GET(req(`/api/workspaces/${A.ws.id}`, tokens.alice), params(A.ws.id));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        workspace: { id: A.ws.id, name: "Workspace A", slug: A.ws.slug },
        role: "owner",
      });
    });

    it("does not let a member of A read workspace B (404, nothing leaked)", async () => {
      const res = await route.GET(req(`/api/workspaces/${B.ws.id}`, tokens.alice), params(B.ws.id));
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).not.toContain("Workspace B");
      expect(text).not.toContain(B.ws.slug);
    });

    it("returns 401 JSON without a session and for a non-allowlisted session", async () => {
      for (const token of [undefined, tokens.mallory]) {
        const res = await route.GET(req(`/api/workspaces/${A.ws.id}`, token), params(A.ws.id));
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "unauthorized" });
      }
    });
  });

  describe("PATCH /api/workspaces/[id]", () => {
    const nameOf = async (id: string) =>
      (await db.select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, id)))[0]
        ?.name;

    it("does not let a member of A write workspace B", async () => {
      const res = await route.PATCH(
        req(`/api/workspaces/${B.ws.id}`, tokens.alice, { method: "PATCH", body: { name: "pwned" } }),
        params(B.ws.id),
      );
      expect(res.status).toBe(404);
      expect(await nameOf(B.ws.id)).toBe("Workspace B");
    });

    it("forbids a viewer from writing their own workspace (403)", async () => {
      const res = await route.PATCH(
        req(`/api/workspaces/${B.ws.id}`, tokens.bob, { method: "PATCH", body: { name: "viewer edit" } }),
        params(B.ws.id),
      );
      expect(res.status).toBe(403);
      expect(await nameOf(B.ws.id)).toBe("Workspace B");
    });

    it("rejects a non-allowlisted owner (401) and leaves the row alone", async () => {
      const res = await route.PATCH(
        req(`/api/workspaces/${A.ws.id}`, tokens.mallory, { method: "PATCH", body: { name: "mallory" } }),
        params(A.ws.id),
      );
      expect(res.status).toBe(401);
      expect(await nameOf(A.ws.id)).toBe("Workspace A");
    });

    it("validates the body with 400", async () => {
      for (const body of [{}, { name: "" }, { name: "x".repeat(121) }, { name: 42 }]) {
        const res = await route.PATCH(
          req(`/api/workspaces/${A.ws.id}`, tokens.alice, { method: "PATCH", body }),
          params(A.ws.id),
        );
        expect(res.status).toBe(400);
      }
    });

    it("lets an owner rename their workspace and writes audit_log", async () => {
      const res = await route.PATCH(
        req(`/api/workspaces/${A.ws.id}`, tokens.alice, { method: "PATCH", body: { name: "  Workspace A2 " } }),
        params(A.ws.id),
      );
      expect(res.status).toBe(200);
      expect(await nameOf(A.ws.id)).toBe("Workspace A2");
      const [entry] = await db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "workspace.renamed")))
        .orderBy(desc(schema.auditLog.createdAt))
        .limit(1);
      expect(entry).toMatchObject({ entityType: "workspace", entityId: A.ws.id });
      expect(entry!.data).toEqual({ from: "Workspace A", to: "Workspace A2" });
    });
  });

  describe("middleware", () => {
    it("returns 401 JSON for API routes without a session", async () => {
      const res = await middleware(req(`/api/workspaces/${A.ws.id}`));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    });

    it("redirects pages to sign-in with a same-origin callbackUrl", async () => {
      const res = await middleware(req("/radar?tab=new"));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get("location")!);
      expect(location.pathname).toBe("/sign-in");
      expect(location.searchParams.get("callbackUrl")).toBe("/radar?tab=new");
    });

    it("rejects a non-allowlisted session and an expired session", async () => {
      expect((await middleware(req("/api/workspaces/x", tokens.mallory))).status).toBe(401);
      expect((await middleware(req("/api/workspaces/x", tokens.expired))).status).toBe(401);
      expect((await middleware(req("/", tokens.mallory))).status).toBe(307);
    });

    it("lets a valid allowlisted session through", async () => {
      const res = await middleware(req("/radar", tokens.alice));
      expect(res.headers.get("x-middleware-next")).toBe("1");
    });

    it("lets public paths through without a session", async () => {
      for (const p of ["/api/health", "/sign-in", "/verify-request", "/api/auth/csrf"]) {
        const res = await middleware(req(p));
        expect(res.headers.get("x-middleware-next")).toBe("1");
      }
    });
  });
});
