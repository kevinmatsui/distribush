import { expect, type Page, test } from "@playwright/test";
import { E2E_NOT_ALLOWED_EMAIL, E2E_SIGNIN_EMAIL, MAILPIT_URL } from "./fixtures";

/**
 * Real magic-link sign-in through SMTP, read back from Mailpit's API.
 * CI always runs this (Mailpit service on :1025/:8025). Locally it skips only when Mailpit is unreachable.
 */
test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] } });

type MailpitSummary = { ID: string; To: { Address: string }[] };

async function mailpit<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${MAILPIT_URL}/api/v1${path}`, init);
  if (!res.ok) throw new Error(`Mailpit ${path} -> ${res.status}`);
  return (res.headers.get("content-type") ?? "").includes("json") ? ((await res.json()) as T) : (undefined as T);
}

async function messagesTo(address: string): Promise<MailpitSummary[]> {
  const { messages } = await mailpit<{ messages: MailpitSummary[] }>("/messages?limit=200");
  return messages.filter((m) => m.To.some((t) => t.Address.toLowerCase() === address));
}

async function requestLink(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page).toHaveURL(/\/verify-request$/);
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
}

test.beforeAll(async () => {
  const reachable = await fetch(`${MAILPIT_URL}/api/v1/info`)
    .then((r) => r.ok)
    .catch(() => false);
  test.skip(!reachable && !process.env.CI, `Mailpit not reachable at ${MAILPIT_URL} (runs in CI)`);
  if (reachable) await mailpit("/messages", { method: "DELETE" });
});

test("an allowlisted email signs in with a one-time magic link", async ({ page, baseURL, browser }) => {
  // Mixed case + padding: the address is normalized before the allowlist check.
  await requestLink(page, `  ${E2E_SIGNIN_EMAIL.toUpperCase()} `);

  let id: string | undefined;
  await expect
    .poll(async () => (id = (await messagesTo(E2E_SIGNIN_EMAIL))[0]?.ID), { timeout: 15_000 })
    .toBeTruthy();
  const { Text } = await mailpit<{ Text: string }>(`/message/${id}`);
  const link = Text.match(/https?:\/\/\S+\/api\/auth\/callback\/nodemailer\?\S+/)?.[0];
  expect(link, "magic link in email").toBeTruthy();
  expect(new URL(link!).origin).toBe(new URL(baseURL!).origin);

  await page.goto(link!);
  await expect(page).toHaveURL(new URL("/", baseURL).href);
  const cookies = await page.context().cookies();
  expect(cookies.some((c) => c.name.endsWith("authjs.session-token") && c.httpOnly)).toBe(true);
  // Signed in (not 401), but not a member of any workspace yet (404).
  expect((await page.request.get("/api/workspaces/e2e-workspace")).status()).toBe(404);

  // The link is single-use.
  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const again = await other.newPage();
  await again.goto(link!);
  await expect(again).toHaveURL(/\/sign-in\?error=Verification/);
  await other.close();
});

test("a non-allowlisted email gets the same response and no email", async ({ page }) => {
  await requestLink(page, E2E_NOT_ALLOWED_EMAIL);
  // Give a would-be email ample time to arrive, then prove none did.
  await page.waitForTimeout(2_000);
  expect(await messagesTo(E2E_NOT_ALLOWED_EMAIL)).toHaveLength(0);
});
