import { randomBytes, randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";

type Db = PostgresJsDatabase<typeof schema>;
type Role = (typeof schema.memberRoleEnum.enumValues)[number];

/**
 * Test-only fixtures: create users, sessions (same shape Auth.js writes) and workspaces directly in the DB.
 * Everything created is tracked so `cleanup()` removes it again.
 */
export function authFixtures(db: Db) {
  const userIds: string[] = [];
  const workspaceIds: string[] = [];

  return {
    async user(email: string) {
      const [u] = await db.insert(schema.users).values({ email }).returning();
      userIds.push(u!.id);
      return u!;
    },

    async session(userId: string, opts: { expiresInMs?: number } = {}) {
      const sessionToken = randomBytes(32).toString("hex");
      await db.insert(schema.authSessions).values({
        sessionToken,
        userId,
        expires: new Date(Date.now() + (opts.expiresInMs ?? 60 * 60 * 1000)),
      });
      return sessionToken;
    },

    async workspace(name: string) {
      const [ws] = await db
        .insert(schema.workspaces)
        .values({ name, slug: `t03-${randomUUID().slice(0, 8)}` })
        .returning();
      workspaceIds.push(ws!.id);
      const [brand] = await db.insert(schema.brands).values({ workspaceId: ws!.id, name: `${name} brand` }).returning();
      return { ws: ws!, brand: brand! };
    },

    async member(workspaceId: string, userId: string, role: Role) {
      await db.insert(schema.workspaceMembers).values({ workspaceId, userId, role });
    },

    async cleanup() {
      if (workspaceIds.length) await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, workspaceIds));
      if (userIds.length) await db.delete(schema.users).where(inArray(schema.users.id, userIds));
    },
  };
}

/** A minimal cookie reader (the shape of `req.cookies` / `cookies()`) holding one cookie. */
export function cookieJar(name: string, value: string | undefined) {
  return { get: (n: string) => (n === name && value !== undefined ? { name: n, value } : undefined) };
}

export function uniqueEmail(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
}
