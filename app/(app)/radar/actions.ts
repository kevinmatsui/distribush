"use server";

import { revalidatePath } from "next/cache";
import { AuthzError } from "@/lib/auth/errors";
import { requestRadarRun } from "@/lib/radar/service";
import { errorState, type FormState, formValues, toFormState } from "@/lib/workspaces/form-state";

/** Thin server action for /radar. Authorization (allowlist, membership, editor role) happens in lib/radar/service.ts. */

const AUTHZ_MESSAGES: Record<AuthzError["status"], string> = {
  401: "Your session has expired. Sign in again.",
  403: "Your role in this workspace can't run the radar.",
  404: "That workspace wasn't found.",
};

export async function runRadarAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["workspaceId"]);
  try {
    const r = await requestRadarRun(values.workspaceId ?? "");
    revalidatePath("/radar");
    const message = r.ok && r.data.jobId ? "Radar run queued. Results appear when the worker finishes." : "A radar run is already queued.";
    return toFormState(r, values, message);
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}
