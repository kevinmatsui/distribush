import { DRAFT_MIN_INTENT } from "@/lib/conversations/finder";
import type { ConversationThread } from "@/lib/conversations/service";
import { SIGNAL_PLATFORM_LABELS, type SignalPlatform } from "@/lib/sources/fields";
import { CopyReplyButton } from "./copy-reply-button";
import { ThreadStatusForm } from "./thread-status-form";

const platformLabel = (p: string) => SIGNAL_PLATFORM_LABELS[p as SignalPlatform] ?? p;
const day = (d: Date) => d.toISOString().slice(0, 10);

function intentLabel(score: number): string {
  if (score >= 0.8) return "High intent";
  if (score >= DRAFT_MIN_INTENT) return "Medium intent";
  return "Low intent";
}

/** One found thread: what was asked, why it scored, and the disclosed draft reply to copy and post by hand. */
export function ThreadCard({
  thread,
  workspaceId,
  canEdit,
  headingId,
}: {
  thread: ConversationThread;
  workspaceId: string;
  canEdit: boolean;
  headingId: string;
}) {
  const replyId = `${headingId}-reply`;
  return (
    <article aria-labelledby={headingId} className="grid gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-1">
          <h3 id={headingId} className="break-words font-medium">
            {thread.title || "(untitled thread)"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {[platformLabel(thread.platform), thread.author, thread.postedAt ? day(thread.postedAt) : null, thread.productName ? `for ${thread.productName}` : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <p className="text-right text-sm">
          <span className="block text-lg font-semibold tabular-nums" data-testid="thread-intent">
            {Math.round(thread.intentScore * 100)}%
          </span>
          <span className="text-xs text-muted-foreground">{intentLabel(thread.intentScore)}</span>
        </p>
      </div>
      {thread.intentReason ? <p className="text-sm">{thread.intentReason}</p> : null}
      {thread.excerpt ? <p className="line-clamp-4 whitespace-pre-line break-words text-sm text-muted-foreground">{thread.excerpt}</p> : null}
      {/* Stored URLs are canonical http(s) only (lib/sources/normalize.ts). */}
      <a href={thread.url} target="_blank" rel="noopener noreferrer nofollow" className="w-fit text-sm underline underline-offset-2">
        Open thread<span className="sr-only">: {thread.title}</span>
      </a>
      {thread.draftReply ? (
        <div className="grid gap-1.5">
          <label htmlFor={replyId} className="text-sm font-medium">
            Draft reply
          </label>
          <textarea id={replyId} readOnly value={thread.draftReply} rows={6} className="w-full rounded-md border bg-muted/40 px-3 py-2 text-sm" />
          <CopyReplyButton text={thread.draftReply} textareaId={replyId} />
        </div>
      ) : thread.draftWithheld ? (
        <p className="text-sm text-muted-foreground" data-testid="draft-withheld">
          The stored draft was hidden because it failed the disclosure checks (it may hide the affiliation or read like a customer
          testimonial). Write your own reply, and say you&apos;re the founder.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {thread.intentScore >= DRAFT_MIN_INTENT ? "Reply not drafted yet; the next search drafts it." : "Low intent: no reply drafted."}
        </p>
      )}
      {canEdit ? <ThreadStatusForm workspaceId={workspaceId} threadId={thread.id} status={thread.status} title={thread.title} /> : null}
    </article>
  );
}
