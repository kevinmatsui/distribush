import { existsSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { parseServerEnv } from "@/lib/env";
import { loadEnvForScripts } from "@/lib/load-env";

async function main() {
  loadEnvForScripts();
  const env = parseServerEnv(process.env);
  const migrationsFolder = path.join(process.cwd(), "drizzle");

  if (!existsSync(path.join(migrationsFolder, "meta", "_journal.json"))) {
    console.log("No migrations yet (drizzle/meta/_journal.json missing). Nothing to do.");
    return;
  }

  const sql = postgres(env.DATABASE_URL, { max: 1 });
  try {
    await migrate(drizzle(sql), { migrationsFolder });
    console.log("Migrations applied.");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err: unknown) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
