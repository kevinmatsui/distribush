import { z } from "zod";
import { createSourceHttp, RateLimiter, retryAfterMs, safeReason, SourceApiError, SourceConfigError, type SourceHttp } from "../http";
import { AUTHOR_MAX, canonicalUrl, cleanText } from "../normalize";
import type { AdapterDeps, ApiSourceAdapter, FetchResult, SignalDraft } from "../types";

/**
 * Reddit official Data API, read-only, app-only OAuth (client_credentials) with the owner's registered
 * app credentials from env. Docs: https://github.com/reddit-archive/reddit/wiki/OAuth2 and
 * https://support.reddithelp.com/hc/en-us/articles/16160319875092 (Data API terms: 100 QPM per client id,
 * a unique descriptive User-Agent, honour X-Ratelimit-* headers).
 *
 * This adapter only reads listings and search results. It never posts, comments or votes.
 */

export const REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token";
export const REDDIT_API_BASE = "https://oauth.reddit.com";
const REDDIT_HOSTS = ["www.reddit.com", "oauth.reddit.com"] as const;

/** 60 requests/minute: well under Reddit's 100 QPM per OAuth client. */
export const REDDIT_MIN_INTERVAL_MS = 1_000;
/** Longest we'll sleep for a rate-limit reset inside one job; beyond this the job fails and retries later. */
export const REDDIT_MAX_WAIT_MS = 60_000;
export const REDDIT_MAX_QUERIES = 25;

const subreddit = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().replace(/^\/?r\//i, "") : v),
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/, "Subreddit names are 2–21 letters, digits or underscores"),
);
const keyword = z.string().trim().min(2, "Keywords need at least 2 characters").max(100);

export const redditConfigSchema = z
  .object({
    subreddits: z.array(subreddit).max(10, "At most 10 subreddits").default([]),
    keywords: z.array(keyword).max(10, "At most 10 keywords").default([]),
    sort: z.enum(["new", "relevance", "top"]).default("new"),
    timeWindow: z.enum(["day", "week", "month"]).default("week"),
    limitPerQuery: z.coerce.number().int().min(1).max(100).default(25),
    includeNsfw: z.boolean().default(false),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.subreddits.length === 0 && c.keywords.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["subreddits"], message: "Add at least one subreddit or keyword" });
    }
    const queries = Math.max(c.subreddits.length, 1) * Math.max(c.keywords.length, 1);
    if (queries > REDDIT_MAX_QUERIES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["keywords"],
        message: `Subreddits × keywords is ${queries}; keep it at ${REDDIT_MAX_QUERIES} or less`,
      });
    }
  });
export type RedditConfig = z.infer<typeof redditConfigSchema>;

const tokenSchema = z.object({ access_token: z.string().min(1), token_type: z.string(), expires_in: z.number().optional() });

const postSchema = z.object({
  id: z.string(),
  permalink: z.string().startsWith("/"),
  title: z.string().default(""),
  selftext: z.string().nullish(),
  author: z.string().nullish(),
  subreddit: z.string().nullish(),
  score: z.number().nullish(),
  num_comments: z.number().nullish(),
  created_utc: z.number().nullish(),
  over_18: z.boolean().nullish(),
  removed_by_category: z.string().nullish(),
});
const listingSchema = z.object({
  kind: z.literal("Listing"),
  data: z.object({ children: z.array(z.object({ kind: z.string(), data: z.unknown() })) }),
});

/** Build the read-only listing/search URLs for a config. */
export function redditQueryUrls(c: RedditConfig): string[] {
  const common = { limit: String(c.limitPerQuery), raw_json: "1" };
  const urls: string[] = [];
  const qs = (p: Record<string, string>) => new URLSearchParams({ ...p, ...common }).toString();
  if (c.keywords.length === 0) {
    for (const sr of c.subreddits) {
      const listing = c.sort === "top" ? "top" : c.sort === "relevance" ? "hot" : "new";
      const params: Record<string, string> = c.sort === "top" ? { t: c.timeWindow } : {};
      urls.push(`${REDDIT_API_BASE}/r/${sr}/${listing}?${qs(params)}`);
    }
    return urls;
  }
  for (const kw of c.keywords) {
    const params = { q: kw, sort: c.sort, t: c.timeWindow, type: "link" };
    if (c.subreddits.length === 0) urls.push(`${REDDIT_API_BASE}/search?${qs(params)}`);
    for (const sr of c.subreddits) urls.push(`${REDDIT_API_BASE}/r/${sr}/search?${qs({ ...params, restrict_sr: "on" })}`);
  }
  return urls;
}

function requireCreds(deps: AdapterDeps) {
  const id = deps.credentials.REDDIT_CLIENT_ID;
  const secret = deps.credentials.REDDIT_CLIENT_SECRET;
  const ua = deps.credentials.REDDIT_USER_AGENT;
  if (!id || !secret || !ua) {
    throw new SourceConfigError("Reddit isn't configured: set REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET and REDDIT_USER_AGENT.");
  }
  return { id, secret, ua };
}

