import "server-only";

import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, type SQL, sql } from "drizzle-orm";
import { type AiClient, AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError, createAiClient } from "@/lib/ai";
import { COMPLAINT_SIGNAL_TEXT_MAX, extractComplaintsV1 } from "@/lib/ai/prompts/extract-complaints.v1";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, complaintRuns, type ComplaintRunStats, complaints, products, signals } from "@/lib/db/schema";
import { safePrefix } from "@/lib/text/truncate";
import { aggregateComplaints, type ComplaintCluster, type ExtractedComplaint, type MiningSignal, normalizeSubject, resolveSubject } from "./cluster";
import { planComplaintWrites, type RunCoverage, type WritePlan } from "./coverage";
import { LABEL_MAX, SUBJECT_MAX } from "./fields";
import type { JobLog, MineJobPayload } from "./jobs";

/**
 * The complaint-mining job (T08). Reads the run's signals (newest first, capped), sends them to the model
 * in batches through lib/ai (cost cap, logging, secret guard, mock provider in tests), aggregates the
 * clusters in code and writes them. Stored clusters are only rewritten or deleted when the run re-read all
 * of their evidence (lib/complaints/coverage.ts): a run filtered by platform or subject, or cut by the
 * signal cap, is additive for everything it didn't fully cover. All or nothing: if any AI call fails (cap
 * reached, bad output twice, provider error) nothing is written to `complaints` and the run records a
 * safe error message.
 */

export const MINING_BATCH_SIZE = 25;
export const MINING_MAX_SIGNALS = 300;
const MAX_KNOWN_SUBJECTS = 50;
const MAX_EXISTING_LABELS = 60;

export type MiningDeps = {
  ai?: AiClient;
  now?: () => Date;
  batchSize?: number;
  maxSignals?: number;
};

export function miningErrorMessage(err: unknown): string {
  if (err instanceof AiCostCapError) return "The workspace's monthly AI cost cap is reached. Nothing was changed.";
  if (err instanceof AiStructuredOutputError) return "The AI reply didn't match the expected format, even after a retry. Nothing was changed; try again.";
  if (err instanceof AiSecretLeakError) {
    return "A signal contains a value that looks like a server secret, so it was not sent to the AI provider. Nothing was changed.";
  }
  if (err instanceof AiProviderError) return "The AI provider request failed. Nothing was changed; try again later.";
  return "Unexpected error while mining complaints. Check the worker log.";
}

const lower = (s: string) => s.toLowerCase();

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type RunFilter = { subject: string | null; platforms: string[] };
type SignalPlatformValue = (typeof signals.platform.enumValues)[number];

/** Signals a run covers: text present, platform in the filter, subject matching (case-insensitive). */
function signalConds(workspaceId: string, filter: RunFilter): SQL[] {
  const conds = [eq(signals.workspaceId, workspaceId), ne(signals.text, "")];
  if (filter.platforms.length) conds.push(inArray(signals.platform, filter.platforms as SignalPlatformValue[]));
  if (filter.subject) conds.push(sql`lower(${signals.subject}) = ${lower(filter.subject)}`);
  return conds;
}

/**
 * The newest `limit` signals of the run (by captured_at), plus what the cap left out and which untagged
 * signals a subject filter skipped, so the writer knows which stored clusters the run fully covered.
 */
async function loadSignals(workspaceId: string, filter: RunFilter, limit: number) {
  const db = getDb();
  const conds = signalConds(workspaceId, filter);
  const newest = await db
    .select({ id: signals.id, platform: signals.platform, subject: signals.subject, rating: signals.rating, text: signals.text })
    .from(signals)
    .where(and(...conds))
    .orderBy(desc(signals.capturedAt), asc(signals.id))
    .limit(limit);

  const cutSubjects = new Set<string>();
  const unreadUntaggedPlatforms = new Set<string>();
  let truncated = false;
  let cutUntagged = false;
  if (newest.length && newest.length >= limit) {
    const cut = await db
      .selectDistinct({ subject: signals.subject })
      .from(signals)
      .where(and(...conds, notInArray(signals.id, newest.map((r) => r.id))));
    for (const { subject } of cut) {
      truncated = true;
      if (!normalizeSubject(subject)) cutUntagged = true;
      else cutSubjects.add(lower(resolveSubject(subject, null, [])));
    }
  }
  if (filter.subject) {
    // A subject filter skips untagged signals; clusters built partly from them aren't fully covered.
    const skipped = await db
      .selectDistinct({ platform: signals.platform })
      .from(signals)
      .where(and(eq(signals.workspaceId, workspaceId), ne(signals.text, ""), or(isNull(signals.subject), sql`btrim(${signals.subject}) = ''`)));
    for (const { platform } of skipped) unreadUntaggedPlatforms.add(platform);
  }
  const coverage: RunCoverage = {
    platforms: filter.platforms.length ? new Set(filter.platforms) : null,
    subject: filter.subject ? lower(normalizeSubject(filter.subject)) : null,
    unreadUntaggedPlatforms,
    truncated,
    cutSubjects,
    cutUntagged,
  };

  // Batch by subject so a batch is mostly about one product (untagged last); newest first within one.
  const rank = (s: string | null) => lower(normalizeSubject(s));
  const rows = newest
    .map((r, i) => ({ r, i, k: rank(r.subject) }))
    .sort((a, b) => {
      if (!a.k !== !b.k) return a.k ? -1 : 1;
      return a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i;
    })
    .map(({ r }) => r);
  return { rows, coverage };
}

