"use client";

import { useActionState } from "react";
import { runRadarAction } from "@/app/(app)/radar/actions";
import { FormMessage, SubmitButton } from "@/components/settings/form-bits";
import { idleState } from "@/lib/workspaces/form-state";

export function RunRadarButton({ workspaceId }: { workspaceId: string }) {
  const [state, action] = useActionState(runRadarAction, idleState);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <SubmitButton size="sm">Run radar now</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
