import { expect, test } from "@playwright/test";

test("home page renders the weekly loop", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Distribution Engine" })).toBeVisible();
  for (const step of ["Format radar", "Content factory", "Post & test", "Amplify", "Measure"]) {
    await expect(page.getByRole("heading", { level: 2, name: step })).toBeVisible();
  }
});

test("health endpoint returns ok and no data", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ status: "ok" });
});
