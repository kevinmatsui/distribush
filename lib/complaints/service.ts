import "server-only";

import { and, asc, count, desc, eq, gt, ilike, inArray, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { CookieReader } from "@/lib/auth/session";
import { requireWorkspace, type WorkspaceContext } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { auditLog, complaintRuns, complaints, type SourceLastRun, signals, sources } from "@/lib/db/schema";
import { enqueue as defaultEnqueue } from "@/lib/jobs/boss";
import { cellOf, detectFormat, type ImportFormat, ImportParseError, parseImport } from "@/lib/sources/import";
import { importFileSchema } from "@/lib/sources/schemas";
import { truncateText } from "@/lib/text/truncate";
import { SIGNAL_PLATFORMS } from "@/lib/sources/fields";
import type { ActionResult } from "@/lib/workspaces/schemas";
import { DEFAULT_MINING_PLATFORMS, SUBJECT_MAX } from "./fields";
import { type ComplaintQuery, escapeLike } from "./query";
import {
  applyReviewMapping,
  guessReviewMapping,
  isSyntheticReviewUrl,
  type MappedReviews,
  type ReviewMapping,
  ReviewMappingError,
  reviewMappingSchema,
  type ReviewRowError,
} from "./reviews";

/**
 * Complaint miner (T08). Every exported function authorizes itself first (SPEC security 6): 401 unless
 * signed in and allowlisted, 404 unless a member, 403 below the needed role. Any member can view
 * complaints; editors and owners import reviews and start mining runs. Imports and mining run as pg-boss
 * jobs (lib/complaints/jobs.ts, lib/complaints/mine.ts).
 */

type Enqueue = typeof defaultEnqueue;
type Opts = { cookies?: CookieReader; enqueue?: Enqueue; now?: () => Date };

const LIST_LIMIT = 200;
const RECENT_RUNS = 5;
const PREVIEW_ROWS = 5;
const PREVIEW_ERRORS = 20;
/** A queued/running run younger than this blocks a new one; older ones are treated as crashed. */
const ACTIVE_RUN_WINDOW_MS = 30 * 60 * 1000;

async function writeAudit(ctx: WorkspaceContext, action: string, entity: { type: string; id: string }, data: Record<string, unknown> = {}) {
  await getDb().insert(auditLog).values({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action,
    entityType: entity.type,
    entityId: entity.id,
    data,
  });
}

// ---------------------------------------------------------------- read

export type ComplaintsOverview = Awaited<ReturnType<typeof getComplaintsOverview>>;

/** Complaint clusters (sorted/filtered), the latest runs and what's available to mine. Any member. */
export async function getComplaintsOverview(ref: string, query: ComplaintQuery, opts: Opts = {}) {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies });
  const db = getDb();
  const wsId = ctx.workspace.id;

  const where: SQL[] = [eq(complaints.workspaceId, wsId)];
  if (query.subject) where.push(eq(complaints.subject, query.subject));
  if (query.platform) where.push(sql`${complaints.platforms} @> ${JSON.stringify([query.platform])}::jsonb`);
  if (query.q) where.push(ilike(complaints.clusterLabel, `%${escapeLike(query.q)}%`));
  if (query.minFrequency) where.push(sql`${complaints.frequency} >= ${query.minFrequency}`);
  const order = {
    score: [desc(complaints.score), desc(complaints.frequency), asc(complaints.clusterLabel)],
    frequency: [desc(complaints.frequency), desc(complaints.score), asc(complaints.clusterLabel)],
    intensity: [desc(complaints.intensity), desc(complaints.score), asc(complaints.clusterLabel)],
    newest: [desc(complaints.updatedAt), desc(complaints.score), asc(complaints.clusterLabel)],
    label: [asc(complaints.clusterLabel), asc(complaints.subject)],
  }[query.sort];

  const [rows, [totals], subjectRows, runs, platformCounts, subjectCounts] = await Promise.all([
    db
      .select({
        id: complaints.id,
        subject: complaints.subject,
        label: complaints.clusterLabel,
        examples: complaints.examples,
        exampleSignalIds: complaints.exampleSignalIds,
        frequency: complaints.frequency,
        intensity: complaints.intensity,
        score: complaints.score,
        platforms: complaints.platforms,
        updatedAt: complaints.updatedAt,
      })
      .from(complaints)
      .where(and(...where))
      .orderBy(...order, asc(complaints.id))
      .limit(LIST_LIMIT),
    db.select({ n: count() }).from(complaints).where(eq(complaints.workspaceId, wsId)),
    db
      .selectDistinct({ subject: complaints.subject })
      .from(complaints)
      .where(and(eq(complaints.workspaceId, wsId), ne(complaints.subject, "")))
      .orderBy(asc(complaints.subject)),
    db
      .select({
        id: complaintRuns.id,
        status: complaintRuns.status,
        filter: complaintRuns.filter,
        stats: complaintRuns.stats,
        error: complaintRuns.error,
        createdAt: complaintRuns.createdAt,
        finishedAt: complaintRuns.finishedAt,
      })
      .from(complaintRuns)
      .where(eq(complaintRuns.workspaceId, wsId))
      .orderBy(desc(complaintRuns.createdAt), desc(complaintRuns.id))
      .limit(RECENT_RUNS),
    db
      .select({ platform: signals.platform, n: count() })
      .from(signals)
      .where(and(eq(signals.workspaceId, wsId), ne(signals.text, "")))
      .groupBy(signals.platform),
    db
      .select({ subject: signals.subject, n: count() })
      .from(signals)
      .where(and(eq(signals.workspaceId, wsId), ne(signals.text, ""), sql`${signals.subject} is not null`))
      .groupBy(signals.subject)
      .orderBy(desc(count()), asc(signals.subject))
      .limit(50),
  ]);

  // Example quotes link to their signal, unless it only has a synthetic review key URL.
  const exampleIds = [...new Set(rows.flatMap((r) => r.exampleSignalIds))].filter((id) => z.string().uuid().safeParse(id).success);
  const exampleSignals = exampleIds.length
    ? await db
        .select({ id: signals.id, url: signals.url, platform: signals.platform })
        .from(signals)
        .where(and(eq(signals.workspaceId, wsId), inArray(signals.id, exampleIds)))
    : [];
  const signalById = new Map(exampleSignals.map((s) => [s.id, s]));

  return {
    workspace: ctx.workspace,
    role: ctx.role,
    query,
    total: totals?.n ?? 0,
    complaints: rows.map((r) => ({
      ...r,
      // Stored as float4; show the 2-decimal value the score was computed from.
      intensity: Math.round(r.intensity * 100) / 100,
      examples: r.examples.map((quote, i) => {
        const s = signalById.get(r.exampleSignalIds[i] ?? "");
        return {
          quote,
          platform: s?.platform ?? null,
          url: s && !isSyntheticReviewUrl(s.url) ? s.url : null,
        };
      }),
    })),
    subjects: subjectRows.map((s) => s.subject),
    runs,
    minable: {
      byPlatform: Object.fromEntries(platformCounts.map((p) => [p.platform, p.n])) as Partial<Record<(typeof SIGNAL_PLATFORMS)[number], number>>,
      bySubject: subjectCounts.map((s) => ({ subject: s.subject ?? "", n: s.n })),
    },
  };
}

