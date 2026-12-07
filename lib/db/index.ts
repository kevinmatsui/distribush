import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { serverEnv } from "@/lib/env";
import * as schema from "./schema";

let client: ReturnType<typeof postgres> | undefined;

function getClient() {
  client ??= postgres(serverEnv().DATABASE_URL, { max: 10 });
  return client;
}

export function getDb() {
  return drizzle(getClient(), { schema });
}

export async function closeDb() {
  if (client) {
    await client.end({ timeout: 5 });
    client = undefined;
  }
}
