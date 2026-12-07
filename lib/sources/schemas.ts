import { z } from "zod";
import { IMPORT_MAX_BYTES } from "./fields";

/** Input validation for the sources UI (server actions). Adapter configs are validated by each adapter. */

export const SOURCE_NAME_MAX = 120;
export const FILE_NAME_MAX = 200;

export const sourceNameSchema = z.string().trim().min(1, "Enter a name").max(SOURCE_NAME_MAX);

/** Split a textarea into entries: one per line (and, if `commas`, also comma-separated). Blank entries dropped. */
export function splitList(raw: string | undefined, { commas = false } = {}): string[] {
  if (!raw) return [];
  const parts = raw.split(commas ? /[\n,]+/ : /\n+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const v = p.trim();
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
}

const checkbox = (v: string | undefined) => v === "on" || v === "true";
const optionalNumber = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** Reddit form fields -> raw adapter config (validated afterwards by redditConfigSchema). */
export function redditConfigFromForm(v: Record<string, string | undefined>) {
  return {
    subreddits: splitList(v.subreddits, { commas: true }),
    keywords: splitList(v.keywords),
    sort: v.sort || undefined,
    timeWindow: v.timeWindow || undefined,
    limitPerQuery: optionalNumber(v.limitPerQuery),
    includeNsfw: checkbox(v.includeNsfw),
  };
}

/** YouTube form fields -> raw adapter config (validated afterwards by youtubeConfigSchema). */
export function youtubeConfigFromForm(v: Record<string, string | undefined>) {
  return {
    queries: splitList(v.queries),
    order: v.order || undefined,
    maxResults: optionalNumber(v.maxResults),
    publishedWithinDays: optionalNumber(v.publishedWithinDays) ?? null,
    shortsOnly: checkbox(v.shortsOnly),
    regionCode: v.regionCode?.trim() ? v.regionCode.trim().toUpperCase() : null,
  };
}

export const importFileSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1, "Choose a file")
    .max(FILE_NAME_MAX)
    // Display only; strip any path the browser might include.
    .transform((n) => n.split(/[\\/]/).pop()!),
  content: z
    .string()
    .min(1, "The file is empty")
    .refine((c) => new TextEncoder().encode(c).length <= IMPORT_MAX_BYTES, `Files can be up to ${IMPORT_MAX_BYTES / 1024 / 1024} MB`),
});
