import { assertTestRoutesEnabled } from "@/lib/e2e/test-routes";

export const dynamic = "force-dynamic";

/** Test-only: renders after a delay so the streamed app/(app)/loading.tsx fallback is observable. */
export default async function SlowPage() {
  assertTestRoutesEnabled();
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  return <h1 className="text-2xl font-semibold tracking-tight">Slow page loaded</h1>;
}
