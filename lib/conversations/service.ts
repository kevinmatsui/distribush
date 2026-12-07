import "server-only";

import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "@/lib/auth/errors";
import type { CookieReader } from "@/lib/auth/session";
import { requireWorkspace } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { auditLog, products, signals, threads } from "@/lib/db/schema";
import { enqueue as defaultEnqueue } from "@/lib/jobs/boss";
import { adapterReadiness } from "@/lib/sources/adapters";
import { type ActionResult, invalid } from "@/lib/workspaces/schemas";
import { finalizeDraftReply } from "./disclosure";
import { type FinderRequest, finderRequestSchema, THREAD_STATUSES, type ThreadStatus, threadStatusSchema } from "./finder";

/**
 * Conversation finder (T21). Every function authorizes first (SPEC security 6): any member can view threads;
 * editors and owners run a search and change a thread's status. Thread ids from input are always matched
 * together with the caller's workspace id, so one workspace can never read or change another's threads.
 * Nothing here posts anywhere: "Mark replied" only records that the owner posted by hand.
 */

type Opts = { cookies?: CookieReader; enqueue?: typeof defaultEnqueue; env?: Record<string, string | undefined> };

const MAX_LISTED = 100;
const EXCERPT_MAX = 600;
const RUN_ACTIONS = ["conversations.run_requested", "conversations.found", "conversations.failed"] as const;

export type FinderLastRun =
  | { status: "queued"; at: Date }
  | { status: "failed"; at: Date; error: string }
  | {
      status: "ok";
      at: Date;
      reddit: "searched" | "not_configured" | "failed";
      fetched: number;
      scored: number;
      drafted: number;
      warnings: string[];
    };

export type ConversationThread = {
  id: string;
  platform: string;
  url: string;
  title: string;
  excerpt: string;
  author: string | null;
  postedAt: Date | null;
  intentScore: number;
  intentReason: string;
  /** The draft to show and copy: "" when there is none or it was withheld. */
  draftReply: string;
  /** A stored draft failed the read-time checks (posing, denial, no product to disclose) and is not offered. */
  draftWithheld: boolean;
  status: ThreadStatus;
  productName: string | null;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const strList = (v: unknown, max = 10) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);

function toLastRun(row: { action: string; data: Record<string, unknown>; createdAt: Date } | undefined): FinderLastRun | null {
  if (!row) return null;
  const d = row.data;
  if (row.action === "conversations.run_requested") return { status: "queued", at: row.createdAt };
  if (row.action === "conversations.failed") return { status: "failed", at: row.createdAt, error: typeof d.error === "string" ? d.error : "Unknown error" };
  const reddit = d.reddit === "searched" || d.reddit === "failed" ? d.reddit : "not_configured";
  return { status: "ok", at: row.createdAt, reddit, fetched: num(d.fetched), scored: num(d.scored), drafted: num(d.drafted), warnings: strList(d.warnings) };
}

/**
 * Defense in depth (SPEC security 3/4): drafts are finalized when stored, but rows written before a check was
 * tightened (or by hand) are re-run through the full finalizeDraftReply at read time: normalized, posing and
 * denial checks, and the standard disclosure line. A draft that fails, or whose product is gone (nothing to
 * disclose), is withheld and never offered for copying.
 */
export function readableDraft(stored: string, productName: string | null): { draftReply: string; draftWithheld: boolean } {
  if (!stored.trim()) return { draftReply: "", draftWithheld: false };
  if (!productName) return { draftReply: "", draftWithheld: true };
  const r = finalizeDraftReply(stored, productName);
  return r.ok ? { draftReply: r.text, draftWithheld: false } : { draftReply: "", draftWithheld: true };
}

function excerptOf(text: string, title: string): string {
  let body = text.trim();
  if (title && body.startsWith(title.replace(/…$/, ""))) body = body.slice(title.replace(/…$/, "").length).trim();
  return body.length > EXCERPT_MAX ? `${body.slice(0, EXCERPT_MAX - 1).trimEnd()}…` : body;
}

