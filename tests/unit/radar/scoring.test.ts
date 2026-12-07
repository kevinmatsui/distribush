import { describe, expect, it } from "vitest";
import {
  buildBaselines,
  formatWeekScore,
  isRising,
  median,
  performanceIndex,
  type RadarSignal,
  readEngagement,
  relativePerformance,
  relativeRatio,
  SCORING,
  scoreFormats,
  weekOverWeekGrowth,
} from "@/lib/radar/scoring";
import { isoWeek, isoWeekStart } from "@/lib/radar/weeks";

let seq = 0;
function sig(p: Partial<RadarSignal> & { week?: string }): RadarSignal {
  const at = p.at ?? new Date(isoWeekStart(p.week ?? "2026-W49").getTime() + 36e5 * 30);
  return {
    id: p.id ?? `s${++seq}`,
    platform: p.platform ?? "tiktok",
    author: p.author === undefined ? null : p.author,
    metrics: p.metrics === undefined ? {} : p.metrics,
    at,
    formatId: p.formatId === undefined ? null : p.formatId,
  };
}

describe("readEngagement", () => {
  it("sums likes, comments and shares into interactions", () => {
    expect(readEngagement({ views: 1000, likes: 50, comments: 5, shares: 2 })).toEqual({ views: 1000, interactions: 57 });
  });

  it("uses whichever interaction metrics exist", () => {
    expect(readEngagement({ likes: 10 })).toEqual({ interactions: 10 });
    expect(readEngagement({ views: 10 })).toEqual({ views: 10 });
  });

  it("ignores missing, negative, non-finite and non-numeric values", () => {
    expect(readEngagement({})).toEqual({});
    expect(readEngagement(null)).toEqual({});
    expect(readEngagement(undefined)).toEqual({});
    expect(readEngagement({ views: -1, likes: Number.NaN, comments: Infinity, shares: "7" })).toEqual({});
  });

  it("keeps zeros (a real zero is data, not missing)", () => {
    expect(readEngagement({ views: 0, likes: 0 })).toEqual({ views: 0, interactions: 0 });
  });
});

