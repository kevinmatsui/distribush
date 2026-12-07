import "server-only";

import { and, count, desc, eq } from "drizzle-orm";
import type { CookieReader } from "@/lib/auth/session";
import { requireWorkspace, type WorkspaceContext } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { auditLog, type SourceLastRun, signals, sources } from "@/lib/db/schema";
import { enqueue as defaultEnqueue } from "@/lib/jobs/boss";
import { type ActionResult, invalid } from "@/lib/workspaces/schemas";
import { type ApiAdapterId, adapterReadiness, apiAdapters, isApiAdapter } from "./adapters";
import {
  applyMapping,
  cellOf,
  type ColumnMapping,
  columnMappingSchema,
  detectFormat,
  guessMapping,
  type ImportFormat,
  ImportParseError,
  type MappedImport,
  parseImport,
  type RowError,
} from "./import";
import { importFileSchema, redditConfigFromForm, sourceNameSchema, youtubeConfigFromForm } from "./schemas";

/**
 * Sources and imports (T07). Every exported function authorizes itself first (SPEC security 6):
 * 401 unless signed in and allowlisted, 404 unless a member, 403 below the needed role.
 * Any member can view sources and signals; editors add/delete sources, run them and import files.
 * Ingestion itself runs as pg-boss jobs (lib/sources/jobs.ts).
 */

type Enqueue = typeof defaultEnqueue;
type Opts = { cookies?: CookieReader; enqueue?: Enqueue; now?: () => Date };

const RECENT_SIGNALS = 50;
const PREVIEW_ROWS = 5;
const PREVIEW_ERRORS = 20;

async function writeAudit(
  ctx: WorkspaceContext,
  action: string,
  entity: { type: string; id: string },
  data: Record<string, unknown> = {},
) {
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

export type SourcesOverview = Awaited<ReturnType<typeof getSourcesOverview>>;

/** Sources with their last run, recent signals and which API adapters have credentials. Any member. */
export async function getSourcesOverview(ref: string, opts: Opts = {}) {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies });
  const db = getDb();
  const wsId = ctx.workspace.id;
  const [sourceRows, counts, recent, [total]] = await Promise.all([
    db
      .select({
        id: sources.id,
        adapter: sources.adapter,
        name: sources.name,
        config: sources.config,
        enabled: sources.enabled,
        lastRunAt: sources.lastRunAt,
        lastRun: sources.lastRun,
        createdAt: sources.createdAt,
      })
      .from(sources)
      .where(eq(sources.workspaceId, wsId))
      .orderBy(desc(sources.createdAt), desc(sources.id)),
    db
      .select({ sourceId: signals.sourceId, n: count() })
      .from(signals)
      .where(eq(signals.workspaceId, wsId))
      .groupBy(signals.sourceId),
    db
      .select({
        id: signals.id,
        platform: signals.platform,
        url: signals.url,
        author: signals.author,
        text: signals.text,
        metrics: signals.metrics,
        postedAt: signals.postedAt,
        capturedAt: signals.capturedAt,
      })
      .from(signals)
      .where(eq(signals.workspaceId, wsId))
      .orderBy(desc(signals.capturedAt), desc(signals.id))
      .limit(RECENT_SIGNALS),
    db.select({ n: count() }).from(signals).where(eq(signals.workspaceId, wsId)),
  ]);
  const bySource = new Map(counts.map((c) => [c.sourceId, c.n]));
  return {
    workspace: ctx.workspace,
    role: ctx.role,
    sources: sourceRows.map((s) => ({ ...s, signalCount: bySource.get(s.id) ?? 0 })),
    recentSignals: recent.map((s) => ({ ...s, text: s.text.length > 280 ? `${s.text.slice(0, 279)}…` : s.text })),
    totalSignals: total?.n ?? 0,
    readiness: {
      reddit_api: adapterReadiness("reddit_api"),
      youtube_api: adapterReadiness("youtube_api"),
    },
  };
}

// ---------------------------------------------------------------- API sources

/**
 * Add a Reddit or YouTube source. `fields` are the form's string fields; config is validated by the
 * adapter's schema. Credentials are never part of config: they stay in env. Editors and owners.
 */
