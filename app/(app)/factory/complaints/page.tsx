import type { Metadata } from "next";
import Link from "next/link";
import { ComplaintFilters } from "@/components/complaints/complaint-filters";
import { ComplaintsTable } from "@/components/complaints/complaints-table";
import { MineForm, type MinePlatformOption } from "@/components/complaints/mine-form";
import { ReviewImport } from "@/components/complaints/review-import";
import { RunStatus } from "@/components/complaints/run-status";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { DEFAULT_MINING_PLATFORMS } from "@/lib/complaints/fields";
import { parseComplaintQuery } from "@/lib/complaints/query";
import { getComplaintsOverview } from "@/lib/complaints/service";
import { findNavItem } from "@/lib/nav/items";
import { SIGNAL_PLATFORM_LABELS, SIGNAL_PLATFORMS } from "@/lib/sources/fields";
import { getActiveWorkspace } from "@/lib/workspaces/current";

export const metadata: Metadata = { title: "Complaints · Distribution Engine" };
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

export default async function ComplaintsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const factory = findNavItem("/factory");
  const { active } = await getActiveWorkspace();
  if (!active) {
    return (
      <>
        <PageHeader title="Complaints" description="What customers complain about, mined from reviews and threads." />
        <EmptyState
          icon={factory.icon}
          title="No workspace yet"
          description="Create a workspace first, then import reviews."
          action={
            <Button asChild>
              <Link href="/settings/new">New workspace</Link>
            </Button>
          }
        />
      </>
    );
  }

  const query = parseComplaintQuery(await searchParams);
  const o = await getComplaintsOverview(active.id, query);
  const canEdit = o.role !== "viewer";
  const defaults = new Set<string>(DEFAULT_MINING_PLATFORMS);
  const platformOptions: MinePlatformOption[] = SIGNAL_PLATFORMS.filter((p) => (o.minable.byPlatform[p] ?? 0) > 0).map((p) => ({
    value: p,
    label: SIGNAL_PLATFORM_LABELS[p],
    count: o.minable.byPlatform[p] ?? 0,
    defaultChecked: defaults.has(p),
  }));
  const filtered = !!(query.subject || query.platform || query.q || query.minFrequency);

  return (
    <>
      <PageHeader
        title="Complaints"
        description={`${o.workspace.name}: complaint clusters per product or competitor, mined from reviews and threads. Score = frequency x intensity.`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/factory">Back to factory</Link>
          </Button>
        }
      />
      {!canEdit ? (
        <p role="note" className="mt-4 rounded-md border bg-muted px-3 py-2 text-sm">
          You have view access to this workspace. Ask an owner for editor access to import reviews or mine complaints.
        </p>
      ) : null}
      <div className="mt-6 grid gap-6">
        <Section
          id="complaints-list"
          title="Complaint clusters"
          description={`${o.total.toLocaleString("en-US")} cluster(s). Quotes are short excerpts copied from the source signal.`}
        >
          {o.total ? (
            <div className="grid gap-4">
              <ComplaintFilters query={query} subjects={o.subjects} />
              {o.complaints.length ? (
                <ComplaintsTable complaints={o.complaints} sort={query.sort} />
              ) : (
                <p className="text-sm text-muted-foreground">{filtered ? "No complaints match these filters." : "No complaints yet."}</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No complaints yet. Import reviews or add a Reddit source, then mine complaints.</p>
          )}
        </Section>

        <Section
          id="complaints-mine"
          title="Mine complaints"
          description="The AI groups complaints from your signals per product or competitor. Re-mining refreshes the clusters of every subject it covers."
        >
          <div className="grid gap-4">
            <RunStatus runs={o.runs} />
            {canEdit ? <MineForm workspaceId={o.workspace.id} subjects={o.minable.bySubject} platforms={platformOptions} /> : null}
          </div>
        </Section>

        {canEdit ? (
          <Section
            id="complaints-import"
            title="Import reviews"
            description="Review exports become signals tagged with the product or competitor they are about. Reddit threads come from Sources."
          >
            <div className="grid gap-3">
              <ReviewImport workspaceId={o.workspace.id} />
              <p className="text-xs text-muted-foreground">
                Imports are listed with your other sources in{" "}
                <Link href="/settings/sources" className="underline underline-offset-2">
                  Sources and imports
                </Link>
                .
              </p>
            </div>
          </Section>
        ) : null}
      </div>
    </>
  );
}