describe("median", () => {
  it("handles odd, even and empty inputs without mutating", () => {
    const xs = [5, 1, 3];
    expect(median(xs)).toBe(3);
    expect(xs).toEqual([5, 1, 3]);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});

describe("relativeRatio", () => {
  it("is 1 at the baseline", () => {
    expect(relativeRatio(100, 100)).toBe(1);
  });

  it("stays finite with a zero baseline", () => {
    expect(relativeRatio(0, 0)).toBe(1);
    expect(relativeRatio(4, 0)).toBe(5);
    expect(Number.isFinite(relativeRatio(1e9, 0))).toBe(true);
  });

  it("is clamped both ways", () => {
    expect(relativeRatio(1e9, 0)).toBe(SCORING.maxRatio);
    expect(relativeRatio(0, 1e9)).toBe(1 / SCORING.maxRatio);
  });
});

describe("relativePerformance (account vs platform baseline)", () => {
  it("uses the account baseline when the account has enough samples", () => {
    const own = [100, 100, 100].map((views) => sig({ author: "@Creator", metrics: { views } }));
    const others = [10_000, 10_000].map((views) => sig({ author: "big", metrics: { views } }));
    const b = buildBaselines([...own, ...others]);
    const target = sig({ author: "creator", metrics: { views: 1000 } }); // @ and case are normalised
    const r = relativePerformance(target, b);
    expect(r.basis).toEqual({ views: "account" });
    expect(r.ratio).toBeCloseTo(1001 / 101, 10);
  });

  it("falls back to the platform baseline for a small or unknown account", () => {
    const platform = [100, 200, 300].map((views) => sig({ author: "a", metrics: { views } }));
    const b = buildBaselines(platform);
    const fewSamples = relativePerformance(sig({ author: "new", metrics: { views: 400 } }), b);
    expect(fewSamples.basis).toEqual({ views: "platform" });
    expect(fewSamples.ratio).toBeCloseTo(401 / 201, 10);
    const anonymous = relativePerformance(sig({ author: null, metrics: { views: 400 } }), b);
    expect(anonymous.basis).toEqual({ views: "platform" });
  });

  it("keeps baselines per platform", () => {
    const b = buildBaselines([
      sig({ platform: "tiktok", metrics: { views: 10_000 } }),
      sig({ platform: "youtube", metrics: { views: 100 } }),
    ]);
    expect(relativePerformance(sig({ platform: "youtube", metrics: { views: 100 } }), b).ratio).toBe(1);
    expect(relativePerformance(sig({ platform: "instagram", metrics: { views: 100 } }), b).ratio).toBeNull();
  });

  it("combines views and interactions as a geometric mean", () => {
    const b = buildBaselines([sig({ metrics: { views: 99, likes: 9 } })]);
    const r = relativePerformance(sig({ metrics: { views: 399, likes: 0 } }), b);
    // views ratio 400/100 = 4, interactions ratio 1/10 = 0.1 -> sqrt(0.4)
    expect(r.ratio).toBeCloseTo(Math.sqrt(0.4), 10);
  });

  it("uses only the metrics a signal has; none -> null", () => {
    const b = buildBaselines([sig({ metrics: { views: 99, likes: 9 } })]);
    expect(relativePerformance(sig({ metrics: { likes: 19 } }), b).ratio).toBeCloseTo(2, 10);
    expect(relativePerformance(sig({ metrics: {} }), b)).toEqual({ ratio: null, basis: {} });
  });

  it("handles a zero baseline (every post on the platform had 0 likes)", () => {
    const b = buildBaselines([0, 0, 0].map((likes) => sig({ metrics: { likes } })));
    expect(relativePerformance(sig({ metrics: { likes: 9 } }), b).ratio).toBe(10);
    expect(relativePerformance(sig({ metrics: { likes: 0 } }), b).ratio).toBe(1);
  });

  it("picks the account baseline per metric", () => {
    // The account has 3 view samples but only 1 likes sample: views vs account, likes vs platform.
    const acct = [sig({ author: "a", metrics: { views: 10, likes: 1 } }), sig({ author: "a", metrics: { views: 10 } }), sig({ author: "a", metrics: { views: 10 } })];
    const b = buildBaselines([...acct, sig({ author: "z", metrics: { likes: 1 } })]);
    expect(relativePerformance(sig({ author: "a", metrics: { views: 10, likes: 1 } }), b).basis).toEqual({
      views: "account",
      interactions: "platform",
    });
  });
});

describe("performanceIndex", () => {
  it("is 1 with no scored signals", () => {
    expect(performanceIndex([])).toBe(1);
  });

  it("shrinks small samples toward 1", () => {
    const one = performanceIndex([8]);
    expect(one).toBeCloseTo(2, 10); // exp(ln 8 / 3)
    const many = performanceIndex(Array(48).fill(8));
    expect(many).toBeGreaterThan(one);
    expect(many).toBeLessThan(8);
    expect(many).toBeCloseTo(8 ** (48 / 50), 8);
  });

  it("is symmetric for under-performers", () => {
    expect(performanceIndex([1 / 8])).toBeCloseTo(0.5, 10);
  });
});

describe("weekOverWeekGrowth", () => {
  it("is the relative change in activity", () => {
    expect(weekOverWeekGrowth(30, 10)).toBe(2);
    expect(weekOverWeekGrowth(5, 10)).toBe(-0.5);
    expect(weekOverWeekGrowth(10, 10)).toBe(0);
  });

  it("is null without a prior week", () => {
    expect(weekOverWeekGrowth(10, null)).toBeNull();
    expect(weekOverWeekGrowth(10, undefined)).toBeNull();
    expect(weekOverWeekGrowth(10, 0)).toBeNull();
    expect(weekOverWeekGrowth(10, Number.NaN)).toBeNull();
  });
});

describe("formatWeekScore", () => {
  it("multiplies performance by a bounded growth factor", () => {
    expect(formatWeekScore(2, 0)).toBe(2);
    expect(formatWeekScore(2, null)).toBe(2);
    expect(formatWeekScore(2, 1)).toBe(3);
    expect(formatWeekScore(2, -1)).toBe(1);
    expect(formatWeekScore(2, 100)).toBe(formatWeekScore(2, SCORING.maxGrowth));
    expect(formatWeekScore(2, -5)).toBe(formatWeekScore(2, SCORING.minGrowth));
  });
});

describe("isRising", () => {
  it("needs positive growth, or for new formats at least baseline performance", () => {
    expect(isRising({ growth: 0.1, perf: 0.5 })).toBe(true);
    expect(isRising({ growth: 0, perf: 3 })).toBe(false);
    expect(isRising({ growth: -0.2, perf: 3 })).toBe(false);
    expect(isRising({ growth: null, perf: 1 })).toBe(true);
    expect(isRising({ growth: null, perf: 0.9 })).toBe(false);
  });
});

describe("scoreFormats", () => {
  const weeks = ["2026-W47", "2026-W48", "2026-W49"];

  it("scores a growing format above a flat one with equal performance", () => {
    const base = Array.from({ length: 6 }, () => sig({ week: "2026-W47", metrics: { views: 100 } }));
    const s = [
      ...base,
      // F: 1 signal in W48, 3 in W49, all at baseline.
      sig({ week: "2026-W48", formatId: "F", metrics: { views: 100 } }),
      ...[1, 2, 3].map(() => sig({ week: "2026-W49", formatId: "F", metrics: { views: 100 } })),
      // G: 2 and 2.
      ...[1, 2].map(() => sig({ week: "2026-W48", formatId: "G", metrics: { views: 100 } })),
      ...[1, 2].map(() => sig({ week: "2026-W49", formatId: "G", metrics: { views: 100 } })),
    ];
    const cards = scoreFormats(s, weeks, isoWeek);
    const f = cards.get("F")!;
    const g = cards.get("G")!;
    expect(f.current).toMatchObject({ week: "2026-W49", n: 3, scored: 3, perf: 1, growth: 2, score: 2 });
    expect(g.current).toMatchObject({ n: 2, perf: 1, growth: 0, score: 1 });
    expect(f.rising).toBe(true);
    expect(g.rising).toBe(false);
    expect(f.weekly.map((w) => w.week)).toEqual(["2026-W48", "2026-W49"]);
    expect(f.weekly[0]!.growth).toBeNull(); // no W47 signals
  });

  it("computes growth on activity (count x performance), not count alone", () => {
    // Baseline of 100 views; F has 1 post per week, at baseline in W48 and at ~8x in W49.
    const base = Array.from({ length: 9 }, () => sig({ week: "2026-W47", metrics: { views: 99 } }));
    const s = [
      ...base,
      sig({ week: "2026-W48", formatId: "F", metrics: { views: 99 } }),
      sig({ week: "2026-W49", formatId: "F", metrics: { views: 799 } }),
    ];
    const f = scoreFormats(s, weeks, isoWeek).get("F")!;
    expect(f.weekly[0]).toMatchObject({ perf: 1, growth: null });
    expect(f.current!.perf).toBeCloseTo(2, 3); // exp(ln 8 / 3)
    expect(f.current!.growth).toBeCloseTo(1, 3);
    expect(f.current!.score).toBeCloseTo(3, 3);
  });

  it("treats a week gap as no prior week", () => {
    const s = [
      sig({ week: "2026-W47", formatId: "F", metrics: { views: 100 } }),
      sig({ week: "2026-W49", formatId: "F", metrics: { views: 100 } }),
    ];
    const f = scoreFormats(s, weeks, isoWeek).get("F")!;
    expect(f.weekly.map((w) => [w.week, w.growth])).toEqual([
      ["2026-W47", null],
      ["2026-W49", null],
    ]);
  });

  it("has no current entry when the format went quiet in the target week", () => {
    const f = scoreFormats([sig({ week: "2026-W48", formatId: "F", metrics: { views: 1 } })], weeks, isoWeek).get("F")!;
    expect(f.current).toBeNull();
    expect(f.rising).toBe(false);
    expect(f.weekly).toHaveLength(1);
  });

  it("counts signals with missing metrics in volume but not performance", () => {
    const s = [
      sig({ week: "2026-W49", formatId: "F", metrics: {} }),
      sig({ week: "2026-W49", formatId: "F", metrics: { views: "n/a" } as never }),
    ];
    const f = scoreFormats(s, weeks, isoWeek).get("F")!;
    expect(f.current).toMatchObject({ n: 2, scored: 0, perf: 1, growth: null, score: 1 });
    expect(f.rising).toBe(true); // new and not below baseline
  });

  it("ignores unclustered signals and signals outside the window, but uses all for baselines", () => {
    const s = [
      sig({ week: "2026-W49", formatId: null, metrics: { views: 0 } }),
      sig({ week: "2026-W49", formatId: null, metrics: { views: 0 } }),
      sig({ week: "2026-W40", formatId: "F", metrics: { views: 0 } }),
      sig({ week: "2026-W49", formatId: "F", metrics: { views: 9 } }),
    ];
    const cards = scoreFormats(s, weeks, isoWeek);
    expect([...cards.keys()]).toEqual(["F"]);
    const f = cards.get("F")!;
    expect(f.weekly).toHaveLength(1);
    // Platform median views = median(0, 0, 0, 9) = 0 -> ratio 10 -> perf exp(ln 10 / 3)
    expect(f.current!.perf).toBeCloseTo(10 ** (1 / 3), 3);
  });

  it("picks examples by relative performance, target week first", () => {
    const s = [
      sig({ id: "old-great", week: "2026-W48", formatId: "F", metrics: { views: 10_000 } }),
      sig({ id: "new-ok", week: "2026-W49", formatId: "F", metrics: { views: 100 } }),
      sig({ id: "new-best", week: "2026-W49", formatId: "F", metrics: { views: 1000 } }),
      sig({ id: "new-nometrics", week: "2026-W49", formatId: "F", metrics: {} }),
    ];
    expect(scoreFormats(s, weeks, isoWeek).get("F")!.exampleSignalIds).toEqual(["new-best", "new-ok", "new-nometrics", "old-great"]);
  });

  it("caps examples", () => {
    const s = Array.from({ length: 9 }, (_, i) => sig({ week: "2026-W49", formatId: "F", metrics: { views: i } }));
    expect(scoreFormats(s, weeks, isoWeek).get("F")!.exampleSignalIds).toHaveLength(SCORING.maxExamples);
  });

  it("returns nothing for no signals", () => {
    expect(scoreFormats([], weeks, isoWeek).size).toBe(0);
  });
});
