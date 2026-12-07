import { expect, test } from "@playwright/test";
import { E2E_WORKSPACE } from "./fixtures";

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("pages redirect to sign-in and keep where you were going", async ({ page }) => {
    await page.goto("/settings?tab=brand");
    await expect(page).toHaveURL(/\/sign-in\?callbackUrl=%2Fsettings%3Ftab%3Dbrand$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  test("API routes return 401 JSON", async ({ page }) => {
    const res = await page.request.get(`/api/workspaces/${E2E_WORKSPACE.slug}`);
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  test("a forged session cookie is rejected", async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "authjs.session-token", value: "forged", url: baseURL! }]);
    const res = await page.request.get(`/api/workspaces/${E2E_WORKSPACE.slug}`);
    expect(res.status()).toBe(401);
  });
});

test.describe("signed in (seeded session)", () => {
  test("a member can read their workspace", async ({ page }) => {
    const res = await page.request.get(`/api/workspaces/${E2E_WORKSPACE.slug}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ workspace: { name: E2E_WORKSPACE.name, slug: E2E_WORKSPACE.slug }, role: "owner" });
  });

  test("a member cannot read or write another workspace", async ({ page }) => {
    // demo-fake-co comes from `pnpm db:seed`; the e2e owner is not a member.
    const read = await page.request.get("/api/workspaces/demo-fake-co");
    expect(read.status()).toBe(404);
    expect(await read.text()).not.toContain("Fake Co");
    const write = await page.request.patch("/api/workspaces/demo-fake-co", { data: { name: "pwned" } });
    expect(write.status()).toBe(404);
  });
});
