"use client";

import { useActionState } from "react";
import { findConversationsAction } from "@/app/(app)/amplify/conversations/actions";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "@/components/settings/form-bits";
import { idleState } from "@/lib/workspaces/form-state";

export type FinderDefaults = { productId: string; keywords: string[]; subreddits: string[] };

/** Product + keywords (+ optional subreddits) -> queue a conversation search. Editors and owners only. */
export function FinderForm({
  workspaceId,
  products,
  defaults,
  redditMissing,
}: {
  workspaceId: string;
  products: { id: string; name: string }[];
  defaults: FinderDefaults;
  redditMissing: string[];
}) {
  const [state, action] = useActionState(findConversationsAction, idleState);
  const err = state.fieldErrors ?? {};
  const productDefault = products.some((p) => p.id === defaults.productId) ? defaults.productId : (products[0]?.id ?? "");
  return (
    <form action={action} aria-label="Find conversations" className="grid gap-3" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {redditMissing.length ? (
        <p role="note" className="rounded-md border bg-muted px-3 py-2 text-sm">
          Reddit isn&apos;t configured on this server (set {redditMissing.join(", ")}), so only imported signals are searched.
        </p>
      ) : null}
      <div key={state.submission} className="grid gap-3 sm:grid-cols-3">
        <Field id="finder-product" label="Product" errors={err.productId}>
          {(a) => (
            <select {...a} name="productId" defaultValue={valueOf(state, "productId", productDefault)} className={inputClass}>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          id="finder-keywords"
          label="Keywords or phrases"
          hint="Comma or line separated, e.g. invoice app, late payments"
          errors={err.keywords}
        >
          {(a) => (
            <textarea {...a} name="keywords" rows={2} defaultValue={valueOf(state, "keywords", defaults.keywords.join(", "))} className={inputClass} />
          )}
        </Field>
        <Field id="finder-subreddits" label="Subreddits (optional)" hint="Leave empty to search all of Reddit" errors={err.subreddits}>
          {(a) => (
            <textarea {...a} name="subreddits" rows={2} defaultValue={valueOf(state, "subreddits", defaults.subreddits.join(", "))} className={inputClass} />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Find conversations</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
