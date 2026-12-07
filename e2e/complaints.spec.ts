import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * T08: complaint miner end to end. Import an App Store and a Trustpilot review export (mapping guessed,
 * subject required, preview), run the import jobs, mine complaints with the deterministic mock AI provider
 * (never a live model, CLAUDE.md rule 6), then sort and filter the complaint clusters.
 */
const FIXTURES = path.join(__dirname, "..", "tests", "fixtures", "complaints");

async function createWorkspace(page: Page) {
  const name = `Zz E2E T08 ${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/new");
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  return name;
}

function drainComplaintJobs() {
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "e2e/helpers/drain-complaint-jobs.ts"], {
    cwd: path.join(__dirname, ".."),
    stdio: "pipe",
    timeout: 60_000,
    env: { ...process.env, AI_PROVIDER: "mock" },
  });
}

const section = (page: Page, name: string) => page.getByRole("region", { name });

async function importReviews(page: Page, file: string, subject: string, summary: string, button: string) {
  const imp = section(page, "Import reviews");
  await imp.getByLabel("Review export (CSV or JSON)").setInputFiles(path.join(FIXTURES, file));
  await expect(imp.getByRole("alert")).toHaveText("Enter the product or competitor these reviews are about");
  await expect(imp.getByRole("button", { name: "Import" })).toBeDisabled();
  await imp.getByLabel("Product or competitor").fill(subject);
  await expect(imp.getByTestId("review-import-summary")).toHaveText(summary);
  await imp.getByRole("button", { name: button }).click();
  await expect(imp.getByRole("status")).toContainText("Import queued");
}

test.describe("complaint miner", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("import reviews, mine complaints with the mock AI, then sort and filter", async ({ page }) => {
    await createWorkspace(page);
    await page.goto("/factory");
    await page.getByRole("link", { name: /Complaints/ }).click();
    await expect(page).toHaveURL(/\/factory\/complaints$/);
    await expect(page.getByRole("heading", { level: 1, name: "Complaints" })).toBeVisible();
    await expect(section(page, "Complaint clusters").getByText("No complaints yet.", { exact: false })).toBeVisible();
    await expect(section(page, "Mine complaints").getByText("No mining runs yet.")).toBeVisible();

    // App Store export: columns and site guessed; no subject column, so the form asks for one.
    const imp = section(page, "Import reviews");
    await imp.getByLabel("Review export (CSV or JSON)").setInputFiles(path.join(FIXTURES, "appstore-fakeflow.csv"));
    await expect(imp.getByLabel("Review text column")).toHaveValue("Review");
    await expect(imp.getByLabel("Star rating column")).toHaveValue("Rating");
    await expect(imp.getByLabel("Review site")).toHaveValue("app_store");
    await expect(imp.getByRole("alert")).toHaveText("Enter the product or competitor these reviews are about");
    await imp.getByLabel("Product or competitor").fill("Fakeflow");
    await expect(imp.getByTestId("review-import-summary")).toHaveText("5 of 7 review(s) will import, 2 skipped.");
    await expect(imp.getByText("Row 7 (Star rating): \"seven\" isn't a star rating")).toBeVisible();
    await expect(imp.getByRole("table")).toContainText("Crashes constantly");
    await imp.getByRole("button", { name: "Import 5 review(s)" }).click();
    await expect(imp.getByRole("status")).toHaveText("Import queued: 5 review(s), 2 skipped. Reviews appear when the worker finishes.");

    await importReviews(page, "trustpilot-billbot.csv", "Billbot", "3 of 3 review(s) will import.", "Import 3 review(s)");

    drainComplaintJobs();
    await page.reload();

    // Mine: only platforms with signals are offered, with counts.
    const mine = section(page, "Mine complaints");
    await expect(mine.getByLabel("App Store (5)")).toBeChecked();
    await expect(mine.getByLabel("Trustpilot (3)")).toBeChecked();
    await expect(mine.getByLabel("Product or competitor")).toContainText("Fakeflow (5)");
    await mine.getByRole("button", { name: "Mine complaints" }).click();
    await expect(mine.getByRole("status")).toHaveText("Mining queued. Complaints update when the worker finishes.");
    await expect(mine.getByTestId("latest-run")).toContainText("Latest run: Queued");
    // A second click while queued is refused (one run at a time, no double AI spend).
    await mine.getByRole("button", { name: "Mine complaints" }).click();
    await expect(mine.getByRole("alert")).toHaveText("A mining run is already queued or running. Wait for it to finish.");

    drainComplaintJobs();
    await page.reload();
    await expect(section(page, "Mine complaints").getByTestId("latest-run")).toContainText("8 signal(s) read, 6 cluster(s).");

    const list = section(page, "Complaint clusters");
    const rows = list.getByTestId("complaint-row");
    await expect(rows).toHaveCount(6);
    // Default sort: score = frequency x intensity.
    const top = rows.first();
    await expect(top.getByRole("rowheader")).toHaveText("Crashes and bugsFakeflow");
    await expect(top.getByRole("cell").nth(0)).toHaveText("1.6");
    await expect(top.getByRole("cell").nth(1)).toHaveText("2");
    await expect(top.getByRole("cell").nth(2)).toHaveText("0.8");
    await expect(top).toContainText("Crashes constantly");
    await expect(top).toContainText("Opened a ticket about the crash bug two weeks ago, no reply.");
    // App Store reviews have no public URL: no link. The Trustpilot review links to its source.
    await expect(top.getByRole("link")).toHaveCount(0);
    const link = list.getByRole("link", { name: "Trustpilot source for this quote" });
    await expect(link).toHaveAttribute("href", "https://www.trustpilot.com/reviews/fake0000000000000001");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
    await expect(list.getByRole("columnheader", { name: "Score" })).toHaveAttribute("aria-sort", "descending");

    // Filter to one competitor and sort by frequency.
    await list.getByLabel("Product or competitor").selectOption("Billbot");
    await list.getByLabel("Sort by").selectOption("frequency");
    await list.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/subject=Billbot/);
    await expect(page).toHaveURL(/sort=frequency/);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole("rowheader")).toHaveText("Too expensive for what it doesBillbot");
    await expect(rows.nth(1).getByRole("rowheader")).toHaveText("Confusing interfaceBillbot");
    await expect(list.getByRole("columnheader", { name: "Frequency" })).toHaveAttribute("aria-sort", "descending");

    // Search and platform filters; a filter with no matches says so.
    await page.goto("/factory/complaints?q=sync");
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByRole("rowheader")).toHaveText("Sync loses dataFakeflow");
    await page.goto("/factory/complaints?platform=trustpilot&sort=label");
    await expect(rows).toHaveCount(2);
    await expect(rows.first().getByRole("rowheader")).toHaveText("Confusing interfaceBillbot");
    await page.goto("/factory/complaints?platform=reddit");
    await expect(section(page, "Complaint clusters").getByText("No complaints match these filters.")).toBeVisible();
    await section(page, "Complaint clusters").getByRole("link", { name: "Reset" }).click();
    await expect(page).toHaveURL(/\/factory\/complaints$/);
    await expect(rows).toHaveCount(6);

    // The imports show up with the other sources.
    await page.goto("/settings/sources");
    await expect(section(page, "Your sources").getByText("Imported reviews about Fakeflow: 5 of 7 row(s) valid")).toBeVisible();
  });
});
