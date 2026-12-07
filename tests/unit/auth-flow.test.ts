import { eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { cookieJar, uniqueEmail } from "../helpers/auth";

/**
 * The real Auth.js endpoints end to end (minus SMTP): nodemailer is replaced by an in-memory outbox.
 * POST /api/auth/signin/nodemailer is public, so the allowlist must hold there too, not just in our form.
 */
const outbox: { to: string; text: string }[] = [];
vi.mock("nodemailer", () => ({
  createTransport: () => ({
    sendMail: async (msg: { to: string; text: string }) => {
      outbox.push(msg);
      return { rejected: [], pending: [] };
    },
  }),
}));

const allowed = uniqueEmail("flow-allowed");
const blocked = uniqueEmail("flow-blocked");
process.env.ALLOWED_EMAILS = allowed;
process.env.AUTH_SECRET = "unit-test-only-auth-secret-0123456789abcdef";
// Pinned so the test doesn't depend on the APP_URL of whatever environment runs it (CI uses :3100).
const APP = "http://localhost:3000";
process.env.APP_URL = APP;

describe.runIf(!!process.env.DATABASE_URL)("Auth.js magic link flow", async () => {
  const { GET, POST } = await import("@/app/api/auth/[...nextauth]/route");
  const { requireUser, sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;

  /** Collect Set-Cookie values into a Cookie header. */
  const cookieHeader = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

  async function requestLink(email: string, headers: Record<string, string> = {}) {
    const csrfRes = await GET(new NextRequest(`${APP}/api/auth/csrf`));
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    return POST(
      new NextRequest(`${APP}/api/auth/signin/nodemailer`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieHeader(csrfRes), ...headers },
        body: new URLSearchParams({ email, csrfToken, callbackUrl: `${APP}/radar` }),
      }),
    );
  }

  const tokenRows = (email: string) =>
    db
      .select()
      .from(schema.authVerificationTokens)
      .where(eq(schema.authVerificationTokens.identifier, email));

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
  });

  beforeEach(() => {
    outbox.length = 0;
  });

  afterAll(async () => {
    await db
      .delete(schema.authVerificationTokens)
      .where(inArray(schema.authVerificationTokens.identifier, [allowed, blocked]));
    await db.delete(schema.users).where(inArray(schema.users.email, [allowed, blocked]));
    await client.end({ timeout: 5 });
    await closeDb();
  });

  const SENT = `${APP}/api/auth/verify-request?provider=nodemailer&type=email`;

  it("emails a link to an allowlisted address; the link signs in once", async () => {
    const res = await requestLink(allowed.toUpperCase());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(SENT);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(allowed);
    const link = outbox[0]!.text.match(/https?:\/\/\S+\/api\/auth\/callback\/nodemailer\?\S+/)?.[0];
    expect(link).toBeTruthy();
    expect(new URL(link!).origin).toBe(APP);
    // Only a hash of the token is stored.
    const [row] = await tokenRows(allowed);
    expect(row!.token).not.toBe(new URL(link!).searchParams.get("token"));

    const cb = await GET(new NextRequest(link!));
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location")).toBe(`${APP}/radar`);
    const sessionCookie = cb.headers.getSetCookie().find((c) => c.startsWith(`${sessionCookieName()}=`));
    expect(sessionCookie).toMatch(/HttpOnly/i);
    const token = sessionCookie!.split(";")[0]!.split("=")[1]!;
    const user = await requireUser(cookieJar(sessionCookieName(), token));
    expect(user.email).toBe(allowed);

    const reused = await GET(new NextRequest(link!));
    expect(new URL(reused.headers.get("location")!).search).toContain("error=Verification");
  });

  it("answers a non-allowlisted address identically but sends nothing and stores no token", async () => {
    const res = await requestLink(blocked);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(SENT); // byte-for-byte the allowlisted response
    expect(outbox).toHaveLength(0);
    expect(await tokenRows(blocked)).toHaveLength(0);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, blocked))).toHaveLength(0);
  });

  it("sends Auth.js' 'link sent' page on to our generic page", async () => {
    const res = await GET(new NextRequest(SENT));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!, APP).pathname).toBe("/verify-request");
  });

  it("refuses to complete sign-in once the address is off the allowlist", async () => {
    await requestLink(allowed);
    const link = outbox[0]!.text.match(/https?:\/\/\S+\/api\/auth\/callback\/nodemailer\?\S+/)![0];
    const previous = process.env.ALLOWED_EMAILS;
    vi.resetModules(); // serverEnv() is cached per module instance; the route reads it lazily per request
    process.env.ALLOWED_EMAILS = "";
    try {
      const fresh = await import("@/app/api/auth/[...nextauth]/route");
      const cb = await fresh.GET(new NextRequest(link));
      expect(cb.headers.getSetCookie().some((c) => c.startsWith(`${sessionCookieName()}=`))).toBe(false);
      expect(new URL(cb.headers.get("location")!).search).toContain("error=AccessDenied");
    } finally {
      process.env.ALLOWED_EMAILS = previous;
    }
  });

  it("builds the link from APP_URL even when the Host header is forged", async () => {
    await requestLink(allowed, { host: "evil.test", "x-forwarded-host": "evil.test" });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.text).not.toContain("evil.test");
    expect(outbox[0]!.text).toContain(`${APP}/api/auth/callback/nodemailer`);
  });
});
