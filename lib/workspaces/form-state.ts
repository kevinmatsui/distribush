import type { ActionResult, FieldErrors } from "./schemas";

/**
 * State returned by settings server actions to `useActionState`. On failure the submitted values come back
 * so the form can show them again.
 *
 * `submission` changes on every response. Forms key their fields on it so they remount with the right
 * defaults: React resets uncontrolled forms after an action, and a <select> resets to the option that was
 * selected when it first mounted, not to its current `defaultValue`.
 */
export type FormState = {
  status: "idle" | "ok" | "error";
  submission: string;
  message?: string;
  fieldErrors?: FieldErrors;
  values?: Record<string, string>;
};

export const idleState: FormState = { status: "idle", submission: "initial" };

const nextSubmission = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function toFormState(result: ActionResult<unknown>, values: Record<string, string>, okMessage: string): FormState {
  if (result.ok) return { status: "ok", submission: nextSubmission(), message: okMessage };
  return { status: "error", submission: nextSubmission(), message: result.error, fieldErrors: result.fieldErrors, values };
}

export function errorState(message: string, values: Record<string, string>): FormState {
  return { status: "error", submission: nextSubmission(), message, values };
}

/** Plain string fields of a FormData (files and repeated keys ignored). */
export function formValues(formData: FormData, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = formData.get(k);
    if (typeof v === "string") out[k] = v;
  }
  return out;
}
