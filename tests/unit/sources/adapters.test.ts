import { describe, expect, it } from "vitest";
import { adapterCredentials, adapterReadiness, apiAdapters } from "@/lib/sources/adapters";
import { redditAdapter, redditConfigSchema, redditQueryUrls, REDDIT_MIN_INTERVAL_MS } from "@/lib/sources/adapters/reddit";
import { youtubeAdapter, youtubeConfigSchema } from "@/lib/sources/adapters/youtube";
import { assertFetchAllowed, createSourceHttp, RateLimiter, SourceApiError, SourceConfigError } from "@/lib/sources/http";
import { fakeClock, fixtureFetch } from "../../helpers/fixture-fetch";

/**
 * T07 adapters against recorded fixtures only (tests/fixtures/sources). No test reaches the network:
 * fixtureFetch throws for any unrouted request, and the http layer refuses the real fetch under Vitest.
 */

const redditCreds = {
  REDDIT_CLIENT_ID: "fixture-client-id",
  REDDIT_CLIENT_SECRET: "fixture-client-secret",
  REDDIT_USER_AGENT: "web:distribution-engine-test:0.1 (by /u/fixture)",
};
const ytCreds = { YOUTUBE_API_KEY: "fixture-youtube-key-123" };

const redditRoutes = () => [
  { method: "POST" as const, match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
  { match: "oauth.reddit.com/r/freelance/search", fixture: "reddit-search-invoicing.json" },
  { match: "oauth.reddit.com/r/smallbusiness/search", fixture: "reddit-new-smallbusiness.json" },
  { match: "oauth.reddit.com/r/smallbusiness/new", fixture: "reddit-new-smallbusiness.json" },
  { match: "oauth.reddit.com/search", fixture: "reddit-search-invoicing.json" },
];

describe("source http guard", () => {
  it("refuses the real global fetch and a missing fetch in tests", () => {
    expect(() => assertFetchAllowed(globalThis.fetch)).toThrow(/real network in tests/);
    expect(() => assertFetchAllowed(undefined)).toThrow(SourceConfigError);
  });

  it("only talks https to allowlisted hosts and never follows redirects", async () => {
    const { fetch, calls } = fixtureFetch([{ match: "api.example.com/ok", json: {} }]);
    const limiter = new RateLimiter({ minIntervalMs: 0, maxWaitMs: 0 });
    const http = createSourceHttp({ name: "T", fetch, allowedHosts: ["api.example.com"], limiter });
    await http.request("https://api.example.com/ok");
    await expect(http.request("https://evil.example.com/ok")).rejects.toThrow(/allowlisted/);
    await expect(http.request("http://api.example.com/ok")).rejects.toThrow(/allowlisted/);
    await expect(http.request("https://u:p@api.example.com/ok")).rejects.toThrow(/allowlisted/);
    expect(calls).toHaveLength(1);
    expect(http.count).toBe(1);
  });

  it("turns network failures into a safe retryable error", async () => {
    const limiter = new RateLimiter({ minIntervalMs: 0, maxWaitMs: 0 });
    const http = createSourceHttp({
      name: "T",
      fetch: async () => {
        throw new Error("connect ECONNREFUSED secret-host:443 token=abc");
      },
      allowedHosts: ["api.example.com"],
      limiter,
    });
    const err = await http.request("https://api.example.com/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceApiError);
    expect((err as SourceApiError).message).toBe("T request network error.");
    expect((err as SourceApiError).retryable).toBe(true);
  });

  it("rate limiter spaces requests and refuses waits beyond the max", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ minIntervalMs: 1000, maxWaitMs: 5000, now: () => clock.now().getTime(), sleep: clock.sleep });
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    expect(clock.sleeps).toEqual([1000, 1000]);
    limiter.deferFor(60_000);
    await expect(limiter.acquire()).rejects.toThrow(/Rate limit/);
  });
});

