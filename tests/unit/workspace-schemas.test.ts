import { describe, expect, it } from "vitest";
import { pickActiveWorkspace } from "@/lib/workspaces/active";
import {
  accountSchema,
  brandSchema,
  centsToDecimal,
  CLAIMS_MAX,
  createWorkspaceSchema,
  invalid,
  productSchema,
  slugify,
  updateWorkspaceSchema,
} from "@/lib/workspaces/schemas";

const errorsOf = (r: { success: boolean; error?: Parameters<typeof invalid>[0] }) =>
  r.success ? {} : invalid(r.error!).fieldErrors;

describe("slugify", () => {
  it.each([
    ["Fake Co", "fake-co"],
    ["  Crème Brûlée Labs!! ", "creme-brulee-labs"],
    ["---", ""],
    ["日本", ""],
    ["a".repeat(80), "a".repeat(60)],
  ])("%s -> %s", (input, out) => {
    expect(slugify(input)).toBe(out);
  });
});

describe("createWorkspaceSchema", () => {
  it("trims the name and treats a blank slug as not given", () => {
    expect(createWorkspaceSchema.parse({ name: "  Fake Co ", slug: "  " })).toEqual({ name: "Fake Co" });
  });

  it("lowercases a given slug", () => {
    expect(createWorkspaceSchema.parse({ name: "X", slug: "Fake-Co" }).slug).toBe("fake-co");
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "   " }, "name"],
    [{ name: "x".repeat(121) }, "name"],
    [{ name: 42 }, "name"],
    [{}, "name"],
    [{ name: "ok", slug: "-leading" }, "slug"],
    [{ name: "ok", slug: "has space" }, "slug"],
    [{ name: "ok", slug: "../etc" }, "slug"],
    [{ name: "ok", slug: "x".repeat(61) }, "slug"],
    [{ name: "ok", extra: 1 }, "_form"],
  ])("rejects %j (%s)", (input, field) => {
    const r = createWorkspaceSchema.safeParse(input);
    expect(r.success).toBe(false);
    expect(Object.keys(errorsOf(r))).toContain(field);
  });
});

describe("updateWorkspaceSchema (money in integer cents)", () => {
  it.each([
    ["500", 50_000],
    ["500.5", 50_050],
    ["500.05", 50_005],
    ["1,250.00", 125_000],
    [" 0 ", 0],
    [19.99, 1_999],
    ["10000000", 1_000_000_000],
  ])("parses %j to %i cents", (input, cents) => {
    const r = updateWorkspaceSchema.parse({ name: "W", monthlyBudgetCents: input, currency: "USD" });
    expect(r.monthlyBudgetCents).toBe(cents);
    expect(Number.isInteger(r.monthlyBudgetCents)).toBe(true);
  });

  it.each(["-1", "1.234", "abc", "", "1e3", "10000000.01", "123456789", Number.NaN, Infinity, null])(
    "rejects budget %j",
    (input) => {
      const r = updateWorkspaceSchema.safeParse({ name: "W", monthlyBudgetCents: input, currency: "USD" });
      expect(errorsOf(r)).toHaveProperty("monthlyBudgetCents");
    },
  );

  it("only accepts listed currency codes", () => {
    for (const currency of ["usd", "XXX", "", "US"]) {
      const r = updateWorkspaceSchema.safeParse({ name: "W", monthlyBudgetCents: "1", currency });
      expect(errorsOf(r)).toHaveProperty("currency");
    }
  });

  it("formats cents back for the form", () => {
    expect(centsToDecimal(0)).toBe("0.00");
    expect(centsToDecimal(50_005)).toBe("500.05");
    expect(centsToDecimal(1_000_000_000)).toBe("10000000.00");
  });
});

