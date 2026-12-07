import "server-only";

import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signals } from "@/lib/db/schema";
import { canonicalUrl } from "./normalize";
import type { SignalDraft } from "./types";

const CHUNK = 500;

export type StoreResult = { inserted: number; updated: number; skipped: number };

/**
 * Store signals for a workspace, deduped by canonical URL (unique on workspace_id + url):
 * - duplicates inside the batch collapse to the last one,
 * - a URL already stored is updated in place: metrics are merged (new values win), text/author/posted_at
 *   are refreshed when the new value is non-empty, captured_at moves to now. The original source_id stays.
 *   subject/rating (review imports, T08) are refreshed when given, else kept.
 * Drafts whose URL isn't a valid http(s) URL are skipped.
 */
export async function storeSignals(
  workspaceId: string,
  sourceId: string | null,
  drafts: readonly SignalDraft[],
  opts: { now?: Date } = {},
): Promise<StoreResult> {
  const now = opts.now ?? new Date();
  const byUrl = new Map<string, SignalDraft>();
  let skipped = 0;
  for (const d of drafts) {
    const url = canonicalUrl(d.url);
    if (!url) {
      skipped++;
      continue;
    }
    byUrl.set(url, { ...d, url });
  }
  const rows = [...byUrl.values()].map((d) => ({
    workspaceId,
    sourceId,
    platform: d.platform,
    url: d.url,
    author: d.author ?? null,
    text: d.text,
    metrics: d.metrics as Record<string, number>,
    postedAt: d.postedAt ?? null,
    capturedAt: now,
    subject: d.subject ?? null,
    rating: d.rating ?? null,
  }));

  let inserted = 0;
  let updated = 0;
  const db = getDb();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const result = await db
      .insert(signals)
      .values(rows.slice(i, i + CHUNK))
      .onConflictDoUpdate({
        target: [signals.workspaceId, signals.url],
        set: {
          metrics: sql`${signals.metrics} || excluded.metrics`,
          text: sql`case when excluded.text <> '' then excluded.text else ${signals.text} end`,
          author: sql`coalesce(excluded.author, ${signals.author})`,
          postedAt: sql`coalesce(excluded.posted_at, ${signals.postedAt})`,
          capturedAt: sql`excluded.captured_at`,
          subject: sql`coalesce(excluded.subject, ${signals.subject})`,
          rating: sql`coalesce(excluded.rating, ${signals.rating})`,
        },
      })
      // xmax = 0 only for freshly inserted rows.
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    for (const r of result) {
      if (r.inserted) inserted++;
      else updated++;
    }
  }
  return { inserted, updated, skipped };
}
