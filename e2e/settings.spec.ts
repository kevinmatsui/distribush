import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { E2E_WORKSPACE } from "./fixtures";

/**
 * T05: create/edit a workspace, its brand profile, products and owned accounts through the UI.
 * Each test creates its own workspace (named "Zz ..." so it sorts after the shared e2e workspace and never
 * becomes another test's default), so tests stay independent under fullyParallel.
 */
async function createWorkspace(page: Page) {
  const name = `Zz E2E T05 ${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/new");
  await expect(page.getByRole("heading", { level: 1, name: "New workspace" })).toBeVisible();
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText(`${name}: workspace, brand, products and owned accounts.`)).toBeVisible();
  return name;
}

const section = (page: Page, name: string) => page.getByRole("region", { name });

test.describe("settings", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("create a workspace, rename it and set the budget", async ({ page }) => {
    const name = await createWorkspace(page);
    // The switcher shows the new workspace as active.
    const switcher = page.locator("aside").getByLabel("Workspace");
    await expect(switcher.locator("option:checked")).toHaveText(name);

    const ws = section(page, "Workspace");
    await ws.getByLabel("Workspace name").fill(`${name} renamed`);
    await ws.getByLabel("Monthly budget").fill("not money");
    await ws.getByRole("button", { name: "Save workspace" }).click();
    await expect(ws.getByRole("alert")).toHaveText("Please fix the highlighted fields.");
    await expect(ws.getByLabel("Monthly budget")).toHaveAttribute("aria-invalid", "true");
    await expect(ws.getByLabel("Monthly budget")).toHaveValue("not money");

    await ws.getByLabel("Monthly budget").fill("1,250.5");
    await ws.getByLabel("Currency").selectOption("EUR");
    await ws.getByRole("button", { name: "Save workspace" }).click();
    await expect(ws.getByRole("status")).toHaveText("Workspace saved.");

    await page.reload();
    await expect(section(page, "Workspace").getByLabel("Workspace name")).toHaveValue(`${name} renamed`);
    await expect(section(page, "Workspace").getByLabel("Monthly budget")).toHaveValue("1250.50");
    await expect(section(page, "Workspace").getByLabel("Currency")).toHaveValue("EUR");
  });

  test("edit the brand profile with approved and banned claims", async ({ page }) => {
    await createWorkspace(page);
    const brand = section(page, "Brand profile");
    await brand.getByLabel("Voice").fill("Plain-spoken, a little dry");
    await brand.getByLabel("Audience").fill("Freelancers who hate invoicing");
    await brand.getByLabel("Mascot notes").fill("Paperclip, always labeled as animated");
    await brand.getByLabel("Approved claims").fill("Free for up to 5 clients\nSends reminders automatically");
    await brand.getByLabel("Banned claims").fill("free for up to 5 clients");
    await brand.getByRole("button", { name: "Save brand" }).click();
    await expect(brand.getByText(/can't be both approved and banned/)).toBeVisible();
    await expect(brand.getByLabel("Voice")).toHaveValue("Plain-spoken, a little dry");

    await brand.getByLabel("Banned claims").fill("Guaranteed to get you paid\n\n  Used by 1 million freelancers ");
    await brand.getByRole("button", { name: "Save brand" }).click();
    await expect(brand.getByRole("status")).toHaveText("Brand profile saved.");

    await page.reload();
    const after = section(page, "Brand profile");
    await expect(after.getByLabel("Voice")).toHaveValue("Plain-spoken, a little dry");
    await expect(after.getByLabel("Audience")).toHaveValue("Freelancers who hate invoicing");
    await expect(after.getByLabel("Mascot notes")).toHaveValue("Paperclip, always labeled as animated");
    await expect(after.getByLabel("Approved claims")).toHaveValue("Free for up to 5 clients\nSends reminders automatically");
    await expect(after.getByLabel("Banned claims")).toHaveValue("Guaranteed to get you paid\nUsed by 1 million freelancers");
  });

  test("add, edit and delete a product", async ({ page }) => {
    await createWorkspace(page);
    const products = section(page, "Products");
    const add = products.getByRole("form", { name: "Add a product" });
    await add.getByLabel("Product name").fill("Fake Invoicer");
    await add.getByLabel("Wedge").fill("Chases late invoices so you don't have to");
    await add.getByLabel("URL (optional)").fill("javascript:alert(1)");
    await add.getByRole("button", { name: "Add product" }).click();
    await expect(add.getByText("Enter a full http(s) URL")).toBeVisible();

    await add.getByLabel("URL (optional)").fill("https://fake-invoicer.example.com");
    await add.getByRole("button", { name: "Add product" }).click();
    const row = products.getByRole("form", { name: "Product: Fake Invoicer" });
    await expect(row.getByLabel("Product name")).toHaveValue("Fake Invoicer");
    await expect(row.getByLabel("URL (optional)")).toHaveValue("https://fake-invoicer.example.com");
    // The add form is cleared for the next product.
    await expect(add.getByLabel("Product name")).toHaveValue("");

    await row.getByLabel("Wedge").fill("Auto reminders for late invoices");
    await row.getByRole("button", { name: "Save product" }).click();
    await expect(row.getByRole("status")).toHaveText("Product saved.");
    await page.reload();
    await expect(
      section(page, "Products").getByRole("form", { name: "Product: Fake Invoicer" }).getByLabel("Wedge"),
    ).toHaveValue("Auto reminders for late invoices");

    await section(page, "Products").getByRole("button", { name: "Delete product Fake Invoicer" }).click();
    await expect(section(page, "Products").getByText("No products yet.")).toBeVisible();
  });

  test("add, edit and delete an owned account (ownership must be confirmed)", async ({ page }) => {
    await createWorkspace(page);
    const accounts = section(page, "Owned accounts");
    const add = accounts.getByRole("form", { name: "Add an owned account" });
    await add.getByLabel("Platform").selectOption("tiktok");
    await add.getByLabel("Handle").fill("@FakeCo.Demo");
    await add.getByRole("button", { name: "Add account" }).click();
    await expect(add.getByText("Confirm the brand owns and operates this account")).toBeVisible();

    await add.getByLabel(/The brand owns and operates this account/).check();
    await add.getByRole("button", { name: "Add account" }).click();
    await expect(accounts.getByText("@fakeco.demo")).toBeVisible();

    // Duplicate (any casing) is a field error.
    await add.getByLabel("Platform").selectOption("tiktok");
    await add.getByLabel("Handle").fill("FAKECO.DEMO");
    await add.getByLabel(/The brand owns and operates this account/).check();
    await add.getByRole("button", { name: "Add account" }).click();
    await expect(add.getByText("This handle is already added for that platform")).toBeVisible();

    // Edit: switch platform and handle.
    await accounts.getByText("@fakeco.demo").click();
    const edit = accounts.getByRole("form", { name: "Account: TikTok @fakeco.demo" });
    await edit.getByLabel("Platform").selectOption("instagram");
    await edit.getByLabel("Handle").fill("fakeco.gram");
    await edit.getByLabel(/The brand owns and operates this account/).check();
    await edit.getByRole("button", { name: "Save account" }).click();
    await expect(accounts.getByText("@fakeco.gram")).toBeVisible();

    await accounts.getByRole("button", { name: "Delete account Instagram @fakeco.gram" }).click();
    await expect(accounts.getByText("No accounts yet.")).toBeVisible();
  });

  test("switch between workspaces", async ({ page }) => {
    const name = await createWorkspace(page);
    const sidebar = page.locator("aside");
    await sidebar.getByLabel("Workspace").selectOption({ label: E2E_WORKSPACE.name });
    await sidebar.getByRole("button", { name: "Switch" }).click();
    await expect(page.getByText(`${E2E_WORKSPACE.name}: workspace, brand, products and owned accounts.`)).toBeVisible();

    await sidebar.getByLabel("Workspace").selectOption({ label: name });
    await sidebar.getByRole("button", { name: "Switch" }).click();
    await expect(page.getByText(`${name}: workspace, brand, products and owned accounts.`)).toBeVisible();
  });
});
