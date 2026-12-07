import "server-only";

import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, signals, workspaces } from "@/lib/db/schema";
import { SHORT_FORM_PLATFORMS } from "./cluster";
import { type RadarRunDeps, runRadar } from "./run";
import { isIsoWeek, lastCompleteWeek } from "./weeks";

/**
 * Format radar jobs (registered in lib/jobs/registry.ts, run by the worker):
 * - `radar.weekly` runs on a pg-boss schedule (Mondays 06:00 UTC) and queues one `radar.run` per workspace
 *   that has short-form signals, all for the week that just ended.
 * - `radar.run` analyses and scores one workspace. Its queue is "stately" and runs are sent with the
 *   workspace id as singleton key, so a workspace never has two runs queued or running at once.
 */

const isoWeekString = z.string().refine(isIsoWeek, "must be an ISO week like 2026-W49");
export const radarRunJobSchema = z.object({ workspaceId: z.string().uuid(), week: isoWeekString.optional() }).strict();
export const radarWeeklyJobSchema = z.object({}).passthrough();

export const RADAR_WEEKLY_CRON = "0 6 * * 1";

type Log = (message: string, extra?: Record<string, unknown>) => void;
type Send = (payload: z.infer<typeof radarRunJobSchema>) => Promise<string | null>;

async function audit(workspaceId: string, action: string, data: Record<string, unknown>) {
  await getDb().insert(auditLog).values({ workspaceId, actorUserId: null, action, entityType: "workspace", entityId: workspaceId, data });
}

export async function runRadarJob(payload: z.infer<typeof radarRunJobSchema>, log: Log, deps: RadarRunDeps = {}) {
  const [ws] = await getDb().select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, payload.workspaceId)).limit(1);
  if (!ws) return log("workspace not found (deleted?)", { workspaceId: payload.workspaceId });
  try {
    const result = await runRadar(ws.id, { week: payload.week }, { ...deps, log });
    await audit(ws.id, "radar.ran", { ...result, warnings: result.warnings.slice(0, 10) });
    log("radar run finished", { workspaceId: ws.id, week: result.week, analysed: result.analysed, formats: result.formats });
    return result;
  } catch (err) {
    // Store only our own text; the worker log gets the error class.
    const error = redactErrorText("The radar run failed unexpectedly. Check the worker log.", {
      secrets: collectSecrets().map((s) => s.value),
    });
    await audit(ws.id, "radar.failed", { error });
    log("radar run failed", { workspaceId: ws.id, error: err instanceof Error ? err.name : "unknown" });
    // pg-boss stores the thrown message with the job: rethrow our own text, never the raw error.
    throw new Error(error);
  }
}

/** Fan out: one `radar.run` per workspace with short-form signals, for the week that just ended. */
export async function runRadarWeeklyJob(log: Log, deps: { send?: Send; now?: () => Date } = {}) {
  const week = lastCompleteWeek((deps.now ?? (() => new Date()))());
  const send: Send =
    deps.send ??
    (async (payload) => {
      // Imported lazily: lib/jobs/boss imports the job registry, which imports this module.
      const { enqueue } = await import("@/lib/jobs/boss");
      return enqueue("radar.run", payload, { singletonKey: payload.workspaceId });
    });
  const rows = await getDb()
    .selectDistinct({ workspaceId: signals.workspaceId })
    .from(signals)
    .where(inArray(signals.platform, [...SHORT_FORM_PLATFORMS]))
    .orderBy(signals.workspaceId);
  let queued = 0;
  for (const { workspaceId } of rows) {
    if (await send({ workspaceId, week })) queued++;
  }
  log("radar weekly fan-out", { week, workspaces: rows.length, queued });
  return { week, workspaces: rows.length, queued };
}
