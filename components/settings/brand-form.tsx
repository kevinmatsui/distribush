"use client";

import { useActionState } from "react";
import { saveBrandAction } from "@/app/(app)/settings/actions";
import { idleState } from "@/lib/workspaces/form-state";
import { CLAIM_MAX, CLAIMS_MAX, LONG_TEXT_MAX, NAME_MAX } from "@/lib/workspaces/schemas";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "./form-bits";

type Brand = {
  name: string;
  voice: string;
  audience: string;
  mascotNotes: string;
  approvedClaims: string[];
  bannedClaims: string[];
};

export function BrandForm({
  workspaceId,
  brand,
  canEdit,
}: {
  workspaceId: string;
  brand: Brand;
  canEdit: boolean;
}) {
  const [state, action] = useActionState(saveBrandAction, idleState);
  const err = state.fieldErrors ?? {};
  const text = (key: keyof Brand, fallback: string) => valueOf(state, key, fallback);

  return (
    <form action={action} className="grid gap-4" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <fieldset key={state.submission} disabled={!canEdit} className="grid gap-4">
        <Field id="brand-name" label="Brand name" errors={err.name}>
          {(a) => (
            <input {...a} name="name" required maxLength={NAME_MAX} defaultValue={text("name", brand.name)} className={inputClass} />
          )}
        </Field>
        <Field id="brand-voice" label="Voice" hint="How the brand sounds, e.g. plain-spoken, a little dry, never hypey." errors={err.voice}>
          {(a) => (
            <textarea {...a} name="voice" rows={3} maxLength={LONG_TEXT_MAX} defaultValue={text("voice", brand.voice)} className={inputClass} />
          )}
        </Field>
        <Field id="brand-audience" label="Audience" hint="Who the content is for." errors={err.audience}>
          {(a) => (
            <textarea
              {...a}
              name="audience"
              rows={3}
              maxLength={LONG_TEXT_MAX}
              defaultValue={text("audience", brand.audience)}
              className={inputClass}
            />
          )}
        </Field>
        <Field
          id="brand-mascot"
          label="Mascot notes"
          hint="Look, personality, and how it's labeled as animated or AI."
          errors={err.mascotNotes}
        >
          {(a) => (
            <textarea
              {...a}
              name="mascotNotes"
              rows={3}
              maxLength={LONG_TEXT_MAX}
              defaultValue={text("mascotNotes", brand.mascotNotes)}
              className={inputClass}
            />
          )}
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            id="brand-approved"
            label="Approved claims"
            hint={`One per line, up to ${CLAIMS_MAX} (${CLAIM_MAX} characters each). Content may only make product claims on this list.`}
            errors={err.approvedClaims}
          >
            {(a) => (
              <textarea
                {...a}
                name="approvedClaims"
                rows={6}
                defaultValue={text("approvedClaims", brand.approvedClaims.join("\n"))}
                className={inputClass}
              />
            )}
          </Field>
          <Field
            id="brand-banned"
            label="Banned claims"
            hint="One per line. Never say these, in any wording."
            errors={err.bannedClaims}
          >
            {(a) => (
              <textarea
                {...a}
                name="bannedClaims"
                rows={6}
                defaultValue={text("bannedClaims", brand.bannedClaims.join("\n"))}
                className={inputClass}
              />
            )}
          </Field>
        </div>
      </fieldset>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <SubmitButton>Save brand</SubmitButton>
          <FormMessage state={state} />
        </div>
      ) : null}
    </form>
  );
}
