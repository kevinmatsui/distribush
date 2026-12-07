import "server-only";

import { notFound } from "next/navigation";

/**
 * Test-only routes under /e2e-test/* exist so Playwright can exercise the error and loading states.
 * They are off unless E2E_TEST_ROUTES is exactly "1" (set only in playwright.config.ts webServer env).
 * Never set this flag in production.
 */
export function testRoutesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.E2E_TEST_ROUTES === "1";
}

/** Call at the top of every test-only page: 404s unless the flag is on. */
export function assertTestRoutesEnabled(env: Record<string, string | undefined> = process.env): void {
  if (!testRoutesEnabled(env)) notFound();
}
