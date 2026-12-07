import PgBoss from "pg-boss";
import { serverEnv } from "@/lib/env";
import { jobNames, jobs, type JobName, type JobPayload } from "./registry";

let boss: PgBoss | undefined;

export async function getBoss(): Promise<PgBoss> {
  if (!boss) {
    const instance = new PgBoss({ connectionString: serverEnv().DATABASE_URL, schema: "pgboss" });
    instance.on("error", (err) => console.error("[pg-boss]", err.message));
    await instance.start();
    for (const name of jobNames) {
      await instance.createQueue(name);
    }
    boss = instance;
  }
  return boss;
}

/** Enqueue a job after validating its payload against the registry schema. */
export async function enqueue<N extends JobName>(name: N, payload: JobPayload<N>, options?: PgBoss.SendOptions) {
  const data = jobs[name].schema.parse(payload) as object;
  const b = await getBoss();
  return options ? b.send(name, data, options) : b.send(name, data);
}

export async function stopBoss() {
  if (boss) {
    await boss.stop({ graceful: true });
    boss = undefined;
  }
}
