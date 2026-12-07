import "server-only";

import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { type AiClient, AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError, createAiClient } from "@/lib/ai";
import { COMPLAINT_SIGNAL_TEXT_MAX, extractComplaintsV1 } from "@/lib/ai/prompts/extract-complaints.v1";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, complaintRuns, type ComplaintRunStats, complaints, products, signals } from "@/lib/db/schema";
import { aggregateComplaints, type ComplaintCluster, type ExtractedComplaint, type MiningSignal, normalizeSubject } from "./cluster";
import type { JobLog, MineJobPayload } from "./jobs";

/**
 * The complaint-mining job (T08). Reads the run's signals, sends them to the model in batches through
 * lib/ai (cost cap, logging, secret guard, mock provider in tests), aggregates the clusters in code and
 * replaces the complaints of every subject the run covered. All or nothing: if any AI call fails (cap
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

/** Load the signals a run covers: text present, platform in the filter, subject matching (case-insensitive). */
async function loadSignals(workspaceId: string, filter: { subject: string | null; platforms: string[] }, limit: number) {
  const conds = [eq(signals.workspaceId, workspaceId), ne(signals.text, "")];
  if (filter.platforms.length) conds.push(inArray(signals.platform, filter.platforms as (typeof signals.platform.enumValues)[number][]));
  if (filter.subject) conds.push(sql`lower(${signals.subject}) = ${lower(filter.subject)}`);
  return getDb()
    .select({ id: signals.id, platform: signals.platform, subject: signals.subject, rating: signals.rating, text: signals.text })
    .from(signals)
    .where(and(...conds))
    // Group subjects together so batches are mostly about one product; newest first within a subject.
    .orderBy(sql`${signals.subject} asc nulls last`, desc(signals.capturedAt), asc(signals.id))
    .limit(limit);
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

/** Write clusters for the covered subjects: update matching labels in place, insert new ones, delete the rest. */
async function replaceComplaints(
  workspaceId: string,
  runId: string,
  clusters: ComplaintCluster[],
  coveredSubjects: Set<string>,
  productsByName: Map<string, string>,
) {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`complaints:${workspaceId}`}, 0))`);
    const covered = [...coveredSubjects];
    const existing = covered.length
      ? await tx
          .select({ id: complaints.id, subject: complaints.subject, label: complaints.clusterLabel })
          .from(complaints)
          .where(and(eq(complaints.workspaceId, workspaceId), inArray(sql`lower(${complaints.subject})`, covered)))
      : [];
    const byKey = new Map(existing.map((e) => [`${lower(e.subject)}\u0000${lower(e.label)}`, e.id]));
    const kept = new Set<string>();
    for (const c of clusters) {
      const values = {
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
      };
      const id = byKey.get(`${lower(c.subject)}\u0000${lower(c.label)}`);
      if (id) {
        kept.add(id);
        await tx.update(complaints).set(values).where(eq(complaints.id, id));
      } else {
        await tx.insert(complaints).values({ workspaceId, ...values });
      }
    }
    const stale = existing.filter((e) => !kept.has(e.id)).map((e) => e.id);
    if (stale.length) await tx.delete(complaints).where(and(eq(complaints.workspaceId, workspaceId), inArray(complaints.id, stale)));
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
    const rows = await loadSignals(run.workspaceId, run.filter, deps.maxSignals ?? MINING_MAX_SIGNALS);
    stats.signals = rows.length;
    if (!rows.length) throw new NoSignalsError();

    const { known, products: productRows } = await loadKnownSubjects(run.workspaceId);
    const existingLabels = (
      await db
        .select({ subject: complaints.subject, label: complaints.clusterLabel })
        .from(complaints)
        .where(and(eq(complaints.workspaceId, run.workspaceId), ne(complaints.subject, "")))
        .orderBy(desc(complaints.score))
        .limit(MAX_EXISTING_LABELS)
    ).map((l) => ({ subject: normalizeSubject(l.subject), label: l.label.slice(0, 80) }));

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
            text: s.text.slice(0, COMPLAINT_SIGNAL_TEXT_MAX),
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
          labels.unshift({ subject: subject.slice(0, 80), label: c.label.trim().slice(0, 80) });
        }
      }
    }

    const agg = aggregateComplaints(byRef, extracted, known);
    stats.clusters = agg.clusters.length;
    stats.droppedQuotes = agg.droppedQuotes;
    const covered = new Set<string>([
      ...rows.map((r) => lower(normalizeSubject(r.subject))).filter(Boolean),
      ...agg.clusters.map((c) => lower(c.subject)),
    ]);
    stats.subjects = [...new Set(agg.clusters.map((c) => c.subject))].sort();
    await replaceComplaints(run.workspaceId, run.id, agg.clusters, covered, new Map(productRows.map((p) => [lower(p.name.trim()), p.id])));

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
