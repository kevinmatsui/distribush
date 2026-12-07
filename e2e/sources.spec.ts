import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * T07: CSV import with column mapping, end to end. Upload -> mapping guessed -> adjust -> preview ->
 * import (queued as a job) -> the import job runs -> signals listed and deduplicated by URL.
 * No live API is called: only file imports run here (CLAUDE.md rule 6).
 */
const FIXTURES = path.join(__dirname, "..", "tests", "fixtures", "sources");

async function createWorkspace(page: Page) {
  const name = `Zz E2E T07 ${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/new");
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  return name;
}

function drainImportJobs() {
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "e2e/helpers/drain-import-jobs.ts"], {
    cwd: path.join(__dirname, ".."),
    stdio: "pipe",
    timeout: 60_000,
    env: process.env,
  });
}

const section = (page: Page, name: string) => page.getByRole("region", { name });

test.describe("sources and imports", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("import a CSV with column mapping; re-import dedupes by URL", async ({ page }) => {
    await createWorkspace(page);
    await page.getByRole("link", { name: "Sources and imports" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Sources" })).toBeVisible();

    const imp = section(page, "Import a file");
    await imp.getByLabel("CSV or JSON file").setInputFiles(path.join(FIXTURES, "import-sample.csv"));

    // Mapping guessed from the headers.
    await expect(imp.getByLabel("URL column")).toHaveValue("Post URL");
    await expect(imp.getByLabel("Views column")).toHaveValue("Views");
    await expect(imp.getByLabel("Posted at column")).toHaveValue("Posted At");
    await expect(imp.getByTestId("import-summary")).toHaveText(
      "4 of 7 row(s) will import, 1 duplicate URL(s) merged, 3 skipped.",
    );
    await expect(imp.getByText('Row 4 (Platform): Unknown platform "Myspace"')).toBeVisible();

    // URL is required.
    await imp.getByLabel("URL column").selectOption({ label: "Not mapped" });
    await expect(imp.getByRole("alert")).toHaveText("Choose the URL column. Signals are deduplicated by URL.");
    await expect(imp.getByRole("button", { name: "Import" })).toBeDisabled();

    // Re-map: drop the views column; preview updates.
    await imp.getByLabel("URL column").selectOption("Post URL");
    await imp.getByLabel("Views column").selectOption({ label: "Not mapped" });
    await expect(imp.getByTestId("import-summary")).toHaveText(
      "5 of 7 row(s) will import, 1 duplicate URL(s) merged, 2 skipped.",
    );
    // Duplicate URLs: the last row wins. Views are no longer mapped.
    await expect(imp.getByRole("table")).toContainText("Duplicate of row 1 (updated)");
    await expect(imp.getByRole("table")).not.toContainText(/views \d/);

    await imp.getByRole("button", { name: "Import 5 row(s)" }).click();
    await expect(imp.getByRole("status")).toHaveText(
      "Import queued: 5 row(s), 2 skipped. Signals appear when the worker finishes.",
    );
    const list = section(page, "Your sources");
    await expect(list.getByText("import-sample.csv")).toBeVisible();
    await expect(list.getByText(/^Queued /)).toBeVisible();

    drainImportJobs();
    await page.reload();
    await expect(section(page, "Your sources").getByText(/Last run .*: 4 new, 0 updated, 2 skipped\./)).toBeVisible();
    const signals = section(page, "Recent signals");
    await expect(signals.getByText("4 signal(s) in this workspace.", { exact: false })).toBeVisible();
    await expect(signals.getByRole("row")).toHaveCount(5); // header + 4
    await expect(signals.getByRole("link", { name: /tiktok\.com\/@fakecreator\/video\/7000000000000000002/ })).toHaveAttribute(
      "rel",
      "noopener noreferrer nofollow",
    );

    // Importing the same file again updates the same signals instead of duplicating them.
    await section(page, "Import a file").getByLabel("CSV or JSON file").setInputFiles(path.join(FIXTURES, "import-sample.csv"));
    await section(page, "Import a file").getByRole("button", { name: "Import 4 row(s)" }).click();
    await expect(section(page, "Import a file").getByRole("status")).toContainText("Import queued");
    drainImportJobs();
    await page.reload();
    await expect(section(page, "Recent signals").getByText("4 signal(s) in this workspace.", { exact: false })).toBeVisible();
    await expect(section(page, "Your sources").getByText(/0 new, 3 updated, 3 skipped/)).toBeVisible();
  });

  test("a bad file shows an error and nothing is imported", async ({ page }) => {
    await createWorkspace(page);
    await page.goto("/settings/sources");
    const imp = section(page, "Import a file");
    await imp.getByLabel("CSV or JSON file").setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{nope") });
    await expect(imp.getByRole("alert")).toHaveText("The file isn't valid JSON.");
    await expect(section(page, "Your sources").getByText("No sources yet.", { exact: false })).toBeVisible();
  });

  test("add a Reddit source with validation; running it needs server credentials", async ({ page }) => {
    await createWorkspace(page);
    await page.goto("/settings/sources");
    const reddit = section(page, "Reddit (official API)");
    await reddit.getByRole("button", { name: "Add Reddit source" }).click();
    await expect(reddit.getByRole("alert")).toHaveText("Please fix the highlighted fields.");
    await expect(reddit.getByLabel("Subreddits")).toHaveAttribute("aria-invalid", "true");

    await reddit.getByLabel("Name").fill("Freelance pain");
    await reddit.getByLabel("Subreddits").fill("r/freelance, smallbusiness");
    await reddit.getByLabel("Keywords").fill("late invoice");
    await reddit.getByRole("button", { name: "Add Reddit source" }).click();
    await expect(reddit.getByRole("status")).toHaveText("Reddit source added.");

    const list = section(page, "Your sources");
    await expect(list.getByText('Search "late invoice" in r/freelance, r/smallbusiness')).toBeVisible();
    // CI and local e2e servers have no Reddit credentials, so a run is refused before any request is made.
    if (!process.env.REDDIT_CLIENT_ID) {
      await list.getByRole("button", { name: "Run Freelance pain now" }).click();
      await expect(list.getByRole("alert")).toContainText("isn't configured");
    }
    await list.getByRole("button", { name: "Delete source Freelance pain" }).click();
    await expect(list.getByText("No sources yet.", { exact: false })).toBeVisible();
  });
});
