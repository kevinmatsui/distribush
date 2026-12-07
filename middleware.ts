import { type NextRequest, NextResponse } from "next/server";
import { isPublicPath, SIGN_IN_PATH } from "@/lib/auth/paths";
import { getUserBySessionToken, sessionCookieName } from "@/lib/auth/session";
import { serverEnv } from "@/lib/env";

/**
 * Deny-by-default gate for every route (SPEC security 6). Runs on the Node.js runtime so it can check the
 * database session and the allowlist, not just the presence of a cookie. Public paths are listed in
 * lib/auth/paths.ts. This is the first layer only: route handlers and server actions must still call
 * requireUser()/requireWorkspace() themselves (middleware can be bypassed or misconfigured).
 */
export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();

  const user = await getUserBySessionToken(req.cookies.get(sessionCookieName())?.value);
  if (user) return NextResponse.next();

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const signIn = new URL(SIGN_IN_PATH, serverEnv().APP_URL);
  signIn.searchParams.set("callbackUrl", `${pathname}${search}`);
  return NextResponse.redirect(signIn, 307);
}

export const config = {
  runtime: "nodejs",
  // Everything except Next's build assets; public app paths are decided in code (isPublicPath).
  matcher: ["/((?!_next/static/|_next/image).*)"],
};
