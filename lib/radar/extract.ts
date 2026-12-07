import "server-only";

import type { AiClient } from "@/lib/ai";
import { EXTRACT_FORMATS_BATCH, EXTRACT_FORMATS_TEXT_MAX, extractFormatsV1 } from "@/lib/ai/prompts/extract-formats.v1";
import { type Extraction, normalizeExtraction } from "./cluster";

export const EXTRACT_PROMPT_VERSION = extractFormatsV1.version;

export type PostToExtract = { signalId: string; platform: string; text: string };

/** Split into prompt-sized batches. */
export function batches<T>(items: readonly T[], size = EXTRACT_FORMATS_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Run the extract-formats prompt on one batch (at most EXTRACT_FORMATS_BATCH posts). Returns an
 * extraction per signal the model answered for; posts it skipped are simply missing (retried next run).
 * Items with an unknown or duplicate index are ignored. Errors (cost cap, provider, bad output) propagate.
 */
export async function extractBatch(
  ai: Pick<AiClient, "generateStructured">,
  workspaceId: string,
  posts: readonly PostToExtract[],
  knownPatterns: readonly string[],
): Promise<Map<string, Extraction>> {
  if (posts.length > EXTRACT_FORMATS_BATCH) throw new RangeError("batch too large");
  const input = {
    signals: posts.map((p, i) => ({ i, platform: p.platform, text: p.text.slice(0, EXTRACT_FORMATS_TEXT_MAX) })),
    knownPatterns: knownPatterns.slice(0, 40).map((p) => p.slice(0, 80)),
  };
  const { data } = await ai.generateStructured(extractFormatsV1, input, undefined, { workspaceId });
  const out = new Map<string, Extraction>();
  for (const item of data.items) {
    const post = posts[item.i];
    if (!post || out.has(post.signalId)) continue;
    out.set(post.signalId, normalizeExtraction(item, post.text));
  }
  return out;
}
