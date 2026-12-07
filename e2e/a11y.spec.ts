import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Automated accessibility gate (CI substitute for the Lighthouse a11y >= 90 criterion):
 * no serious or critical axe violations (WCAG 2.x A/AA rules) on key pages at desktop and mobile sizes.
 */
const viewports = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
] as const;

const pages = [
  { name: "home", path: "/" },
  { name: "radar", path: "/radar" },
  { name: "amplify", path: "/amplify" },
  { name: "conversations", path: "/amplify/conversations" },
  { name: "settings", path: "/settings" },
  { name: "new workspace", path: "/settings/new" },
  { name: "sources", path: "/settings/sources" },
  { name: "404", path: "/definitely-not-a-page" },
] as const;

async function expectNoSeriousViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const summary = blocking.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    targets: v.nodes.map((n) => n.target.join(" ")),
  }));
  expect(summary, JSON.stringify(summary, null, 2)).toEqual([]);
}

for (const vp of viewports) {
  test.describe(`axe @ ${vp.name} (${vp.width}px)`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    for (const p of pages) {
      test(`${p.name} has no serious or critical violations`, async ({ page }) => {
        await page.goto(p.path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expectNoSeriousViolations(page);
      });
    }
  });
}

test.describe("axe @ mobile with drawer open", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const p of pages.filter((x) => x.name !== "404")) {
    test(`${p.name} with drawer open has no serious or critical violations`, async ({ page }) => {
      await page.goto(p.path);
      await page.getByRole("button", { name: "Open navigation" }).click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
      await expectNoSeriousViolations(page);
    });
  }
});
