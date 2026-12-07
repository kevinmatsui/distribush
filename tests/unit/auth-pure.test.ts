import { describe, expect, it } from "vitest";
import { isEmailAllowed, parseAllowlist } from "@/lib/auth/allowlist";
import { isPublicPath, safeCallbackPath } from "@/lib/auth/paths";
import { hasMinRole } from "@/lib/auth/roles";

describe("allowlist", () => {
  it("parses a comma-separated list, trimmed and lowercased, ignoring blanks", () => {
    expect([...parseAllowlist(" Owner@Example.com , ,second@example.com,")]).toEqual([
      "owner@example.com",
      "second@example.com",
    ]);
  });

  it("matches case-insensitively and ignores surrounding whitespace", () => {
    const raw = "Owner@Example.com";
    expect(isEmailAllowed("owner@example.com", raw)).toBe(true);
    expect(isEmailAllowed("  OWNER@EXAMPLE.COM ", raw)).toBe(true);
  });

  it("rejects anything not listed, empty input and an empty allowlist", () => {
    expect(isEmailAllowed("other@example.com", "owner@example.com")).toBe(false);
    expect(isEmailAllowed("owner@example.com.evil.test", "owner@example.com")).toBe(false);
    expect(isEmailAllowed("", "owner@example.com")).toBe(false);
    expect(isEmailAllowed(null, "owner@example.com")).toBe(false);
    expect(isEmailAllowed(undefined, "owner@example.com")).toBe(false);
    expect(isEmailAllowed("owner@example.com", "")).toBe(false);
  });
});

describe("roles", () => {
  it("orders viewer < editor < owner", () => {
    expect(hasMinRole("owner", "editor")).toBe(true);
    expect(hasMinRole("editor", "editor")).toBe(true);
    expect(hasMinRole("viewer", "editor")).toBe(false);
    expect(hasMinRole("editor", "owner")).toBe(false);
    expect(hasMinRole("viewer", "viewer")).toBe(true);
  });
});

describe("public paths (everything else is protected by default)", () => {
  it.each(["/api/health", "/api/auth/signin", "/api/auth/callback/nodemailer", "/sign-in", "/verify-request"])(
    "%s is public",
    (p) => expect(isPublicPath(p)).toBe(true),
  );

  it.each([
    "/",
    "/radar",
    "/settings",
    "/api/workspaces/abc",
    "/api/healthz",
    "/api/health/extra",
    "/api/auth",
    "/api/authx",
    "/sign-in-admin",
    "/verify-request/extra",
    "/_next/data/x.json",
  ])("%s is protected", (p) => expect(isPublicPath(p)).toBe(false));
});

describe("safeCallbackPath", () => {
  it("keeps same-origin relative paths", () => {
    expect(safeCallbackPath("/radar?x=1")).toBe("/radar?x=1");
  });

  it.each([null, undefined, "", "https://evil.test/", "//evil.test", "/\\evil.test", "javascript:alert(1)", "radar"])(
    "falls back to / for %s",
    (v) => expect(safeCallbackPath(v)).toBe("/"),
  );
});
