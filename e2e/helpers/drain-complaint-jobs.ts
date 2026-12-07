/**
 * TEST-ONLY: run queued `complaints.import-reviews` and `complaints.mine` jobs once, exactly as the worker
 * would, then exit. Used by e2e/complaints.spec.ts (spawned with `tsx --conditions=react-server`) so the e2e
 * covers the real job path without running the full worker. Review imports make no network calls; mining
 * calls the AI layer, so this refuses to run unless the mock provider is selected (CLAUDE.md rule 6).
 */
import { closeDb } from "@/lib/db";
import { getBoss, stopBoss } from "@/lib/jobs/boss";
import { runJob } from "@/lib/jobs/registry";

const QUEUES = ["complaints.import-reviews", "complaints.mine"] as const;

async function main() {
  const provider = (process.env.AI_PROVIDER ?? "").trim();
  if (provider !== "" && provider !== "mock") {
    throw new Error("drain-complaint-jobs runs only with the mock AI provider (AI_PROVIDER unset or mock).");
  }
  const boss = await getBoss();
  let ran = 0;
  for (const queue of QUEUES) {
    for (;;) {
      const jobs = await boss.fetch<object>(queue, { batchSize: 10 });
      if (!jobs.length) break;
      for (const job of jobs) {
        try {
          await runJob(queue, job.data, { log: () => {} });
          await boss.complete(queue, job.id);
        } catch (err) {
          await boss.fail(queue, job.id, { message: err instanceof Error ? err.message : "failed" });
        }
        ran++;
      }
    }
  }
  await stopBoss();
  await closeDb();
  console.log(`drained ${ran} complaint job(s)`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
