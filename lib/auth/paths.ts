/**
 * Route protection is deny-by-default: the middleware runs on every path except Next's static assets,
 * and only the paths listed here skip the session check. Route groups like `app/(app)/` never appear in
 * URLs, so new pages are protected automatically.
 */
export const SIGN_IN_PATH = "/sign-in";
export const VERIFY_REQUEST_PATH = "/verify-request";

const PUBLIC_EXACT = new Set([SIGN_IN_PATH, VERIFY_REQUEST_PATH, "/api/health", "/favicon.ico"]);
const PUBLIC_PREFIXES = ["/api/auth/"];

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Only same-origin absolute paths survive; anything else (off-site, protocol-relative, junk) becomes "/". */
export function safeCallbackPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  try {
    const parsed = new URL(value, "http://same-origin.invalid");
    if (parsed.origin !== "http://same-origin.invalid") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}
