/**
 * Format radar scoring (T09). Pure functions, no DB or AI: unit-tested in tests/unit/radar/scoring.test.ts.
 *
 * 1. Engagement per signal: `views`, and `interactions` = likes + comments + shares (whichever are present).
 * 2. Baseline per metric: the median of that metric over the author's signals on the same platform when the
 *    account has at least `minAccountSamples` of them, else the median over the platform (all signals in the
 *    scoring window, the signal itself included).
 * 3. Relative performance of a signal = geometric mean over its available metrics of
 *    (value + k) / (baseline + k), clamped to [1/maxRatio, maxRatio]. The additive k keeps a zero baseline
 *    finite. 1.0 means "performed like a typical post from that account/platform". No usable metric -> null.
 * 4. Per format and ISO week: perf = exp(sum(ln ratio) / (scored + priorWeight)). The prior pulls small
 *    samples toward 1.0, so one lucky post doesn't top the radar.
 * 5. Activity = signals that week x perf. Week-over-week growth = activity / previous week's activity - 1;
 *    null when the format had no signals the previous week (new or returning format).
 * 6. Score = perf x (1 + clamp(growth, minGrowth, maxGrowth) / 2); a null growth counts as 0. The growth
 *    factor ranges 0.5 (activity vanished) .. 2.5 (activity quadrupled or more).
 * A format is rising in a week when growth > 0, or when it is new that week and performs at or above baseline.
 */

export const SCORING = {
  minAccountSamples: 3,
  smoothing: 1,
  maxRatio: 50,
  priorWeight: 2,
  minGrowth: -1,
  maxGrowth: 3,
  maxExamples: 5,
} as const;

export type MetricsLike = Record<string, unknown> | null | undefined;
export type Engagement = { views?: number; interactions?: number };
type MetricKey = keyof Engagement;
const METRIC_KEYS: readonly MetricKey[] = ["views", "interactions"];

export type RadarSignal = {
  id: string;
  platform: string;
  author: string | null;
  metrics: MetricsLike;
  /** posted_at, or captured_at when the post date is unknown. */
  at: Date;
  /** Null = not (yet) clustered into a format; still counts toward baselines. */
  formatId: string | null;
};

const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Read views and interactions from a metrics object. Missing, negative or non-numeric values are ignored. */
export function readEngagement(metrics: MetricsLike): Engagement {
  const m = metrics ?? {};
  const views = count(m.views);
  const parts = [count(m.likes), count(m.comments), count(m.shares)].filter((v): v is number => v !== undefined);
  const out: Engagement = {};
  if (views !== undefined) out.views = views;
  if (parts.length) out.interactions = parts.reduce((a, b) => a + b, 0);
  return out;
}

export function median(xs: readonly number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function accountKey(platform: string, author: string | null): string | null {
  const a = author?.trim().replace(/^@+/, "").toLowerCase();
  return a ? `${platform}\u0000${a}` : null;
}

export type Baseline = { [K in MetricKey]?: { median: number; samples: number } };
export type Baselines = { platform: Map<string, Baseline>; account: Map<string, Baseline> };

function toBaseline(values: Record<MetricKey, number[]>): Baseline {
  const b: Baseline = {};
  for (const k of METRIC_KEYS) {
    const med = median(values[k]);
    if (med !== undefined) b[k] = { median: med, samples: values[k].length };
  }
  return b;
}

export function buildBaselines(signals: readonly Pick<RadarSignal, "platform" | "author" | "metrics">[]): Baselines {
  const collect = (map: Map<string, Record<MetricKey, number[]>>, key: string, e: Engagement) => {
    let v = map.get(key);
    if (!v) map.set(key, (v = { views: [], interactions: [] }));
    for (const k of METRIC_KEYS) if (e[k] !== undefined) v[k].push(e[k]);
  };
  const platform = new Map<string, Record<MetricKey, number[]>>();
  const account = new Map<string, Record<MetricKey, number[]>>();
  for (const s of signals) {
    const e = readEngagement(s.metrics);
    collect(platform, s.platform, e);
    const ak = accountKey(s.platform, s.author);
    if (ak) collect(account, ak, e);
  }
  const finish = (m: Map<string, Record<MetricKey, number[]>>) => new Map([...m].map(([k, v]) => [k, toBaseline(v)]));
  return { platform: finish(platform), account: finish(account) };
}

/** Smoothed, clamped ratio of a value to its baseline. A zero baseline stays finite. */
export function relativeRatio(value: number, baseline: number): number {
  const k = SCORING.smoothing;
  const r = (value + k) / (baseline + k);
  return Math.min(SCORING.maxRatio, Math.max(1 / SCORING.maxRatio, r));
}

export type Relative = { ratio: number | null; basis: { [K in MetricKey]?: "account" | "platform" } };

/** How a signal performed against its account's (or platform's) typical post. */
export function relativePerformance(sig: Pick<RadarSignal, "platform" | "author" | "metrics">, baselines: Baselines): Relative {
  const e = readEngagement(sig.metrics);
  const ak = accountKey(sig.platform, sig.author);
  const acct = ak ? baselines.account.get(ak) : undefined;
  const plat = baselines.platform.get(sig.platform);
  const ratios: number[] = [];
  const basis: Relative["basis"] = {};
  for (const k of METRIC_KEYS) {
    const v = e[k];
    if (v === undefined) continue;
    const a = acct?.[k];
    const useAccount = !!a && a.samples >= SCORING.minAccountSamples;
    const b = useAccount ? a : plat?.[k];
    if (!b) continue;
    basis[k] = useAccount ? "account" : "platform";
    ratios.push(relativeRatio(v, b.median));
  }
  if (!ratios.length) return { ratio: null, basis };
  const ratio = ratios.length === 1 ? ratios[0]! : Math.sqrt(ratios[0]! * ratios[1]!);
  return { ratio, basis };
}

/** Shrunk geometric mean of relative ratios: 1.0 with no data, approaching the plain geometric mean as n grows. */
export function performanceIndex(ratios: readonly number[]): number {
  const sum = ratios.reduce((acc, r) => acc + Math.log(r), 0);
  return Math.exp(sum / (ratios.length + SCORING.priorWeight));
}

/** Relative change in activity; null when there was no activity the previous week. */
export function weekOverWeekGrowth(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined || !(previous > 0)) return null;
  return current / previous - 1;
}

