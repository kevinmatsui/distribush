import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { redditConfigSchema, redditQueryUrls } from "@/lib/sources/adapters/reddit";

/**
 * T21 / SPEC security 1: the app never posts, comments, votes or messages on Reddit (or anywhere). The
 * conversation finder only drafts replies; the owner posts them by hand. These checks scan the source for any
 * Reddit write endpoint and any non-GET request outside the adapter's OAuth token call. The DB test
 * (conversations-db.test.ts) additionally intercepts fetch during a real finder run.
 */
const ROOT = path.join(__dirname, "..", "..", "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

const rel = (p: string) => path.relative(ROOT, p);

/** Reddit Data API endpoints that write (https://www.reddit.com/dev/api): comment, submit, vote, message... */
const REDDIT_WRITE = /\/api\/(?:comment|submit|vote|compose|del|editusertext|save|unsave|hide|unhide|subscribe|friend|unfriend|report|sendreplies|approve|remove|marknsfw|lock|sticky|block|read_message|share|crosspost|live)\b/;
/** Write-ish client calls of common Reddit/social SDKs. */
const SDK_WRITE = /\b(?:snoowrap|snoots|reddit-api)\b|\.(?:reply|submitSelfpost|submitLink|upvote|downvote|composeMessage)\(/;

const FINDER_FILES = [
  ...files(path.join(ROOT, "lib", "conversations")),
  ...files(path.join(ROOT, "app", "(app)", "amplify")),
  ...files(path.join(ROOT, "components", "conversations")),
];

describe("conversation finder makes no outbound writes", () => {
  it("covers the finder module, its page and components", () => {
    expect(FINDER_FILES.map(rel)).toEqual(
      expect.arrayContaining([
        "lib/conversations/run.ts",
        "lib/conversations/service.ts",
        "lib/conversations/jobs.ts",
        "app/(app)/amplify/conversations/page.tsx",
      ]),
    );
  });

  it("no source file in lib/ or app/ references a Reddit write endpoint or a posting SDK", () => {
    const offenders = [...files(path.join(ROOT, "lib")), ...files(path.join(ROOT, "app")), ...files(path.join(ROOT, "components"))]
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        return REDDIT_WRITE.test(src) || SDK_WRITE.test(src);
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("the finder never makes HTTP requests itself: no fetch, no non-GET methods, no Reddit hosts", () => {
    for (const f of FINDER_FILES) {
      const src = readFileSync(f, "utf8");
      expect(src, rel(f)).not.toMatch(/\bfetch\(/);
      expect(src, rel(f)).not.toMatch(/method\s*:\s*["'`](?:POST|PUT|PATCH|DELETE)/i);
      expect(src, rel(f)).not.toMatch(/(?:oauth|www)\.reddit\.com/);
      expect(src, rel(f)).not.toMatch(/\b(?:axios|undici|node:https?|got)\b/);
    }
  });

  it("the Reddit adapter's only POST is the OAuth token request; everything else is a read", () => {
    const src = readFileSync(path.join(ROOT, "lib", "sources", "adapters", "reddit.ts"), "utf8");
    const posts = src.match(/method\s*:\s*["'`]POST["'`]/g) ?? [];
    expect(posts).toHaveLength(1);
    expect(src).toMatch(/http\.request\(REDDIT_TOKEN_URL,\s*\{\s*method:\s*"POST"/);
    expect(src).not.toMatch(/method\s*:\s*["'`](?:PUT|PATCH|DELETE)/);
  });

  it("finder queries only hit read-only search endpoints", () => {
    const urls = redditQueryUrls(redditConfigSchema.parse({ keywords: ["invoice app"], subreddits: ["freelance"], sort: "relevance", timeWindow: "month" }));
    for (const u of urls.map((x) => new URL(x))) {
      expect(u.host).toBe("oauth.reddit.com");
      expect(u.pathname).toMatch(/^\/(?:r\/[A-Za-z0-9_]+\/)?search$/);
    }
  });
});