export async function createApiSource(
  ref: string,
  adapter: string,
  fields: Record<string, string | undefined>,
  opts: Opts = {},
): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  if (adapter !== "reddit_api" && adapter !== "youtube_api") {
    return { ok: false, error: "Unknown source type.", fieldErrors: { adapter: ["Choose Reddit or YouTube"] } };
  }
  const name = sourceNameSchema.safeParse(fields.name ?? "");
  const rawConfig = adapter === "reddit_api" ? redditConfigFromForm(fields) : youtubeConfigFromForm(fields);
  const config = apiAdapters[adapter].configSchema.safeParse(rawConfig);
  if (!name.success || !config.success) {
    const nameErr = name.success ? undefined : invalid(name.error).fieldErrors._form;
    const cfgErr = config.success ? { fieldErrors: {} } : invalid(config.error);
    return {
      ok: false,
      error: "Please fix the highlighted fields.",
      fieldErrors: { ...cfgErr.fieldErrors, ...(nameErr ? { name: nameErr } : {}) },
    };
  }
  const [row] = await getDb()
    .insert(sources)
    .values({ workspaceId: ctx.workspace.id, adapter, name: name.data, config: config.data as Record<string, unknown> })
    .returning({ id: sources.id });
  await writeAudit(ctx, "source.created", { type: "source", id: row!.id }, { adapter, name: name.data });
  return { ok: true, data: { id: row!.id } };
}

/** Delete a source. Its signals stay (source_id becomes null). Editors and owners. */
export async function deleteSource(ref: string, sourceId: string, opts: Opts = {}): Promise<ActionResult<undefined>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  await ctx.assertInWorkspace(sources, sourceId);
  const [row] = await getDb()
    .delete(sources)
    .where(and(eq(sources.id, sourceId), eq(sources.workspaceId, ctx.workspace.id)))
    .returning({ adapter: sources.adapter, name: sources.name });
  if (row) await writeAudit(ctx, "source.deleted", { type: "source", id: sourceId }, { adapter: row.adapter, name: row.name });
  return { ok: true, data: undefined };
}

/**
 * Queue an ingestion run for an API source. A singleton key per source means a second click while a run
 * is queued doesn't queue another. Refused when the adapter's credentials aren't configured.
 */
export async function runSourceNow(ref: string, sourceId: string, opts: Opts = {}): Promise<ActionResult<{ jobId: string | null }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  await ctx.assertInWorkspace(sources, sourceId);
  const [source] = await getDb()
    .select({ id: sources.id, adapter: sources.adapter, enabled: sources.enabled })
    .from(sources)
    .where(and(eq(sources.id, sourceId), eq(sources.workspaceId, ctx.workspace.id)));
  if (!source || !isApiAdapter(source.adapter)) return { ok: false, error: "Only API sources can be run. Re-import files instead." };
  if (!source.enabled) return { ok: false, error: "This source is disabled." };
  const readiness = adapterReadiness(source.adapter as ApiAdapterId);
  if (!readiness.ready) {
    return { ok: false, error: `${apiAdapters[source.adapter].label} isn't configured. Set ${readiness.missing.join(", ")} in the server env.` };
  }
  const now = (opts.now ?? (() => new Date()))();
  const jobId = await (opts.enqueue ?? defaultEnqueue)(
    "sources.fetch",
    { workspaceId: ctx.workspace.id, sourceId },
    { singletonKey: `sources.fetch:${sourceId}`, retryLimit: 2, retryDelay: 120, retryBackoff: true },
  );
  if (jobId) {
    const lastRun: SourceLastRun = { status: "queued", at: now.toISOString() };
    await getDb().update(sources).set({ lastRun }).where(eq(sources.id, sourceId));
  }
  await writeAudit(ctx, "source.run_requested", { type: "source", id: sourceId }, { adapter: source.adapter, queued: !!jobId });
  return { ok: true, data: { jobId: jobId ?? null } };
}

// ---------------------------------------------------------------- file import

type PreviewSignal = {
  platform: string;
  url: string;
  author: string | null;
  text: string;
  metrics: Record<string, number>;
  postedAt: string | null;
};

export type ImportPreview = {
  fileName: string;
  format: ImportFormat;
  columns: string[];
  totalRows: number;
  /** First rows as cells in `columns` order (arrays: parsed rows have no prototype and can't cross to the client). */
  sampleRows: string[][];
  mapping: ColumnMapping;
  /** Mapping applied to every row. */
  result: {
    validRows: number;
    duplicateRows: number;
    errorCount: number;
    errors: RowError[];
    sample: PreviewSignal[];
  };
};

