import { z } from "zod";
import { mineJobSchema, reviewImportJobSchema, runReviewImportJob } from "@/lib/complaints/jobs";
import { runMiningJob } from "@/lib/complaints/mine";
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

type JobDefinition<S extends z.ZodTypeAny> = {
  schema: S;
  /** Defaults to "standard". */
  policy?: QueuePolicy;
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
  /** Store an imported review export (App Store, Google Play, G2, Trustpilot, ...) as signals (T08). */
  "complaints.import-reviews": defineJob({
    schema: reviewImportJobSchema,
    handler: async (payload, ctx) => {
      await runReviewImportJob(payload, ctx.log);
    },
  }),
  /** Cluster complaints from the workspace's reviews and threads with the AI layer (T08). */
  "complaints.mine": defineJob({
    schema: mineJobSchema,
    // Sent with singletonKey = workspace id: one queued run per workspace, never two at once.
    policy: "stately",
    handler: async (payload, ctx) => {
      await runMiningJob(payload, ctx.log);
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
