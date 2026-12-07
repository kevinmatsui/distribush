import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, type SourceLastRun, sources } from "@/lib/db/schema";
import { IMPORT_MAX_BYTES, ImportParseError, parseImport } from "@/lib/sources/import";
import { storeSignals } from "@/lib/sources/ingest";
import { applyReviewMapping, ReviewMappingError } from "./reviews";

/**
 * Job payloads and the review-import handler (T08). Registered in lib/jobs/registry.ts. Producers enqueue
 * through lib/complaints/service.ts, which authorizes the user first; handlers re-check that the source or
 * run belongs to the workspace in the payload.
 */

export const mineJobSchema = z.object({ workspaceId: z.string().uuid(), runId: z.string().uuid() }).strict();
export type MineJobPayload = z.infer<typeof mineJobSchema>;

export const reviewImportJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    sourceId: z.string().uuid(),
    format: z.enum(["csv", "json"]),
    // Characters, not bytes; parseImport enforces the byte limit again.
    content: z.string().max(IMPORT_MAX_BYTES),
    mapping: z.unknown(),
  })
  .strict();
export type ReviewImportJobPayload = z.infer<typeof reviewImportJobSchema>;

export type JobLog = (message: string, extra?: Record<string, unknown>) => void;

function safeImportError(err: unknown): string {
  const msg =
    err instanceof ImportParseError || err instanceof ReviewMappingError
      ? err.message
      : err instanceof z.ZodError
        ? `Invalid review mapping: ${err.issues.map((i) => i.path.join(".") || i.code).join(", ")}`
        : "Unexpected error while importing reviews. Check the worker log.";
  return redactErrorText(msg, { secrets: collectSecrets().map((s) => s.value) });
}

async function setLastRun(sourceId: string, lastRun: SourceLastRun, touchRunAt = false) {
  await getDb()
    .update(sources)
    .set(touchRunAt ? { lastRun, lastRunAt: new Date(lastRun.at) } : { lastRun })
    .where(eq(sources.id, sourceId));
}

/** Parse an imported review export with its mapping and store the reviews as signals (deduped by key URL). */
export async function runReviewImportJob(payload: ReviewImportJobPayload, log: JobLog, deps: { now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());
  const db = getDb();
  const [source] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.id, payload.sourceId), eq(sources.workspaceId, payload.workspaceId)))
    .limit(1);
  if (!source) return log("review import source not found (deleted?)", { sourceId: payload.sourceId });
  if ((source.adapter !== "csv_import" && source.adapter !== "json_import") || source.config.kind !== "reviews") {
    throw new Error(`Source ${source.id} is not a review import.`);
  }
  await setLastRun(source.id, { status: "running", at: now().toISOString() });
  try {
    const mapped = applyReviewMapping(parseImport(payload.format, payload.content), payload.mapping as never, now());
    const stored = await storeSignals(source.workspaceId, source.id, mapped.signals, { now: now() });
    const lastRun: SourceLastRun = {
      status: "ok",
      at: now().toISOString(),
      inserted: stored.inserted,
      updated: stored.updated,
      skipped: stored.skipped + mapped.errors.length,
      warnings: mapped.duplicateRows ? [`${mapped.duplicateRows} duplicate review row(s) in the file were merged.`] : [],
    };
    await setLastRun(source.id, lastRun, true);
    await db.insert(auditLog).values({
      workspaceId: source.workspaceId,
      actorUserId: null,
      action: "source.ingested",
      entityType: "source",
      entityId: source.id,
      data: { adapter: source.adapter, kind: "reviews", inserted: stored.inserted, updated: stored.updated, skipped: lastRun.skipped, rows: mapped.totalRows },
    });
    log("reviews stored", { sourceId: source.id, ...stored });
    return lastRun;
  } catch (err) {
    const error = safeImportError(err);
    await setLastRun(source.id, { status: "error", at: now().toISOString(), error }, true);
    log("review import failed", { sourceId: source.id, error });
    return { status: "error" as const, at: now().toISOString(), error };
  }
}
