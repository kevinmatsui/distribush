import { assertTestRoutesEnabled } from "@/lib/e2e/test-routes";

// Evaluate the flag per request, never at build time.
export const dynamic = "force-dynamic";

/** Test-only: a server component that throws, to exercise app/(app)/error.tsx. 404s unless E2E_TEST_ROUTES=1. */
export default function ThrowOnServerPage() {
  assertTestRoutesEnabled();
  throw new Error("E2E_SECRET_SERVER_ERROR_MESSAGE");
}
