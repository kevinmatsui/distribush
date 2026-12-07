"use client";

import { useActionState } from "react";
import { deleteSourceAction, runSourceAction } from "@/app/(app)/settings/sources/actions";
import { FormMessage, SubmitButton } from "@/components/settings/form-bits";
import type { SourceLastRun } from "@/lib/db/schema";
import { idleState } from "@/lib/workspaces/form-state";

export type SourceRowData = {
  id: string;
  adapter: "csv_import" | "json_import" | "reddit_api" | "youtube_api";
  name: string;
  summary: string;
  signalCount: number;
  lastRun: SourceLastRun | null;
};

const ADAPTER_LABELS: Record<SourceRowData["adapter"], string> = {
  csv_import: "CSV import",
  json_import: "JSON import",
  reddit_api: "Reddit API",
  youtube_api: "YouTube API",
};

function lastRunText(r: SourceLastRun | null): string {
  if (!r) return "Never run.";
  const when = new Date(r.at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  switch (r.status) {
    case "queued":
      return `Queued ${when}.`;
    case "running":
      return `Running since ${when}.`;
    case "error":
      return `Failed ${when}: ${r.error ?? "unknown error"}`;
    case "ok":
      return `Last run ${when}: ${r.inserted ?? 0} new, ${r.updated ?? 0} updated${r.skipped ? `, ${r.skipped} skipped` : ""}.`;
  }
}

export function SourceRow({ workspaceId, source, canEdit }: { workspaceId: string; source: SourceRowData; canEdit: boolean }) {
  const [runState, runAction] = useActionState(runSourceAction, idleState);
  const [delState, delAction] = useActionState(deleteSourceAction, idleState);
  const isApi = source.adapter === "reddit_api" || source.adapter === "youtube_api";
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          {source.name} <span className="text-xs font-normal text-muted-foreground">({ADAPTER_LABELS[source.adapter]})</span>
        </p>
        <p className="text-sm text-muted-foreground">{source.signalCount.toLocaleString("en-US")} signal(s)</p>
      </div>
      {source.summary ? <p className="break-words text-sm text-muted-foreground">{source.summary}</p> : null}
      <p className={source.lastRun?.status === "error" ? "text-sm text-destructive" : "text-sm"}>{lastRunText(source.lastRun)}</p>
      {source.lastRun?.warnings?.length ? (
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          {source.lastRun.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          {isApi ? (
            <form action={runAction} className="flex items-center gap-3">
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input type="hidden" name="id" value={source.id} />
              <SubmitButton variant="outline" size="sm" aria-label={`Run ${source.name} now`}>
                Run now
              </SubmitButton>
              <FormMessage state={runState} />
            </form>
          ) : null}
          <form action={delAction} className="flex items-center gap-3">
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="id" value={source.id} />
            <SubmitButton variant="ghost" size="sm" aria-label={`Delete source ${source.name}`}>
              Delete
            </SubmitButton>
            <FormMessage state={delState} />
          </form>
        </div>
      ) : null}
    </div>
  );
}