describe("Reddit adapter (official API, fixtures)", () => {
  it("validates config: names, at least one of subreddits/keywords, query budget", () => {
    expect(redditConfigSchema.parse({ subreddits: ["r/Freelance", "/r/smallbusiness"] }).subreddits).toEqual(["Freelance", "smallbusiness"]);
    expect(redditConfigSchema.safeParse({}).success).toBe(false);
    expect(redditConfigSchema.safeParse({ subreddits: ["no spaces allowed"] }).success).toBe(false);
    expect(redditConfigSchema.safeParse({ subreddits: ["a/../b"] }).success).toBe(false);
    const big = redditConfigSchema.safeParse({ subreddits: ["aa", "bb", "cc", "dd", "ee", "ff"], keywords: ["k1", "k2", "k3", "k4", "k5"] });
    expect(big.success).toBe(false);
    expect(redditConfigSchema.safeParse({ subreddits: ["aa"], password: "x" }).success).toBe(false);
  });

  it("builds read-only listing/search URLs", () => {
    const both = redditQueryUrls(redditConfigSchema.parse({ subreddits: ["freelance"], keywords: ["late invoice"] }));
    expect(both).toHaveLength(1);
    const u = new URL(both[0]!);
    expect(u.host).toBe("oauth.reddit.com");
    expect(u.pathname).toBe("/r/freelance/search");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ q: "late invoice", restrict_sr: "on", sort: "new", t: "week", limit: "25" });
    expect(redditQueryUrls(redditConfigSchema.parse({ keywords: ["invoice app"] }))[0]).toMatch(/^https:\/\/oauth\.reddit\.com\/search\?/);
    expect(redditQueryUrls(redditConfigSchema.parse({ subreddits: ["smallbusiness"] }))[0]).toMatch(/\/r\/smallbusiness\/new\?/);
  });

  it("gets an app-only token, searches, maps posts and skips NSFW / non-posts", async () => {
    const { fetch, calls } = fixtureFetch(redditRoutes());
    const clock = fakeClock();
    const config = redditConfigSchema.parse({ subreddits: ["freelance", "smallbusiness"], keywords: ["invoice"] });
    const res = await redditAdapter.fetchSignals(config, { fetch, credentials: redditCreds, now: clock.now, sleep: clock.sleep });

    // Token request: client_credentials with HTTP Basic, descriptive User-Agent.
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.body).toBe("grant_type=client_credentials");
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("fixture-client-id:fixture-client-secret").toString("base64")}`);
    expect(calls[0]!.headers["user-agent"]).toBe(redditCreds.REDDIT_USER_AGENT);
    // Every API call is a GET to oauth.reddit.com with the bearer token. Nothing is ever posted.
    for (const c of calls.slice(1)) {
      expect(c.method).toBe("GET");
      expect(c.url.host).toBe("oauth.reddit.com");
      expect(c.headers.authorization).toBe("Bearer fixture-reddit-access-token");
    }
    expect(res.requests).toBe(3);
    // Rate limiting: requests spaced at least REDDIT_MIN_INTERVAL_MS apart.
    expect(clock.sleeps).toEqual([REDDIT_MIN_INTERVAL_MS, REDDIT_MIN_INTERVAL_MS]);

    expect(res.signals.map((s) => s.url)).toEqual([
      "https://www.reddit.com/r/freelance/comments/fx0001/is_there_an_invoicing_app_that_chases_late",
      "https://www.reddit.com/r/freelance/comments/fx0003/late_invoices_are_killing_my_cash_flow",
      "https://www.reddit.com/r/freelance/comments/fx0001/is_there_an_invoicing_app_that_chases_late",
      "https://www.reddit.com/r/smallbusiness/comments/fx0004/what_do_you_use_to_send_invoices",
    ]);
    expect(res.signals[0]).toEqual({
      platform: "reddit",
      url: "https://www.reddit.com/r/freelance/comments/fx0001/is_there_an_invoicing_app_that_chases_late",
      author: "fake_user_alpha",
      text: 'Is there an invoicing app that chases late clients for me?\n\nI spend hours every month sending "just checking in" emails.\nAnything that automates reminders?',
      metrics: { likes: 128, comments: 42 },
      postedAt: new Date(1764547200 * 1000),
    });
    expect(res.signals[1]!.author).toBeNull(); // [deleted]
    expect(res.signals[1]!.metrics.likes).toBe(0); // negative score clamped
    expect(res.warnings).toContain("Skipped 1 NSFW post(s).");
  });

  it("waits for X-Ratelimit-Reset when the window is used up", async () => {
    const routes = redditRoutes();
    routes[1] = { ...routes[1]!, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "12", "x-ratelimit-used": "100" } } as never;
    const { fetch } = fixtureFetch(routes);
    const clock = fakeClock();
    const config = redditConfigSchema.parse({ subreddits: ["freelance", "smallbusiness"], keywords: ["invoice"] });
    await redditAdapter.fetchSignals(config, { fetch, credentials: redditCreds, now: clock.now, sleep: clock.sleep });
    expect(clock.sleeps).toContain(12_000);
  });

  it("retries a 429 once after Retry-After, then fails without hammering", async () => {
    const { fetch, calls } = fixtureFetch([
      redditRoutes()[0]!,
      { match: "oauth.reddit.com/r/freelance/new", status: 429, headers: { "retry-after": "5" }, json: { message: "Too Many Requests" } },
    ]);
    const clock = fakeClock();
    const err = await redditAdapter
      .fetchSignals(redditConfigSchema.parse({ subreddits: ["freelance"] }), { fetch, credentials: redditCreds, now: clock.now, sleep: clock.sleep })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceApiError);
    expect((err as SourceApiError).retryable).toBe(true);
    expect(calls.filter((c) => c.url.pathname === "/r/freelance/new")).toHaveLength(2);
    expect(clock.sleeps).toContain(5000);
  });

  it("refuses to run without credentials and reports rejected credentials without echoing them", async () => {
    const { fetch, calls } = fixtureFetch([]);
    const config = redditConfigSchema.parse({ subreddits: ["freelance"] });
    await expect(redditAdapter.fetchSignals(config, { fetch, credentials: {} })).rejects.toThrow(/REDDIT_CLIENT_ID/);
    expect(calls).toHaveLength(0);

    const denied = fixtureFetch([{ method: "POST", match: "www.reddit.com/api/v1/access_token", status: 401, json: { error: 401 } }]);
    const err = (await redditAdapter.fetchSignals(config, { fetch: denied.fetch, credentials: redditCreds }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(SourceConfigError);
    expect(err.message).not.toContain(redditCreds.REDDIT_CLIENT_SECRET);
  });

  it("skips private/missing subreddits with a warning", async () => {
    const { fetch } = fixtureFetch([
      redditRoutes()[0]!,
      { match: "oauth.reddit.com/r/privatesub/new", status: 403, json: { reason: "private" } },
      { match: "oauth.reddit.com/r/smallbusiness/new", fixture: "reddit-new-smallbusiness.json" },
    ]);
    const clock = fakeClock();
    const res = await redditAdapter.fetchSignals(redditConfigSchema.parse({ subreddits: ["privatesub", "smallbusiness"] }), {
      fetch,
      credentials: redditCreds,
      now: clock.now,
      sleep: clock.sleep,
    });
    expect(res.signals).toHaveLength(2);
    expect(res.warnings[0]).toMatch(/Skipped \/r\/privatesub: HTTP 403/);
  });
});

describe("YouTube adapter (Data API v3, fixtures)", () => {
  const ytRoutes = () => [
    { match: "www.googleapis.com/youtube/v3/search", fixture: "youtube-search.json" },
    { match: "www.googleapis.com/youtube/v3/videos", fixture: "youtube-videos.json" },
  ];

  it("validates config", () => {
    expect(youtubeConfigSchema.safeParse({ queries: [] }).success).toBe(false);
    expect(youtubeConfigSchema.safeParse({ queries: ["a", "b"].map((x) => x.repeat(3)), maxResults: 51 }).success).toBe(false);
    expect(youtubeConfigSchema.safeParse({ queries: Array.from({ length: 6 }, (_, i) => `query ${i}`) }).success).toBe(false);
    expect(youtubeConfigSchema.safeParse({ queries: ["invoice"], regionCode: "usa" }).success).toBe(false);
    expect(youtubeConfigSchema.parse({ queries: ["invoice"] })).toMatchObject({ order: "relevance", maxResults: 25, shortsOnly: false });
  });

  it("searches, then fetches stats; the key goes in a header, never the URL", async () => {
    const { fetch, calls } = fixtureFetch(ytRoutes());
    const clock = fakeClock();
    const config = youtubeConfigSchema.parse({ queries: ["invoice skit"], order: "viewCount", publishedWithinDays: 7, shortsOnly: true, regionCode: "US" });
    const res = await youtubeAdapter.fetchSignals(config, { fetch, credentials: ytCreds, now: clock.now, sleep: clock.sleep });

    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.method).toBe("GET");
      expect(c.headers["x-goog-api-key"]).toBe(ytCreds.YOUTUBE_API_KEY);
      expect(c.url.toString()).not.toContain(ytCreds.YOUTUBE_API_KEY);
      expect(c.url.searchParams.has("key")).toBe(false);
    }
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      part: "id",
      type: "video",
      q: "invoice skit",
      order: "viewCount",
      maxResults: "25",
      publishedAfter: "2026-11-30T12:00:00.000Z",
      videoDuration: "short",
      regionCode: "US",
    });
    expect(calls[1]!.url.searchParams.get("id")).toBe("FAKEvid0001,FAKEvid0002");
    expect(calls[1]!.url.searchParams.get("part")).toBe("snippet,statistics");

    expect(res.signals).toEqual([
      {
        platform: "youtube",
        url: "https://www.youtube.com/watch?v=FAKEvid0001",
        author: "Fake Freelance Comedy",
        text: 'POV: your client says the invoice is "in the mail"\n\nA 30 second skit about chasing payments.',
        metrics: { views: 48210, likes: 3120, comments: 211 },
        postedAt: new Date("2026-11-20T15:00:00Z"),
      },
      {
        platform: "youtube",
        url: "https://www.youtube.com/watch?v=FAKEvid0002",
        author: "Fake Studio Notes",
        text: "3 invoicing mistakes I made in year one",
        metrics: { views: 1022, comments: 4 }, // likes hidden by the uploader
        postedAt: new Date("2026-11-28T09:30:00Z"),
      },
    ]);
  });

  it("reports quota exhaustion as non-retryable without leaking the API's message", async () => {
    const { fetch } = fixtureFetch([{ match: "www.googleapis.com/youtube/v3/search", status: 403, fixture: "youtube-quota-error.json" }]);
    const err = (await youtubeAdapter
      .fetchSignals(youtubeConfigSchema.parse({ queries: ["invoice"] }), { fetch, credentials: ytCreds })
      .catch((e: unknown) => e)) as SourceApiError;
    expect(err).toBeInstanceOf(SourceApiError);
    expect(err.retryable).toBe(false);
    expect(err.message).toMatch(/quota exceeded/);
    expect(err.message).not.toContain("SHOULD-NOT-LEAK");
  });

  it("refuses to run without an API key", async () => {
    const { fetch, calls } = fixtureFetch([]);
    await expect(youtubeAdapter.fetchSignals(youtubeConfigSchema.parse({ queries: ["invoice"] }), { fetch, credentials: {} })).rejects.toThrow(
      /YOUTUBE_API_KEY/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("adapter registry", () => {
  it("reports readiness by env var names only and passes only the adapter's own credentials", () => {
    const env = { ...redditCreds, YOUTUBE_API_KEY: "", DATABASE_URL: "postgres://secret" };
    expect(adapterReadiness("reddit_api", env)).toEqual({ ready: true, missing: [] });
    expect(adapterReadiness("youtube_api", env)).toEqual({ ready: false, missing: ["YOUTUBE_API_KEY"] });
    expect(Object.keys(adapterCredentials("reddit_api", env)).sort()).toEqual(Object.keys(redditCreds).sort());
    expect(Object.keys(apiAdapters)).toEqual(["reddit_api", "youtube_api"]);
  });
});