// ---------------------------------------------------------------- mining

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const startMiningSchema = z
  .object({
    subject: z.preprocess(blankToNull, z.string().trim().max(SUBJECT_MAX).nullable()).default(null),
    platforms: z
      .array(z.enum(SIGNAL_PLATFORMS), { invalid_type_error: "Choose at least one platform" })
      .min(1, "Choose at least one platform")
      .max(SIGNAL_PLATFORMS.length)
      .transform((p) => [...new Set(p)].sort())
      .default([...DEFAULT_MINING_PLATFORMS]),
  })
  .strict();
export type StartMiningInput = z.input<typeof startMiningSchema>;

/**
 * Queue a mining run over the workspace's signals (optionally one subject, some platforms). Refused while
 * another run is queued or running, and when no signal matches (so no AI spend). Editors and owners.
 */
export async function startMining(ref: string, input: StartMiningInput, opts: Opts = {}): Promise<ActionResult<{ runId: string }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const parsed = startMiningSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const i of parsed.error.issues) (fieldErrors[String(i.path[0] ?? "_form")] ??= []).push(i.message);
    return { ok: false, error: "Please fix the highlighted fields.", fieldErrors };
  }
  const filter = parsed.data;
  const db = getDb();
  const now = (opts.now ?? (() => new Date()))();
  const wsId = ctx.workspace.id;

  const [active] = await db
    .select({ id: complaintRuns.id })
    .from(complaintRuns)
    .where(
      and(
        eq(complaintRuns.workspaceId, wsId),
        inArray(complaintRuns.status, ["queued", "running"]),
        gt(complaintRuns.createdAt, new Date(now.getTime() - ACTIVE_RUN_WINDOW_MS)),
      ),
    )
    .limit(1);
  if (active) return { ok: false, error: "A mining run is already queued or running. Wait for it to finish." };

  const conds: SQL[] = [eq(signals.workspaceId, wsId), ne(signals.text, ""), inArray(signals.platform, filter.platforms)];
  if (filter.subject) conds.push(sql`lower(${signals.subject}) = ${filter.subject.toLowerCase()}`);
  const [matching] = await db.select({ n: count() }).from(signals).where(and(...conds));
  if (!matching?.n) return { ok: false, error: "No signals with text match. Import reviews or add a source first." };

  const [run] = await db
    .insert(complaintRuns)
    .values({ workspaceId: wsId, requestedBy: ctx.user.id, status: "queued", filter, createdAt: now })
    .returning({ id: complaintRuns.id });
  const runId = run!.id;
  let jobId: string | null;
  try {
    jobId = await (opts.enqueue ?? defaultEnqueue)(
      "complaints.mine",
      { workspaceId: wsId, runId },
      // No automatic retry: a retry would spend the AI budget again.
      { singletonKey: `complaints.mine:${wsId}`, retryLimit: 0 },
    );
  } catch (err) {
    await db.update(complaintRuns).set({ status: "error", error: "Couldn't queue the mining job.", finishedAt: now }).where(eq(complaintRuns.id, runId));
    throw err;
  }
  if (!jobId) {
    await db.update(complaintRuns).set({ status: "error", error: "Another mining run was already queued.", finishedAt: now }).where(eq(complaintRuns.id, runId));
    return { ok: false, error: "A mining run is already queued or running. Wait for it to finish." };
  }
  await writeAudit(ctx, "complaints.mine_requested", { type: "complaint_run", id: runId }, { ...filter, signals: matching.n });
  return { ok: true, data: { runId } };
}

