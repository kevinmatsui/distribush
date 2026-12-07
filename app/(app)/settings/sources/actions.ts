"use server";

import { revalidatePath } from "next/cache";
import { AuthzError } from "@/lib/auth/errors";
import type { ColumnMappingInput } from "@/lib/sources/import";
import * as svc from "@/lib/sources/service";
import { errorState, type FormState, formValues, toFormState } from "@/lib/workspaces/form-state";
import type { ActionResult } from "@/lib/workspaces/schemas";

/**
 * Thin server actions for /settings/sources. Authorization (allowlist, membership, role) and validation
 * happen in lib/sources/service.ts for the workspace id sent with each call.
 */

const AUTHZ_MESSAGES: Record<AuthzError["status"], string> = {
  401: "Your session has expired. Sign in again.",
  403: "Your role in this workspace can't make that change.",
  404: "That workspace or source wasn't found.",
};

const PATH = "/settings/sources";

async function runForm(
  formData: FormData,
  keys: readonly string[],
  okMessage: string,
  call: (values: Record<string, string>) => Promise<ActionResult<unknown>>,
): Promise<FormState> {
  const values = formValues(formData, keys);
  try {
    const result = await call(values);
    if (result.ok) revalidatePath(PATH);
    return toFormState(result, values, okMessage);
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}

async function runCall<T>(call: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof AuthzError) return { ok: false, error: AUTHZ_MESSAGES[err.status] };
    throw err;
  }
}

const redditKeys = ["workspaceId", "name", "subreddits", "keywords", "sort", "timeWindow", "limitPerQuery", "includeNsfw"] as const;
const youtubeKeys = ["workspaceId", "name", "queries", "order", "maxResults", "publishedWithinDays", "shortsOnly", "regionCode"] as const;

export async function createRedditSourceAction(_prev: FormState, formData: FormData) {
  return runForm(formData, redditKeys, "Reddit source added.", (v) => svc.createApiSource(v.workspaceId ?? "", "reddit_api", v));
}

export async function createYoutubeSourceAction(_prev: FormState, formData: FormData) {
  return runForm(formData, youtubeKeys, "YouTube source added.", (v) => svc.createApiSource(v.workspaceId ?? "", "youtube_api", v));
}

export async function runSourceAction(_prev: FormState, formData: FormData) {
  return runForm(formData, ["workspaceId", "id"], "Run queued. New signals appear when the worker finishes.", async (v) => {
    const r = await svc.runSourceNow(v.workspaceId ?? "", v.id ?? "");
    if (r.ok && !r.data.jobId) return { ok: false, error: "A run for this source is already queued." };
    return r;
  });
}

export async function deleteSourceAction(_prev: FormState, formData: FormData) {
  return runForm(formData, ["workspaceId", "id"], "Source deleted. Its signals were kept.", (v) =>
    svc.deleteSource(v.workspaceId ?? "", v.id ?? ""),
  );
}

type ImportArgs = { fileName: string; content: string; mapping?: ColumnMappingInput };

export async function previewImportAction(workspaceId: string, input: ImportArgs) {
  return runCall(() => svc.previewImport(workspaceId, input));
}

export async function startImportAction(workspaceId: string, input: ImportArgs & { mapping: ColumnMappingInput }) {
  const result = await runCall(() => svc.startImport(workspaceId, input));
  if (result.ok) revalidatePath(PATH);
  return result;
}
