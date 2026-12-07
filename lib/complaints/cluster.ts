import { safePrefix, truncateText, wellFormed } from "@/lib/text/truncate";
import { EXAMPLES_PER_COMPLAINT, GENERAL_SUBJECT, LABEL_MAX, QUOTE_MAX, SUBJECT_MAX } from "./fields";

/**
 * Pure aggregation for the complaint miner (T08). The model only proposes, per batch of signals, which
 * signals voice which complaint, with a short quote and an intensity. Everything that ends up in the
 * table is computed here, from data we can check:
 * - frequency = number of distinct signals in the cluster (never a model-supplied count),
 * - intensity = mean per-signal intensity, 0..1, rounded to 2 decimals,
 * - score = frequency x intensity (with the stored, rounded intensity),
 * - example quotes must appear verbatim in the signal text and are cut to QUOTE_MAX characters.
 * Every cut goes through lib/text/truncate.ts so it never splits a surrogate pair or an emoji.
 */

export type MiningSignal = {
  id: string;
  /** Short reference used in the prompt, e.g. "S3". */
  ref: string;
  platform: string;
  /** Subject from the import (reviews) or null when untagged (e.g. Reddit threads). */
  subject: string | null;
  rating: number | null;
  text: string;
};

export type ExtractedComplaint = {
  subject?: string | null;
  label: string;
  mentions: { ref: string; quote?: string | null; intensity: number }[];
};

export type ComplaintCluster = {
  subject: string;
  label: string;
  frequency: number;
  intensity: number;
  score: number;
  examples: string[];
  exampleSignalIds: string[];
  platforms: string[];
  signalIds: string[];
};