// ---------------------------------------------------------------- review import

type PreviewReview = {
  platform: string;
  subject: string;
  rating: number | null;
  text: string;
  postedAt: string | null;
  hasUrl: boolean;
};

export type ReviewImportPreview = {
  fileName: string;
  format: ImportFormat;
  columns: string[];
  totalRows: number;
  sampleRows: string[][];
  mapping: ReviewMapping;
  /** Null while the mapping is incomplete (e.g. no subject yet). */
  result: {
    validRows: number;
    duplicateRows: number;
    errorCount: number;
    errors: ReviewRowError[];
    sample: PreviewReview[];
  } | null;
  /** Why `result` is null. */
  mappingError: string | null;
};

type ReviewImportInput = { fileName?: unknown; content?: unknown; mapping?: unknown };

function parseFile(input: ReviewImportInput) {
  const file = importFileSchema.safeParse({ fileName: input.fileName, content: input.content });
  if (!file.success) return { ok: false as const, error: file.error.issues[0]?.message ?? "Choose a file" };
  const format = detectFormat(file.data.fileName, file.data.content);
  try {
    return { ok: true as const, ...file.data, format, table: parseImport(format, file.data.content) };
  } catch (err) {
    if (err instanceof ImportParseError) return { ok: false as const, error: err.message };
    throw err;
  }
}

function summarize(mapped: MappedReviews): NonNullable<ReviewImportPreview["result"]> {
  return {
    validRows: mapped.validRows,
    duplicateRows: mapped.duplicateRows,
    errorCount: mapped.errors.length,
    errors: mapped.errors.slice(0, PREVIEW_ERRORS),
    sample: mapped.signals.slice(0, PREVIEW_ROWS).map((s) => ({
      platform: s.platform,
      subject: s.subject,
      rating: s.rating,
      text: truncateText(s.text, 200, "…"),
      postedAt: s.postedAt ? s.postedAt.toISOString() : null,
      hasUrl: !isSyntheticReviewUrl(s.url),
    })),
  };
}

/**
 * Parse an uploaded review export and preview a mapping (the given one, or a guess from the headers and
 * file name). Nothing is stored. Editors and owners.
 */
