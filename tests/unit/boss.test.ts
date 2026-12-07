import { afterAll, describe, expect, it } from "vitest";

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
