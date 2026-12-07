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

/**
 * Generic statements that deny or hide the affiliation, or pose as an unaffiliated, satisfied customer. These
 * are discarded whatever product they mention: a founder's reply has no business saying them.
 */
const DENIAL_RES: RegExp[] = [
  /\bnot\s+(?:affiliated|associated|connected|related|sponsored|paid)\b/i,
  /\bnot\s+(?:the\s+|a\s+|an\s+)?(?:co-?founder|founder|owner|employee|maker|creator|developer)s?\b/i,
  /\bno\s+(?:affiliation|connection|relationship|ties|stake)\b/i,
  /\bunaffiliated\b/i,
  /\bnothing to do with\b/i,
  new RegExp(`\\b(?:don${APOS}t|do not|never)\\s+work\\s+(?:on|for|at|with)\\b`, "i"),
  /\b(?:happy|satisfied|long-?time|loyal|paying|real|actual)\s+(?:customer|user|client)\b/i,
  new RegExp(`\\b(?:i${APOS}m|i am)\\s+(?:just\\s+)?(?:a|an)\\s+(?:customer|user|client)\\b`, "i"),
  // Testimonial language (SPEC security 4: no fake testimonials).
  /\b(?:highly|strongly|totally|definitely|really)\s+recommend\b/i,
  /\b(?:changed|transformed|saved)\s+my\s+(?:life|business|sanity)\b/i,
  /\b(?:worked|works)\s+(?:great|wonders|perfectly)\s+for\s+(?:me|us)\b/i,
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The product name as a regex source, not part of a longer word: "Invoicely" doesn't match "Invoicelyzer". */
function productSrc(productName: string): string {
  return `(?<![\\p{L}\\p{N}])${escapeRe(productName.trim())}(?![\\p{L}\\p{N}])`;
}

/**
 * First-person usage, duration, switching or recommendation claims about the product: the writer posing as a
 * customer of their own product ("I've been using Invoicely", "I switched to Invoicely", "Invoicely saves me
 * hours"). Discarded, never stored: prepending a disclosure would still leave an invented testimonial.
 */
function customerPosingRes(productName: string): RegExp[] {
  const P = productSrc(productName);
  const I = `\\b(?:i|we)(?:${APOS}ve|${APOS}d|\\s+have|\\s+had)?`;
  const SOME = "(?:[\\p{L}\\p{N}'’-]+\\s+){0,3}?"; // a few words in between, same sentence
  return [
    // "I use / I've been using / we started using / I rely on / I tried / I signed up for / I pay for <P>"
    `${I}\\s+(?:also\\s+|still\\s+|always\\s+|personally\\s+|just\\s+)?(?:been\\s+|started\\s+|began\\s+|switched\\s+to\\s+|moved\\s+to\\s+)?(?:us(?:e|ed|ing)|rel(?:y|ied|ying)\\s+on|tr(?:y|ied|ying)|pa(?:y|id|ying)\\s+for|sign(?:ed)?\\s+up\\s+(?:for|with)|subscrib(?:e|ed)\\s+to|love|loved|swear\\s+by)\\s+${SOME}${P}`,
    // "I switched / moved / migrated (over) to <P>", "I made the switch to <P>"
    `${I}\\s+(?:switched|moved|migrated|changed|converted)\\s+(?:over\\s+)?(?:\\w+\\s+){0,3}?to\\s+${SOME}${P}`,
    `\\b(?:made|make|making)\\s+the\\s+(?:switch|move|jump)\\s+to\\s+${SOME}${P}`,
    // "I run my whole shop on <P>", "I created an account on <P>"
    `${I}\\s+(?:run|ran|manage|managed|do|did|handle|handled|keep|kept)\\s+(?:my|our)\\s+${SOME}(?:on|with|in|through)\\s+${P}`,
    `${I}\\s+(?:created|opened|made|set\\s+up|have)\\s+(?:an?\\s+|my\\s+|our\\s+)?(?:account|subscription|plan)\\s+(?:on|with|at|for)\\s+${P}`,
    // "<P> saves me hours", "<P> changed my life", "<P> handles our reminders", "since switching to <P>"
    `${P}\\s+(?:\\w+\\s+){0,2}?(?:saves?|saved|changed|transformed|cut|helps?|helped|handles?|handled|has\\s+been|made|makes)\\s+(?:\\w+\\s+){0,2}?(?:me|us|my|our)\\b`,
    `\\b(?:since|after|before)\\s+(?:i\\s+|we\\s+)?(?:switching|switched|moving|moved|starting|started|using)\\s+(?:to\\s+|using\\s+)?${P}`,
    `\\b(?:as\\s+an?|fellow)\\s+${P}\\s+(?:user|customer|subscriber)\\b`,
  ].map((src) => new RegExp(src, "iu"));
}

function normalizeApostrophes(s: string): string {
  return s.replace(/’/g, "'");
}

/** The standard line we add when a reply has no valid disclosure. */
export function disclosureLine(productName: string): string {
  return `Disclosure: I'm the founder of ${productName.trim()}.`;
}

/**
 * True only when the reply contains the exact standard disclosure line for this product, on a line of its own
 * (a curly apostrophe is accepted). Deliberately strict (SPEC security 3/4): looser wording such as "I run my
 * shop on <P>" or "Full disclosure, <P> changed my life" is not a disclosure, so the standard line is added.
 */
export function hasAffiliationDisclosure(text: string, productName: string): boolean {
  if (!productName.trim()) return false;
  const line = disclosureLine(productName);
  return normalizeApostrophes(text)
    .split(/\r?\n/)
    .some((l) => l.trim() === line);
}

/**
 * True when the text denies or hides an affiliation, or poses as a customer of the product (usage, duration,
 * switching or recommendation claims in the first person). Such drafts are discarded, never stored.
 */
export function deniesAffiliation(text: string, productName: string): boolean {
  const t = normalizeApostrophes(text);
  if (DENIAL_RES.some((re) => re.test(t))) return true;
  if (!productName.trim()) return false;
  return customerPosingRes(productName).some((re) => re.test(t));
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
