import type { ComplaintsOverview } from "@/lib/complaints/service";

const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ") + " UTC";

function describe(run: ComplaintsOverview["runs"][number]): string {
  const scope = run.filter.subject ? ` for ${run.filter.subject}` : "";
  switch (run.status) {
    case "queued":
      return `Queued${scope} ${when(run.createdAt)}. Complaints update when the worker finishes.`;
    case "running":
      return `Running${scope} since ${when(run.createdAt)}.`;
    case "ok": {
      const notes = [
        run.stats.truncated ? " More signals matched than one run reads; only the newest were mined." : "",
        run.stats.preserved ? ` ${run.stats.preserved} existing cluster(s) this run didn't fully cover were left unchanged.` : "",
      ].join("");
      return `Finished${scope} ${when(run.finishedAt ?? run.createdAt)}: ${run.stats.signals ?? 0} signal(s) read, ${run.stats.clusters ?? 0} cluster(s).${notes}`;
    }
    case "error":
      return `Failed${scope} ${when(run.finishedAt ?? run.createdAt)}: ${run.error ?? "unknown error"}`;
  }
}

/** The latest mining run, plus a few before it. */
export function RunStatus({ runs }: { runs: ComplaintsOverview["runs"] }) {
  if (!runs.length) return <p className="text-sm text-muted-foreground">No mining runs yet.</p>;
  const [latest, ...older] = runs;
  return (
    <div className="grid gap-1 text-sm">
      <p data-testid="latest-run" className={latest!.status === "error" ? "text-destructive" : undefined}>
        Latest run: {describe(latest!)}
      </p>
      {older.length ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Earlier runs</summary>
          <ul className="mt-1 list-disc pl-5">
            {older.map((r) => (
              <li key={r.id}>{describe(r)}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
