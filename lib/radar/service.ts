import "server-only";

import { and, count, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { CookieReader } from "@/lib/auth/session";
import { requireWorkspace } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { auditLog, type FormatWeeklyScore, formats, signalFormats, signals } from "@/lib/db/schema";
import { enqueue as defaultEnqueue } from "@/lib/jobs/boss";
import type { ActionResult } from "@/lib/workspaces/schemas";
import { SHORT_FORM_PLATFORMS } from "./cluster";

/**
 * Radar page data and the "Run now" request (T09). Every function authorizes first (SPEC security 6):
 * any member can view; editors and owners can queue a run.
 */

type Opts = { cookies?: CookieReader; enqueue?: typeof defaultEnqueue };

const MAX_LISTED = 30;
const RUN_ACTIONS = ["radar.run_requested", "radar.ran", "radar.failed"] as const;

export type RadarExample = {
  id: string;
  platform: string;
  url: string;
  author: string | null;
  hook: string;
  metrics: Record<string, number>;
  postedAt: Date | null;
};

export type RadarFormat = {
  id: string;
  name: string;
  platform: string;
  formatType: string;
  structure: string;
  hookPattern: string;
  sound: string | null;
  current: FormatWeeklyScore | null;
  history: FormatWeeklyScore[];
  rising: boolean;
  examples: RadarExample[];
};

export type RadarLastRun =
  | { status: "queued"; at: Date }
  | { status: "failed"; at: Date; error: string }
  | {
      status: "ok";
      at: Date;
      week: string;
      analysed: number;
      pending: number;
      formats: number;
      rising: number;
      warnings: string[];
    };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function toLastRun(row: { action: string; data: Record<string, unknown>; createdAt: Date } | undefined): RadarLastRun | null {
  if (!row) return null;
  const d = row.data;
  if (row.action === "radar.run_requested") return { status: "queued", at: row.createdAt };
  if (row.action === "radar.failed") return { status: "failed", at: row.createdAt, error: typeof d.error === "string" ? d.error : "Unknown error" };
  return {
    status: "ok",
    at: row.createdAt,
    week: typeof d.week === "string" ? d.week : "",
    analysed: num(d.analysed),
    pending: num(d.pending),
    formats: num(d.formats),
    rising: num(d.rising),
    warnings: Array.isArray(d.warnings) ? d.warnings.filter((w): w is string => typeof w === "string").slice(0, 10) : [],
  };
}

/** Rising formats (and the rest of the scored week) with example signals. Any member. */
export async function getRadar(ref: string, opts: Opts = {}) {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies });
  const db = getDb();
  const wsId = ctx.workspace.id;

  const [rows, [shortForm], [analysed], [lastRunRow]] = await Promise.all([
    db
      .select()
      .from(formats)
      .where(and(eq(formats.workspaceId, wsId), isNotNull(formats.clusterKey), isNotNull(formats.scoredWeek)))
      .orderBy(desc(formats.rising), desc(formats.currentScore), formats.name, formats.id),
    db
      .select({ n: count() })
      .from(signals)
      .where(and(eq(signals.workspaceId, wsId), inArray(signals.platform, [...SHORT_FORM_PLATFORMS]))),
    db.select({ n: count() }).from(signalFormats).where(eq(signalFormats.workspaceId, wsId)),
    db
      .select({ action: auditLog.action, data: auditLog.data, createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, wsId), inArray(auditLog.action, [...RUN_ACTIONS])))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1),
  ]);

  // The latest scored week; formats scored for an older week (before a newer run) are left out.
  const week = rows.reduce<string | null>((w, r) => (r.scoredWeek && (!w || r.scoredWeek > w) ? r.scoredWeek : w), null);
  const inWeek = rows.filter((r) => r.scoredWeek === week);
  const active = inWeek.filter((r) => r.weeklyScores.some((s) => s.week === week));
  const listed = active.slice(0, MAX_LISTED * 2);

  const exampleIds = [...new Set(listed.flatMap((f) => f.exampleSignalIds))];
  const exampleRows = exampleIds.length
    ? await db
        .select({
          id: signals.id,
          platform: signals.platform,
          url: signals.url,
          author: signals.author,
          text: signals.text,
          metrics: signals.metrics,
          postedAt: signals.postedAt,
          hook: signalFormats.hook,
        })
        .from(signals)
        .leftJoin(signalFormats, eq(signalFormats.signalId, signals.id))
        .where(and(eq(signals.workspaceId, wsId), inArray(signals.id, exampleIds)))
    : [];
  const byId = new Map(exampleRows.map((e) => [e.id, e]));

  const toView = (f: (typeof rows)[number]): RadarFormat => ({
    id: f.id,
    name: f.name,
    platform: f.platform,
    formatType: f.formatType,
    structure: f.structure,
    hookPattern: f.hookPattern,
    sound: f.sound,
    current: f.weeklyScores.find((s) => s.week === week) ?? null,
    history: f.weeklyScores.slice(-8),
    rising: f.rising,
    examples: f.exampleSignalIds.flatMap((id) => {
      const e = byId.get(id);
      if (!e) return [];
      const hook = e.hook || e.text.split(/\r?\n/).find((l) => l.trim())?.trim() || "";
      return [{ id: e.id, platform: e.platform, url: e.url, author: e.author, hook: hook.slice(0, 300), metrics: e.metrics, postedAt: e.postedAt }];
    }),
  });

  return {
    workspace: ctx.workspace,
    role: ctx.role,
    week,
    rising: listed.filter((f) => f.rising).slice(0, MAX_LISTED).map(toView),
    cooling: listed.filter((f) => !f.rising).slice(0, MAX_LISTED).map(toView),
    stats: { shortFormSignals: shortForm?.n ?? 0, analysed: analysed?.n ?? 0 },
    lastRun: toLastRun(lastRunRow),
  };
}

export type RadarOverview = Awaited<ReturnType<typeof getRadar>>;

/** Queue a radar run for this workspace now. Editors and owners. `jobId` is null if one is already queued. */
export async function requestRadarRun(ref: string, opts: Opts = {}): Promise<ActionResult<{ jobId: string | null }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const enqueue = opts.enqueue ?? defaultEnqueue;
  const entry = { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, entityType: "workspace", entityId: ctx.workspace.id };
  // Audited BEFORE sending, so the worker's "radar.ran" entry is always newer than the request it served.
  await getDb().insert(auditLog).values({ ...entry, action: "radar.run_requested", data: {} });
  let jobId: string | null;
  try {
    jobId = await enqueue("radar.run", { workspaceId: ctx.workspace.id }, { singletonKey: ctx.workspace.id });
  } catch (err) {
    await getDb()
      .insert(auditLog)
      .values({ ...entry, action: "radar.failed", data: { error: "The run could not be queued. Try again." } });
    throw err;
  }
  // null: a run for this workspace is already queued (stately queue + singleton key); it covers this request.
  return { ok: true, data: { jobId } };
}
