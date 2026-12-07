import { expect, test } from "@playwright/test";
import { E2E_WORKSPACE } from "./fixtures";

const sections = ["Radar", "Factory", "Approvals", "Calendar", "Results", "Amplify", "Attribution", "Settings"];

test.describe("desktop shell", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("sidebar navigates to every loop section and marks it active", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    for (const label of sections) {
      await nav.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${label.toLowerCase()}$`));
      await expect(page.getByRole("heading", { level: 1, name: label })).toBeVisible();
      await expect(nav.getByRole("link", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
      // Each section shows content (an empty state for placeholders, the forms on Settings), not a blank page.
      await expect(page.locator("main section h2").first()).toBeVisible();
    }
  });

  test("skip link moves focus to main content", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await skip.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
  });

  test("workspace switcher lists the user's workspaces", async ({ page }) => {
    await page.goto("/radar");
    const switcher = page.locator("aside").getByRole("combobox", { name: "Workspace" });
    await expect(switcher).toBeVisible();
    await expect(switcher.getByRole("option", { name: E2E_WORKSPACE.name })).toHaveCount(1);
    // The seeded demo workspace exists, but the e2e owner isn't a member of it.
    await expect(switcher.getByRole("option", { name: "Fake Co (demo)" })).toHaveCount(0);
    await expect(page.locator("aside").getByRole("link", { name: "New workspace" })).toBeVisible();
  });
});

test.describe("mobile shell", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("drawer opens, navigates and closes", async ({ page }) => {
    await page.goto("/");
    const open = page.getByRole("button", { name: "Open navigation" });
    await expect(open).toBeVisible();
    // Desktop sidebar is hidden on mobile.
    await expect(page.getByRole("navigation", { name: "Main", exact: true })).toHaveCount(0);

    await open.click();
    await expect(open).toHaveAttribute("aria-expanded", "true");
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "Calendar", exact: true }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
  });

  test("Escape closes the drawer", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Open navigation" })).toHaveAttribute("aria-expanded", "false");
  });

  test("drawer nav has its own landmark label", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer.getByRole("navigation", { name: "Main (mobile)", exact: true })).toBeVisible();
  });

  test("drawer closes on browser back/forward", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Distribution Engine" }).first().waitFor();
    const open = page.getByRole("button", { name: "Open navigation" });
    const drawer = page.getByRole("dialog", { name: "Navigation" });

    await open.click();
    await drawer.getByRole("link", { name: "Radar", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Radar" })).toBeVisible();

    await open.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(drawer).toBeHidden();
    await expect(open).toHaveAttribute("aria-expanded", "false");

    await open.click();
    await expect(drawer).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/radar$/);
    await expect(drawer).toBeHidden();
  });
});

test.describe("768px breakpoint", () => {
  test("767px uses the drawer", async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 800 });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main", exact: true })).toHaveCount(0);
  });

  test("768px shows the sidebar", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Main", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
  });
});

test("unknown routes render the 404 page", async ({ page }) => {
  const res = await page.goto("/definitely-not-a-page");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Back to home" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Distribution Engine" })).toBeVisible();
});
