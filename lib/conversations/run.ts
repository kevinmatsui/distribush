import "server-only";

import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { type AiClient, AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError, createAiClient } from "@/lib/ai";
import { draftThreadReplyV1, DRAFT_THREAD_TEXT_MAX } from "@/lib/ai/prompts/draft-thread-reply.v1";
import { RANK_CONVERSATIONS_BATCH, RANK_CONVERSATIONS_TEXT_MAX, rankConversationsV1 } from "@/lib/ai/prompts/rank-conversations.v1";
import { getDb } from "@/lib/db";
import { brands, products, signals, threads } from "@/lib/db/schema";
import { cleanText } from "@/lib/radar/cluster";
import { adapterCredentials, adapterReadiness } from "@/lib/sources/adapters";
import { redditAdapter, redditConfigSchema } from "@/lib/sources/adapters/reddit";
import { SourceApiError, SourceConfigError } from "@/lib/sources/http";
import { storeSignals } from "@/lib/sources/ingest";
import { safeErrorMessage } from "@/lib/sources/jobs";
import { canonicalUrl } from "@/lib/sources/normalize";
import type { FetchLike } from "@/lib/sources/types";
import { finalizeDraftReply, normalizeProductName } from "./disclosure";
import {
  clampIntent,
  CONVERSATION_PLATFORMS,
  DRAFT_MIN_INTENT,
  FINDER_MAX_CANDIDATES,
  FINDER_MAX_DRAFTS,
  type FinderRequest,
  likePattern,
  threadTitle,
} from "./finder";

/**
 * One conversation-finder run for a workspace and product (T21):
 * 1. search Reddit through the official, read-only API adapter (when the owner has set its credentials) and
 *    store the results as signals, like any other Reddit source;
 * 2. pick candidate threads from the workspace's signals: discussion platforms, matching a keyword or found
 *    by this search, and not already a thread;
 * 3. have the AI score intent (batched) and store each scored candidate as a `threads` row (status "new");
 * 4. draft replies for the highest-intent new threads without one. Every draft goes through
 *    finalizeDraftReply, which guarantees the founder's affiliation disclosure.
 * Nothing is ever posted: the owner copies a draft and posts it by hand (SPEC security 1).
 */

export type FinderDeps = {
  ai?: Pick<AiClient, "generateStructured">;
  /** Defaults to the global fetch in the worker; tests must inject a fixture fetch (enforced in lib/sources/http.ts). */
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string, extra?: Record<string, unknown>) => void;
  maxCandidates?: number;
  maxDrafts?: number;
};

export type FinderRunResult = {
  reddit: "searched" | "not_configured" | "failed";
  /** Reddit posts the search returned (stored or refreshed as signals). */
  fetched: number;
  /** Candidate threads sent for intent scoring this run. */
  candidates: number;
  /** Candidates scored and stored as threads. */
  scored: number;
  /** More candidates than this run's limit (they are scored next run). */
  more: boolean;
  drafted: number;
  warnings: string[];
};

export class FinderProductMissingError extends Error {
  constructor() {
    super("The product was deleted before the search ran.");
    this.name = "FinderProductMissingError";
  }
}

function aiWarning(err: unknown): { message: string; stop: boolean } | null {
  if (err instanceof AiCostCapError) return { message: "The monthly AI cost cap was reached; the rest waits for the next run.", stop: true };
  if (err instanceof AiProviderError) return { message: "The AI provider failed; the rest waits for the next run.", stop: true };
  if (err instanceof AiSecretLeakError) return { message: "A thread was not sent to the AI because it contained a secret value.", stop: false };
  if (err instanceof AiStructuredOutputError) return { message: "The AI returned an unusable answer once; that item is retried next run.", stop: false };
  return null;
}

