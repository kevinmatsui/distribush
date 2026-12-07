import "server-only";

import { and, eq, gt } from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { authSessions, users } from "@/lib/db/schema";
import { serverEnv } from "@/lib/env";
import { isEmailAllowed } from "./allowlist";
import { unauthorized } from "./errors";
import { SIGN_IN_PATH } from "./paths";

/** Anything with a `get(name)` like `req.cookies` (route handlers, middleware) or `await cookies()`. */
export type CookieReader = { get(name: string): { value: string } | undefined };

export type SessionUser = { id: string; email: string; name: string | null };

/** Secure cookies (with the `__Secure-` prefix) whenever the app is served over https. */
export function usesSecureCookies(): boolean {
  return new URL(serverEnv().APP_URL).protocol === "https:";
}

/** Same name Auth.js uses for database sessions; `lib/auth/config.ts` pins `useSecureCookies` to match. */
export function sessionCookieName(): string {
  return `${usesSecureCookies() ? "__Secure-" : ""}authjs.session-token`;
}

/**
 * Resolve a session token to a user. Returns null unless the session exists, has not expired and the
 * user's email is on ALLOWED_EMAILS right now (removing someone from the list revokes access at once,
 * even with a still-valid session).
 */
export async function getUserBySessionToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 256) return null;
  const [row] = await getDb()
    .select({ id: users.id, email: users.email, name: users.name })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.sessionToken, token), gt(authSessions.expires, new Date())))
    .limit(1);
  if (!row || !isEmailAllowed(row.email, serverEnv().ALLOWED_EMAILS)) return null;
  return row;
}

async function resolveCookies(source?: CookieReader): Promise<CookieReader> {
  return source ?? (await nextCookies());
}

/** The signed-in, allowlisted user, or null. */
export async function getCurrentUser(source?: CookieReader): Promise<SessionUser | null> {
  const jar = await resolveCookies(source);
  return getUserBySessionToken(jar.get(sessionCookieName())?.value);
}

/** The signed-in, allowlisted user; throws AuthzError(401) otherwise. Use in route handlers and server actions. */
export async function requireUser(source?: CookieReader): Promise<SessionUser> {
  const user = await getCurrentUser(source);
  if (!user) throw unauthorized();
  return user;
}

/** For server components: like requireUser, but redirects to the sign-in page instead of throwing. */
export async function requirePageUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(SIGN_IN_PATH);
  return user;
}