export async function previewReviewImport(ref: string, input: ReviewImportInput, opts: Opts = {}): Promise<ActionResult<ReviewImportPreview>> {
  await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const file = parseFile(input);
  if (!file.ok) return { ok: false, error: file.error };

  let mapping: ReviewMapping;
  let mappingError: string | null = null;
  let result: ReviewImportPreview["result"] = null;
  if (input.mapping === undefined || input.mapping === null) {
    mapping = guessReviewMapping(file.table.columns, file.fileName);
  } else {
    // Keep the owner's (possibly incomplete) choices so the form can show them; validate separately.
    const loose = reviewMappingSchema.innerType().safeParse(input.mapping);
    if (!loose.success) return { ok: false, error: loose.error.issues[0]?.message ?? "Invalid review mapping." };
    mapping = loose.data;
  }
  const strict = reviewMappingSchema.safeParse(mapping);
  if (!strict.success) {
    mappingError = strict.error.issues[0]?.message ?? "Complete the mapping.";
  } else {
    try {
      result = summarize(applyReviewMapping(file.table, strict.data, (opts.now ?? (() => new Date()))()));
    } catch (err) {
      if (err instanceof ReviewMappingError) return { ok: false, error: err.message };
      throw err;
    }
  }
  return {
    ok: true,
    data: {
      fileName: file.fileName,
      format: file.format,
      columns: file.table.columns,
      totalRows: file.table.rows.length,
      sampleRows: file.table.rows.slice(0, PREVIEW_ROWS).map((row) => file.table.columns.map((c) => cellOf(row, c))),
      mapping,
      result,
      mappingError,
    },
  };
}

/**
 * Validate the file and mapping, record a review-import source for provenance, and queue the import job.
 * Refused when no row would import. Editors and owners.
 */
export async function startReviewImport(
  ref: string,
  input: ReviewImportInput,
  opts: Opts = {},
): Promise<ActionResult<{ sourceId: string; validRows: number; errorCount: number }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const file = parseFile(input);
  if (!file.ok) return { ok: false, error: file.error };
  const m = reviewMappingSchema.safeParse(input.mapping);
  if (!m.success) return { ok: false, error: m.error.issues[0]?.message ?? "Invalid review mapping." };
  let mapped: MappedReviews;
  try {
    mapped = applyReviewMapping(file.table, m.data, (opts.now ?? (() => new Date()))());
  } catch (err) {
    if (err instanceof ReviewMappingError) return { ok: false, error: err.message };
    throw err;
  }
  if (mapped.validRows === 0) return { ok: false, error: "No reviews would import. Check the column mapping." };

  const adapter = file.format === "csv" ? "csv_import" : "json_import";
  const now = (opts.now ?? (() => new Date()))();
  const lastRun: SourceLastRun = { status: "queued", at: now.toISOString() };
  const [row] = await getDb()
    .insert(sources)
    .values({
      workspaceId: ctx.workspace.id,
      adapter,
      name: truncateText(file.fileName, 120),
      config: {
        kind: "reviews",
        fileName: file.fileName,
        format: file.format,
        platform: m.data.platform,
        subject: m.data.subject,
        mapping: m.data,
        rows: mapped.totalRows,
        validRows: mapped.validRows,
      },
      lastRun,
    })
    .returning({ id: sources.id });
  const sourceId = row!.id;
  await writeAudit(ctx, "source.import_started", { type: "source", id: sourceId }, {
    adapter,
    kind: "reviews",
    platform: m.data.platform,
    fileName: file.fileName,
    rows: mapped.totalRows,
    validRows: mapped.validRows,
    errors: mapped.errors.length,
  });
  try {
    await (opts.enqueue ?? defaultEnqueue)(
      "complaints.import-reviews",
      { workspaceId: ctx.workspace.id, sourceId, format: file.format, content: file.content, mapping: m.data },
      { retryLimit: 0 },
    );
  } catch (err) {
    const failed: SourceLastRun = { status: "error", at: now.toISOString(), error: "Couldn't queue the import job." };
    await getDb().update(sources).set({ lastRun: failed }).where(eq(sources.id, sourceId));
    throw err;
  }
  return { ok: true, data: { sourceId, validRows: mapped.validRows, errorCount: mapped.errors.length } };
}
