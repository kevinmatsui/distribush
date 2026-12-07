import { NextResponse } from "next/server";

/**
 * Authorization failures. Non-members get 404 (not 403) so workspace existence never leaks;
 * 403 is only used for members whose role is too low.
 */
export class AuthzError extends Error {
  constructor(
    readonly status: 401 | 403 | 404,
    readonly code: "unauthorized" | "forbidden" | "not_found",
  ) {
    super(code);
    this.name = "AuthzError";
  }
}

export const unauthorized = () => new AuthzError(401, "unauthorized");
export const forbidden = () => new AuthzError(403, "forbidden");
export const notFound = () => new AuthzError(404, "not_found");

/** Map an AuthzError to a JSON response for route handlers; rethrow anything else. */
export function authzErrorResponse(err: unknown): NextResponse {
  if (err instanceof AuthzError) {
    return NextResponse.json({ error: err.code }, { status: err.status, headers: { "cache-control": "no-store" } });
  }
  throw err;
}