/** Threads for one status, highest intent first, plus counts, products and the last run. Any member. */
export async function getConversations(ref: string, opts: Opts & { status?: string } = {}) {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies });
  const db = getDb();
  const wsId = ctx.workspace.id;
  const status: ThreadStatus = threadStatusSchema.safeParse(opts.status).data ?? "new";

  const [rows, counts, productRows, [lastRunRow], [lastRequestRow]] = await Promise.all([
    db
      .select({
        id: threads.id,
        platform: threads.platform,
        url: threads.url,
        title: threads.title,
        intentScore: threads.intentScore,
        intentReason: threads.intentReason,
        draftReply: threads.draftReply,
        status: threads.status,
        productName: products.name,
        text: signals.text,
        author: signals.author,
        postedAt: signals.postedAt,
      })
      .from(threads)
      .leftJoin(products, and(eq(products.id, threads.productId), eq(products.workspaceId, threads.workspaceId)))
      .leftJoin(signals, and(eq(signals.id, threads.signalId), eq(signals.workspaceId, threads.workspaceId)))
      .where(and(eq(threads.workspaceId, wsId), eq(threads.status, status)))
      .orderBy(desc(threads.intentScore), desc(threads.createdAt), asc(threads.id))
      .limit(MAX_LISTED),
    db.select({ status: threads.status, n: count() }).from(threads).where(eq(threads.workspaceId, wsId)).groupBy(threads.status),
    db
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(eq(products.workspaceId, wsId))
      .orderBy(asc(products.createdAt), asc(products.id)),
    db
      .select({ action: auditLog.action, data: auditLog.data, createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, wsId), inArray(auditLog.action, [...RUN_ACTIONS])))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1),
    db
      .select({ data: auditLog.data })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, wsId), eq(auditLog.action, "conversations.run_requested")))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1),
  ]);

  const byStatus = Object.fromEntries(THREAD_STATUSES.map((s) => [s, 0])) as Record<ThreadStatus, number>;
  for (const c of counts) byStatus[c.status] = c.n;

  const list: ConversationThread[] = rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    url: r.url,
    title: r.title,
    excerpt: excerptOf(r.text ?? "", r.title),
    author: r.author ?? null,
    postedAt: r.postedAt ?? null,
    intentScore: r.intentScore,
    intentReason: r.intentReason,
    ...readableDraft(r.draftReply, r.productName),
    status: r.status,
    productName: r.productName ?? null,
  }));

  const last = lastRequestRow?.data ?? {};
  const lastRequest = {
    productId: typeof last.productId === "string" ? last.productId : "",
    keywords: strList(last.keywords),
    subreddits: strList(last.subreddits),
  };

  return {
    workspace: ctx.workspace,
    role: ctx.role,
    status,
    threads: list,
    counts: byStatus,
    products: productRows,
    lastRun: toLastRun(lastRunRow),
    lastRequest,
    reddit: adapterReadiness("reddit_api", opts.env ?? process.env),
  };
}

export type ConversationsOverview = Awaited<ReturnType<typeof getConversations>>;

const DEDUPED = Symbol("conversations.run_deduped");

/** Queue a finder run. Editors and owners. `jobId` is null if a run for this workspace is already queued. */
export async function requestFinderRun(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult<{ jobId: string | null }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const parsed = finderRequestSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const request: FinderRequest = parsed.data;
  // The product id comes from the form: it must belong to this workspace.
  await ctx.assertInWorkspace(products, request.productId);

  const enqueue = opts.enqueue ?? defaultEnqueue;
  const entry = { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, entityType: "workspace", entityId: ctx.workspace.id };
  // The request is audited in the same transaction as the enqueue: its created_at is taken before sending, so
  // the worker's result entry is always newer than the request it served, and it is rolled back when the
  // enqueue is deduped (a run is already queued) or fails, so the form never shows a request that wasn't queued.
  let jobId: string | null = null;
  try {
    await getDb().transaction(async (tx) => {
      await tx.insert(auditLog).values({ ...entry, action: "conversations.run_requested", data: { ...request } });
      jobId = await enqueue("conversations.find", { workspaceId: ctx.workspace.id, request }, { singletonKey: ctx.workspace.id });
      if (!jobId) throw DEDUPED;
    });
  } catch (err) {
    if (err === DEDUPED) {
      // Not a new request: the already-queued run covers it. Recorded as such, not as conversations.run_requested.
      await getDb()
        .insert(auditLog)
        .values({ ...entry, action: "conversations.run_deduped", data: { ...request } });
      return { ok: true, data: { jobId: null } };
    }
    await getDb()
      .insert(auditLog)
      .values({ ...entry, action: "conversations.failed", data: { error: "The search could not be queued. Try again." } });
    throw err;
  }
  return { ok: true, data: { jobId } };
}

const statusInput = z.object({ threadId: z.string().uuid(), status: threadStatusSchema }).strict();

/**
 * Record what the owner did with a thread: replied (by hand, outside the app), skipped, or back to new.
 * Editors and owners. A thread id from another workspace is a 404, exactly like a missing one.
 */
export async function setThreadStatus(ref: string, input: unknown, opts: Opts = {}): Promise<ActionResult<{ status: ThreadStatus }>> {
  const ctx = await requireWorkspace(ref, { cookies: opts.cookies, minRole: "editor" });
  const parsed = statusInput.safeParse(input);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === "threadId")) throw notFound();
    return invalid(parsed.error);
  }
  const { threadId, status } = parsed.data;
  const db = getDb();
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: threads.status })
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.workspaceId, ctx.workspace.id)))
      .for("update")
      .limit(1);
    if (!current) throw notFound();
    if (current.status !== status) {
      await tx
        .update(threads)
        .set({ status })
        .where(and(eq(threads.id, threadId), eq(threads.workspaceId, ctx.workspace.id)));
      await tx.insert(auditLog).values({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "thread.status_changed",
        entityType: "thread",
        entityId: threadId,
        data: { from: current.status, to: status },
      });
    }
    return { ok: true as const, data: { status } };
  });
}