async function searchReddit(
  workspaceId: string,
  req: FinderRequest,
  deps: FinderDeps,
  now: () => Date,
  warnings: string[],
): Promise<{ status: FinderRunResult["reddit"]; urls: string[] }> {
  const env = deps.env ?? process.env;
  const ready = adapterReadiness("reddit_api", env);
  if (!ready.ready) {
    warnings.push(`Reddit isn't configured (set ${ready.missing.join(", ")}); only imported signals were searched.`);
    return { status: "not_configured", urls: [] };
  }
  try {
    // Read-only listing/search requests through the rate-limited adapter; nothing is ever written to Reddit.
    const config = redditConfigSchema.parse({
      keywords: req.keywords,
      subreddits: req.subreddits,
      sort: "relevance",
      timeWindow: "month",
      limitPerQuery: 25,
    });
    const result = await redditAdapter.fetchSignals(config, {
      fetch: deps.fetch ?? globalThis.fetch,
      credentials: adapterCredentials("reddit_api", env),
      now,
      sleep: deps.sleep,
      log: deps.log,
    });
    await storeSignals(workspaceId, null, result.signals, { now: now() });
    warnings.push(...result.warnings);
    const urls = result.signals.map((s) => canonicalUrl(s.url)).filter((u): u is string => !!u);
    return { status: "searched", urls: [...new Set(urls)] };
  } catch (err) {
    if (!(err instanceof SourceApiError || err instanceof SourceConfigError)) throw err;
    warnings.push(`Reddit search failed: ${safeErrorMessage(err)} Imported signals were still searched.`);
    return { status: "failed", urls: [] };
  }
}

async function loadCandidates(workspaceId: string, req: FinderRequest, fetchedUrls: string[], limit: number) {
  const matches: SQL[] = req.keywords.map((k) => ilike(signals.text, likePattern(k)));
  if (fetchedUrls.length) matches.push(inArray(signals.url, fetchedUrls));
  const at = sql`coalesce(${signals.postedAt}, ${signals.capturedAt})`;
  return getDb()
    .select({ id: signals.id, platform: signals.platform, url: signals.url, text: signals.text })
    .from(signals)
    .leftJoin(threads, and(eq(threads.workspaceId, signals.workspaceId), eq(threads.url, signals.url)))
    .where(
      and(
        eq(signals.workspaceId, workspaceId),
        inArray(signals.platform, [...CONVERSATION_PLATFORMS]),
        isNull(threads.id),
        sql`length(trim(${signals.text})) > 0`,
        or(...matches),
      ),
    )
    .orderBy(desc(at), desc(signals.id))
    .limit(limit + 1);
}

export async function runFinder(workspaceId: string, req: FinderRequest, deps: FinderDeps = {}): Promise<FinderRunResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const db = getDb();
  const warnings: string[] = [];

  const [product] = await db
    .select({ id: products.id, name: products.name, wedge: products.wedge })
    .from(products)
    .where(and(eq(products.id, req.productId), eq(products.workspaceId, workspaceId)))
    .limit(1);
  if (!product) throw new FinderProductMissingError();

  // 1. Reddit (official API, read-only)
  const reddit = await searchReddit(workspaceId, req, deps, now, warnings);
  log("conversation finder: reddit", { status: reddit.status, fetched: reddit.urls.length });

  // 2. Candidates
  const limit = deps.maxCandidates ?? FINDER_MAX_CANDIDATES;
  const rows = await loadCandidates(workspaceId, req, reddit.urls, limit);
  const more = rows.length > limit;
  const candidates = rows.slice(0, limit);
  if (more) warnings.push(`More than ${limit} matching threads; the rest are scored next run.`);

  // 3. Intent scoring
  let ai = deps.ai;
  const getAi = () => (ai ??= createAiClient());
  let scored = 0;
  let stopped = false;
  for (let start = 0; start < candidates.length && !stopped; start += RANK_CONVERSATIONS_BATCH) {
    const batch = candidates.slice(start, start + RANK_CONVERSATIONS_BATCH);
    let items;
    try {
      const { data } = await getAi().generateStructured(
        rankConversationsV1,
        {
          product: { name: normalizeProductName(product.name) || product.name.slice(0, 200), wedge: product.wedge.slice(0, 1000) },
          threads: batch.map((c, i) => ({ i, platform: c.platform, text: c.text.slice(0, RANK_CONVERSATIONS_TEXT_MAX) })),
        },
        undefined,
        { workspaceId },
      );
      items = data.items;
    } catch (err) {
      const w = aiWarning(err);
      if (!w) throw err;
      if (!warnings.includes(w.message)) warnings.push(w.message);
      log("conversation finder: ranking batch failed", { error: err instanceof Error ? err.name : "unknown" });
      stopped = w.stop;
      continue;
    }
    const seen = new Set<number>();
    const values = items.flatMap((item) => {
      const c = batch[item.i];
      if (!c || seen.has(item.i)) return [];
      seen.add(item.i);
      return [
        {
          workspaceId,
          productId: product.id,
          signalId: c.id,
          platform: c.platform,
          url: c.url,
          title: threadTitle(c.text),
          intentScore: clampIntent(item.intent),
          intentReason: cleanText(item.reason, 300),
          status: "new" as const,
        },
      ];
    });
    if (values.length) {
      const inserted = await db.insert(threads).values(values).onConflictDoNothing({ target: [threads.workspaceId, threads.url] }).returning({ id: threads.id });
      scored += inserted.length;
    }
  }

  // 4. Drafts for the highest-intent new threads without one (this run's and earlier runs' leftovers).
  let drafted = 0;
  if (!stopped) drafted = await draftReplies(workspaceId, getAi, deps.maxDrafts ?? FINDER_MAX_DRAFTS, now, warnings, log);

  return { reddit: reddit.status, fetched: reddit.urls.length, candidates: candidates.length, scored, more, drafted, warnings };
}

