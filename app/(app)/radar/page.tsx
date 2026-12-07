import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { FormatCard, formatTypeLabel, growthText, perfText, platformLabel } from "@/components/radar/format-card";
import { RunRadarButton } from "@/components/radar/run-radar-button";
import { Button } from "@/components/ui/button";
import { findNavItem } from "@/lib/nav/items";
import { getRadar, type RadarLastRun } from "@/lib/radar/service";
import { isoWeekStart } from "@/lib/radar/weeks";
import { getActiveWorkspace } from "@/lib/workspaces/current";

export const metadata: Metadata = { title: "Radar · Distribution Engine" };
export const dynamic = "force-dynamic";

const day = (d: Date) => d.toISOString().slice(0, 10);
const when = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 16)} UTC`;

function weekRange(week: string): string {
  const start = isoWeekStart(week);
  return `${week} (${day(start)} to ${day(new Date(start.getTime() + 6 * 86_400_000))})`;
}

function lastRunText(r: RadarLastRun | null): string {
  if (!r) return "The radar hasn't run yet. It runs every Monday at 06:00 UTC for the week that just ended.";
  switch (r.status) {
    case "queued":
      return `Run queued ${when(r.at)}.`;
    case "failed":
      return `Last run failed ${when(r.at)}: ${r.error}`;
    case "ok":
      return `Last run ${when(r.at)} for ${r.week}: ${r.analysed} new signal(s) analysed, ${r.formats} active format(s), ${r.rising} rising.`;
  }
}

export default async function RadarPage() {
  const item = findNavItem("/radar");
  const { active } = await getActiveWorkspace();
  if (!active) {
    return (
      <>
        <PageHeader title={item.label} description={item.description} />
        <EmptyState
          icon={item.icon}
          title="No workspace yet"
          description="Create a workspace and import short-form signals, and rising formats will show up here each week."
          action={
            <Button asChild>
              <Link href="/settings/new">New workspace</Link>
            </Button>
          }
        />
      </>
    );
  }

  const r = await getRadar(active.id);
  const canRun = r.role !== "viewer";
  const lastRun = r.lastRun;

  return (
    <>
      <PageHeader title={item.label} description={item.description} actions={canRun ? <RunRadarButton workspaceId={r.workspace.id} /> : null} />
      <div className="mt-4 grid gap-1 text-sm" data-testid="radar-status">
        <p className={lastRun?.status === "failed" ? "text-destructive" : undefined}>{lastRunText(lastRun)}</p>
        {lastRun?.status === "ok" && lastRun.warnings.length ? (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {lastRun.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-muted-foreground">
          {r.stats.analysed.toLocaleString("en-US")} of {r.stats.shortFormSignals.toLocaleString("en-US")} short-form signal(s) analysed.
          Scores compare each post with its account&apos;s (or platform&apos;s) typical engagement and with the week before.
        </p>
      </div>

      {!r.week ? (
        <EmptyState
          icon={item.icon}
          title="No formats yet"
          description="Import TikTok, Instagram, YouTube or Facebook posts (Settings, Sources and imports) and run the radar. Rising formats will show up here each week."
          action={
            <Button asChild variant="outline">
              <Link href="/settings/sources">Sources and imports</Link>
            </Button>
          }
        />
      ) : (
        <div className="mt-6 grid gap-6">
          <section aria-labelledby="radar-rising" className="grid gap-3">
            <h2 id="radar-rising" className="text-lg font-medium">
              Rising formats
            </h2>
            <p className="text-sm text-muted-foreground">Week {weekRange(r.week)}. Highest score first.</p>
            {r.rising.length ? (
              <ol className="grid gap-4 lg:grid-cols-2">
                {r.rising.map((f, i) => (
                  <li key={f.id}>
                    <FormatCard format={f} headingId={`format-${i}`} />
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing is rising this week.</p>
            )}
          </section>

          {r.cooling.length ? (
            <section aria-labelledby="radar-cooling" className="grid gap-3">
              <h2 id="radar-cooling" className="text-lg font-medium">
                Steady or cooling
              </h2>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Formats seen this week that are not rising</caption>
                  <thead className="bg-muted text-xs">
                    <tr>
                      <th scope="col" className="px-2 py-1.5">Format</th>
                      <th scope="col" className="px-2 py-1.5">Platform</th>
                      <th scope="col" className="px-2 py-1.5">Type</th>
                      <th scope="col" className="px-2 py-1.5">Score</th>
                      <th scope="col" className="px-2 py-1.5">Trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.cooling.map((f) => (
                      <tr key={f.id} className="border-t align-top">
                        <td className="px-2 py-1.5">{f.name}</td>
                        <td className="whitespace-nowrap px-2 py-1.5">{platformLabel(f.platform)}</td>
                        <td className="whitespace-nowrap px-2 py-1.5">{formatTypeLabel(f.formatType)}</td>
                        <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{(f.current?.score ?? 0).toFixed(2)}</td>
                        <td className="px-2 py-1.5">
                          {growthText(f.current?.growth)}, {perfText(f.current?.perf)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}
