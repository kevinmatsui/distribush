/**
 * TEST-ONLY: run queued `conversations.find` jobs once, as the worker would, then exit. Used by
 * e2e/conversations.spec.ts (spawned with `tsx --conditions=react-server`).
 * - The AI client is built with the deterministic MockProvider explicitly, so this can never call a live model.
 * - Reddit is replayed from the recorded fixtures in tests/fixtures/sources with fake credentials; any request
 *   without a fixture throws, so this can never reach the real Reddit API (CLAUDE.md rule 6).
 */
import { createAiClient, MOCK_MODEL, MockProvider } from "@/lib/ai";
import { conversationsFindJobSchema, runConversationsFindJob } from "@/lib/conversations/jobs";
import { closeDb } from "@/lib/db";
import { getBoss, stopBoss } from "@/lib/jobs/boss";
import { fixtureFetch } from "../../tests/helpers/fixture-fetch";

const FIXTURE_ENV = {
  REDDIT_CLIENT_ID: "fixture-client-id",
  REDDIT_CLIENT_SECRET: "fixture-client-secret",
  REDDIT_USER_AGENT: "web:distribution-engine-e2e:0.1 (by /u/fixture)",
};

async function main() {
  const boss = await getBoss();
  const ai = createAiClient({
    provider: new MockProvider(),
    config: { provider: "mock", model: MOCK_MODEL, monthlyCapMicroUsd: 50_000_000 },
  });
  const { fetch } = fixtureFetch([
    { method: "POST", match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
    { match: "oauth.reddit.com/search", fixture: "reddit-search-invoicing.json" },
    { match: /^oauth\.reddit\.com\/r\/[A-Za-z0-9_]+\/search$/, fixture: "reddit-new-smallbusiness.json" },
  ]);
  let ran = 0;
  for (;;) {
    const jobs = await boss.fetch<object>("conversations.find", { batchSize: 10 });
    if (!jobs.length) break;
    for (const job of jobs) {
      try {
        await runConversationsFindJob(conversationsFindJobSchema.parse(job.data), () => {}, {
          ai,
          fetch,
          env: FIXTURE_ENV,
          sleep: async () => {},
        });
        await boss.complete("conversations.find", job.id);
      } catch (err) {
        await boss.fail("conversations.find", job.id, { message: err instanceof Error ? err.message : "failed" });
      }
      ran++;
    }
  }
  await stopBoss();
  await closeDb();
  console.log(`drained ${ran} conversation job(s)`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
