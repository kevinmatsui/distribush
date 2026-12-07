"use server";

import { revalidatePath } from "next/cache";
import { AuthzError } from "@/lib/auth/errors";
import { finderRequestFromForm } from "@/lib/conversations/finder";
import { requestFinderRun, setThreadStatus } from "@/lib/conversations/service";
import { errorState, type FormState, formValues, toFormState } from "@/lib/workspaces/form-state";

/**
 * Thin server actions for /amplify/conversations. Authorization (allowlist, membership, editor role),
 * validation and the workspace scoping of thread ids happen in lib/conversations/service.ts.
 * Nothing here posts anywhere: "Mark replied" only records that the owner posted by hand.
 */

const PATH = "/amplify/conversations";

const AUTHZ_MESSAGES: Record<AuthzError["status"], string> = {
  401: "Your session has expired. Sign in again.",
  403: "Your role in this workspace can't do that.",
  404: "That workspace, product or thread wasn't found.",
};

export async function findConversationsAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["workspaceId", "productId", "keywords", "subreddits"]);
  try {
    const r = await requestFinderRun(values.workspaceId ?? "", finderRequestFromForm(values));
    if (r.ok) revalidatePath(PATH);
    const message = r.ok && r.data.jobId ? "Search queued. Threads appear when the worker finishes." : "A search is already queued.";
    return toFormState(r, values, message);
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}

const STATUS_MESSAGES: Record<string, string> = {
  replied: "Marked as replied.",
  skipped: "Skipped.",
  new: "Moved back to new.",
};

export async function setThreadStatusAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["workspaceId", "threadId", "status"]);
  try {
    const r = await setThreadStatus(values.workspaceId ?? "", { threadId: values.threadId ?? "", status: values.status ?? "" });
    if (r.ok) revalidatePath(PATH);
    return toFormState(r, values, STATUS_MESSAGES[values.status ?? ""] ?? "Saved.");
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}
