import { z } from "zod";
import { createSourceHttp, RateLimiter, safeReason, SourceApiError, SourceConfigError } from "../http";
import { AUTHOR_MAX, canonicalUrl, cleanText } from "../normalize";
import type { AdapterDeps, ApiSourceAdapter, FetchResult, SignalDraft } from "../types";

/**
 * YouTube Data API v3, read-only, with the owner's API key from env (sent in the X-Goog-Api-Key header,
 * so it never appears in a URL or log line). search.list finds videos, videos.list adds statistics.
 * Docs: https://developers.google.com/youtube/v3/docs/search/list and .../videos/list.
 *
 * Quota: search.list costs 100 units, videos.list 1 unit (default project quota is 10,000 units/day),
 * so a run is capped at YOUTUBE_MAX_QUERIES searches.
 */

export const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_HOSTS = ["www.googleapis.com"] as const;
export const YOUTUBE_MIN_INTERVAL_MS = 250;
export const YOUTUBE_MAX_WAIT_MS = 30_000;
export const YOUTUBE_MAX_QUERIES = 5;

export const youtubeConfigSchema = z
  .object({
    queries: z
      .array(z.string().trim().min(2, "Queries need at least 2 characters").max(100))
      .min(1, "Add at least one search query")
      .max(YOUTUBE_MAX_QUERIES, `At most ${YOUTUBE_MAX_QUERIES} queries (each search costs 100 quota units)`),
    order: z.enum(["relevance", "date", "viewCount"]).default("relevance"),
    maxResults: z.coerce.number().int().min(1).max(50).default(25),
    publishedWithinDays: z.coerce.number().int().min(1).max(365).nullish(),
    /** videoDuration=short (under 4 minutes): closest the API gets to "Shorts". */
    shortsOnly: z.boolean().default(false),
    regionCode: z
      .string()
      .regex(/^[A-Z]{2}$/, "Two-letter country code, e.g. US")
      .nullish(),
  })
  .strict();
export type YoutubeConfig = z.infer<typeof youtubeConfigSchema>;

const searchSchema = z.object({
  items: z.array(z.object({ id: z.object({ kind: z.string(), videoId: z.string().optional() }) })).default([]),
});

const count = z.union([z.string().regex(/^\d+$/), z.number()]).transform(Number).optional();
const videoSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/),
  snippet: z
    .object({
      title: z.string().default(""),
      description: z.string().nullish(),
      channelTitle: z.string().nullish(),
      publishedAt: z.string().nullish(),
    })
    .default({}),
  statistics: z.object({ viewCount: count, likeCount: count, commentCount: count }).default({}),
});
const videosSchema = z.object({ items: z.array(z.unknown()).default([]) });

export function youtubeSearchUrl(c: YoutubeConfig, query: string, now: Date): string {
  const p = new URLSearchParams({ part: "id", type: "video", q: query, order: c.order, maxResults: String(c.maxResults) });
  if (c.publishedWithinDays) p.set("publishedAfter", new Date(now.getTime() - c.publishedWithinDays * 86_400_000).toISOString());
  if (c.shortsOnly) p.set("videoDuration", "short");
  if (c.regionCode) p.set("regionCode", c.regionCode);
  return `${YOUTUBE_API_BASE}/search?${p.toString()}`;
}

export function toYoutubeSignal(v: z.infer<typeof videoSchema>): SignalDraft | null {
  const url = canonicalUrl(`https://www.youtube.com/watch?v=${v.id}`);
  if (!url) return null;
  const title = cleanText(v.snippet.title);
  const desc = cleanText(v.snippet.description);
  const posted = v.snippet.publishedAt ? new Date(v.snippet.publishedAt) : null;
  const s = v.statistics;
  return {
    platform: "youtube",
    url,
    author: v.snippet.channelTitle ? cleanText(v.snippet.channelTitle, AUTHOR_MAX) : null,
    text: cleanText(desc ? `${title}\n\n${desc}` : title),
    metrics: {
      ...(s.viewCount !== undefined ? { views: s.viewCount } : {}),
      ...(s.likeCount !== undefined ? { likes: s.likeCount } : {}),
      ...(s.commentCount !== undefined ? { comments: s.commentCount } : {}),
    },
    postedAt: posted && !Number.isNaN(posted.getTime()) ? posted : null,
  };
}

async function failFor(res: Response): Promise<never> {
  const reason = await safeReason(res, (b) => (b as { error?: { errors?: { reason?: unknown }[] } })?.error?.errors?.[0]?.reason);
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
    throw new SourceApiError("YouTube API daily quota exceeded; it resets at midnight Pacific time.", res.status, false);
  }
  if (reason === "keyInvalid" || reason === "accessNotConfigured" || res.status === 401) {
    throw new SourceConfigError("YouTube rejected the API key (check YOUTUBE_API_KEY and that the Data API v3 is enabled).");
  }
  throw new SourceApiError(
    `YouTube API returned HTTP ${res.status}${reason ? ` (${reason})` : ""}.`,
    res.status,
    res.status === 429 || res.status >= 500 || reason === "rateLimitExceeded",
  );
}

async function fetchYoutubeSignals(config: YoutubeConfig, deps: AdapterDeps): Promise<FetchResult> {
  const key = deps.credentials.YOUTUBE_API_KEY;
  if (!key) throw new SourceConfigError("YouTube isn't configured: set YOUTUBE_API_KEY.");
  const now = deps.now ?? (() => new Date());
  const limiter = new RateLimiter({
    minIntervalMs: YOUTUBE_MIN_INTERVAL_MS,
    maxWaitMs: YOUTUBE_MAX_WAIT_MS,
    now: () => now().getTime(),
    sleep: deps.sleep,
  });
  const http = createSourceHttp({ name: "YouTube", fetch: deps.fetch, allowedHosts: YOUTUBE_HOSTS, limiter });
  const headers = { "x-goog-api-key": key, accept: "application/json" };

  const ids: string[] = [];
  for (const q of config.queries) {
    const res = await http.request(youtubeSearchUrl(config, q, now()), { headers });
    if (!res.ok) await failFor(res);
    const parsed = searchSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new SourceApiError("YouTube search returned an unexpected response.", res.status, false);
    for (const item of parsed.data.items) {
      if (item.id.kind === "youtube#video" && item.id.videoId && !ids.includes(item.id.videoId)) ids.push(item.id.videoId);
    }
  }

  const signals: SignalDraft[] = [];
  let skipped = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const p = new URLSearchParams({ part: "snippet,statistics", id: ids.slice(i, i + 50).join(","), maxResults: "50" });
    const res = await http.request(`${YOUTUBE_API_BASE}/videos?${p.toString()}`, { headers });
    if (!res.ok) await failFor(res);
    const parsed = videosSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new SourceApiError("YouTube videos.list returned an unexpected response.", res.status, false);
    for (const raw of parsed.data.items) {
      const v = videoSchema.safeParse(raw);
      const s = v.success ? toYoutubeSignal(v.data) : null;
      if (s) signals.push(s);
      else skipped++;
    }
  }
  return {
    signals,
    warnings: skipped ? [`Skipped ${skipped} video(s) with unexpected fields.`] : [],
    requests: http.count,
  };
}

export const youtubeAdapter: ApiSourceAdapter<YoutubeConfig> = {
  kind: "api",
  id: "youtube_api",
  label: "YouTube Data API",
  platform: "youtube",
  requiredEnv: ["YOUTUBE_API_KEY"],
  configSchema: youtubeConfigSchema,
  fetchSignals: fetchYoutubeSignals,
};
