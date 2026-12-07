/**
 * TEST-ONLY: run queued `radar.run` jobs once, as the worker would, then exit. Used by e2e/radar.spec.ts
 * (spawned with `tsx --conditions=react-server`). The AI client is built with the deterministic
 * MockProvider explicitly, so this can never call a live model whatever AI_PROVIDER says (CLAUDE.md rule 6).
 */
import { createAiClient, MOCK_MODEL, MockProvider } from "@/lib/ai";
import { closeDb } from "@/lib/db";
import { getBoss, stopBoss } from "@/lib/jobs/boss";
import { radarRunJobSchema, runRadarJob } from "@/lib/radar/jobs";

async function main() {
  const boss = await getBoss();
  const ai = createAiClient({
    provider: new MockProvider(),
    config: { provider: "mock", model: MOCK_MODEL, monthlyCapMicroUsd: 50_000_000 },
  });
  let ran = 0;
  for (;;) {
    const jobs = await boss.fetch<object>("radar.run", { batchSize: 10 });
    if (!jobs.length) break;
    for (const job of jobs) {
      try {
        await runRadarJob(radarRunJobSchema.parse(job.data), () => {}, { ai });
        await boss.complete("radar.run", job.id);
      } catch (err) {
        await boss.fail("radar.run", job.id, { message: err instanceof Error ? err.message : "failed" });
      }
      ran++;
    }
  }
  await stopBoss();
  await closeDb();
  console.log(`drained ${ran} radar job(s)`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
