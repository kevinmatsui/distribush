import "server-only";

import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { type AiClient, AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError, createAiClient } from "@/lib/ai";
import { getDb } from "@/lib/db";
import { type FormatWeeklyScore, formats, signalFormats, signals } from "@/lib/db/schema";
import { clusterKey, firstLine, formatName, mostCommon, SHORT_FORM_PLATFORMS } from "./cluster";
import { batches, EXTRACT_PROMPT_VERSION, extractBatch, type PostToExtract } from "./extract";
import { type RadarSignal, scoreFormats } from "./scoring";
import { isoWeek, isoWeekStart, lastCompleteWeek, shiftWeek, weeksEnding } from "./weeks";

/** Weeks scored per run (target week + history); also the baseline window. */
export const RADAR_WEEKS = 8;
/** Max signals sent to the AI per run, to bound cost (10 per call -> at most 20 calls). */
export const RADAR_MAX_EXTRACT = 200;
/** Weekly entries kept per format. */
const KEEP_WEEKS = 26;

export type RadarRunResult = {
  week: string;
  /** Short-form signals in the scoring window. */
  signals: number;
  /** Newly analysed by the AI this run. */
  analysed: number;
  /** Still waiting for analysis (over the per-run limit, or the AI stopped). */
  pending: number;
  formats: number;
  rising: number;
  warnings: string[];
};

export type RadarRunDeps = {
  ai?: Pick<AiClient, "generateStructured">;
  now?: () => Date;
  maxExtract?: number;
  log?: (message: string, extra?: Record<string, unknown>) => void;
};

