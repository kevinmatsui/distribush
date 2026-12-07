import { getBoss, registerSchedules, stopBoss } from "@/lib/jobs/boss";
import { jobNames, jobSchedules, runJob } from "@/lib/jobs/registry";
import { loadEnvForScripts } from "@/lib/load-env";

async function main() {
  loadEnvForScripts();
  const boss = await getBoss();

  for (const name of jobNames) {
    await boss.work(name, async (batch) => {
      for (const job of batch) {
        await runJob(name, job.data, {
          log: (message, extra) => console.log(`[job:${name}] ${message}`, extra ?? ""),
        });
      }
    });
  }

  await registerSchedules(boss);
  const schedules = jobSchedules().map((s) => `${s.name} (${s.schedule.cron} UTC)`);

  console.log(`[worker] listening on ${jobNames.length} queue(s): ${jobNames.join(", ")}`);
  if (schedules.length) console.log(`[worker] schedules: ${schedules.join(", ")}`);

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal} received, stopping`);
    await stopBoss();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  console.error("[worker] failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
