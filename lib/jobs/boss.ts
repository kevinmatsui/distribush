import PgBoss from "pg-boss";
import { serverEnv } from "@/lib/env";
import { jobNames, jobs, jobSchedules, queuePolicy, type JobName, type JobPayload } from "./registry";

/**
 * Two kinds of pg-boss instance:
 * - "worker" (worker/index.ts, test helpers): runs maintenance (expiry, retries, archiving) and schedules.
 * - "producer" (the Next.js server, via enqueue()): only sends jobs. No supervision or schedule timers in the
 *   web process, and a small connection pool. Started lazily on the first enqueue.
 * Both create every registered queue with its policy (idempotent).
 */
export type BossRole = "worker" | "producer";

export function bossOptions(role: BossRole, connectionString: string): PgBoss.ConstructorOptions {
  const base = { connectionString, schema: "pgboss" };
  return role === "worker" ? base : { ...base, supervise: false, schedule: false, max: 2 };
}

const instances: Partial<Record<BossRole, Promise<PgBoss>>> = {};

/** Create each registered queue with its policy, and fix the policy of a queue created before it was set. */
export async function ensureQueues(boss: PgBoss) {
  for (const name of jobNames) {
    const policy = queuePolicy(name);
    await boss.createQueue(name, { name, policy });
    const existing = await boss.getQueue(name);
    if (existing && existing.policy !== policy) await boss.updateQueue(name, { name, policy });
  }
}

/**
 * Register every recurring job (registry `schedule`) with pg-boss, in UTC. Idempotent: pg-boss keeps one
 * schedule per queue name, so re-registering on each worker start just updates it. Worker only: the
 * producer instance has scheduling turned off.
 */
export async function registerSchedules(boss: PgBoss) {
  for (const { name, schedule } of jobSchedules()) {
    await boss.schedule(name, schedule.cron, schedule.data, { tz: "UTC" });
  }
}

async function startBoss(role: BossRole): Promise<PgBoss> {
  const instance = new PgBoss(bossOptions(role, serverEnv().DATABASE_URL));
  instance.on("error", (err) => console.error(`[pg-boss:${role}]`, err.message));
  await instance.start();
  await ensureQueues(instance);
  return instance;
}

function bossFor(role: BossRole): Promise<PgBoss> {
  // Cache the promise, not the instance, so concurrent first calls share one start().
  let p = instances[role];
  if (!p) {
    p = startBoss(role);
    p.catch(() => {
      if (instances[role] === p) delete instances[role];
    });
    instances[role] = p;
  }
  return p;
}

/** The full instance for the worker process (and test helpers that act as the worker). */
export function getBoss(): Promise<PgBoss> {
  return bossFor("worker");
}

/** Enqueue a job after validating its payload against the registry schema. Send-only; safe in the web process. */
export async function enqueue<N extends JobName>(name: N, payload: JobPayload<N>, options?: PgBoss.SendOptions) {
  const data = jobs[name].schema.parse(payload) as object;
  const b = await bossFor("producer");
  return options ? b.send(name, data, options) : b.send(name, data);
}

export async function stopBoss() {
  const running = Object.entries(instances) as [BossRole, Promise<PgBoss>][];
  for (const [role] of running) delete instances[role];
  for (const [, p] of running) {
    const b = await p.catch(() => undefined);
    await b?.stop({ graceful: true });
  }
}
