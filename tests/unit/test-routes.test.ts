import { afterEach, describe, expect, it, vi } from "vitest";
import { assertTestRoutesEnabled, testRoutesEnabled } from "@/lib/e2e/test-routes";

function isNotFoundError(e: unknown): boolean {
  return typeof e === "object" && e !== null && String((e as { digest?: unknown }).digest).includes("404");
}

describe("E2E test-route gate", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off unless E2E_TEST_ROUTES is exactly '1'", () => {
    expect(testRoutesEnabled({})).toBe(false);
    expect(testRoutesEnabled({ E2E_TEST_ROUTES: "" })).toBe(false);
    expect(testRoutesEnabled({ E2E_TEST_ROUTES: "0" })).toBe(false);
    expect(testRoutesEnabled({ E2E_TEST_ROUTES: "true" })).toBe(false);
    expect(testRoutesEnabled({ E2E_TEST_ROUTES: "1" })).toBe(true);
  });

  it("calls notFound() when off", () => {
    let thrown: unknown;
    try {
      assertTestRoutesEnabled({});
    } catch (e) {
      thrown = e;
    }
    expect(isNotFoundError(thrown)).toBe(true);
    expect(() => assertTestRoutesEnabled({ E2E_TEST_ROUTES: "1" })).not.toThrow();
  });

  it.each([
    ["throw", () => import("@/app/(app)/e2e-test/throw/page")],
    ["throw-client", () => import("@/app/(app)/e2e-test/throw-client/page")],
    ["slow", () => import("@/app/(app)/e2e-test/slow/page")],
  ])("/e2e-test/%s 404s when the flag is unset", async (_name, load) => {
    vi.stubEnv("E2E_TEST_ROUTES", "");
    const { default: Page } = await load();
    let thrown: unknown;
    try {
      await (Page as () => unknown)();
    } catch (e) {
      thrown = e;
    }
    expect(isNotFoundError(thrown)).toBe(true);
  });
});