describe("brandSchema", () => {
  const base = { name: "Fake Co", voice: "", audience: "", mascotNotes: "", approvedClaims: "", bannedClaims: "" };

  it("splits claims one per line, trims, drops blanks and case-insensitive duplicates", () => {
    const r = brandSchema.parse({
      ...base,
      voice: "  dry  ",
      approvedClaims: "Free for up to 5 clients\r\n\n  Sends reminders  \nfree FOR up to 5   clients\n",
      bannedClaims: ["Guaranteed results", " ", "guaranteed results"],
    });
    expect(r.voice).toBe("dry");
    expect(r.approvedClaims).toEqual(["Free for up to 5 clients", "Sends reminders"]);
    expect(r.bannedClaims).toEqual(["Guaranteed results"]);
  });

  it("defaults the optional text fields", () => {
    expect(brandSchema.parse({ name: "B" })).toEqual({
      name: "B",
      voice: "",
      audience: "",
      mascotNotes: "",
      approvedClaims: [],
      bannedClaims: [],
    });
  });

  it("rejects a claim that is both approved and banned (case-insensitive)", () => {
    const r = brandSchema.safeParse({ ...base, approvedClaims: "Fast setup\nCheap", bannedClaims: "cheap" });
    expect(errorsOf(r).bannedClaims?.[0]).toMatch(/both approved and banned: "Cheap"/);
  });

  it.each([
    [{ ...base, name: "" }, "name"],
    [{ ...base, voice: "x".repeat(2001) }, "voice"],
    [{ ...base, audience: "x".repeat(2001) }, "audience"],
    [{ ...base, mascotNotes: "x".repeat(2001) }, "mascotNotes"],
    [{ ...base, approvedClaims: "x".repeat(281) }, "approvedClaims"],
    [{ ...base, bannedClaims: Array.from({ length: CLAIMS_MAX + 1 }, (_, i) => `claim ${i}`) }, "bannedClaims"],
    [{ ...base, approvedClaims: [1, 2] }, "approvedClaims"],
    [{ ...base, approvedClaims: { a: 1 } }, "approvedClaims"],
    [{ ...base, workspaceId: "x" }, "_form"],
  ])("rejects %#: %s", (input, field) => {
    expect(Object.keys(errorsOf(brandSchema.safeParse(input)))).toContain(field);
  });
});

describe("productSchema", () => {
  it("accepts name + wedge + http(s) url and treats a blank url as none", () => {
    expect(productSchema.parse({ name: " Invoicer ", wedge: " Chases invoices ", url: "https://fake.example.com/x" })).toEqual({
      name: "Invoicer",
      wedge: "Chases invoices",
      url: "https://fake.example.com/x",
    });
    expect(productSchema.parse({ name: "P", wedge: "", url: "  " }).url).toBeUndefined();
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://example.com",
    "example.com",
    "https://user:pass@example.com",
    "//example.com",
    `https://example.com/${"x".repeat(2050)}`,
  ])("rejects url %s", (url) => {
    expect(errorsOf(productSchema.safeParse({ name: "P", wedge: "", url }))).toHaveProperty("url");
  });

  it("requires a name and caps the wedge", () => {
    expect(errorsOf(productSchema.safeParse({ name: "", wedge: "" }))).toHaveProperty("name");
    expect(errorsOf(productSchema.safeParse({ name: "P", wedge: "x".repeat(501) }))).toHaveProperty("wedge");
  });
});

describe("accountSchema (brand-owned handles only)", () => {
  it.each([
    ["@FakeCo.Demo", "@fakeco.demo"],
    ["fake_co", "@fake_co"],
    ["  @fake-co ", "@fake-co"],
  ])("normalizes %s to %s", (input, out) => {
    expect(accountSchema.parse({ platform: "tiktok", handle: input, ownedByBrand: "on" }).handle).toBe(out);
  });

  it("requires the owner to confirm the brand owns the account (SPEC security 3)", () => {
    for (const ownedByBrand of [undefined, false, "off", "", "yes"]) {
      const r = accountSchema.safeParse({ platform: "tiktok", handle: "fakeco", ownedByBrand });
      expect(errorsOf(r).ownedByBrand?.[0]).toMatch(/brand owns/);
    }
    expect(accountSchema.parse({ platform: "x", handle: "fakeco", ownedByBrand: true }).ownedByBrand).toBe(true);
  });

  it.each(["", "@", "https://tiktok.com/@fakeco", "fake co", "fake/co", "x".repeat(101), "<script>"])(
    "rejects handle %j",
    (handle) => {
      expect(errorsOf(accountSchema.safeParse({ platform: "tiktok", handle, ownedByBrand: true }))).toHaveProperty(
        "handle",
      );
    },
  );

  it("only accepts platforms a brand posts from (no review sites or app stores)", () => {
    for (const platform of ["g2", "trustpilot", "app_store", "web", "other", "myspace", ""]) {
      expect(errorsOf(accountSchema.safeParse({ platform, handle: "fakeco", ownedByBrand: true }))).toHaveProperty(
        "platform",
      );
    }
  });
});

describe("pickActiveWorkspace", () => {
  const list = [
    { id: "a", slug: "alpha", name: "Alpha", role: "owner" as const },
    { id: "b", slug: "beta", name: "Beta", role: "viewer" as const },
  ];

  it("uses the cookie when it names a workspace the user belongs to", () => {
    expect(pickActiveWorkspace(list, "b")?.id).toBe("b");
  });

  it("falls back to the first membership for unknown or missing cookies", () => {
    expect(pickActiveWorkspace(list, "someone-elses-id")?.id).toBe("a");
    expect(pickActiveWorkspace(list, undefined)?.id).toBe("a");
  });

  it("returns null without memberships", () => {
    expect(pickActiveWorkspace([], "a")).toBeNull();
  });
});
