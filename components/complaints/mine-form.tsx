"use client";

import { useActionState, useId } from "react";
import { startMiningAction } from "@/app/(app)/factory/complaints/actions";
import { FormMessage, inputClass, SubmitButton } from "@/components/settings/form-bits";
import { idleState } from "@/lib/workspaces/form-state";

export type MinePlatformOption = { value: string; label: string; count: number; defaultChecked: boolean };

/** Start a mining run: which subject (or all) and which platforms. The run itself is a background job. */
export function MineForm({
  workspaceId,
  subjects,
  platforms,
}: {
  workspaceId: string;
  subjects: { subject: string; n: number }[];
  platforms: MinePlatformOption[];
}) {
  const ids = useId();
  const [state, action] = useActionState(startMiningAction, idleState);
  const submitted = state.status === "error" ? state.values : undefined;
  const checked = (p: MinePlatformOption) => (submitted ? (submitted.platforms ?? "").split(",").includes(p.value) : p.defaultChecked);
  const platformErrors = state.fieldErrors?.platforms;

  return (
    <form action={action} className="grid gap-4" key={state.submission}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <div className="grid gap-1.5 sm:max-w-sm">
        <label htmlFor={`${ids}-subject`} className="text-sm font-medium">
          Product or competitor
        </label>
        <select id={`${ids}-subject`} name="subject" defaultValue={submitted?.subject ?? ""} className={inputClass} aria-describedby={`${ids}-subject-hint`}>
          <option value="">All (including untagged threads)</option>
          {subjects.map((s) => (
            <option key={s.subject} value={s.subject}>
              {s.subject} ({s.n.toLocaleString("en-US")})
            </option>
          ))}
        </select>
        <p id={`${ids}-subject-hint`} className="text-xs text-muted-foreground">
          Untagged signals, like Reddit threads, are attributed to the product or competitor they name.
        </p>
      </div>
      <fieldset className="grid gap-2" aria-describedby={platformErrors ? `${ids}-platforms-error` : undefined}>
        <legend className="text-sm font-medium">Platforms</legend>
        {platforms.length ? (
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {platforms.map((p) => (
              <label key={p.value} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="platforms" value={p.value} defaultChecked={checked(p)} className="size-4" />
                {p.label} ({p.count.toLocaleString("en-US")})
              </label>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No signals yet.</p>
        )}
        {platformErrors ? (
          <p id={`${ids}-platforms-error`} className="text-sm text-destructive">
            {platformErrors.join(" ")}
          </p>
        ) : null}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Sends up to 300 signals to the AI provider in batches. Each call counts toward the workspace&apos;s monthly AI cost cap.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Mine complaints</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
