import { loadEnvConfig } from "@next/env";

/**
 * Load .env / .env.local for standalone Node processes (worker, scripts),
 * the same way Next.js does for the app. Values are never logged.
 */
export function loadEnvForScripts() {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
}
