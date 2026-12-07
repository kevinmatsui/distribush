"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthzError } from "@/lib/auth/errors";
import { usesSecureCookies } from "@/lib/auth/session";
import { requireWorkspace } from "@/lib/auth/workspace";
import { ACTIVE_WORKSPACE_COOKIE } from "@/lib/workspaces/active";
import { errorState, type FormState, formValues, toFormState } from "@/lib/workspaces/form-state";
import type { ActionResult } from "@/lib/workspaces/schemas";
import * as svc from "@/lib/workspaces/service";

/**
 * Thin server-action wrappers for the settings page. All authorization and validation happens in
 * lib/workspaces/service.ts (each call re-checks the allowlist, membership and role for the workspace id
 * in the form); these only map form fields in and results out.
 */

const AUTHZ_MESSAGES: Record<AuthzError["status"], string> = {
  401: "Your session has expired. Sign in again.",
  403: "Your role in this workspace can't make that change.",
  404: "That workspace or item wasn't found.",
};

async function run(
  formData: FormData,
  keys: readonly string[],
  okMessage: string,
  call: (values: Record<string, string>) => Promise<ActionResult<unknown>>,
): Promise<FormState> {
  const values = formValues(formData, keys);
  try {
    const result = await call(values);
    if (result.ok) revalidatePath("/", "layout");
    return toFormState(result, values, okMessage);
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
}

async function setActiveWorkspaceCookie(id: string) {
  (await cookies()).set(ACTIVE_WORKSPACE_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: usesSecureCookies(),
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

const ws = (v: Record<string, string>) => v.workspaceId ?? "";

// ---------- workspaces ----------

export async function createWorkspaceAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = formValues(formData, ["name", "slug"]);
  let created: { id: string } | undefined;
  try {
    const result = await svc.createWorkspace({ name: values.name, slug: values.slug });
    if (!result.ok) return toFormState(result, values, "");
    created = result.data;
  } catch (err) {
    if (err instanceof AuthzError) return errorState(AUTHZ_MESSAGES[err.status], values);
    throw err;
  }
  await setActiveWorkspaceCookie(created.id);
  revalidatePath("/", "layout");
  redirect("/settings");
}

/** Switch the workspace the UI shows. Membership is verified before the preference is stored. */
export async function switchWorkspaceAction(formData: FormData): Promise<void> {
  const ref = formData.get("workspaceId");
  if (typeof ref !== "string") return;
  try {
    const ctx = await requireWorkspace(ref);
    await setActiveWorkspaceCookie(ctx.workspace.id);
  } catch (err) {
    if (err instanceof AuthzError) return;
    throw err;
  }
  revalidatePath("/", "layout");
}

export async function updateWorkspaceAction(_prev: FormState, formData: FormData) {
  return run(formData, ["workspaceId", "name", "monthlyBudget", "currency"], "Workspace saved.", (v) =>
    svc.updateWorkspace(ws(v), { name: v.name, monthlyBudgetCents: v.monthlyBudget, currency: v.currency }),
  );
}

// ---------- brand ----------

export async function saveBrandAction(_prev: FormState, formData: FormData) {
  const keys = ["workspaceId", "name", "voice", "audience", "mascotNotes", "approvedClaims", "bannedClaims"] as const;
  return run(formData, keys, "Brand profile saved.", (v) =>
    svc.saveBrand(ws(v), {
      name: v.name,
      voice: v.voice,
      audience: v.audience,
      mascotNotes: v.mascotNotes,
      approvedClaims: v.approvedClaims,
      bannedClaims: v.bannedClaims,
    }),
  );
}

// ---------- products ----------

const productKeys = ["workspaceId", "id", "name", "wedge", "url"] as const;
const productInput = (v: Record<string, string>) => ({ name: v.name, wedge: v.wedge, url: v.url });

export async function createProductAction(_prev: FormState, formData: FormData) {
  return run(formData, productKeys, "Product added.", (v) => svc.createProduct(ws(v), productInput(v)));
}

export async function updateProductAction(_prev: FormState, formData: FormData) {
  return run(formData, productKeys, "Product saved.", (v) => svc.updateProduct(ws(v), v.id ?? "", productInput(v)));
}

export async function deleteProductAction(_prev: FormState, formData: FormData) {
  return run(formData, ["workspaceId", "id"], "Product deleted.", (v) => svc.deleteProduct(ws(v), v.id ?? ""));
}

// ---------- owned accounts ----------

const accountKeys = ["workspaceId", "id", "platform", "handle", "ownedByBrand"] as const;
const accountInput = (v: Record<string, string>) => ({
  platform: v.platform,
  handle: v.handle,
  ownedByBrand: v.ownedByBrand,
});

export async function createAccountAction(_prev: FormState, formData: FormData) {
  return run(formData, accountKeys, "Account added.", (v) => svc.createAccount(ws(v), accountInput(v)));
}

export async function updateAccountAction(_prev: FormState, formData: FormData) {
  return run(formData, accountKeys, "Account saved.", (v) => svc.updateAccount(ws(v), v.id ?? "", accountInput(v)));
}

export async function deleteAccountAction(_prev: FormState, formData: FormData) {
  return run(formData, ["workspaceId", "id"], "Account deleted.", (v) => svc.deleteAccount(ws(v), v.id ?? ""));
}
