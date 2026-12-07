/**
 * TEST-ONLY: run queued `sources.import` jobs once, exactly as the worker would, then exit.
 * Used by e2e/sources.spec.ts (spawned with `tsx --conditions=react-server`) so the e2e covers the real
 * job path without running the full worker. Import jobs make no network calls; `sources.fetch` jobs
 * (which would call Reddit/YouTube) are deliberately NOT touched here.
 */
import { closeDb } from "@/lib/db";
import { getBoss, stopBoss } from "@/lib/jobs/boss";
import { runJob } from "@/lib/jobs/registry";

async function main() {
  const boss = await getBoss();
  let ran = 0;
  for (;;) {
    const jobs = await boss.fetch<object>("sources.import", { batchSize: 10 });
    if (!jobs.length) break;
    for (const job of jobs) {
      try {
        await runJob("sources.import", job.data, { log: () => {} });
        await boss.complete("sources.import", job.id);
      } catch (err) {
        await boss.fail("sources.import", job.id, { message: err instanceof Error ? err.message : "failed" });
      }
      ran++;
    }
  }
  await stopBoss();
  await closeDb();
  console.log(`drained ${ran} import job(s)`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
