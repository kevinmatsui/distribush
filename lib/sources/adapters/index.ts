import { csvImportAdapter, jsonImportAdapter } from "../import";
import type { ApiSourceAdapter, FileSourceAdapter, SourceAdapterId } from "../types";
import { redditAdapter } from "./reddit";
import { youtubeAdapter } from "./youtube";

/**
 * Every adapter the app can use. TikTok, Instagram and licensed data vendors are added by the owner later
 * (SPEC "Data sources"); anything added here must use an official API or a licensed provider.
 */
export const apiAdapters = {
  reddit_api: redditAdapter,
  youtube_api: youtubeAdapter,
} as const satisfies Record<string, ApiSourceAdapter<unknown>>;

export const fileAdapters = {
  csv_import: csvImportAdapter,
  json_import: jsonImportAdapter,
} as const satisfies Record<string, FileSourceAdapter>;

export type ApiAdapterId = keyof typeof apiAdapters;

export function isApiAdapter(id: SourceAdapterId): id is ApiAdapterId {
  return id in apiAdapters;
}

/** Env vars an adapter needs, and whether each is set (booleans only, never values). */
export function adapterReadiness(id: ApiAdapterId, env: Record<string, string | undefined> = process.env) {
  const missing = apiAdapters[id].requiredEnv.filter((k) => !env[k]);
  return { ready: missing.length === 0, missing };
}

/** Pick the adapter credentials out of env. Only the adapter's own required vars are passed along. */
export function adapterCredentials(id: ApiAdapterId, env: Record<string, string | undefined> = process.env) {
  return Object.fromEntries(apiAdapters[id].requiredEnv.map((k) => [k, env[k]]));
}
