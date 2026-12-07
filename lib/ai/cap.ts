import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { costMicroUsd } from "./pricing";
import type { AiMessage } from "./types";

export type AiDb = PostgresJsDatabase<typeof schema>;

/** Calendar month (UTC) containing `now`: [start, end). */
export function monthWindowUtc(now: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

/** Per-request framing overhead (roles, system wrapper) added to the input estimate. */
const INPUT_OVERHEAD_TOKENS = 50;

/**
 * Worst-case cost of a call, computed before sending it:
 * input tokens <= UTF-8 bytes of the prompt (+ overhead), output tokens <= maxTokens.
 * Deliberately pessimistic so one call can't overshoot the cap; the reservation is
 * replaced with the real cost once the provider reports usage.
 */
export function estimateCallCostMicroUsd(
  model: string,
  req: { system?: string; messages: AiMessage[]; maxTokens: number },
): number {
  const enc = new TextEncoder();
  const bytes = [req.system ?? "", ...req.messages.map((m) => m.content)].reduce(
    (n, t) => n + enc.encode(t).length,
    0,
  );
  return costMicroUsd(model, bytes + INPUT_OVERHEAD_TOKENS, req.maxTokens);
}

export type CallMeta = {
  workspaceId: string;
  provider: string;
  model: string;
  promptName: string;
  promptVersion: number;
};

export type Reservation =
  | { ok: true; callId: string }
  | { ok: false; spentMicroUsd: number };

export const BLOCKED_ERROR = "blocked: monthly AI cost cap reached";
export const MAYBE_BILLED_NOTE = "(possibly billed: worst-case estimate kept toward the monthly cap)";

/**
 * Check the workspace's monthly spend and reserve the estimated cost, atomically.
 *
 * Concurrency: a transaction-scoped advisory lock keyed on the workspace serialises the
 * check-and-reserve step across all app/worker processes. The reservation is an ai_calls row
 * carrying the worst-case estimate, so concurrent callers see in-flight spend immediately.
 * The lock is released at commit, before the (slow) provider call, so calls themselves run
 * in parallel. The row is written with status=pending and finalised afterwards (finalizeCall);
 * if the process dies mid-call the row stays pending and keeps counting toward the cap.
 */
export async function reserveWithinCap(
  db: AiDb,
  meta: CallMeta,
  opts: { estimateMicroUsd: number; capMicroUsd: number; now: Date },
): Promise<Reservation> {
  const { start, end } = monthWindowUtc(opts.now);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai_cap:${meta.workspaceId}`}, 0))`);
    const [row] = await tx
      .select({ spent: sql<string>`coalesce(sum(${schema.aiCalls.estCostMicroUsd}), 0)` })
      .from(schema.aiCalls)
      .where(
        and(
          eq(schema.aiCalls.workspaceId, meta.workspaceId),
          gte(schema.aiCalls.createdAt, start),
          lt(schema.aiCalls.createdAt, end),
        ),
      );
    const spent = Number(row?.spent ?? 0);

    if (spent + opts.estimateMicroUsd > opts.capMicroUsd) {
      await tx.insert(schema.aiCalls).values({
        ...meta,
        status: "blocked_by_cap",
        estCostMicroUsd: 0,
        error: BLOCKED_ERROR,
        createdAt: opts.now,
      });
      return { ok: false as const, spentMicroUsd: spent };
    }

    const [reserved] = await tx
      .insert(schema.aiCalls)
      .values({
        ...meta,
        status: "pending",
        estCostMicroUsd: opts.estimateMicroUsd,
        createdAt: opts.now,
      })
      .returning({ id: schema.aiCalls.id });
    return { ok: true as const, callId: reserved!.id };
  });
}

export async function finalizeCall(
  db: AiDb,
  callId: string,
  result:
    | { status: "ok"; model: string; inputTokens: number; outputTokens: number; costMicroUsd: number }
    | { status: "error"; error: string; billed: "no" | "maybe" },
) {
  if (result.status === "ok") {
    await db
      .update(schema.aiCalls)
      .set({
        status: "ok",
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estCostMicroUsd: result.costMicroUsd,
        error: null,
      })
      .where(eq(schema.aiCalls.id, callId));
  } else if (result.billed === "no") {
    // Definitely not billed (see lib/ai/billing.ts): release the reservation.
    await db
      .update(schema.aiCalls)
      .set({ status: "error", inputTokens: 0, outputTokens: 0, estCostMicroUsd: 0, error: result.error })
      .where(eq(schema.aiCalls.id, callId));
  } else {
    // May have been billed upstream (timeout, connection error, 5xx): keep the reserved
    // worst-case estimate in est_cost_micro_usd so it keeps counting toward the cap.
    await db
      .update(schema.aiCalls)
      .set({ status: "error", inputTokens: 0, outputTokens: 0, error: `${result.error} ${MAYBE_BILLED_NOTE}` })
      .where(eq(schema.aiCalls.id, callId));
  }
}

/** Log a call that never reached the provider (e.g. refused for containing a secret). */
export async function logRejectedCall(db: AiDb, meta: CallMeta, error: string, now: Date) {
  await db.insert(schema.aiCalls).values({ ...meta, status: "error", estCostMicroUsd: 0, error, createdAt: now });
}
