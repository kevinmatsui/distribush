/**
 * ALLOWED_EMAILS handling. Pure functions so they can be used from the middleware, Auth.js callbacks
 * and tests alike. An empty allowlist allows nobody (deny by default).
 */

export function normalizeEmail(email: string): string {
  return email.normalize("NFKC").trim().toLowerCase();
}

export function parseAllowlist(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map(normalizeEmail)
      .filter((e) => e.length > 0),
  );
}

export function isEmailAllowed(email: string | null | undefined, allowlistRaw: string): boolean {
  if (!email) return false;
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  return parseAllowlist(allowlistRaw).has(normalized);
}