export function formatWeekScore(perf: number, growth: number | null): number {
  const g = Math.min(SCORING.maxGrowth, Math.max(SCORING.minGrowth, growth ?? 0));
  return perf * (1 + g / 2);
}

export function isRising(w: Pick<WeeklyScore, "growth" | "perf">): boolean {
  return w.growth === null ? w.perf >= 1 : w.growth > 0;
}

const round = (x: number) => Math.round(x * 10_000) / 10_000;

export type WeeklyScore = {
  week: string;
  score: number;
  /** null = no signals in this format the previous week. */
  growth: number | null;
  perf: number;
  /** Signals in the format this week. */
  n: number;
  /** Of those, signals with usable metrics. */
  scored: number;
};

export type FormatScoreCard = {
  formatId: string;
  /** Weeks (oldest first) in which the format had at least one signal. */
  weekly: WeeklyScore[];
  /** The target week's entry, or null if the format had no signals that week. */
  current: WeeklyScore | null;
  rising: boolean;
  /** Best signals by relative performance: target week first, then earlier weeks (newest first). */
  exampleSignalIds: string[];
};

/**
 * Score every format over `weeks` (consecutive ISO weeks, oldest first; the last is the target week).
 * `weekOf` maps a date to its ISO week. Signals outside `weeks` are ignored for format scores but
 * should already have been filtered by the caller; every signal passed in counts toward baselines.
 */
export function scoreFormats(
  signals: readonly RadarSignal[],
  weeks: readonly string[],
  weekOf: (d: Date) => string,
): Map<string, FormatScoreCard> {
  const target = weeks[weeks.length - 1];
  const baselines = buildBaselines(signals);
  const weekIndex = new Map(weeks.map((w, i) => [w, i]));

  type Bucket = { n: number; ratios: number[]; members: { id: string; ratio: number | null; at: number }[] };
  const byFormat = new Map<string, Bucket[]>();
  for (const s of signals) {
    if (!s.formatId) continue;
    const wi = weekIndex.get(weekOf(s.at));
    if (wi === undefined) continue;
    let buckets = byFormat.get(s.formatId);
    if (!buckets) byFormat.set(s.formatId, (buckets = weeks.map(() => ({ n: 0, ratios: [], members: [] }))));
    const b = buckets[wi]!;
    const { ratio } = relativePerformance(s, baselines);
    b.n++;
    if (ratio !== null) b.ratios.push(ratio);
    b.members.push({ id: s.id, ratio, at: s.at.getTime() });
  }

  const out = new Map<string, FormatScoreCard>();
  for (const [formatId, buckets] of byFormat) {
    const weekly: WeeklyScore[] = [];
    let prevActivity: number | null = null;
    buckets.forEach((b, i) => {
      if (b.n === 0) {
        prevActivity = null;
        return;
      }
      const perf = performanceIndex(b.ratios);
      const activity = b.n * perf;
      const growth = weekOverWeekGrowth(activity, prevActivity);
      weekly.push({
        week: weeks[i]!,
        score: round(formatWeekScore(perf, growth)),
        growth: growth === null ? null : round(growth),
        perf: round(perf),
        n: b.n,
        scored: b.ratios.length,
      });
      prevActivity = activity;
    });
    const current = weekly.find((w) => w.week === target) ?? null;

    const examples: string[] = [];
    for (let i = buckets.length - 1; i >= 0 && examples.length < SCORING.maxExamples; i--) {
      const ranked = [...buckets[i]!.members].sort(
        (a, b) => (b.ratio ?? -1) - (a.ratio ?? -1) || b.at - a.at || a.id.localeCompare(b.id),
      );
      for (const m of ranked) {
        if (examples.length >= SCORING.maxExamples) break;
        examples.push(m.id);
      }
    }

    out.set(formatId, { formatId, weekly, current, rising: !!current && isRising(current), exampleSignalIds: examples });
  }
  return out;
}
