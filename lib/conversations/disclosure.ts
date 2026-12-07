/**
 * Affiliation disclosure for drafted thread replies (T21). Pure: no DB or AI.
 *
 * A reply the owner posts in someone else's thread must say up front that they are behind the product
 * (SPEC security 3 and 4: no undisclosed promotion, no posing as a customer). The AI is asked to include a
 * disclosure, but this module is what guarantees it: `finalizeDraftReply` runs on every AI draft before it
 * is stored, and again when drafts are read for display/copy.
 */

/** Longest reply we store (characters), disclosure included. */
export const DRAFT_REPLY_MAX = 2000;

// Control and bidi-override characters (newline and tab are handled separately).
const UNSAFE_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g;

const APOS = "(?:'|’)";

/** Phrases that state the writer's affiliation. */
const AFFILIATION_RE = new RegExp(
  [
    `\\b(?:i${APOS}m|i am)\\s+(?:the\\s+|a\\s+|one of the\\s+)?(?:co-?)?founders?\\b`,
    `\\bi\\s+(?:co-?)?founded\\b`,
    `\\bi\\s+(?:built|made|created|run|work on|work at|work for)\\b`,
    `\\bdisclosure\\b`,
  ].join("|"),
  "i",
);

/** Any negation in the same sentence makes it not count as a disclosure (e.g. "I'm not the founder of X"). */
const NEGATION_RE = new RegExp(`\\b(?:not|no|never|nor|without)\\b|n${APOS}t\\b`, "i");

/** Statements that deny or hide the affiliation, or pose as an unaffiliated customer. */
const DENIAL_RES: RegExp[] = [
  /\bnot\s+(?:affiliated|associated|connected|related|sponsored|paid)\b/i,
  /\bnot\s+(?:the\s+|a\s+|an\s+)?(?:co-?founder|founder|owner|employee|maker|creator|developer)s?\b/i,
  /\bno\s+(?:affiliation|connection|relationship|ties|stake)\b/i,
  /\bunaffiliated\b/i,
  /\bnothing to do with\b/i,
  new RegExp(`\\b(?:don${APOS}t|do not|never)\\s+work\\s+(?:on|for|at|with)\\b`, "i"),
  /\b(?:happy|satisfied|long-?time|loyal|paying|real|actual)\s+(?:customer|user|client)\b/i,
  new RegExp(`\\b(?:i${APOS}m|i am)\\s+(?:just\\s+)?(?:a|an)\\s+(?:customer|user|client)\\b`, "i"),
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function productRe(productName: string): RegExp {
  // Not part of a longer word: "Invoicely" doesn't match "Invoicelyzer".
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(productName.trim())}(?![\\p{L}\\p{N}])`, "iu");
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
}

/** The standard line we add when a reply has no valid disclosure. */
export function disclosureLine(productName: string): string {
  return `Disclosure: I'm the founder of ${productName.trim()}.`;
}

/**
 * True when one sentence names the product AND states the writer's affiliation, without any negation in that
 * sentence. Deliberately strict: when in doubt, the standard line is added.
 */
export function hasAffiliationDisclosure(text: string, productName: string): boolean {
  if (!productName.trim()) return false;
  const product = productRe(productName);
  return sentences(text).some((s) => product.test(s) && AFFILIATION_RE.test(s) && !NEGATION_RE.test(s));
}

/** True when the text denies or hides an affiliation, or poses as a customer. Such drafts are discarded. */
export function deniesAffiliation(text: string, _productName?: string): boolean {
  return DENIAL_RES.some((re) => re.test(text));
}

/** Prepend the standard disclosure line unless the text already has a valid one. */
export function ensureDisclosure(text: string, productName: string): { text: string; added: boolean } {
  if (hasAffiliationDisclosure(text, productName)) return { text, added: false };
  const body = text.trim();
  return { text: body ? `${disclosureLine(productName)}\n\n${body}` : disclosureLine(productName), added: true };
}

/** Drop unsafe characters, normalise whitespace (keeping paragraph breaks) and trim. */
export function cleanReply(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_CHARS, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export type FinalizedReply =
  | { ok: true; text: string; disclosureAdded: boolean }
  | { ok: false; reason: "empty" | "denies_affiliation" };

/**
 * Turn an AI-drafted reply into one we can store and show: cleaned, capped at DRAFT_REPLY_MAX, and always
 * carrying a valid affiliation disclosure. Replies that deny the affiliation or pose as a customer are
 * rejected outright (prepending a disclosure to them would leave a contradictory, misleading reply).
 */
export function finalizeDraftReply(raw: string, productName: string): FinalizedReply {
  const text = cleanReply(raw);
  if (!text) return { ok: false, reason: "empty" };
  if (deniesAffiliation(text, productName)) return { ok: false, reason: "denies_affiliation" };
  if (text.length <= DRAFT_REPLY_MAX) {
    const r = ensureDisclosure(text, productName);
    if (r.text.length <= DRAFT_REPLY_MAX) return { ok: true, text: r.text, disclosureAdded: r.added };
  }
  // Too long: truncating could cut a disclosure off the end, so always lead with the standard line.
  const line = disclosureLine(productName);
  const body = truncateAtWord(text, DRAFT_REPLY_MAX - line.length - 2);
  return { ok: true, text: `${line}\n\n${body}`, disclosureAdded: true };
}
