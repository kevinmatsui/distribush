/**
 * Conversation finder (T21) inputs and pure helpers. No DB, AI or network here.
 *
 * The finder searches Reddit through the official API adapter (lib/sources/adapters/reddit.ts, read-only)
 * and the workspace's already-imported signals for threads where people ask for what a product does, has the
 * AI score intent, and drafts a reply that discloses the founder's affiliation. The owner copies the draft
 * and posts it by hand: nothing here (or anywhere in the app) posts, comments, votes or messages
 * (SPEC security 1).
 */
import { z } from "zod";
import { REDDIT_MAX_QUERIES } from "@/lib/sources/adapters/reddit";
import { splitList } from "@/lib/sources/schemas";

export const THREAD_STATUSES = ["new", "replied", "skipped"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = { new: "New", replied: "Replied", skipped: "Skipped" };

/**
 * Platforms whose signals are discussion threads someone can reply to. Review sites and app stores are not
 * (a third party can't reply there), nor are short-form video posts.
 */
export const CONVERSATION_PLATFORMS = ["reddit", "x", "facebook", "linkedin", "web", "other"] as const;

/** Threads scored per run (bounds AI cost: 10 per call -> at most 5 ranking calls). */
export const FINDER_MAX_CANDIDATES = 50;
/** Replies drafted per run (one AI call each), highest intent first. */
export const FINDER_MAX_DRAFTS = 10;
/** Threads below this intent get no drafted reply. */
export const DRAFT_MIN_INTENT = 0.5;

const subreddit = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().replace(/^\/?r\//i, "") : v),
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/, "Subreddit names are 2–21 letters, digits or underscores"),
);

export const finderRequestSchema = z
  .object({
    productId: z.string({ required_error: "Choose a product" }).uuid("Choose a product"),
    keywords: z
      .array(z.string().trim().min(2, "Keywords need at least 2 characters").max(100, "Keywords are at most 100 characters"))
      .min(1, "Add at least one keyword or phrase")
      .max(10, "At most 10 keywords"),
    subreddits: z.array(subreddit).max(10, "At most 10 subreddits").default([]),
  })
  .strict()
  .superRefine((r, ctx) => {
    const queries = Math.max(r.subreddits.length, 1) * r.keywords.length;
    if (queries > REDDIT_MAX_QUERIES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["keywords"],
        message: `Subreddits × keywords is ${queries}; keep it at ${REDDIT_MAX_QUERIES} or less`,
      });
    }
  });
export type FinderRequest = z.infer<typeof finderRequestSchema>;

/** Form fields -> raw finder request (validated afterwards by finderRequestSchema). */
export function finderRequestFromForm(v: Record<string, string | undefined>) {
  return {
    productId: v.productId ?? "",
    keywords: splitList(v.keywords, { commas: true }),
    subreddits: splitList(v.subreddits, { commas: true }).map((s) => s.replace(/^\/?r\//i, "")),
  };
}

export const threadStatusSchema = z.enum(THREAD_STATUSES);

/** First non-empty line, capped: the thread title (Reddit signals are "title\n\nbody"). */
export function threadTitle(text: string, max = 200): string {
  const line = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Escape LIKE wildcards so a keyword matches literally (used with ILIKE ... ESCAPE '\'). */
export function likePattern(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Clamp an AI score into [0, 1]; NaN becomes 0. */
export function clampIntent(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
