import { describe, expect, it } from "vitest";
import { isIsoWeek, isoWeek, isoWeekStart, lastCompleteWeek, shiftWeek, startOfIsoWeek, weeksEnding } from "@/lib/radar/weeks";

const d = (s: string) => new Date(s);

describe("ISO weeks (UTC)", () => {
  it("labels ordinary dates", () => {
    expect(isoWeek(d("2026-12-07T00:00:00Z"))).toBe("2026-W50"); // Monday
    expect(isoWeek(d("2026-12-06T23:59:59Z"))).toBe("2026-W49"); // Sunday
    expect(isoWeek(d("2026-06-15T12:00:00Z"))).toBe("2026-W25");
  });

  it("handles year boundaries", () => {
    // 2027-01-01 is a Friday: it belongs to 2026's last week (2026 has 53 weeks: Jan 1 2026 is a Thursday).
    expect(isoWeek(d("2027-01-01T00:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(d("2027-01-03T23:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(d("2027-01-04T00:00:00Z"))).toBe("2027-W01");
    // 2024-12-30 is a Monday: week 1 of 2025.
    expect(isoWeek(d("2024-12-30T00:00:00Z"))).toBe("2025-W01");
    expect(isoWeek(d("2026-01-01T00:00:00Z"))).toBe("2026-W01");
  });

  it("uses UTC, not the local time zone", () => {
    expect(isoWeek(d("2026-12-06T23:30:00-05:00"))).toBe("2026-W50"); // Monday 04:30 UTC
  });

  it("rejects invalid dates", () => {
    expect(() => isoWeek(new Date("nope"))).toThrow(RangeError);
  });

  it("round-trips week starts", () => {
    expect(isoWeekStart("2026-W50").toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(isoWeekStart("2025-W01").toISOString()).toBe("2024-12-30T00:00:00.000Z");
    expect(startOfIsoWeek(d("2026-12-13T23:59:59Z")).toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("validates week strings, including W53 only in 53-week years", () => {
    expect(isIsoWeek("2026-W53")).toBe(true);
    expect(isIsoWeek("2025-W53")).toBe(false);
    expect(isIsoWeek("2026-W00")).toBe(false);
    expect(isIsoWeek("2026-W5")).toBe(false);
    expect(isIsoWeek("2026W50")).toBe(false);
    expect(() => isoWeekStart("2025-W53")).toThrow(RangeError);
  });

  it("shifts across years", () => {
    expect(shiftWeek("2027-W01", -1)).toBe("2026-W53");
    expect(shiftWeek("2026-W53", 1)).toBe("2027-W01");
    expect(shiftWeek("2026-W50", -50)).toBe("2025-W52");
  });

  it("finds the last complete week", () => {
    expect(lastCompleteWeek(d("2026-12-07T06:00:00Z"))).toBe("2026-W49"); // Monday morning
    expect(lastCompleteWeek(d("2026-12-13T23:59:00Z"))).toBe("2026-W49"); // Sunday night
    expect(lastCompleteWeek(d("2027-01-04T00:00:00Z"))).toBe("2026-W53");
  });

  it("lists consecutive weeks oldest first", () => {
    expect(weeksEnding("2027-W01", 3)).toEqual(["2026-W52", "2026-W53", "2027-W01"]);
  });
});
