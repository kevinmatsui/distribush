import type { CompleteRequest } from "../types";

/**
 * Deterministic mock replies for the conversation finder prompts (T21), so dev, unit and e2e runs work
 * without a live model. Same input -> same output; no dates or randomness.
 */

function lastUser(req: CompleteRequest): string {
  return [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
}

function between(text: string, tag: string): unknown {
  const m = new RegExp(`<<<${tag}\\n([\\s\\S]*?)\\n${tag}>>>`).exec(text);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return null;
  }
}

const ASKING = /\b(looking for|recommend(?:ation)?s?|any (?:good )?(?:app|tool|software|service)s?|is there (?:an?|any)|what do you (?:all )?use|alternatives? to|suggestions?)\b/i;

type Thread = { i: number; platform: string; text: string };

/** Keyword rules: explicit asks score high, questions medium, everything else low. */
export function mockRankConversations(req: CompleteRequest): string {
  const raw = between(lastUser(req), "THREADS");
  const threads = Array.isArray(raw) ? (raw as Thread[]) : [];
  const items = threads.map((t) => {
    if (ASKING.test(t.text)) return { i: t.i, intent: 0.9, reason: "Explicitly asks for a tool or recommendation for this problem." };
    if (t.text.includes("?")) return { i: t.i, intent: 0.6, reason: "Describes the problem and asks for advice." };
    return { i: t.i, intent: 0.2, reason: "Related topic, but not asking for a solution." };
  });
  return JSON.stringify({ items });
}

/** A short helpful reply that ends with the disclosure line the prompt asks for. */
export function mockDraftThreadReply(req: CompleteRequest): string {
  const product = between(lastUser(req), "PRODUCT") as { name?: string; wedge?: string } | null;
  const name = product?.name ?? "the product";
  const wedge = product?.wedge?.trim();
  const reply = [
    "Been there. What helped most: send reminders on a fixed schedule (3, 7 and 14 days after the due date) and keep each one short and friendly.",
    wedge ? `If you'd rather not do it by hand, ${name} does this: ${wedge}` : `${name} can automate this if you'd rather not do it by hand.`,
    `Disclosure: I'm the founder of ${name}.`,
  ].join("\n\n");
  return JSON.stringify({ reply });
}
