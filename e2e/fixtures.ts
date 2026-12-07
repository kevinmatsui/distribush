import path from "node:path";

/**
 * Fixed, clearly fake e2e identities. The server under test must have the first two in ALLOWED_EMAILS
 * (see .github/workflows/ci.yml); the third must NOT be allowlisted.
 */
export const E2E_OWNER_EMAIL = "e2e-owner@example.com";
export const E2E_SIGNIN_EMAIL = "e2e-signin@example.com";
export const E2E_NOT_ALLOWED_EMAIL = "e2e-not-allowed@example.com";

export const E2E_WORKSPACE = { slug: "e2e-workspace", name: "E2E Workspace (fake)" } as const;

/** Playwright storage state holding the seeded owner session (gitignored). */
export const OWNER_STATE_PATH = path.join(__dirname, ".auth", "owner.json");

export const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://localhost:8025";
