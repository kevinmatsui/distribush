"use server";

import { revalidatePath } from "next/cache";
import { AuthzError } from "@/lib/auth/errors";
import type { ReviewMappingInput } from "@/lib/complaints/reviews";
import * as svc from "@/lib/complaints/service";
import { errorState, type FormState, toFormState } from "@/lib/workspaces/form-state";
import type { ActionResult } from "@/lib/workspaces/schemas";

/**
 * Thin server actions for /factory/complaints. Authorization (allowlist, membership, role) and validation
 * happen in lib/complaints/service.ts for the workspace id sent with each call.
 */

const AUTHZ_MESSAGES: Record<AuthzError["status"], string> = {
  401: "Your session has expired. Sign in again.",
  403: "Your role in this workspace can't make that change.",
  404: "That workspace wasn't found.",
};

const PATH = "/factory/complaints";

async function runCall<T>(call: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof AuthzError) return { ok: false, error: AUTHZ_MESSAGES[err.status] };
    throw err;
  }
}

type ReviewImportArgs = { fileName: string; content: string; mapping?: ReviewMappingInput };

export async function previewReviewImportAction(workspaceId: string, input: ReviewImportArgs) {
  return runCall(() => svc.previewReviewImport(workspaceId, input));
}

export async function startReviewImportAction(workspaceId: string, input: ReviewImportArgs & { mapping: ReviewMappingInput }) {
  const result = await runCall(() => svc.startReviewImport(workspaceId, input));
  if (result.ok) revalidatePath(PATH);
  return result;
}

export async function startMiningAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const subject = String(formData.get("subject") ?? "");
  const platforms = formData.getAll("platforms").filter((p): p is string => typeof p === "string");
  const values = { subject, platforms: platforms.join(",") };
  try {
    const result = await svc.startMining(workspaceId, { subject, platforms: platforms as never });
    if (result.ok) revalidatePath(PATH);
    return toFormState(result, values, "Mining queued. Complaints update when the worker finishes.");
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}
