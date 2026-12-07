import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, type SourceLastRun, sources } from "@/lib/db/schema";
import { adapterCredentials, apiAdapters, isApiAdapter } from "./adapters";
import { SourceApiError, SourceConfigError } from "./http";
import { applyMapping, IMPORT_MAX_BYTES, ImportParseError, parseImport } from "./import";
import { storeSignals } from "./ingest";
import type { ApiSourceAdapter, FetchLike } from "./types";

/**
 * Ingestion job handlers (registered in lib/jobs/registry.ts, run by the worker). Producers enqueue
 * through lib/sources/service.ts, which authorizes the user first; handlers re-check that the source
 * belongs to the workspace in the payload.
 */

export const fetchJobSchema = z.object({ workspaceId: z.string().uuid(), sourceId: z.string().uuid() }).strict();
export const importJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    sourceId: z.string().uuid(),
    format: z.enum(["csv", "json"]),
    // Characters, not bytes; parseImport enforces the byte limit again.
    content: z.string().max(IMPORT_MAX_BYTES),
    mapping: z.unknown(),
  })
  .strict();

export type JobLog = (message: string, extra?: Record<string, unknown>) => void;
export type FetchJobDeps = {
  /** Defaults to the global fetch in the worker; tests must inject a fixture fetch (enforced in http.ts). */
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

/** A message safe to show in the UI and store: ours for known errors, generic otherwise; always redacted. */
export function safeErrorMessage(err: unknown): string {
  let msg: string;
  if (err instanceof SourceApiError || err instanceof SourceConfigError || err instanceof ImportParseError) msg = err.message;
  else if (err instanceof z.ZodError) msg = `Invalid source config: ${err.issues.map((i) => i.path.join(".") || i.code).join(", ")}`;
  else msg = "Unexpected error while ingesting. Check the worker log.";
  return redactErrorText(msg, { secrets: collectSecrets().map((s) => s.value) });
}

async function setLastRun(sourceId: string, lastRun: SourceLastRun, touchRunAt = false) {
  await getDb()
    .update(sources)
    .set(touchRunAt ? { lastRun, lastRunAt: new Date(lastRun.at) } : { lastRun })
    .where(eq(sources.id, sourceId));
}

async function loadSource(workspaceId: string, sourceId: string) {
  const [row] = await getDb()
    .select()
    .from(sources)
    .where(and(eq(sources.id, sourceId), eq(sources.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}

async function auditIngest(workspaceId: string, sourceId: string, data: Record<string, unknown>) {
  await getDb().insert(auditLog).values({
    workspaceId,
    actorUserId: null,
    action: "source.ingested",
    entityType: "source",
    entityId: sourceId,
    data,
  });
}

/** Run an official-API adapter for one source and store what it returns. */
export async function runSourceFetchJob(payload: z.infer<typeof fetchJobSchema>, log: JobLog, deps: FetchJobDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const source = await loadSource(payload.workspaceId, payload.sourceId);
  if (!source) return log("source not found (deleted?)", { sourceId: payload.sourceId });
  if (!source.enabled) return log("source disabled; skipping", { sourceId: source.id });
  if (!isApiAdapter(source.adapter)) throw new Error(`Source ${source.id} is not an API source.`);

  const adapter: ApiSourceAdapter<unknown> = apiAdapters[source.adapter];
  await setLastRun(source.id, { status: "running", at: now().toISOString() });
  try {
    const config = adapter.configSchema.parse(source.config);
    const result = await adapter.fetchSignals(config, {
      fetch: deps.fetch ?? globalThis.fetch,
      credentials: adapterCredentials(source.adapter, deps.env ?? process.env),
      now,
      sleep: deps.sleep,
      log,
    });
    const stored = await storeSignals(source.workspaceId, source.id, result.signals, { now: now() });
    const lastRun: SourceLastRun = {
      status: "ok",
      at: now().toISOString(),
      ...stored,
      requests: result.requests,
      warnings: result.warnings.slice(0, 10),
    };
    await setLastRun(source.id, lastRun, true);
    await auditIngest(source.workspaceId, source.id, { adapter: source.adapter, ...stored, requests: result.requests });
    log("source fetched", { sourceId: source.id, ...stored });
    return lastRun;
  } catch (err) {
    const error = safeErrorMessage(err);
    await setLastRun(source.id, { status: "error", at: now().toISOString(), error }, true);
    log("source fetch failed", { sourceId: source.id, error });
    // Let pg-boss retry later only when it may help (rate limits, 5xx, timeouts).
    if (err instanceof SourceApiError && err.retryable) throw new Error(error);
    return { status: "error" as const, at: now().toISOString(), error };
  }
}

/** Parse an imported file with its column mapping and store the signals. */
export async function runImportJob(payload: z.infer<typeof importJobSchema>, log: JobLog, deps: { now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());
  const source = await loadSource(payload.workspaceId, payload.sourceId);
  if (!source) return log("import source not found (deleted?)", { sourceId: payload.sourceId });
  if (source.adapter !== "csv_import" && source.adapter !== "json_import") {
    throw new Error(`Source ${source.id} is not an import source.`);
  }
  await setLastRun(source.id, { status: "running", at: now().toISOString() });
  try {
    const mapped = applyMapping(parseImport(payload.format, payload.content), payload.mapping as never, now());
    const stored = await storeSignals(source.workspaceId, source.id, mapped.signals, { now: now() });
    const lastRun: SourceLastRun = {
      status: "ok",
      at: now().toISOString(),
      inserted: stored.inserted,
      updated: stored.updated,
      skipped: stored.skipped + mapped.errors.length,
      warnings: mapped.duplicateRows ? [`${mapped.duplicateRows} duplicate URL row(s) in the file were merged.`] : [],
    };
    await setLastRun(source.id, lastRun, true);
    await auditIngest(source.workspaceId, source.id, {
      adapter: source.adapter,
      inserted: stored.inserted,
      updated: stored.updated,
      skipped: lastRun.skipped,
      rows: mapped.totalRows,
    });
    log("import stored", { sourceId: source.id, ...stored });
    return lastRun;
  } catch (err) {
    const error = safeErrorMessage(err);
    await setLastRun(source.id, { status: "error", at: now().toISOString(), error }, true);
    log("import failed", { sourceId: source.id, error });
    return { status: "error" as const, at: now().toISOString(), error };
  }
}
