"use client";

import { useActionState } from "react";
import { createWorkspaceAction, updateWorkspaceAction } from "@/app/(app)/settings/actions";
import { idleState } from "@/lib/workspaces/form-state";
import { centsToDecimal, CURRENCIES, NAME_MAX, SLUG_MAX } from "@/lib/workspaces/schemas";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "./form-bits";

type Workspace = { id: string; name: string; slug: string; monthlyBudgetCents: number; currency: string };

export function WorkspaceForm({ workspace, canEdit, isOwner }: { workspace: Workspace; canEdit: boolean; isOwner: boolean }) {
  const [state, action] = useActionState(updateWorkspaceAction, idleState);
  const err = state.fieldErrors ?? {};
  const budget = valueOf(state, "monthlyBudget", centsToDecimal(workspace.monthlyBudgetCents));
  const currency = valueOf(state, "currency", workspace.currency);

  return (
    <form action={action} className="grid gap-4" noValidate>
      <input type="hidden" name="workspaceId" value={workspace.id} />
      <fieldset key={state.submission} disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
        <Field id="ws-name" label="Workspace name" errors={err.name} className="sm:col-span-2">
          {(a) => (
            <input
              {...a}
              name="name"
              required
              maxLength={NAME_MAX}
              defaultValue={valueOf(state, "name", workspace.name)}
              className={inputClass}
            />
          )}
        </Field>
        {isOwner ? (
          <>
            <Field id="ws-budget" label="Monthly budget" hint="Whole amount, e.g. 500 or 500.00" errors={err.monthlyBudgetCents}>
              {(a) => <input {...a} name="monthlyBudget" inputMode="decimal" defaultValue={budget} className={inputClass} />}
            </Field>
            <Field id="ws-currency" label="Currency" errors={err.currency}>
              {(a) => (
                <select {...a} name="currency" defaultValue={currency} className={inputClass}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </>
        ) : (
          <div className="grid gap-1.5 sm:col-span-2">
            <input type="hidden" name="monthlyBudget" value={budget} />
            <input type="hidden" name="currency" value={currency} />
            <p className="text-sm font-medium">Monthly budget</p>
            <p className="text-sm">
              {centsToDecimal(workspace.monthlyBudgetCents)} {workspace.currency}
            </p>
            <p className="text-xs text-muted-foreground">Only owners can change the budget.</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Slug: <code>{workspace.slug}</code> (fixed)
        </p>
      </fieldset>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <SubmitButton>Save workspace</SubmitButton>
          <FormMessage state={state} />
        </div>
      ) : null}
    </form>
  );
}

export function CreateWorkspaceForm() {
  const [state, action] = useActionState(createWorkspaceAction, idleState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="grid max-w-md gap-4" noValidate>
      <Field id="new-ws-name" label="Workspace name" hint="One workspace per business." errors={err.name}>
        {(a) => (
          <input {...a} name="name" required maxLength={NAME_MAX} defaultValue={valueOf(state, "name", "")} className={inputClass} />
        )}
      </Field>
      <Field
        id="new-ws-slug"
        label="Slug (optional)"
        hint="Lowercase letters, numbers and hyphens. Left blank, it's made from the name."
        errors={err.slug}
      >
        {(a) => (
          <input {...a} name="slug" maxLength={SLUG_MAX} defaultValue={valueOf(state, "slug", "")} className={inputClass} />
        )}
      </Field>
      <div className="flex items-center gap-3">
        <SubmitButton>Create workspace</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