/** Read X-Ratelimit-* headers and defer the limiter when the window is used up. */
function applyRateHeaders(res: Response, limiter: RateLimiter) {
  const remaining = Number(res.headers.get("x-ratelimit-remaining"));
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (res.headers.has("x-ratelimit-remaining") && Number.isFinite(remaining) && remaining < 1 && Number.isFinite(reset)) {
    limiter.deferFor(Math.max(0, reset) * 1000);
  }
}

async function getToken(http: SourceHttp, creds: ReturnType<typeof requireCreds>): Promise<string> {
  const res = await http.request(REDDIT_TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": creds.ua,
    },
    body: "grant_type=client_credentials",
  });
  if (res.status === 401 || res.status === 403) {
    throw new SourceConfigError("Reddit rejected the app credentials (check REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET).");
  }
  if (!res.ok) throw new SourceApiError(`Reddit token request failed (HTTP ${res.status}).`, res.status, res.status >= 500 || res.status === 429);
  const parsed = tokenSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success || parsed.data.token_type.toLowerCase() !== "bearer") {
    throw new SourceApiError("Reddit token response wasn't understood.", res.status, false);
  }
  return parsed.data.access_token;
}

export function toRedditSignal(raw: z.infer<typeof postSchema>): SignalDraft | null {
  const url = canonicalUrl(`https://www.reddit.com${raw.permalink}`);
  if (!url) return null;
  const title = cleanText(raw.title);
  const body = cleanText(raw.selftext);
  return {
    platform: "reddit",
    url,
    author: raw.author && raw.author !== "[deleted]" ? cleanText(raw.author, AUTHOR_MAX) : null,
    text: cleanText(body ? `${title}\n\n${body}` : title),
    metrics: {
      ...(typeof raw.score === "number" ? { likes: Math.max(0, Math.round(raw.score)) } : {}),
      ...(typeof raw.num_comments === "number" ? { comments: Math.max(0, Math.round(raw.num_comments)) } : {}),
    },
    postedAt: typeof raw.created_utc === "number" ? new Date(raw.created_utc * 1000) : null,
  };
}

async function fetchRedditSignals(config: RedditConfig, deps: AdapterDeps): Promise<FetchResult> {
  const creds = requireCreds(deps);
  const limiter = new RateLimiter({
    minIntervalMs: REDDIT_MIN_INTERVAL_MS,
    maxWaitMs: REDDIT_MAX_WAIT_MS,
    now: deps.now ? () => deps.now!().getTime() : undefined,
    sleep: deps.sleep,
  });
  const http = createSourceHttp({ name: "Reddit", fetch: deps.fetch, allowedHosts: REDDIT_HOSTS, limiter });
  const token = await getToken(http, creds);
  const headers = { authorization: `Bearer ${token}`, "user-agent": creds.ua, accept: "application/json" };

  const signals: SignalDraft[] = [];
  const warnings: string[] = [];
  let skippedNsfw = 0;
  let skippedInvalid = 0;

  for (const url of redditQueryUrls(config)) {
    let res = await http.request(url, { headers });
    applyRateHeaders(res, limiter);
    if (res.status === 429) {
      // One polite retry after the server's hint (capped by the limiter's max wait).
      limiter.deferFor(retryAfterMs(res) ?? Number(res.headers.get("x-ratelimit-reset") ?? 60) * 1000);
      res = await http.request(url, { headers });
      applyRateHeaders(res, limiter);
    }
    if (res.status === 401) throw new SourceConfigError("Reddit rejected the access token.");
    if (res.status === 403 || res.status === 404) {
      // Private, banned or missing subreddit: note it and keep going.
      warnings.push(`Skipped ${new URL(url).pathname.split("/").slice(0, 3).join("/")}: HTTP ${res.status}.`);
      continue;
    }
    if (!res.ok) {
      const reason = await safeReason(res, (b) => (b as { error?: unknown; reason?: unknown })?.reason);
      throw new SourceApiError(
        `Reddit API returned HTTP ${res.status}${reason ? ` (${reason})` : ""}.`,
        res.status,
        res.status === 429 || res.status >= 500,
      );
    }
    const listing = listingSchema.safeParse(await res.json().catch(() => null));
    if (!listing.success) throw new SourceApiError("Reddit returned a response that wasn't a listing.", res.status, false);
    for (const child of listing.data.data.children) {
      if (child.kind !== "t3") continue;
      const post = postSchema.safeParse(child.data);
      if (!post.success) {
        skippedInvalid++;
        continue;
      }
      if (post.data.removed_by_category) continue;
      if (post.data.over_18 && !config.includeNsfw) {
        skippedNsfw++;
        continue;
      }
      const s = toRedditSignal(post.data);
      if (s) signals.push(s);
      else skippedInvalid++;
    }
  }
  if (skippedNsfw) warnings.push(`Skipped ${skippedNsfw} NSFW post(s).`);
  if (skippedInvalid) warnings.push(`Skipped ${skippedInvalid} post(s) with unexpected fields.`);
  return { signals, warnings, requests: http.count };
}

export const redditAdapter: ApiSourceAdapter<RedditConfig> = {
  kind: "api",
  id: "reddit_api",
  label: "Reddit (official API)",
  platform: "reddit",
  requiredEnv: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "REDDIT_USER_AGENT"],
  configSchema: redditConfigSchema,
  fetchSignals: fetchRedditSignals,
};
