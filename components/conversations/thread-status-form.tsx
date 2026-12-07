"use client";

import { useActionState } from "react";
import { setThreadStatusAction } from "@/app/(app)/amplify/conversations/actions";
import { FormMessage, SubmitButton } from "@/components/settings/form-bits";
import { idleState } from "@/lib/workspaces/form-state";

type Status = "new" | "replied" | "skipped";

const BUTTONS: Record<Status, { label: (title: string) => string; text: string; variant: "default" | "outline" | "ghost" }> = {
  replied: { text: "Mark replied", label: (t) => `Mark replied: ${t}`, variant: "default" },
  skipped: { text: "Skip", label: (t) => `Skip: ${t}`, variant: "outline" },
  new: { text: "Move to new", label: (t) => `Move to new: ${t}`, variant: "ghost" },
};

/** Status buttons for one thread. "Mark replied" only records that the owner posted by hand. */
export function ThreadStatusForm({ workspaceId, threadId, status, title }: { workspaceId: string; threadId: string; status: Status; title: string }) {
  const [state, action] = useActionState(setThreadStatusAction, idleState);
  const targets = (["replied", "skipped", "new"] as const).filter((s) => s !== status);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {targets.map((s) => (
        <form key={s} action={action}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="threadId" value={threadId} />
          <input type="hidden" name="status" value={s} />
          <SubmitButton size="sm" variant={BUTTONS[s].variant} aria-label={BUTTONS[s].label(title)}>
            {BUTTONS[s].text}
          </SubmitButton>
        </form>
      ))}
      <FormMessage state={state} />
    </div>
  );
}
