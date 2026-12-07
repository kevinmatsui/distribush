import { assertTestRoutesEnabled } from "@/lib/e2e/test-routes";
import { SyncPing } from "./sync-ping";

export const dynamic = "force-dynamic";

/** Test-only: regression check for the React lost-ping patch (patches/README.md). 404s unless E2E_TEST_ROUTES=1. */
export default function SyncPingPage() {
  assertTestRoutesEnabled();
  return <SyncPing />;
}
