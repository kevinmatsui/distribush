import { expect, test } from "@playwright/test";

/**
 * Error and loading states, driven by the test-only /e2e-test/* routes
 * (enabled by E2E_TEST_ROUTES=1 in playwright.config.ts webServer env; they 404 otherwise).
 */

test("server error renders the route ErrorState without leaking the error message", async ({ page }) => {
  await page.goto("/e2e-test/throw");
  const alert = page.getByRole("alert").filter({ hasText: "Something went wrong" });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
  // Still inside the app shell.
  await expect(page.getByRole("link", { name: "Skip to content" })).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("E2E_SECRET_SERVER_ERROR_MESSAGE");
});

test("client error renders ErrorState, hides the message, and Try again resets the segment", async ({ page }) => {
  await page.goto("/e2e-test/throw-client");
  const alert = page.getByRole("alert").filter({ hasText: "Something went wrong" });
  await expect(alert).toBeVisible();
  // Client errors keep their message in production, so this is the real leak check.
  await expect(page.locator("body")).not.toContainText("E2E_SECRET_CLIENT_ERROR_MESSAGE");

  await page.evaluate(() => {
    window.__e2eRecover = true;
  });
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Recovered" })).toBeVisible();
  await expect(alert).toBeHidden();
});

test("slow page streams the loading skeleton first", async ({ page }) => {
  await page.goto("/e2e-test/slow", { waitUntil: "commit" });
  await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Slow page loaded" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0);
});

// Regression for patches/next@15.5.29.patch: unpatched React drops a ping that arrives synchronously
// during a transition render, so server action results (e.g. "Create workspace" redirecting to
// /settings) intermittently never committed. This reproduces the trigger deterministically.
test("a transition that suspends on a synchronously resolving thenable still commits", async ({ page }) => {
  await page.goto("/e2e-test/sync-ping");
  await expect(page.getByTestId("sync-ping-step")).toHaveText("Step 0");
  for (const step of [1, 2, 3]) {
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByTestId("sync-ping-step")).toHaveText(`Step ${step}`);
    await expect(page.getByText("Idle")).toBeVisible();
  }
});
