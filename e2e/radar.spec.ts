import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { isoWeekStart, lastCompleteWeek, shiftWeek } from "../lib/radar/weeks";

/**
 * T09: format radar end to end. Import short-form posts (CSV) -> Run radar now (queued job) -> the job runs
 * with the mock AI provider -> rising formats listed with hook pattern, structure, sound and examples.
 * No live AI or social API is called (CLAUDE.md rule 6): the drain helper builds a MockProvider client.
 */
const ROOT = path.join(__dirname, "..");

function run(script: string) {
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", script], { cwd: ROOT, stdio: "pipe", timeout: 60_000, env: process.env });
}

async function createWorkspace(page: Page) {
  const name = `Zz E2E T09 ${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/new");
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  return name;
}

/** Posts dated inside the last complete ISO week (the one the radar scores) and the weeks before it. */
function radarCsv(tag: string) {
  const target = lastCompleteWeek(new Date());
  const at = (week: string, dayOffset: number) => new Date(isoWeekStart(week).getTime() + dayOffset * 86_400_000 + 36e5 * 10).toISOString();
  const prev = shiftWeek(target, -1);
  const older = shiftWeek(target, -2);
  const url = (n: number) => `https://www.tiktok.com/@fake${tag}/video/71000000000000000${String(n).padStart(2, "0")}`;
  const rows = [
    // An account's usual talking-head posts, two weeks back.
    [1, "Talking about my week as a freelancer", 1000, 40, older, "@steady"],
    [2, "Another day another client call", 1000, 40, older, "@steady"],
    [3, "Quick update on the studio", 1000, 40, older, "@steady"],
    // POV: one post last-but-one week, three last week (one names a sound).
    [4, "POV: you finally send invoices on time", 1000, 40, prev, "@a"],
    [5, "POV: your client pays the same day\n♬ original sound - lofi", 20000, 900, target, "@b"],
    [6, "POV: you stopped chasing payments", 3000, 100, target, "@c"],
    [7, "pov: late fees are automatic now", 1000, 40, target, "@a"],
    // Tutorial: two posts, then one -> cooling.
    [8, "How to send an invoice in 3 steps", 1000, 40, prev, "@d"],
    [9, "Tutorial: set up payment reminders", 1000, 40, prev, "@e"],
    [10, "How to chase a late payment politely", 1000, 40, target, "@d"],
  ] as const;
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = rows.map(([n, text, views, likes, week, author], i) =>
    ["tiktok", url(n), q(text), views, likes, 1, at(week, i % 5), author].join(","),
  );
  return ["Platform,Post URL,Caption,Views,Likes,Shares,Posted At,Creator", ...lines].join("\n") + "\n";
}

test.describe("format radar", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("import short-form posts, run the radar, see rising formats with examples", async ({ page }) => {
    await createWorkspace(page);

    await page.goto("/radar");
    await expect(page.getByRole("heading", { level: 1, name: "Radar" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No formats yet" })).toBeVisible();
    await expect(page.getByTestId("radar-status")).toContainText("The radar hasn't run yet.");

    // Import posts through the T07 import flow.
    await page.goto("/settings/sources");
    const imp = page.getByRole("region", { name: "Import a file" });
    const tag = randomUUID().slice(0, 8);
    await imp.getByLabel("CSV or JSON file").setInputFiles({ name: "radar.csv", mimeType: "text/csv", buffer: Buffer.from(radarCsv(tag)) });
    await imp.getByRole("button", { name: "Import 10 row(s)" }).click();
    await expect(imp.getByRole("status")).toContainText("Import queued");
    run("e2e/helpers/drain-import-jobs.ts");

    // Queue a run; a second click while it's queued doesn't queue another.
    await page.goto("/radar");
    await expect(page.getByTestId("radar-status")).toContainText("0 of 10 short-form signal(s) analysed.");
    await page.getByRole("button", { name: "Run radar now" }).click();
    await expect(page.getByRole("status")).toHaveText("Radar run queued. Results appear when the worker finishes.");
    await expect(page.getByTestId("radar-status")).toContainText("Run queued");
    await page.getByRole("button", { name: "Run radar now" }).click();
    await expect(page.getByRole("status")).toHaveText("A radar run is already queued.");

    run("e2e/helpers/drain-radar-jobs.ts");
    await page.reload();

    const target = lastCompleteWeek(new Date());
    await expect(page.getByTestId("radar-status")).toContainText(`for ${target}: 10 new signal(s) analysed, 3 active format(s), 1 rising.`);
    await expect(page.getByTestId("radar-status")).toContainText("10 of 10 short-form signal(s) analysed.");

    const rising = page.getByRole("region", { name: "Rising formats" });
    await expect(rising.getByText(`Week ${target} (`)).toBeVisible();
    const card = rising.getByRole("article", { name: "Pov discovery reveal" });
    await expect(card).toBeVisible();
    await expect(card.getByText("TikTok", { exact: true })).toBeVisible();
    await expect(card.getByText("POV", { exact: true })).toBeVisible();
    await expect(card.getByText("Sound: original sound - lofi")).toBeVisible();
    await expect(card.getByTestId("format-stats")).toContainText(/\+\d+% week over week · \d+\.\dx baseline engagement · 3 post\(s\) this week/);
    await expect(card.getByText("Structure")).toBeVisible();
    await expect(card.getByText("POV setup -> relatable moment -> reveal")).toBeVisible();
    // Examples: best relative performance first, hooks extracted, safe outbound links.
    const examples = card.getByRole("listitem");
    await expect(examples).toHaveCount(4);
    await expect(examples.first()).toContainText("POV: your client pays the same day");
    await expect(examples.first()).toContainText("@b · 20,000 views");
    await expect(examples.first().getByRole("link", { name: /Open example/ })).toHaveAttribute("rel", "noopener noreferrer nofollow");

    const cooling = page.getByRole("region", { name: "Steady or cooling" });
    await expect(cooling.getByRole("row", { name: /Quick how-to/ })).toContainText("Tutorial");
    // Talking head had no posts in the scored week: not listed.
    await expect(page.getByText("Talking head story")).toHaveCount(0);

    if (process.env.E2E_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ROOT, "docs/screenshots/T09-radar-desktop.png"), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(ROOT, "docs/screenshots/T09-radar-mobile.png"), fullPage: true });
    }
  });
});
