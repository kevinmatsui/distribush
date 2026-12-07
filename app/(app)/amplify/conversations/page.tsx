import type { Metadata } from "next";
import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import { FinderForm } from "@/components/conversations/finder-form";
import { ThreadCard } from "@/components/conversations/thread-card";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { THREAD_STATUS_LABELS, THREAD_STATUSES } from "@/lib/conversations/finder";
import { type FinderLastRun, getConversations } from "@/lib/conversations/service";
import { cn } from "@/lib/utils";
import { getActiveWorkspace } from "@/lib/workspaces/current";

export const metadata: Metadata = { title: "Conversations · Distribution Engine" };
export const dynamic = "force-dynamic";

const TITLE = "Conversation finder";
const DESCRIPTION = "Public threads where people ask for what your product does, ranked by intent, with a disclosed reply to post yourself.";

const when = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 16)} UTC`;

function lastRunText(r: FinderLastRun | null): string {
  if (!r) return "No search yet.";
  switch (r.status) {
    case "queued":
      return `Search queued ${when(r.at)}.`;
    case "failed":
      return `Last search failed ${when(r.at)}: ${r.error}`;
    case "ok": {
      const reddit =
        r.reddit === "searched" ? `Reddit returned ${r.fetched} post(s)` : r.reddit === "failed" ? "Reddit search failed" : "Reddit not configured";
      return `Last search ${when(r.at)}: ${reddit}; ${r.scored} new thread(s) scored, ${r.drafted} repl(ies) drafted.`;
    }
  }
}

export default async function ConversationsPage({ searchParams }: { searchParams: Promise<{ status?: string | string[] }> }) {
  const { active } = await getActiveWorkspace();
  if (!active) {
    return (
      <>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <EmptyState
          icon={MessagesSquare}
          title="No workspace yet"
          description="Create a workspace and add a product, then search for conversations about the problem it solves."
          action={
            <Button asChild>
              <Link href="/settings/new">New workspace</Link>
            </Button>
          }
        />
      </>
    );
  }

  const sp = await searchParams;
  const r = await getConversations(active.id, { status: typeof sp.status === "string" ? sp.status : undefined });
  const canEdit = r.role !== "viewer";

  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <p role="note" className="mt-4 rounded-md border bg-muted px-3 py-2 text-sm">
        The app never posts. Read the thread, edit the draft if needed, copy it and post it yourself from your own account. Every draft
        discloses that you are the product&apos;s founder; keep that line when you post.
      </p>

      <div className="mt-4 grid gap-1 text-sm" data-testid="finder-status">
        <p className={r.lastRun?.status === "failed" ? "text-destructive" : undefined}>{lastRunText(r.lastRun)}</p>
        {r.lastRun?.status === "ok" && r.lastRun.warnings.length ? (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {r.lastRun.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
      </div>

      {canEdit ? (
        <section aria-labelledby="finder-search" className="mt-6 grid gap-3 rounded-lg border p-4">
          <h2 id="finder-search" className="text-lg font-medium">
            Search
          </h2>
          {r.products.length ? (
            <>
              <p className="text-sm text-muted-foreground">
                Searches Reddit through its official API (when configured) and your imported signals, then the AI scores how clearly each
                author is asking for what the product does.
              </p>
              <FinderForm workspaceId={r.workspace.id} products={r.products} defaults={r.lastRequest} redditMissing={r.reddit.missing} />
            </>
          ) : (
            <p className="text-sm">
              Add a product first, so the AI knows what to look for.{" "}
              <Link href="/settings" className="underline underline-offset-2">
                Settings
              </Link>
            </p>
          )}
        </section>
      ) : null}

      <section aria-labelledby="finder-threads" className="mt-6 grid gap-3">
        <h2 id="finder-threads" className="text-lg font-medium">
          Threads
        </h2>
        <nav aria-label="Thread status" className="flex flex-wrap gap-2">
          {THREAD_STATUSES.map((s) => (
            <Link
              key={s}
              href={s === "new" ? "/amplify/conversations" : `/amplify/conversations?status=${s}`}
              aria-current={r.status === s ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 text-sm",
                r.status === s ? "bg-primary text-primary-foreground" : "hover:bg-accent hover:text-accent-foreground",
              )}
            >
              {THREAD_STATUS_LABELS[s]} ({r.counts[s].toLocaleString("en-US")})
            </Link>
          ))}
        </nav>
        {r.threads.length ? (
          <ol className="grid gap-4">
            {r.threads.map((t, i) => (
              <li key={t.id}>
                <ThreadCard thread={t} workspaceId={r.workspace.id} canEdit={canEdit} headingId={`thread-${i}`} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">
            {r.status === "new" ? "No new threads. Run a search to find some." : `No ${THREAD_STATUS_LABELS[r.status].toLowerCase()} threads.`}
          </p>
        )}
      </section>
    </>
  );
}
