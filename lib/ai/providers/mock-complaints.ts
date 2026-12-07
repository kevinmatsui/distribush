import type { CompleteRequest } from "../types";

/**
 * Deterministic mock reply for the "extract-complaints" prompt (T08), used by the mock provider in dev,
 * unit tests and e2e. A keyword clusterer over the rendered signals: same input, same output; no
 * network, clock or randomness. Real clustering quality comes from the live model; this only has to be
 * plausible and stable enough to exercise the pipeline end to end.
 */

const RULES: { label: string; re: RegExp }[] = [
  { label: "Too expensive for what it does", re: /\b(price|pricing|priced|expensive|overpriced|cost|costs|subscription|per seat|fee)\b/i },
  { label: "Crashes and bugs", re: /\b(crash\w*|bug\w*|freez\w*|broken|glitch\w*|error\w*)\b/i },
  { label: "Slow or missing support", re: /\b(support|customer service|no reply|never heard back|ticket)\b/i },
  { label: "Sync loses data", re: /\b(sync\w*|lost|data loss|deleted|disappeared)\b/i },
  { label: "Confusing interface", re: /\b(confusing|complicated|hard to use|cluttered|learning curve)\b/i },
];

const ANGRY = /(!|\b(hate|terrible|worst|awful|furious|unusable|useless|cancel\w*|refund)\b)/i;

type ParsedSignal = { ref: string; subject: string | null; rating: number | null; text: string };

function parseSignals(prompt: string): { known: string[]; signals: ParsedSignal[] } {
  const knownLine = /^Known subjects: (.*)$/m.exec(prompt)?.[1] ?? "";
  const known = knownLine === "(none)" ? [] : knownLine.split("; ").filter(Boolean);
  const signals: ParsedSignal[] = [];
  const re = /<<<(S\d+) \| ([^\n]*)\n([\s\S]*?)\n\1>>>/g;
  for (let m = re.exec(prompt); m; m = re.exec(prompt)) {
    const header = m[2]!;
    const subject = /subject: ([^|]*?)(?: \||$)/.exec(header)?.[1]?.trim() ?? "(untagged)";
    const rating = /rating: ([\d.]+)\/5/.exec(header)?.[1];
    signals.push({ ref: m[1]!, subject: subject === "(untagged)" ? null : subject, rating: rating ? Number(rating) : null, text: m[3]! });
  }
  return { known, signals };
}

/** The sentence (or line) that contains the match, cut to about 15 words. */
function quoteFor(text: string, re: RegExp): string {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  const hit = sentences.find((s) => re.test(s)) ?? sentences[0] ?? text;
  return hit.trim().split(/\s+/).slice(0, 15).join(" ");
}

function intensityFor(s: ParsedSignal): number {
  let v = 0.5;
  if (s.rating !== null && s.rating <= 2) v += 0.2;
  if (s.rating !== null && s.rating >= 4) v -= 0.2;
  if (ANGRY.test(s.text)) v += 0.2;
  return Math.round(Math.min(1, Math.max(0.1, v)) * 10) / 10;
}

export function mockExtractComplaints(req: CompleteRequest): string {
  const prompt = req.messages.find((m) => m.role === "user")?.content ?? "";
  const { known, signals } = parseSignals(prompt);
  const groups = new Map<string, { subject: string; label: string; mentions: { ref: string; quote: string; intensity: number }[] }>();
  for (const s of signals) {
    const subject = s.subject ?? known.find((k) => s.text.toLowerCase().includes(k.toLowerCase())) ?? "General";
    for (const rule of RULES) {
      if (!rule.re.test(s.text)) continue;
      const key = `${subject}\u0000${rule.label}`;
      const g = groups.get(key) ?? { subject, label: rule.label, mentions: [] };
      g.mentions.push({ ref: s.ref, quote: quoteFor(s.text, rule.re), intensity: intensityFor(s) });
      groups.set(key, g);
    }
  }
  return JSON.stringify({ complaints: [...groups.values()] });
}
