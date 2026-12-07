import { describe, expect, it } from "vitest";
import { findNavItem, isActivePath, navItems } from "@/lib/nav/items";

describe("nav items", () => {
  it("follow the weekly loop order from the SPEC", () => {
    expect(navItems.map((i) => i.label)).toEqual([
      "Radar",
      "Factory",
      "Approvals",
      "Calendar",
      "Results",
      "Amplify",
      "Attribution",
      "Settings",
    ]);
  });

  it("have unique hrefs", () => {
    expect(new Set(navItems.map((i) => i.href)).size).toBe(navItems.length);
  });

  it("findNavItem throws for unknown routes", () => {
    expect(findNavItem("/radar").label).toBe("Radar");
    expect(() => findNavItem("/nope")).toThrow();
  });
});

describe("isActivePath", () => {
  it("matches the page and nested pages", () => {
    expect(isActivePath("/radar", "/radar")).toBe(true);
    expect(isActivePath("/radar/formats/1", "/radar")).toBe(true);
  });

  it("does not match sibling routes that share a prefix", () => {
    expect(isActivePath("/radarx", "/radar")).toBe(false);
    expect(isActivePath("/results", "/radar")).toBe(false);
  });

  it("treats home as exact match only", () => {
    expect(isActivePath("/", "/")).toBe(true);
    expect(isActivePath("/radar", "/")).toBe(false);
  });
});