/** Signals in the window with their extraction, if any. */
async function loadWindow(workspaceId: string, from: Date, to: Date) {
  const at = sql<Date>`coalesce(${signals.postedAt}, ${signals.capturedAt})`;
  const rows = await getDb()
    .select({
      id: signals.id,
      platform: signals.platform,
      author: signals.author,
      text: signals.text,
      metrics: signals.metrics,
      postedAt: signals.postedAt,
      capturedAt: signals.capturedAt,
      formatId: signalFormats.formatId,
      promptVersion: signalFormats.promptVersion,
      sound: signalFormats.sound,
    })
    .from(signals)
    .leftJoin(signalFormats, eq(signalFormats.signalId, signals.id))
    .where(
      and(
        eq(signals.workspaceId, workspaceId),
        inArray(signals.platform, [...SHORT_FORM_PLATFORMS]),
        // Raw sql params bypass drizzle's column mapping: pass ISO strings, not Date objects.
        sql`${at} >= ${from.toISOString()}::timestamptz`,
        sql`${at} < ${to.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(desc(at), desc(signals.id));
  return rows.map((r) => ({ ...r, at: r.postedAt ?? r.capturedAt }));
}

async function knownPatterns(workspaceId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ pattern: signalFormats.pattern, n: sql<number>`count(*)::int` })
    .from(signalFormats)
    .where(and(eq(signalFormats.workspaceId, workspaceId), sql`${signalFormats.pattern} <> ''`))
    .groupBy(signalFormats.pattern)
    .orderBy(desc(sql`count(*)`), signalFormats.pattern)
    .limit(40);
  return rows.map((r) => r.pattern);
}

function aiWarning(err: unknown): { message: string; stop: boolean } | null {
  if (err instanceof AiCostCapError) return { message: "The monthly AI cost cap was reached; remaining signals wait for the next run.", stop: true };
  if (err instanceof AiProviderError) return { message: "The AI provider failed; remaining signals wait for the next run.", stop: true };
  if (err instanceof AiSecretLeakError) return { message: "A batch was not sent because it contained a secret value.", stop: false };
  if (err instanceof AiStructuredOutputError) return { message: "The AI returned an unusable answer for one batch; it is retried next run.", stop: false };
  return null;
}

/**
 * Run the format radar for one workspace:
 * 1. analyse short-form signals in the window that have no extraction yet (AI, batched, capped per run);
 * 2. cluster them into formats (upsert by cluster key);
 * 3. score every format of the workspace per ISO week (lib/radar/scoring.ts) and store the results.
 * Idempotent: re-running recomputes the same scores and only analyses new signals.
 */
export async function runRadar(workspaceId: string, opts: { week?: string } = {}, deps: RadarRunDeps = {}): Promise<RadarRunResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const week = opts.week ?? lastCompleteWeek(now());
  const weeks = weeksEnding(week, RADAR_WEEKS);
  const from = isoWeekStart(weeks[0]!);
  const to = isoWeekStart(shiftWeek(week, 1));
  const db = getDb();
  const warnings: string[] = [];

  // 1. Extraction
  const window = await loadWindow(workspaceId, from, to);
  const todo: PostToExtract[] = window
    .filter((s) => (s.promptVersion ?? 0) < EXTRACT_PROMPT_VERSION && s.text.trim())
    .map((s) => ({ signalId: s.id, platform: s.platform, text: s.text }));
  const limit = deps.maxExtract ?? RADAR_MAX_EXTRACT;
  const thisRun = todo.slice(0, limit);
  let analysed = 0;
  if (thisRun.length) {
    const ai = deps.ai ?? createAiClient();
    const patterns = await knownPatterns(workspaceId);
    for (const batch of batches(thisRun)) {
      let result;
      try {
        result = await extractBatch(ai, workspaceId, batch, patterns);
      } catch (err) {
        const w = aiWarning(err);
        if (!w) throw err;
        if (!warnings.includes(w.message)) warnings.push(w.message);
        log("radar extraction batch failed", { error: err instanceof Error ? err.name : "unknown" });
        if (w.stop) break;
        continue;
      }
      for (const post of batch) {
        const x = result.get(post.signalId);
        if (!x) continue;
        const key = clusterKey(post.platform, x.formatType, x.pattern);
        const [fmt] = await db
          .insert(formats)
          .values({
            workspaceId,
            name: formatName(x.pattern, x.formatType),
            platform: post.platform as (typeof SHORT_FORM_PLATFORMS)[number],
            formatType: x.formatType,
            structure: x.structure,
            hookPattern: x.hookTemplate || firstLine(x.hook),
            sound: x.sound,
            clusterKey: key,
          })
          .onConflictDoUpdate({
            target: [formats.workspaceId, formats.clusterKey],
            targetWhere: isNotNull(formats.clusterKey),
            set: { updatedAt: new Date() },
          })
          .returning({ id: formats.id });
        const values = {
          workspaceId,
          formatId: fmt!.id,
          hook: x.hook,
          formatType: x.formatType,
          structure: x.structure,
          sound: x.sound,
          pattern: x.pattern,
          hookTemplate: x.hookTemplate,
          promptVersion: EXTRACT_PROMPT_VERSION,
          extractedAt: now(),
        };
        await db
          .insert(signalFormats)
          .values({ signalId: post.signalId, ...values })
          .onConflictDoUpdate({ target: signalFormats.signalId, set: values });
        if (!patterns.includes(x.pattern) && patterns.length < 40) patterns.push(x.pattern);
        analysed++;
      }
    }
  }
  const pending = todo.length - analysed;
  if (todo.length > limit) warnings.push(`${todo.length - limit} signal(s) are over this run's analysis limit of ${limit}; they are analysed next run.`);

  // 2. Scoring
  const scored = analysed ? await loadWindow(workspaceId, from, to) : window;
  const radarSignals: RadarSignal[] = scored.map((s) => ({
    id: s.id,
    platform: s.platform,
    author: s.author,
    metrics: s.metrics,
    at: s.at,
    formatId: s.formatId,
  }));
  const cards = scoreFormats(radarSignals, weeks, isoWeek);
  const soundsByFormat = new Map<string, (string | null)[]>();
  for (const s of scored) if (s.formatId) soundsByFormat.set(s.formatId, [...(soundsByFormat.get(s.formatId) ?? []), s.sound]);

  const existing = await db
    .select({ id: formats.id, weeklyScores: formats.weeklyScores, sound: formats.sound })
    .from(formats)
    .where(and(eq(formats.workspaceId, workspaceId), isNotNull(formats.clusterKey)));
  const windowWeeks = new Set(weeks);
  let rising = 0;
  await db.transaction(async (tx) => {
    for (const f of existing) {
      const card = cards.get(f.id);
      // Weeks outside the window keep their stored entry; weeks inside are replaced by this run's scores.
      // "YYYY-Www" strings sort chronologically.
      const kept = f.weeklyScores.filter((w) => !windowWeeks.has(w.week));
      const weekly: FormatWeeklyScore[] = [...kept, ...(card?.weekly ?? [])]
        .sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : 0))
        .slice(-KEEP_WEEKS);
      if (card?.rising) rising++;
      await tx
        .update(formats)
        .set({
          weeklyScores: weekly,
          currentScore: card?.current?.score ?? 0,
          scoredWeek: week,
          rising: card?.rising ?? false,
          ...(card ? { exampleSignalIds: card.exampleSignalIds } : {}),
          sound: mostCommon(soundsByFormat.get(f.id) ?? []) ?? f.sound,
        })
        .where(eq(formats.id, f.id));
    }
  });

  return { week, signals: window.length, analysed, pending, formats: cards.size, rising, warnings };
}
