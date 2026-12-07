import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * T21: conversation finder end to end. Add a product, import discussion signals (CSV) -> Find conversations
 * (queued job) -> the job searches Reddit (recorded fixtures, official API shapes) and the imported signals,
 * ranks intent and drafts disclosed replies with the mock AI provider -> copy a reply, mark threads replied /
 * skipped. No live AI or social API is called (CLAUDE.md rule 6), and nothing is ever posted.
 */
const ROOT = path.join(__dirname, "..");
const PRODUCT = "Fake Invoicer";

function run(script: string) {
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", script], { cwd: ROOT, stdio: "pipe", timeout: 60_000, env: process.env });
}

async function createWorkspaceWithProduct(page: Page) {
  const name = `Zz E2E T21 ${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/new");
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const products = page.getByRole("region", { name: "Products" });
  const add = products.getByRole("form", { name: "Add a product" });
  await add.getByLabel("Product name").fill(PRODUCT);
  await add.getByLabel("Wedge").fill("Chases late invoices so you don't have to.");
  await add.getByRole("button", { name: "Add product" }).click();
  await expect(products.getByRole("form", { name: `Product: ${PRODUCT}` })).toBeVisible();
  return name;
}

function threadsCsv(tag: string) {
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const rows = [
    ["reddit", `https://www.reddit.com/r/freelance/comments/e2e${tag}a/tool`, "Any good tool to send invoice reminders automatically?", "fake_poster_a"],
    ["x", `https://x.com/fake_poster_b/status/9${tag.replace(/\D/g, "1")}1`, "How do I stop chasing invoice payments every month?", "fake_poster_b"],
    // App store reviews can't be replied to by third parties: never a thread.
    ["App Store", `https://apps.apple.com/app/id9${tag.replace(/\D/g, "1")}2#review`, "Invoice app crashed, any fix?", "fake_poster_c"],
  ];
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return ["Platform,Post URL,Caption,Posted At,Creator", ...rows.map(([p, u, t, a]) => [p, u, q(t!), at, a].join(","))].join("\n") + "\n";
}

test.describe("conversation finder", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("find threads, rank by intent, copy a disclosed reply, mark replied or skipped", async ({ page, context }) => {
    await createWorkspaceWithProduct(page);

    // Reachable from Amplify.
    await page.goto("/amplify");
    await page.getByRole("link", { name: "Conversation finder" }).click();
    await expect(page).toHaveURL(/\/amplify\/conversations$/);
    await expect(page.getByRole("heading", { level: 1, name: "Conversation finder" })).toBeVisible();
    await expect(page.getByText("The app never posts.")).toBeVisible();
    await expect(page.getByTestId("finder-status")).toHaveText("No search yet.");
    await expect(page.getByText("No new threads. Run a search to find some.")).toBeVisible();

    // Import discussion signals through the T07 import flow.
    await page.goto("/settings/sources");
    const imp = page.getByRole("region", { name: "Import a file" });
    const tag = randomUUID().slice(0, 8);
    await imp.getByLabel("CSV or JSON file").setInputFiles({ name: "threads.csv", mimeType: "text/csv", buffer: Buffer.from(threadsCsv(tag)) });
    await imp.getByRole("button", { name: "Import 3 row(s)" }).click();
    await expect(imp.getByRole("status")).toContainText("Import queued");
    run("e2e/helpers/drain-import-jobs.ts");

    // Validation, then queue a search; a second click while queued doesn't queue another.
    await page.goto("/amplify/conversations");
    const form = page.getByRole("form", { name: "Find conversations" });
    await expect(form.getByLabel("Product")).toHaveValue(/.+/);
    await form.getByRole("button", { name: "Find conversations" }).click();
    await expect(form.getByText("Add at least one keyword or phrase")).toBeVisible();
    await form.getByLabel("Keywords or phrases").fill("invoice");
    await form.getByRole("button", { name: "Find conversations" }).click();
    await expect(form.getByRole("status")).toHaveText("Search queued. Threads appear when the worker finishes.");
    await form.getByRole("button", { name: "Find conversations" }).click();
    await expect(form.getByRole("status")).toHaveText("A search is already queued.");
    await expect(page.getByTestId("finder-status")).toContainText("Search queued");

    run("e2e/helpers/drain-conversation-jobs.ts");
    await page.reload();

    await expect(page.getByTestId("finder-status")).toContainText("Reddit returned 2 post(s); 4 new thread(s) scored, 3 repl(ies) drafted.");
    const nav = page.getByRole("navigation", { name: "Thread status" });
    await expect(nav.getByRole("link", { name: "New (4)" })).toHaveAttribute("aria-current", "page");
    // The keyword is remembered for the next search.
    await expect(form.getByLabel("Keywords or phrases")).toHaveValue("invoice");

    // Ranked by intent: highest first, the low-intent rant last with no draft.
    const threads = page.getByRole("region", { name: "Threads" }).getByRole("article");
    await expect(threads).toHaveCount(4);
    await expect(threads.nth(0).getByTestId("thread-intent")).toHaveText("90%");
    await expect(threads.nth(2)).toContainText("How do I stop chasing invoice payments every month?");
    await expect(threads.nth(2).getByTestId("thread-intent")).toHaveText("60%");
    await expect(threads.nth(3)).toContainText("Late invoices are killing my cash flow");
    await expect(threads.nth(3)).toContainText("Low intent: no reply drafted.");
    await expect(page.getByText("Invoice app crashed")).toHaveCount(0);

    // A Reddit thread found through the API: disclosed draft, safe link, copy to clipboard.
    const card = page.getByRole("article", { name: "Is there an invoicing app that chases late clients for me?" });
    await expect(card).toContainText("Reddit · fake_user_alpha");
    await expect(card).toContainText("Explicitly asks for a tool or recommendation for this problem.");
    await expect(card.getByRole("link", { name: /Open thread/ })).toHaveAttribute("rel", "noopener noreferrer nofollow");
    const reply = card.getByLabel("Draft reply");
    await expect(reply).toHaveValue(new RegExp(`Disclosure: I'm the founder of ${PRODUCT}\\.$`));
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await card.getByRole("button", { name: "Copy reply" }).click();
    await expect(card.getByText("Copied. Paste it in the thread and post it yourself.")).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(`Disclosure: I'm the founder of ${PRODUCT}.`);

    // The populated page has no serious or critical accessibility violations.
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

    if (process.env.E2E_SCREENSHOTS) {
      await page.screenshot({ path: path.join(ROOT, "docs/screenshots/T21-conversations-desktop.png"), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(ROOT, "docs/screenshots/T21-conversations-mobile.png"), fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
    }

    // The owner posted it by hand: record that. Skip the low-intent one.
    await card.getByRole("button", { name: /^Mark replied: Is there an invoicing app/ }).click();
    await expect(nav.getByRole("link", { name: "Replied (1)" })).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.getByRole("button", { name: "Skip: Late invoices are killing my cash flow" }).click();
    await expect(nav.getByRole("link", { name: "Skipped (1)" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "New (2)" })).toBeVisible();

    await nav.getByRole("link", { name: "Replied (1)" }).click();
    await expect(page).toHaveURL(/status=replied$/);
    const replied = page.getByRole("region", { name: "Threads" }).getByRole("article");
    await expect(replied).toHaveCount(1);
    await expect(replied.first()).toContainText("Is there an invoicing app that chases late clients for me?");
    await replied.first().getByRole("button", { name: /^Move to new:/ }).click();
    await expect(nav.getByRole("link", { name: "Replied (0)" })).toBeVisible();
    await expect(page.getByText("No replied threads.")).toBeVisible();
  });
});
