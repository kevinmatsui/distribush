import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FullConfig } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../lib/db/schema";
import { E2E_OWNER_EMAIL, E2E_WORKSPACE, OWNER_STATE_PATH } from "./fixtures";

/**
 * TEST-ONLY authenticated state for e2e. Instead of clicking a magic link before every test, this writes
 * a session row exactly like Auth.js does on sign-in (auth_sessions: random token -> user, expiry) and
 * hands the token to the browser as the Auth.js session cookie. Every server-side check still runs for
 * real: the middleware and requireUser() look the row up and enforce ALLOWED_EMAILS. The real magic-link
 * flow is covered separately by e2e/sign-in.spec.ts (via Mailpit).
 *
 * Needs DATABASE_URL (migrated) and E2E_OWNER_EMAIL in the server's ALLOWED_EMAILS.
 */
export default async function globalSetup(config: FullConfig) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("e2e global setup: DATABASE_URL must point at the migrated test database");
  const allowed = (process.env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase());
  if (!allowed.includes(E2E_OWNER_EMAIL)) {
    throw new Error(`e2e global setup: ALLOWED_EMAILS must include ${E2E_OWNER_EMAIL}`);
  }
  const baseURL = new URL(config.projects[0]?.use.baseURL ?? "http://localhost:3100");
  const secure = baseURL.protocol === "https:";

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  const sessionToken = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 24 * 60 * 60 * 1000);
  try {
    await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(schema.users)
        .values({ email: E2E_OWNER_EMAIL, name: "E2E Owner (fake)", emailVerified: new Date() })
        .onConflictDoUpdate({ target: schema.users.email, set: { name: "E2E Owner (fake)" } })
        .returning({ id: schema.users.id });
      const [ws] = await tx
        .insert(schema.workspaces)
        .values({ name: E2E_WORKSPACE.name, slug: E2E_WORKSPACE.slug })
        .onConflictDoUpdate({ target: schema.workspaces.slug, set: { name: E2E_WORKSPACE.name } })
        .returning({ id: schema.workspaces.id });
      await tx
        .insert(schema.workspaceMembers)
        .values({ workspaceId: ws!.id, userId: user!.id, role: "owner" })
        .onConflictDoNothing();
      await tx.delete(schema.authSessions).where(eq(schema.authSessions.userId, user!.id));
      await tx.insert(schema.authSessions).values({ sessionToken, userId: user!.id, expires });
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  await mkdir(path.dirname(OWNER_STATE_PATH), { recursive: true });
  await writeFile(
    OWNER_STATE_PATH,
    JSON.stringify({
      cookies: [
        {
          name: `${secure ? "__Secure-" : ""}authjs.session-token`,
          value: sessionToken,
          domain: baseURL.hostname,
          path: "/",
          expires: Math.floor(expires.getTime() / 1000),
          httpOnly: true,
          secure,
          sameSite: "Lax",
        },
      ],
      origins: [],
    }),
  );
}
