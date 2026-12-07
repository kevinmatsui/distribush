"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { switchWorkspaceAction } from "@/app/(app)/settings/actions";
import { Button } from "@/components/ui/button";

export type SwitcherWorkspace = { id: string; name: string };

/**
 * Picks the workspace the app shows. Submitting stores a preference cookie after the server re-checks
 * membership; every page and action still authorizes against the workspace itself.
 * A select plus an explicit button (not change-to-submit) so keyboard users don't switch by accident.
 */
export function WorkspaceSwitcher({ workspaces, activeId }: { workspaces: SwitcherWorkspace[]; activeId: string | null }) {
  const id = useId();

  if (workspaces.length === 0) {
    return (
      <div className="grid gap-2 rounded-md border px-3 py-2 text-sm">
        <span className="flex flex-col">
          <span className="text-xs text-muted-foreground">Workspace</span>
          <span className="font-medium">No workspace yet</span>
        </span>
        <Button asChild size="sm" variant="outline">
          <Link href="/settings/new">
            <Plus aria-hidden="true" />
            Create a workspace
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-2 rounded-md border px-3 py-2 text-sm">
      <form action={switchWorkspaceAction} className="grid min-w-0 gap-1.5">
        <label htmlFor={id} className="text-xs text-muted-foreground">
          Workspace
        </label>
        <select
          id={id}
          name="workspaceId"
          // Remount when the active workspace changes so the select shows it after switching.
          key={activeId ?? ""}
          defaultValue={activeId ?? undefined}
          className="w-full min-w-0 truncate rounded-md border bg-background px-2 py-1 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <div className="flex items-center justify-between gap-2">
          <Button type="submit" size="sm" variant="outline">
            Switch
          </Button>
          <Link href="/settings/new" className="text-xs text-muted-foreground underline-offset-4 hover:underline">
            New workspace
          </Link>
        </div>
      </form>
    </div>
  );
}