function summarize(mapped: MappedImport): ImportPreview["result"] {
  return {
    validRows: mapped.validRows,
    duplicateRows: mapped.duplicateRows,
    errorCount: mapped.errors.length,
    errors: mapped.errors.slice(0, PREVIEW_ERRORS),
    sample: mapped.signals.slice(0, PREVIEW_ROWS).map((s) => ({
      platform: s.platform,
      url: s.url,
      author: s.author ?? null,
      text: s.text.length > 200 ? `${s.text.slice(0, 199)}…` : s.text,
      metrics: s.metrics as Record<string, number>,
      postedAt: s.postedAt ? s.postedAt.toISOString() : null,
    })),
  };
}

type ImportInput = { fileName?: unknown; content?: unknown; mapping?: unknown };

function parseFile(input: ImportInput) {
  const file = importFileSchema.safeParse({ fileName: input.fileName, content: input.content });
  if (!file.success) return { ok: false as const, result: invalid(file.error) };
  const format = detectFormat(file.data.fileName, file.data.content);
  try {
    return { ok: true as const, ...file.data, format, table: parseImport(format, file.data.content) };
  } catch (err) {
    if (err instanceof ImportParseError) return { ok: false as const, result: { ok: false as const, error: err.message } };
    throw err;
  }
}

/**
 * Parse an uploaded file and preview a column mapping (the given one, or a guess from the headers).
 * Nothing is stored. Editors and owners (it's the first step of an import).
 */
export async function previewImport(ref: string, input: ImportInput, opts: Opts = {}): Promise<ActionResult<ImportPreview>> {
  await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const file = parseFile(input);
  if (!file.ok) return file.result;
  let mapping: ColumnMapping;
  if (input.mapping === undefined || input.mapping === null) {
    mapping = guessMapping(file.table.columns);
  } else {
    const m = columnMappingSchema.safeParse(input.mapping);
    if (!m.success) return { ok: false, error: m.error.issues[0]?.message ?? "Invalid column mapping." };
    mapping = m.data;
  }
  let mapped: MappedImport;
  try {
    mapped = applyMapping(file.table, mapping, (opts.now ?? (() => new Date()))());
  } catch (err) {
    // A guessed mapping without a URL column still previews the raw table.
    if (err instanceof ImportParseError) return { ok: false, error: err.message };
    if (input.mapping == null) {
      mapped = { signals: [], errors: [], validRows: 0, duplicateRows: 0, totalRows: file.table.rows.length };
    } else {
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
      result: summarize(mapped),
    },
  };
}

/**
 * Validate the file and mapping, record a csv_import/json_import source for provenance, and queue the
 * import job. Refused when no row would import. Editors and owners.
 */
export async function startImport(
  ref: string,
  input: ImportInput,
  opts: Opts = {},
): Promise<ActionResult<{ sourceId: string; validRows: number; errorCount: number }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const file = parseFile(input);
  if (!file.ok) return file.result;
  const m = columnMappingSchema.safeParse(input.mapping);
  if (!m.success) return { ok: false, error: m.error.issues[0]?.message ?? "Invalid column mapping." };
  let mapped: MappedImport;
  try {
    mapped = applyMapping(file.table, m.data, (opts.now ?? (() => new Date()))());
  } catch (err) {
    if (err instanceof ImportParseError) return { ok: false, error: err.message };
    throw err;
  }
  if (mapped.validRows === 0) return { ok: false, error: "No rows would import. Check the column mapping." };

  const adapter = file.format === "csv" ? "csv_import" : "json_import";
  const now = (opts.now ?? (() => new Date()))();
  const lastRun: SourceLastRun = { status: "queued", at: now.toISOString() };
  const [row] = await getDb()
    .insert(sources)
    .values({
      workspaceId: ctx.workspace.id,
      adapter,
      name: file.fileName.slice(0, 120),
      config: { fileName: file.fileName, format: file.format, mapping: m.data, rows: mapped.totalRows, validRows: mapped.validRows },
      lastRun,
    })
    .returning({ id: sources.id });
  const sourceId = row!.id;
  await writeAudit(ctx, "source.import_started", { type: "source", id: sourceId }, {
    adapter,
    fileName: file.fileName,
    rows: mapped.totalRows,
    validRows: mapped.validRows,
    errors: mapped.errors.length,
  });
  try {
    await (opts.enqueue ?? defaultEnqueue)(
      "sources.import",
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
