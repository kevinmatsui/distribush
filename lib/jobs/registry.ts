import { z } from "zod";
import { conversationsFindJobSchema, runConversationsFindJob } from "@/lib/conversations/jobs";
import { RADAR_WEEKLY_CRON, radarRunJobSchema, radarWeeklyJobSchema, runRadarJob, runRadarWeeklyJob } from "@/lib/radar/jobs";
import { fetchJobSchema, importJobSchema, runImportJob, runSourceFetchJob } from "@/lib/sources/jobs";

/**
 * Every background job is declared here with a Zod schema for its payload.
 * The worker validates payloads before running a handler; producers validate before sending.
 * Later tasks add ingestion, AI generation, metric snapshots and digests.
 */
export type JobContext = {
  log: (message: string, extra?: Record<string, unknown>) => void;
};

/**
 * pg-boss v10 queue policy. A send() singletonKey only dedupes on a non-standard queue (or with
 * singletonSeconds): "stately" keeps at most one queued, one retrying and one active job per key.
 */
export type QueuePolicy = "standard" | "short" | "singleton" | "stately";

/** A recurring run registered by the worker with pg-boss `schedule()` (cron in UTC). */
export type JobSchedule = { cron: string; data: object };

type JobDefinition<S extends z.ZodTypeAny> = {
  schema: S;
  /** Defaults to "standard". */
  policy?: QueuePolicy;
  schedule?: JobSchedule;
  handler: (payload: z.infer<S>, ctx: JobContext) => Promise<void>;
};

function defineJob<S extends z.ZodTypeAny>(def: JobDefinition<S>): JobDefinition<S> {
  return def;
}

export const jobs = {
  "system.heartbeat": defineJob({
    schema: z.object({ at: z.string().datetime() }),
    handler: async (payload, ctx) => {
      ctx.log("heartbeat", { at: payload.at });
    },
  }),
  /** Run an official-API source adapter (Reddit, YouTube) and store its signals (T07). */
  "sources.fetch": defineJob({
    schema: fetchJobSchema,
    // Sent with singletonKey = source id: one queued run per source (a double click doesn't queue
    // twice) and never two runs of the same source at once.
    policy: "stately",
    handler: async (payload, ctx) => {
      await runSourceFetchJob(payload, ctx.log);
    },
  }),
  /** Parse an owner-imported CSV/JSON file with its column mapping and store the signals (T07). */
  "sources.import": defineJob({
    schema: importJobSchema,
    handler: async (payload, ctx) => {
      await runImportJob(payload, ctx.log);
    },
  }),
  /** Weekly format radar fan-out (T09): queues `radar.run` for each workspace with short-form signals. */
  "radar.weekly": defineJob({
    schema: radarWeeklyJobSchema,
    policy: "singleton",
    schedule: { cron: RADAR_WEEKLY_CRON, data: {} },
    handler: async (_payload, ctx) => {
      await runRadarWeeklyJob(ctx.log);
    },
  }),
  /** Analyse and score one workspace's short-form signals (T09). Sent with singletonKey = workspace id. */
  "radar.run": defineJob({
    schema: radarRunJobSchema,
    policy: "stately",
    handler: async (payload, ctx) => {
      await runRadarJob(payload, ctx.log);
    },
  }),
  /**
   * Conversation finder (T21): search Reddit (official API, read-only) and imported signals, score intent,
   * draft disclosed replies. Never posts. Sent with singletonKey = workspace id.
   */
  "conversations.find": defineJob({
    schema: conversationsFindJobSchema,
    policy: "stately",
    handler: async (payload, ctx) => {
      await runConversationsFindJob(payload, ctx.log);
    },
  }),
} as const;

export type JobName = keyof typeof jobs;
export type JobPayload<N extends JobName> = z.infer<(typeof jobs)[N]["schema"]>;

export const jobNames = Object.keys(jobs) as JobName[];

export function isJobName(name: string): name is JobName {
  return Object.prototype.hasOwnProperty.call(jobs, name);
}

export function queuePolicy(name: JobName): QueuePolicy {
  return (jobs[name] as { policy?: QueuePolicy }).policy ?? "standard";
}

/** Jobs with a recurring schedule, for the worker to register. */
export function jobSchedules(): { name: JobName; schedule: JobSchedule }[] {
  return jobNames.flatMap((name) => {
    const schedule = (jobs[name] as { schedule?: JobSchedule }).schedule;
    return schedule ? [{ name, schedule }] : [];
  });
}

/** Validate and run one job payload. Throws on invalid payload so pg-boss marks the job failed. */
export async function runJob(name: string, rawPayload: unknown, ctx: JobContext): Promise<void> {
  if (!isJobName(name)) throw new Error(`Unknown job: ${name}`);
  const def = jobs[name] as unknown as JobDefinition<z.ZodTypeAny>;
  const parsed = def.schema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new Error(`Invalid payload for job ${name}: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  await def.handler(parsed.data, ctx);
}