async function loadKnownSubjects(workspaceId: string) {
  const db = getDb();
  const [fromSignals, fromProducts] = await Promise.all([
    db
      .selectDistinct({ subject: signals.subject })
      .from(signals)
      .where(and(eq(signals.workspaceId, workspaceId), sql`${signals.subject} is not null`))
      .orderBy(asc(signals.subject))
      .limit(MAX_KNOWN_SUBJECTS),
    db.select({ id: products.id, name: products.name }).from(products).where(eq(products.workspaceId, workspaceId)),
  ]);
  const seen = new Set<string>();
  const known: string[] = [];
  for (const s of [...fromSignals.map((r) => r.subject ?? ""), ...fromProducts.map((p) => p.name)]) {
    const n = normalizeSubject(s);
    if (n && !seen.has(lower(n)) && known.length < MAX_KNOWN_SUBJECTS) {
      seen.add(lower(n));
      known.push(n);
    }
  }
  return { known, products: fromProducts };
}

/**
 * Write the run's clusters as lib/complaints/coverage.ts plans them: rewrite fully covered clusters in
 * place (stable ids), insert new ones, delete fully covered clusters the run didn't find again, and leave
 * every cluster the run didn't fully cover as it is.
 */
async function writeComplaints(
  workspaceId: string,
  runId: string,
  clusters: ComplaintCluster[],
  coverage: RunCoverage,
  productsByName: Map<string, string>,
): Promise<WritePlan<ComplaintCluster>> {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`complaints:${workspaceId}`}, 0))`);
    const existing = await tx
      .select({ id: complaints.id, subject: complaints.subject, label: complaints.clusterLabel, platforms: complaints.platforms })
      .from(complaints)
      .where(eq(complaints.workspaceId, workspaceId));
    const plan = planComplaintWrites(existing, clusters, coverage);
    const valuesOf = (c: ComplaintCluster) => ({
      subject: c.subject,
      clusterLabel: c.label,
      productId: productsByName.get(lower(c.subject)) ?? null,
      examples: c.examples,
      exampleSignalIds: c.exampleSignalIds,
      frequency: c.frequency,
      intensity: c.intensity,
      score: c.score,
      platforms: c.platforms,
      runId,
    });
    for (const { id, cluster } of plan.update) {
      await tx.update(complaints).set(valuesOf(cluster)).where(and(eq(complaints.workspaceId, workspaceId), eq(complaints.id, id)));
    }
    for (const c of plan.insert) await tx.insert(complaints).values({ workspaceId, ...valuesOf(c) });
    if (plan.remove.length) await tx.delete(complaints).where(and(eq(complaints.workspaceId, workspaceId), inArray(complaints.id, plan.remove)));
    return plan;
  });
}

export async function runMiningJob(payload: MineJobPayload, log: JobLog, deps: MiningDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const db = getDb();
  const [run] = await db
    .select()
    .from(complaintRuns)
    .where(and(eq(complaintRuns.id, payload.runId), eq(complaintRuns.workspaceId, payload.workspaceId)))
    .limit(1);
  if (!run) return log("complaint run not found", { runId: payload.runId });
  if (run.status !== "queued") return log("complaint run already handled", { runId: run.id, status: run.status });

  // Claim the run (a duplicate delivery of the same job finds it no longer queued).
  const claimed = await db
    .update(complaintRuns)
    .set({ status: "running", startedAt: now() })
    .where(and(eq(complaintRuns.id, run.id), eq(complaintRuns.status, "queued")))
    .returning({ id: complaintRuns.id });
  if (!claimed.length) return log("complaint run claimed elsewhere", { runId: run.id });

  const stats: ComplaintRunStats = { signals: 0, batches: 0, clusters: 0, aiCalls: 0, costMicroUsd: 0, droppedQuotes: 0 };
  try {
    const { rows, coverage } = await loadSignals(run.workspaceId, run.filter, deps.maxSignals ?? MINING_MAX_SIGNALS);
    stats.signals = rows.length;
    stats.truncated = coverage.truncated;
    if (!rows.length) throw new NoSignalsError();

    const { known, products: productRows } = await loadKnownSubjects(run.workspaceId);
    const existingLabels = (
      await db
        .select({ subject: complaints.subject, label: complaints.clusterLabel })
        .from(complaints)
        .where(and(eq(complaints.workspaceId, run.workspaceId), ne(complaints.subject, "")))
        .orderBy(desc(complaints.score))
        .limit(MAX_EXISTING_LABELS)
    ).map((l) => ({ subject: normalizeSubject(l.subject), label: safePrefix(l.label, LABEL_MAX) }));

    const mining: MiningSignal[] = rows.map((r, i) => ({
      id: r.id,
      ref: `S${i + 1}`,
      platform: r.platform,
      subject: r.subject,
      rating: r.rating,
      text: r.text,
    }));
    const byRef = new Map(mining.map((m) => [m.ref, m]));
    const ai = deps.ai ?? createAiClient();
    const extracted: ExtractedComplaint[] = [];
    const labels = [...existingLabels];

    for (const batch of chunk(mining, deps.batchSize ?? MINING_BATCH_SIZE)) {
      const res = await ai.generateStructured(
        extractComplaintsV1,
        {
          knownSubjects: known,
          existingLabels: labels.slice(0, MAX_EXISTING_LABELS),
          signals: batch.map((s) => ({
            ref: s.ref,
            platform: s.platform,
            subject: normalizeSubject(s.subject) || null,
            rating: s.rating,
            text: safePrefix(s.text, COMPLAINT_SIGNAL_TEXT_MAX),
          })),
        },
        undefined,
        { workspaceId: run.workspaceId },
      );
      stats.batches! += 1;
      stats.aiCalls! += res.attempts;
      stats.costMicroUsd! += res.costMicroUsd;
      extracted.push(...res.data.complaints);
      // Later batches see the labels found so far, so the same complaint keeps one label across batches.
      for (const c of res.data.complaints) {
        const subject = normalizeSubject(c.subject) || "General";
        if (!labels.some((l) => lower(l.label) === lower(c.label) && lower(l.subject) === lower(subject))) {
          labels.unshift({ subject: safePrefix(subject, SUBJECT_MAX), label: safePrefix(c.label.trim(), LABEL_MAX) });
        }
      }
    }

    const agg = aggregateComplaints(byRef, extracted, known);
    stats.clusters = agg.clusters.length;
    stats.droppedQuotes = agg.droppedQuotes;
    stats.subjects = [...new Set(agg.clusters.map((c) => c.subject))].sort();
    const plan = await writeComplaints(run.workspaceId, run.id, agg.clusters, coverage, new Map(productRows.map((p) => [lower(p.name.trim()), p.id])));
    stats.updated = plan.update.length;
    stats.inserted = plan.insert.length;
    stats.deleted = plan.remove.length;
    stats.preserved = plan.preserved;
    stats.skipped = plan.skipped;

    await db.update(complaintRuns).set({ status: "ok", stats, finishedAt: now(), error: null }).where(eq(complaintRuns.id, run.id));
    await db.insert(auditLog).values({
      workspaceId: run.workspaceId,
      actorUserId: run.requestedBy,
      action: "complaints.mined",
      entityType: "complaint_run",
      entityId: run.id,
      data: { ...stats },
    });
    log("complaints mined", { runId: run.id, ...stats });
  } catch (err) {
    const error = err instanceof NoSignalsError ? err.message : miningErrorMessage(err);
    await db.update(complaintRuns).set({ status: "error", stats, finishedAt: now(), error }).where(eq(complaintRuns.id, run.id));
    // The worker log gets the error class and a redacted message; the UI only ever sees `error` above.
    const detail = err instanceof Error ? `${err.name}: ${redactErrorText(err.message, { secrets: collectSecrets().map((s) => s.value) })}` : "unknown";
    log("complaint mining failed", { runId: run.id, error, detail });
  }
}

class NoSignalsError extends Error {
  constructor() {
    super("No signals with text match this run's filter. Import reviews or add a source first.");
    this.name = "NoSignalsError";
  }
}
