import { assertTestRoutesEnabled } from "@/lib/e2e/test-routes";
import { ClientThrower } from "./client-thrower";

export const dynamic = "force-dynamic";

/** Test-only: a client component that throws after mount, to exercise error.tsx and its reset(). */
export default function ThrowOnClientPage() {
  assertTestRoutesEnabled();
  return <ClientThrower />;
}
