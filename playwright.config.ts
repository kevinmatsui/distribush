import { defineConfig, devices } from "@playwright/test";
import { OWNER_STATE_PATH } from "./e2e/fixtures";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  // Seeds a test-only DB session for the e2e owner (see e2e/global-setup.ts); specs opt out where needed.
  globalSetup: "./e2e/global-setup.ts",
  use: { baseURL, trace: "retain-on-failure", storageState: OWNER_STATE_PATH },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // CI runs the production build; locally a dev server is fine.
    command: process.env.CI ? `pnpm build && pnpm start -p ${PORT}` : `pnpm dev -p ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    // Enables the /e2e-test/* routes (error and loading states). Test servers only, never production.
    env: { E2E_TEST_ROUTES: "1" },
  },
});
