"use client";

import { useActionState } from "react";
import { createAccountAction, deleteAccountAction, updateAccountAction } from "@/app/(app)/settings/actions";
import { type FormState, idleState } from "@/lib/workspaces/form-state";
import { ACCOUNT_PLATFORMS, type AccountPlatform, HANDLE_MAX, PLATFORM_LABELS } from "@/lib/workspaces/schemas";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "./form-bits";

type Account = { id: string; platform: string; handle: string };

const label = (p: string) => PLATFORM_LABELS[p as AccountPlatform] ?? p;

function AccountFields({ prefix, account, state }: { prefix: string; account?: Account; state: FormState }) {
  const err = state.fieldErrors ?? {};
  const confirmId = `${prefix}-owned`;
  const confirmErrId = err.ownedByBrand?.length ? `${confirmId}-error` : undefined;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field id={`${prefix}-platform`} label="Platform" errors={err.platform}>
        {(a) => (
          <select {...a} name="platform" defaultValue={valueOf(state, "platform", account?.platform ?? "")} className={inputClass}>
            {account ? null : (
              <option value="" disabled>
                Choose a platform
              </option>
            )}
            {ACCOUNT_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABELS[p]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field id={`${prefix}-handle`} label="Handle" hint="Just the handle, e.g. @yourbrand" errors={err.handle}>
        {(a) => (
          <input
            {...a}
            name="handle"
            required
            maxLength={HANDLE_MAX + 1}
            autoComplete="off"
            defaultValue={valueOf(state, "handle", account?.handle ?? "")}
            className={inputClass}
          />
        )}
      </Field>
      <div className="grid gap-1 sm:col-span-2">
        <div className="flex items-start gap-2">
          <input
            id={confirmId}
            name="ownedByBrand"
            type="checkbox"
            aria-invalid={confirmErrId ? true : undefined}
            aria-describedby={confirmErrId}
            className="mt-0.5 size-4"
          />
          <label htmlFor={confirmId} className="text-sm">
            The brand owns and operates this account (no personal, fake or undisclosed accounts).
          </label>
        </div>
        {confirmErrId ? (
          <p id={confirmErrId} className="text-sm text-destructive">
            {err.ownedByBrand!.join(" ")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function AccountRow({ workspaceId, account, canEdit }: { workspaceId: string; account: Account; canEdit: boolean }) {
  const [state, action] = useActionState(updateAccountAction, idleState);
  const [delState, delAction] = useActionState(deleteAccountAction, idleState);
  const name = `${label(account.platform)} ${account.handle}`;

  if (!canEdit) {
    return (
      <p>
        <span className="font-medium">{label(account.platform)}</span> {account.handle}
      </p>
    );
  }
  return (
    <div className="grid gap-3">
      <details>
        <summary className="cursor-pointer text-sm">
          <span className="font-medium">{label(account.platform)}</span> {account.handle}
          <span className="sr-only"> (edit)</span>
        </summary>
        <form action={action} aria-label={`Account: ${name}`} className="mt-3 grid gap-3" noValidate>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="id" value={account.id} />
          <AccountFields key={state.submission} prefix={`account-${account.id}`} account={account} state={state} />
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton variant="outline" size="sm">
              Save account
            </SubmitButton>
            <FormMessage state={state} />
          </div>
        </form>
      </details>
      <form action={delAction} className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="id" value={account.id} />
        <SubmitButton variant="ghost" size="sm" aria-label={`Delete account ${name}`}>
          Delete
        </SubmitButton>
        <FormMessage state={delState} />
      </form>
    </div>
  );
}

export function NewAccountForm({ workspaceId }: { workspaceId: string }) {
  const [state, action] = useActionState(createAccountAction, idleState);
  return (
    <form action={action} aria-label="Add an owned account" className="grid gap-3" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <AccountFields key={state.submission} prefix="new-account" state={state} />
      <div className="flex items-center gap-3">
        <SubmitButton>Add account</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
