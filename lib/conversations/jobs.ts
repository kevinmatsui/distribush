import "server-only";

import { eq } from "drizzle-orm";
import { z } from "zod";
import { collectSecrets, redactErrorText } from "@/lib/ai/redact";
import { getDb } from "@/lib/db";
import { auditLog, workspaces } from "@/lib/db/schema";
import { finderRequestSchema } from "./finder";
import { type FinderDeps, FinderProductMissingError, runFinder } from "./run";

/**
 * `conversations.find` job (registered in lib/jobs/registry.ts, run by the worker). Producers enqueue through
 * lib/conversations/service.ts, which authorizes the user first; the run re-checks that the product belongs
 * to the workspace in the payload. The queue is "stately" and jobs are sent with the workspace id as
 * singleton key, so a workspace never has two finder runs queued or running at once.
 */

export const conversationsFindJobSchema = z.object({ workspaceId: z.string().uuid(), request: finderRequestSchema }).strict();
export type ConversationsFindJob = z.infer<typeof conversationsFindJobSchema>;

type Log = (message: string, extra?: Record<string, unknown>) => void;

async function audit(workspaceId: string, action: string, data: Record<string, unknown>) {
  await getDb().insert(auditLog).values({ workspaceId, actorUserId: null, action, entityType: "workspace", entityId: workspaceId, data });
}

export async function runConversationsFindJob(payload: ConversationsFindJob, log: Log, deps: FinderDeps = {}) {
  const [ws] = await getDb().select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, payload.workspaceId)).limit(1);
  if (!ws) return log("workspace not found (deleted?)", { workspaceId: payload.workspaceId });
  try {
    const result = await runFinder(ws.id, payload.request, { ...deps, log });
    await audit(ws.id, "conversations.found", { productId: payload.request.productId, ...result, warnings: result.warnings.slice(0, 10) });
    log("conversation finder finished", { workspaceId: ws.id, scored: result.scored, drafted: result.drafted });
    return result;
  } catch (err) {
    if (err instanceof FinderProductMissingError) {
      await audit(ws.id, "conversations.failed", { error: err.message });
      return log("conversation finder: product missing", { workspaceId: ws.id });
    }
    // Store only our own text; the worker log gets the error class.
    const error = redactErrorText("The conversation search failed unexpectedly. Check the worker log.", {
      secrets: collectSecrets().map((s) => s.value),
    });
    await audit(ws.id, "conversations.failed", { error });
    log("conversation finder failed", { workspaceId: ws.id, error: err instanceof Error ? err.name : "unknown" });
    // pg-boss stores the thrown message with the job: rethrow our own text, never the raw error.
    throw new Error(error);
  }
}