async function draftReplies(
  workspaceId: string,
  getAi: () => Pick<AiClient, "generateStructured">,
  max: number,
  now: () => Date,
  warnings: string[],
  log: (message: string, extra?: Record<string, unknown>) => void,
): Promise<number> {
  const db = getDb();
  const todo = await db
    .select({
      id: threads.id,
      platform: threads.platform,
      title: threads.title,
      text: signals.text,
      productName: products.name,
      wedge: products.wedge,
      brandId: products.brandId,
    })
    .from(threads)
    .innerJoin(products, and(eq(products.id, threads.productId), eq(products.workspaceId, threads.workspaceId)))
    .leftJoin(signals, and(eq(signals.id, threads.signalId), eq(signals.workspaceId, threads.workspaceId)))
    .where(
      and(
        eq(threads.workspaceId, workspaceId),
        eq(threads.status, "new"),
        eq(threads.draftReply, ""),
        gte(threads.intentScore, DRAFT_MIN_INTENT),
        isNotNull(threads.productId),
      ),
    )
    .orderBy(desc(threads.intentScore), asc(threads.createdAt), asc(threads.id))
    .limit(max);
  if (!todo.length) return 0;

  const brandRows = await db
    .select({ id: brands.id, voice: brands.voice, approvedClaims: brands.approvedClaims })
    .from(brands)
    .where(eq(brands.workspaceId, workspaceId))
    .orderBy(asc(brands.createdAt), asc(brands.id));
  // Only the product's own brand: never borrow another brand's voice or approved claims.
  const brandFor = (id: string | null) => (id ? brandRows.find((b) => b.id === id) : undefined);

  let drafted = 0;
  for (const t of todo) {
    const brand = brandFor(t.brandId);
    const text = (t.text?.trim() || t.title).slice(0, DRAFT_THREAD_TEXT_MAX);
    // One normalized (NFKC, invisibles removed, capped) name for the prompt and for finalizeDraftReply, so the
    // disclosure line the model writes is exactly the one the check expects (no duplicate line).
    const productName = normalizeProductName(t.productName);
    if (!text || !productName) continue;
    let reply: string;
    try {
      const { data } = await getAi().generateStructured(
        draftThreadReplyV1,
        {
          product: {
            name: productName,
            wedge: t.wedge.slice(0, 1000),
            approvedClaims: (brand?.approvedClaims ?? []).slice(0, 30).map((c) => c.slice(0, 300)),
          },
          brandVoice: (brand?.voice ?? "").slice(0, 1000),
          thread: { platform: t.platform, text },
        },
        undefined,
        { workspaceId },
      );
      reply = data.reply;
    } catch (err) {
      const w = aiWarning(err);
      if (!w) throw err;
      if (!warnings.includes(w.message)) warnings.push(w.message);
      log("conversation finder: draft failed", { error: err instanceof Error ? err.name : "unknown" });
      if (w.stop) break;
      continue;
    }
    // SPEC security 3/4: the disclosure is guaranteed here, not trusted to the model.
    const final = finalizeDraftReply(reply, productName);
    if (!final.ok) {
      const msg = "A drafted reply was discarded because it hid or denied the founder's affiliation or posed as a customer; it is redrafted next run.";
      if (!warnings.includes(msg)) warnings.push(msg);
      continue;
    }
    const updated = await db
      .update(threads)
      .set({ draftReply: final.text, draftedAt: now() })
      // Only if still untouched: the owner may have skipped or replied to it meanwhile.
      .where(
        and(eq(threads.id, t.id), eq(threads.workspaceId, workspaceId), eq(threads.status, "new"), eq(threads.draftReply, "")),
      )
      .returning({ id: threads.id });
    drafted += updated.length;
  }
  return drafted;
}