export type AggregateResult = {
  clusters: ComplaintCluster[];
  /** Quotes not found verbatim in their signal (dropped; the mention still counts). */
  droppedQuotes: number;
  /** Mentions pointing at a signal ref that wasn't in the batch (ignored). */
  unknownRefs: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** score = frequency x intensity, rounded to 2 decimals. */
export function complaintScore(frequency: number, intensity: number): number {
  if (!Number.isFinite(frequency) || !Number.isFinite(intensity) || frequency <= 0 || intensity <= 0) return 0;
  return round2(frequency * intensity);
}

/** Single-spaced, trimmed and well formed (a lone surrogate from the model's JSON becomes U+FFFD). */
const collapse = (s: string) => wellFormed(s).replace(/\s+/g, " ").trim();

/** Display form of a cluster label: single-spaced, no trailing period, first letter upper case, capped. */
export function normalizeLabel(raw: string): string {
  const s = collapse(raw).replace(/[.。]+$/, "");
  const capped = truncateText(s, LABEL_MAX, "…");
  if (!capped) return capped;
  // Upper-case the first code point (not code unit): charAt(0) would split a surrogate pair.
  const first = String.fromCodePoint(capped.codePointAt(0)!);
  const out = first.toUpperCase() + capped.slice(first.length);
  // A few letters grow when upper-cased (e.g. "ß" -> "SS"); never exceed LABEL_MAX for that.
  return out.length <= LABEL_MAX ? out : capped;
}

/** Display form of a subject, capped. */
export function normalizeSubject(raw: string | null | undefined): string {
  const s = collapse(raw ?? "");
  return s.length > SUBJECT_MAX ? safePrefix(s, SUBJECT_MAX).trimEnd() : s;
}

const PLACEHOLDER_SUBJECTS = new Set(["", "general", "unknown", "none", "n/a", "na", "other", "unspecified", "null"]);

/**
 * Resolve the subject for one mention: the signal's own subject wins (it came from the import); otherwise
 * the model's, spelled like a known subject when it matches one case-insensitively; else "General".
 */
export function resolveSubject(signalSubject: string | null, modelSubject: string | null | undefined, known: readonly string[]): string {
  const fromSignal = normalizeSubject(signalSubject);
  const candidate = fromSignal || normalizeSubject(modelSubject);
  if (PLACEHOLDER_SUBJECTS.has(candidate.toLowerCase())) return GENERAL_SUBJECT;
  const match = known.find((k) => k.toLowerCase() === candidate.toLowerCase());
  return match ?? candidate;
}

/** Fold text for verbatim comparison: Unicode-normalised, straight quotes, single spaces, lower case. */
function fold(s: string): string {
  return collapse(
    s
      .normalize("NFKC")
      .replace(/[‘’ʼ]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, "-"),
  ).toLowerCase();
}

/**
 * A short example quote, or null. The quote must appear in the signal text (ignoring case, spacing and
 * curly vs straight quotes); quotes the model made up or paraphrased are dropped. Long quotes are cut at a
 * word boundary (or, for text without spaces such as CJK, at a character boundary) to QUOTE_MAX UTF-16
 * units with an ellipsis, never inside a surrogate pair.
 */
export function shortQuote(quote: string | null | undefined, sourceText: string, max = QUOTE_MAX): string | null {
  if (!quote) return null;
  const q = collapse(quote)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/^(\.\.\.|…)\s*|\s*(\.\.\.|…)$/g, "")
    .trim();
  if (q.length < 3) return null;
  if (!fold(sourceText).includes(fold(q))) return null;
  if (q.length <= max) return q;
  const cut = safePrefix(q, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * Merge the model's per-batch output into clusters keyed by (subject, label), case-insensitively. A signal
 * counts once per cluster (its highest intensity mention). Sorted by score, then frequency, then label.
 */
export function aggregateComplaints(
  signalsByRef: ReadonlyMap<string, MiningSignal>,
  extracted: readonly ExtractedComplaint[],
  knownSubjects: readonly string[] = [],
): AggregateResult {
  type Mention = { signal: MiningSignal; intensity: number; quote: string | null; order: number };
  const clusters = new Map<string, { subject: string; label: string; bySignal: Map<string, Mention> }>();
  let droppedQuotes = 0;
  let unknownRefs = 0;
  let order = 0;

  for (const complaint of extracted) {
    const label = normalizeLabel(complaint.label);
    if (!label) continue;
    for (const m of complaint.mentions) {
      const signal = signalsByRef.get(m.ref.trim().toUpperCase());
      if (!signal) {
        unknownRefs++;
        continue;
      }
      const subject = resolveSubject(signal.subject, complaint.subject, knownSubjects);
      const key = `${subject.toLowerCase()}\u0000${label.toLowerCase()}`;
      let c = clusters.get(key);
      if (!c) {
        c = { subject, label, bySignal: new Map() };
        clusters.set(key, c);
      }
      const quote = shortQuote(m.quote, signal.text);
      if (m.quote && !quote) droppedQuotes++;
      const mention: Mention = { signal, intensity: clamp01(m.intensity), quote, order: order++ };
      const prev = c.bySignal.get(signal.id);
      if (!prev) {
        c.bySignal.set(signal.id, mention);
      } else {
        // Same signal twice in one cluster: keep the stronger mention, and a quote from either.
        const best = mention.intensity > prev.intensity ? mention : prev;
        const other = best === mention ? prev : mention;
        c.bySignal.set(signal.id, { ...best, quote: best.quote ?? other.quote });
      }
    }
  }

  const out: ComplaintCluster[] = [];
  for (const c of clusters.values()) {
    const mentions = [...c.bySignal.values()];
    if (!mentions.length) continue;
    const frequency = mentions.length;
    const intensity = round2(mentions.reduce((s, m) => s + m.intensity, 0) / frequency);
    const examples: string[] = [];
    const exampleSignalIds: string[] = [];
    const seen = new Set<string>();
    for (const m of [...mentions].sort((a, b) => b.intensity - a.intensity || a.order - b.order)) {
      if (!m.quote || seen.has(m.quote.toLowerCase())) continue;
      seen.add(m.quote.toLowerCase());
      examples.push(m.quote);
      exampleSignalIds.push(m.signal.id);
      if (examples.length >= EXAMPLES_PER_COMPLAINT) break;
    }
    out.push({
      subject: c.subject,
      label: c.label,
      frequency,
      intensity,
      score: complaintScore(frequency, intensity),
      examples,
      exampleSignalIds,
      platforms: [...new Set(mentions.map((m) => m.signal.platform))].sort(),
      signalIds: mentions.map((m) => m.signal.id),
    });
  }
  out.sort((a, b) => b.score - a.score || b.frequency - a.frequency || a.label.localeCompare(b.label));
  return { clusters: out, droppedQuotes, unknownRefs };
}
