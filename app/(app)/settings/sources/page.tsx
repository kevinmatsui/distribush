import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RedditSourceForm, YoutubeSourceForm } from "@/components/sources/api-source-forms";
import { ImportWizard } from "@/components/sources/import-wizard";
import { SourceRow } from "@/components/sources/source-row";
import { Button } from "@/components/ui/button";
import { findNavItem } from "@/lib/nav/items";
import { SIGNAL_PLATFORM_LABELS, type SignalPlatform } from "@/lib/sources/fields";
import { getSourcesOverview } from "@/lib/sources/service";
import { describeSourceConfig } from "@/lib/sources/summary";
import { getActiveWorkspace } from "@/lib/workspaces/current";

export const metadata: Metadata = { title: "Sources · Distribution Engine" };
export const dynamic = "force-dynamic";

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-lg border p-4 sm:p-6">
      <h2 id={id} className="text-lg font-medium">
        {title}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

const fmt = (n: number) => n.toLocaleString("en-US");

export default async function SourcesPage() {
  const settings = findNavItem("/settings");
  const { active } = await getActiveWorkspace();
  if (!active) {
    return (
      <>
        <PageHeader title="Sources" description="Where signals come from." />
        <EmptyState
          icon={settings.icon}
          title="No workspace yet"
          description="Create a workspace first, then add sources or import files."
          action={
            <Button asChild>
              <Link href="/settings/new">New workspace</Link>
            </Button>
          }
        />
      </>
    );
  }

  const o = await getSourcesOverview(active.id);
  const canEdit = o.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Sources"
        description={`${o.workspace.name}: official APIs and files you import. Nothing is scraped and nothing is posted.`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/settings">Back to settings</Link>
          </Button>
        }
      />
      {!canEdit ? (
        <p role="note" className="mt-4 rounded-md border bg-muted px-3 py-2 text-sm">
          You have view access to this workspace. Ask an owner for editor access to add sources or import files.
        </p>
      ) : null}
      <div className="mt-6 grid gap-6">
        {canEdit ? (
          <Section
            id="sources-import"
            title="Import a file"
            description="CSV or JSON exports (analytics, reviews, research). Map the columns, preview, then import. Rows are deduplicated by URL."
          >
            <ImportWizard workspaceId={o.workspace.id} />
          </Section>
        ) : null}

        <Section id="sources-list" title="Your sources" description="Each run or import is a background job. Re-running updates signals in place.">
          {o.sources.length ? (
            <ul className="grid gap-3">
              {o.sources.map((s) => (
                <li key={s.id} className="rounded-md border p-3">
                  <SourceRow
                    workspaceId={o.workspace.id}
                    canEdit={canEdit}
                    source={{
                      id: s.id,
                      adapter: s.adapter,
                      name: s.name,
                      summary: describeSourceConfig(s.adapter, s.config),
                      signalCount: s.signalCount,
                      lastRun: s.lastRun ?? null,
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No sources yet. Import a file or add a Reddit or YouTube source.</p>
          )}
        </Section>

        {canEdit ? (
          <>
            <Section
              id="sources-reddit"
              title="Reddit (official API)"
              description="Reads posts from subreddits and keyword searches with your registered Reddit app (read-only, rate-limited to 60 requests a minute)."
            >
              <RedditSourceForm workspaceId={o.workspace.id} missing={o.readiness.reddit_api.missing} />
            </Section>
            <Section
              id="sources-youtube"
              title="YouTube Data API"
              description="Searches videos and reads their public statistics with your API key."
            >
              <YoutubeSourceForm workspaceId={o.workspace.id} missing={o.readiness.youtube_api.missing} />
            </Section>
          </>
        ) : null}

        <Section id="sources-signals" title="Recent signals" description={`${fmt(o.totalSignals)} signal(s) in this workspace. Showing the latest ${o.recentSignals.length}.`}>
          {o.recentSignals.length ? (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Most recently captured signals</caption>
                <thead className="bg-muted text-xs">
                  <tr>
                    <th scope="col" className="px-2 py-1.5">Platform</th>
                    <th scope="col" className="px-2 py-1.5">Text</th>
                    <th scope="col" className="px-2 py-1.5">Metrics</th>
                    <th scope="col" className="px-2 py-1.5">Posted</th>
                    <th scope="col" className="px-2 py-1.5">Link</th>
                  </tr>
                </thead>
                <tbody>
                  {o.recentSignals.map((s) => (
                    <tr key={s.id} className="border-t align-top">
                      <td className="whitespace-nowrap px-2 py-1.5">{SIGNAL_PLATFORM_LABELS[s.platform as SignalPlatform] ?? s.platform}</td>
                      <td className="max-w-md px-2 py-1.5">
                        {s.text || <span className="text-muted-foreground">(no text)</span>}
                        {s.author ? <span className="block text-xs text-muted-foreground">{s.author}</span> : null}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5">
                        {Object.entries(s.metrics)
                          .map(([k, v]) => `${k} ${fmt(v)}`)
                          .join(", ") || "-"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5">{s.postedAt ? s.postedAt.toISOString().slice(0, 10) : "-"}</td>
                      <td className="px-2 py-1.5">
                        {/* Stored URLs are canonical http(s) only (lib/sources/normalize.ts). */}
                        <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2">
                          Open<span className="sr-only"> {s.url}</span>
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No signals yet.</p>
          )}
        </Section>
      </div>
    </>
  );
}
