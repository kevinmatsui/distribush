import { afterAll, describe, expect, it } from "vitest";
import { bossOptions } from "@/lib/jobs/boss";
import { jobNames, jobSchedules, queuePolicy } from "@/lib/jobs/registry";

describe("pg-boss roles", () => {
  it("the web process only sends: no supervision or schedule timers, small pool", () => {
    expect(bossOptions("producer", "postgres://x")).toEqual({
      connectionString: "postgres://x",
      schema: "pgboss",
      supervise: false,
      schedule: false,
      max: 2,
    });
    const worker = bossOptions("worker", "postgres://x");
    expect(worker).toEqual({ connectionString: "postgres://x", schema: "pgboss" });
  });

  it("every job has a queue policy; source fetches dedupe per key", () => {
    expect(jobNames.map((n) => [n, queuePolicy(n)])).toEqual([
      ["system.heartbeat", "standard"],
      ["sources.fetch", "stately"],
      ["sources.import", "standard"],
      ["radar.weekly", "singleton"],
      ["radar.run", "stately"],
      ["complaints.import-reviews", "standard"],
      ["complaints.mine", "stately"],
    ]);
  });

  it("schedules the weekly format radar for Monday 06:00 UTC", () => {
    expect(jobSchedules()).toEqual([{ name: "radar.weekly", schedule: { cron: "0 6 * * 1", data: {} } }]);
  });
});

// Needs Postgres (docker compose locally, a service container in CI).
describe.runIf(!!process.env.DATABASE_URL)("pg-boss queue round trip", () => {
  afterAll(async () => {
    const { stopBoss } = await import("@/lib/jobs/boss");
    await stopBoss();
  });

  it("enqueues a validated heartbeat and a worker receives it", async () => {
    const { enqueue, getBoss } = await import("@/lib/jobs/boss");
    const at = new Date().toISOString();
    const id = await enqueue("system.heartbeat", { at });
    expect(id).toBeTruthy();

    const boss = await getBoss();
    const [job] = await boss.fetch<{ at: string }>("system.heartbeat");
    expect(job?.data.at).toBeDefined();
    if (job) await boss.complete("system.heartbeat", job.id);
  });

  it("refuses to enqueue an invalid payload", async () => {
    const { enqueue } = await import("@/lib/jobs/boss");
    // @ts-expect-error invalid payload on purpose
    await expect(enqueue("system.heartbeat", { at: 42 })).rejects.toThrow();
  });
});
