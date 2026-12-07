import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/lib/db/schema";
import { SEED_WORKSPACE_SLUG, seedDemo } from "@/lib/db/seed";
import { parseServerEnv } from "@/lib/env";
import { loadEnvForScripts } from "@/lib/load-env";

async function main() {
  loadEnvForScripts();
  const env = parseServerEnv(process.env);
  const sql = postgres(env.DATABASE_URL, { max: 1 });
  try {
    await seedDemo(drizzle(sql, { schema }));
    console.log(`Seeded demo workspace "${SEED_WORKSPACE_SLUG}" (idempotent).`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err: unknown) => {
  console.error("Seed failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
