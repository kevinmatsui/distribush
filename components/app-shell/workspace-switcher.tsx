import { ChevronsUpDown } from "lucide-react";

/** Placeholder until workspaces exist in the UI (T05) and multi-business support (T24). */
export function WorkspaceSwitcher() {
  return (
    <button
      type="button"
      disabled
      // No aria-label: the accessible name must contain the visible text (WCAG 2.5.3 Label in Name).
      title="Workspace switching arrives with workspace setup"
      className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm disabled:cursor-not-allowed"
    >
      <span className="flex flex-col">
        <span className="text-xs text-muted-foreground">Workspace</span>
        <span className="font-medium">No workspace yet</span>
        <span className="sr-only">(switching is available once workspaces are set up)</span>
      </span>
      <ChevronsUpDown aria-hidden="true" className="size-4 text-muted-foreground" />
    </button>
  );
}
