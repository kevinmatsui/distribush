/**
 * Affiliation disclosure for drafted thread replies (T21). Pure: no DB or AI.
 *
 * A reply the owner posts in someone else's thread must say up front that they are behind the product
 * (SPEC security 3 and 4: no undisclosed promotion, no posing as a customer, no fake testimonials). The AI is
 * asked to include a disclosure, but this module is what guarantees it: `finalizeDraftReply` runs on every AI
 * draft before it is stored, and again when drafts are read for display/copy.
 *
 * All checks run on normalized text (NFKC, invisible/format characters removed), and the normalized text is
 * what gets stored, so hidden characters can neither dodge a check nor end up in the copied draft.
 *
 * The posing check is deliberately conservative: in a sentence with a first-person subject, the only allowed
 * statements about the product are founder/builder statements consistent with the disclosure. Discarding an
 * honest draft is acceptable; storing one that poses as a customer is not. Pattern checks are still heuristic,
 * so the owner must read every draft before posting it (see backlog/done/T21.md, known gaps).
 */

/** Longest reply we store (characters), disclosure included. */
export const DRAFT_REPLY_MAX = 2000;
/** Longest product name sent to the model and used in the disclosure line (UTF-16 units, like the prompt schema). */
export const PRODUCT_NAME_MAX = 200;

/**
 * Characters that render as nothing (or nearly nothing) and can hide inside words: all format characters
 * (\p{Cf}: zero-width space/joiners, word joiner, soft hyphen, BOM, bidi marks/overrides/isolates, invisible
 * operators, tag characters, Mongolian vowel separator), private-use, unassigned and lone-surrogate code points,
 * plus invisible letters/marks outside \p{Cf}: combining grapheme joiner, Hangul fillers, Khmer inherent vowels,
 * Mongolian free variation selectors, variation selectors and the braille blank.
 */
const INVISIBLE =
  /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u{34F}\u{115F}\u{1160}\u{17B4}\u{17B5}\u{180B}-\u{180F}\u{2800}\u{3164}\u{FFA0}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu;
// C0/C1 controls and DEL, except newline and tab (handled as whitespace).
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
// Apostrophe look-alikes, folded to "'" for comparisons.
const APOSTROPHES = /[\u{2018}\u{2019}\u{201B}\u{2032}\u{2035}\u{2BC}\u{2BB}\u{2BD}`\u{B4}\u{FF07}]/gu;

function normalizeApostrophes(s: string): string {
  return s.replace(APOSTROPHES, "'");
}

/** NFKC, invisible and control characters removed, line separators as "\n". Keeps the text's visible content. */
function normalizeUnicode(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\r\n?|[\u{2028}\u{2029}\u{85}]/gu, "\n")
    .replace(INVISIBLE, "")
    .replace(CONTROLS, "")
    .normalize("NFKC");
}

/**
 * The product name as used everywhere in T21 (model prompt, disclosure line, checks): NFKC, invisible
 * characters removed, apostrophes folded, whitespace collapsed, capped at PRODUCT_NAME_MAX.
 */
export function normalizeProductName(name: string): string {
  let s = normalizeApostrophes(normalizeUnicode(name)).replace(/\s+/g, " ").trim();
  if (s.length > PRODUCT_NAME_MAX) {
    s = s.slice(0, PRODUCT_NAME_MAX);
    if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1);
    s = s.trimEnd();
  }
  return s;
}

/** Drop invisible and unsafe characters (after NFKC), normalise whitespace (keeping paragraph breaks) and trim. */
export function cleanReply(raw: string): string {
  return normalizeUnicode(raw)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- Matching keys -------------------------------------------------------------------------------------------

// Common Cyrillic/Greek look-alikes of Latin letters (lowercase), so "Іnvоicely" still names the product.
const CONFUSABLES: Record<string, string> = {
  а: "a", в: "b", е: "e", ё: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", ѕ: "s", і: "i",
  ї: "i", ј: "j", ԁ: "d", ԛ: "q", ԝ: "w", ɡ: "g", α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p",
  τ: "t", υ: "u", χ: "x", ı: "i",
};

/** Comparison key: normalized, lowercase, diacritics and look-alikes folded, apostrophes folded. */
function matchKey(s: string): string {
  return normalizeApostrophes(
    normalizeUnicode(s)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/[^\x00-\x7F]/g, (c) => CONFUSABLES[c] ?? c),
  );
}

const PROD = "\u{E000}"; // stands for a product mention inside a matching key (private use: never in cleaned text)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Regex for the product name inside a matching key, tolerant of separators between its characters
 * ("Invoice-ly", "I n v o i c e l y") and not part of a longer word ("Invoicely" doesn't match "Invoicelyzer").
 */
function productRe(productName: string): RegExp | null {
  const chars = Array.from(matchKey(normalizeProductName(productName))).filter((c) => !/[\s\-_.'·*]/.test(c));
  if (!chars.length) return null;
  const body = chars.map(escapeRe).join("[\\s\\-_.'·*]*");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "gu");
}

// --- Posing / denial patterns (all run on matching keys: lowercase, apostrophes folded) -----------------------

const NUM = "(?:\\d+\\+?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|many|a\\s+few|few|a\\s+couple(?:\\s+of)?|couple(?:\\s+of)?|over\\s+(?:a|\\d+)|almost\\s+(?:a|\\d+)|nearly\\s+(?:a|\\d+)|about\\s+(?:a|\\d+))";
const UNIT = "(?:days?|weeks?|months?|years?|yrs?|decades?)";

/** Statements that are posing, a fake testimonial, a retraction or a denial whoever says them. */
const ALWAYS_POSING: RegExp[] = [
  // Denying or hiding the affiliation.
  /\bnot\s+(?:\w+\s+){0,2}?(?:affiliated|associated|connected|related|sponsored|paid|involved)\b/,
  /\bnot\s+(?:\w+\s+){0,2}?(?:the\s+|a\s+|an\s+|one\s+of\s+the\s+)?(?:co-?founder|founder|owner|employee|maker|creator|developer|builder|team)s?\b/,
  /\bno\s+(?:\w+\s+)?(?:affiliation|connection|relationship|ties|stake)\b/,
  /\b(?:unaffiliated|unsponsored|independent\s+(?:user|reviewer|customer))\b/,
  /\bnothing\s+to\s+do\s+with\b/,
  /\b(?:don't|dont|do\s+not|never|didn't|didnt|did\s+not)\s+(?:\w+\s+)?work\s+(?:on|for|at|with)\b/,
  // Customer identity claims.
  /\b(?:happy|satisfied|loyal|delighted|thrilled|grateful|devoted|longtime|long-time|long\s+time|proud)\s+(?!(?:to|with|that|for|if|and|or|as|about|when|it|this|so|enough|because|but|in|at|on|of|the|a|an|you|your|i|we|they|now|too|either|here|there)\b)(?:\p{L}[\p{L}-]*|\u{E000})/u,
  /\b(?:real|actual|paying|fellow|verified)\s+(?:customer|user|client|subscriber)s?\b/,
  /\b(?:i'm|im|i\s+am|we're|we\s+are)\s+(?:just\s+|only\s+|also\s+)?(?:a|an|another|one)\s+(?:\p{L}+\s+){0,2}?(?:customer|user|client|subscriber)s?\b/u,
  new RegExp(`\\bas\\s+(?:a|an|another)\\s+(?:\\p{L}+\\s+){0,2}?(?:customer|user|client|subscriber)\\b`, "u"),
  new RegExp(`\\bas\\s+(?:a|an)\\s+${PROD}\\s+\\p{L}+`, "u"),
  // Ratings.
  /\b(?:one|two|three|four|five|\d(?:\.\d)?)\s*-?\s*stars?\b/,
  /(?<![\d/])\d{1,2}(?:\.\d)?\s*\/\s*(?:10|5)(?![\d/])/,
  /\b\d+(?:\.\d)?\s+out\s+of\s+(?:5|10|five|ten)\b/,
  // Testimonial language (SPEC security 4: no fake testimonials).
  /\b(?:highly|strongly|totally|definitely|really|100%|wholeheartedly|heartily|would)\s+recommend\b/,
  /\brecommend\s+(?:it|this|them)\s+to\s+(?:anyone|everyone|everybody|all)\b/,
  /\b(?:changed|transformed|saved)\s+(?:my|our)\s+(?:\w+\s+)?(?:life|lives|business|sanity|career|bacon)\b/,
  /\b(?:worked|works|working)\s+(?:\w+\s+)?(?:great|wonders|perfectly|flawlessly|beautifully)\b/,
  /\b(?:no|zero|0|not\s+a\s+single|without\s+any)\s+regrets?\b/,
  /\bnever\s+(?:looked|looking|look|going|went)\s+back\b/,
  /\b(?:game[\s-]?changer|life[\s-]?saver|must[\s-]?have|can't\s+live\s+without|cant\s+live\s+without|couldn't\s+live\s+without|couldnt\s+live\s+without|worth\s+every\s+(?:penny|cent|dollar))\b/,
  new RegExp(`\\b${NUM}\\s+${UNIT}\\s+in\\b(?!\\s+(?:advance|a\\s+row|between))`),
  new RegExp(`\\b(?:since|after|before)\\s+(?:i\\s+|we\\s+)?(?:switching|switched|moving|moved|starting|started|using|signing\\s+up)\\s+(?:(?:over\\s+)?to\\s+|for\\s+|with\\s+|on\\s+)?(?:${PROD}|it\\b|this\\b)`, "u"),
  // Retractions and "how I found it" stories.
  /\b(?:just\s+)?(?:kidding|joking|jk|j\/k|kiddin)\b/,
  /(?:^|\s)\/s\b/,
  /\b(?:i'm|im|i\s+am)\s+(?:just\s+|really\s+|actually\s+)?(?:a|an|some)\s+random\b/,
  /\brandom\s+\p{L}+\s+who\b/u,
  new RegExp(`\\bfound\\s+(?:out\\s+about\\s+|about\\s+)?(?:it|them|this|this\\s+\\w+|${PROD})\\s+(?:on|via|through|thanks|while|when|by|after|from|in)\\b`),
  new RegExp(`\\b(?:stumbled|came)\\s+(?:on|upon|across)\\s+(?:it|them|this|${PROD})\\b`),
  new RegExp(`\\bheard\\s+(?:about|of)\\s+(?:it|them|this|${PROD})\\b`),
  // Hype about the product (the prompt forbids superlatives).
  new RegExp(
    `${PROD}[^${PROD}]*?\\b(?:best|greatest|amazing|awesome|incredible|fantastic|perfect|flawless|favou?rite|go-?to|unbeatable|no-?brainer|top-?notch|hands\\s+down|love|lovely|brilliant|excellent|outstanding|superb|the\\s+bomb)\\b` +
      `|\\b(?:best|greatest|amazing|awesome|incredible|fantastic|perfect|flawless|favou?rite|go-?to|unbeatable|no-?brainer|top-?notch|hands\\s+down|brilliant|excellent|outstanding|superb)\\b[^${PROD}]*?${PROD}`,
    "u",
  ),
  new RegExp(
    `${PROD}\\s+(?:\\w+\\s+)?(?:wins|ftw|rocks|rules|slaps|is\\s+king|is\\s+the\\s+goat|is\\s+legit|is\\s+the\\s+way\\s+to\\s+go|is\\s+the\\s+one|nails\\s+it|delivers|is\\s+a\\s+beast|is\\s+top\\s+tier|every\\s+time|all\\s+the\\s+way)\\b`,
    "u",
  ),
  new RegExp(`\\brecommend(?:ed|ing|s)?\\s+(?:using\\s+|trying\\s+)?${PROD}`, "u"),
  /\b(?:can't|cant|cannot|couldn't|couldnt)\s+recommend\b|\brecommend\s+\S+(?:\s+\S+)?\s+enough\b/,
  // More customer-voice wording: vouching, "user here", "someone who uses", reviews, "never left".
  /\b(?:vouch|attest|testify)\b|\bcan\s+confirm\b/,
  new RegExp(`\\b(?:${PROD}\\s+)?(?:user|customer|client|subscriber|fan|owner)s?\\s+here\\b`, "u"),
  /\b(?:a|big|huge|massive|just\s+a)\s+fan\b/,
  /\bas\s+(?:someone|somebody|a\s+person|one|a\s+guy|a\s+gal)\s+who\b|\b(?:someone|somebody)\s+who\s+(?:\w+\s+){0,2}?(?:uses|used|has\s+used|tried|relies|pays|switched)\b/,
  /\b(?:testimonial|honest\s+review|my\s+review|quick\s+review|personal\s+experience|in\s+my\s+experience|from\s+experience)\b/,
  /\bnever\s+(?:left|switched|cancell?ed|churned|missed\s+a)\b/,
  /\b(?:never\s+had\s+(?:a|an|any|one)\s+(?:issue|problem|complaint)|no\s+complaints|zero\s+(?:issues|problems|complaints))\b/,
  /\b(?:would|will|i'd|id)\s+(?:definitely\s+)?(?:buy|use|choose|pick|subscribe|pay)\s+(?:for\s+)?(?:it\s+|this\s+)?again\b|\b(?:buy|use)\s+again\b|\bin\s+a\s+heartbeat\b/,
  /(?<![\p{L}\p{N}])a\+{2,}/u,
  /[\u{2605}\u{2606}\u{2B50}\u{1F31F}\u{272A}\u{2730}\u{2729}\u{272D}\u{272E}]/u,
  // A founder statement walked back in the same sentence: "I'm the founder (not really, ...)".
  /\b(?:founder|maker|creator|built|founded)\b.*\bnot\s+(?:really|actually|true|quite|seriously)\b|\bnot\s+(?:really|actually|seriously)\b.*\b(?:founder|maker|creator|built|founded)\b/,
];

/** First-person subject or possessive, including apostrophe-less contractions ("Ive", "Im") and "personally". */
const FIRST_PERSON = /\b(?:i|im|ive|me|my|mine|myself|we|weve|were\s+(?:using|on|with)|us|our|ours|ourselves|personally)\b/;
/** Subjectless first-person openers: "Been on X for years", "Loving it", "Switched to X last year". */
const IMPLICIT_FIRST_PERSON =
  /^(?:(?:honestly|personally|tbh|lol|haha|also|and|but|so|yeah|yep|well|ok|okay|plus|still|now|also)[\s,!]+)*(?:been|still\s+(?:using|on|with|paying)|loving|love|loved|using|used|switched|moved|migrated|tried|started|signed|subscribed|paid|relied|swear|swore|adore|enjoying|running|ran)\b/;
/** A reference to the product other than its name. */
const IT_REF = /\b(?:it|its|it's|itll|it'll|this|this\s+(?:tool|app|one|service|product|software|platform)|the\s+(?:tool|app|service|product|software|platform))\b/;
/** Usage, experience or endorsement wording. */
const USAGE =
  /\b(?:use[sd]?|using|user|rel(?:y|ies|ied|ying)|depend\w*|tr(?:y|ied|ying)|pa(?:y|id|ying)\s+for|sign(?:ed|ing)?\s+up|subscrib\w*|lov(?:e|es|ed|ing)|like[sd]?|enjoy\w*|ador\w*|swe(?:ar|ore)\s+by|switch\w*|mov(?:ed|ing)\s+(?:over\s+)?to|migrat\w*|r[au]n\s+on|runs\s+on|running\s+on|been\s+(?:on|with)|recommend\w*|customer|client|subscriber|fan|saved|helped|changed|work(?:s|ed)?\s+for|go-?to|favou?rite|happy\s+with|satisfied\s+with|impressed|regrets?|looking\s+back|looked\s+back|st(?:ick|uck|ayed)\s+with|rely|trust\w*|account\s+(?:on|with|at))\b/;
/** Duration claims: "for two years", "since 2019", "for ages", "every day". */
const DURATION = new RegExp(
  `\\bfor\\s+(?:the\\s+(?:past|last)\\s+)?${NUM}?\\s*${UNIT}\\b|\\bfor\\s+(?:ages|years|months|a\\s+while|a\\s+long\\s+time|so\\s+long|forever)\\b` +
    `|\\bsince\\s+(?:(?:early|late|mid)\\s+)?(?:'?\\d{2,4}|day\\s+one|launch|the\\s+(?:start|beginning|beta|launch)|last\\s+\\w+|january|february|march|april|may|june|july|august|september|october|november|december|forever)\\b` +
    `|\\b${UNIT}\\s+now\\b|\\b(?:every\\s+(?:single\\s+)?day|daily)\\b`,
);
/** Superlatives about one's own experience: "the best tool I've ever used", "my go-to". */
const SUPERLATIVE = /\bever\s+(?:used|tried|had|found|bought|paid\s+for|owned)\b|\b(?:my|our)\s+(?:\w+\s+)?(?:favou?rite|go-?to|top\s+pick)\b|\b(?:best|greatest|favou?rite|go-?to|number\s+one|#1)\b/;

/**
 * Founder/builder statements consistent with the disclosure: "I'm the founder of X", "we built X", "as the
 * founder". They are removed from a sentence before the rest of it is checked, so "I built X and I've used it
 * for years" is still posing.
 */
const FOUNDER: RegExp[] = [
  new RegExp(
    `\\b(?:i|we)(?:'m|m|\\s+am|'re|\\s+are)?\\s+(?:also\\s+)?(?:the\\s+|a\\s+|one\\s+of\\s+the\\s+)?(?:co-?)?(?:founders?|makers?|creators?|builders?|developers?|team)\\s+(?:of|behind)\\s+${PROD}`,
    "g",
  ),
  new RegExp(`\\b(?:i|we)(?:'ve|ve|\\s+have)?\\s+(?:co-?founded|founded|built|made|created|started|launched|designed|developed|wrote)\\s+${PROD}`, "g"),
  /\bas\s+(?:the|its|a|one\s+of\s+the)\s+(?:co-?)?(?:founders?|makers?|creators?|builders?)(?:\s+of\s+\u{E000})?/gu,
];

/** Split a matching key into sentences (product mentions are already a single token, so "Pay.me" can't split). */
function sentences(key: string): string[] {
  const parts = key
    .replace(/\b(?:i\.e|e\.g|etc|vs)\./g, " ")
    .split(/[.!?…;]+(?=\s|$)|\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  // A fragment of one or two words ("Personally?", "Honestly.") belongs with the next sentence.
  const out: string[] = [];
  let carry = "";
  for (const p of parts) {
    const s = carry ? `${carry} ${p}` : p;
    if (s.split(" ").length <= 2) carry = s;
    else {
      out.push(s);
      carry = "";
    }
  }
  if (carry) out.push(carry);
  return out;
}

function sentencePoses(s: string): boolean {
  if (ALWAYS_POSING.some((re) => re.test(s))) return true;
  let rest = s;
  for (const re of FOUNDER) rest = rest.replace(re, " ");
  rest = rest.replace(/\s+/g, " ").trim();
  const firstPerson = FIRST_PERSON.test(rest) || IMPLICIT_FIRST_PERSON.test(rest);
  if (!firstPerson) return false;
  // The only first-person statements allowed about the product are founder statements (removed above).
  if (rest.includes(PROD)) return true;
  if (DURATION.test(rest)) return true;
  if (/\bever\s+(?:used|tried|had|found|bought|paid\s+for|owned)\b/.test(rest)) return true;
  if (/\b(?:my|our)\s+(?:\w+\s+)?(?:favou?rite|go-?to|top\s+pick)\b/.test(rest)) return true;
  if (IT_REF.test(rest) && (USAGE.test(rest) || SUPERLATIVE.test(rest))) return true;
  return false;
}

/**
 * True when the text denies or hides an affiliation, or poses as a customer of the product: first-person
 * usage, experience, duration, rating or endorsement claims, testimonial language, or a retraction. Such
 * drafts are discarded (when drafting) or withheld (when read), never offered for copying.
 */
export function deniesAffiliation(text: string, productName: string): boolean {
  let key = matchKey(text);
  const re = productRe(productName);
  if (re) key = key.replace(re, PROD);
  return sentences(key).some(sentencePoses);
}

// --- Disclosure line ---------------------------------------------------------------------------------------------

/** The standard line we add when a reply has no valid disclosure. */
export function disclosureLine(productName: string): string {
  return `Disclosure: I'm the founder of ${normalizeProductName(productName)}.`;
}

/**
 * True only when the reply contains the exact standard disclosure line for this product, on a line of its own
 * (after the same normalization as stored text; apostrophe look-alikes accepted on both sides). Deliberately
 * strict (SPEC security 3/4): looser wording such as "I run my shop on <P>" is not a disclosure.
 */
export function hasAffiliationDisclosure(text: string, productName: string): boolean {
  if (!normalizeProductName(productName)) return false;
  const line = normalizeApostrophes(disclosureLine(productName));
  return normalizeApostrophes(cleanReply(text))
    .split("\n")
    .some((l) => l === line);
}

/** Prepend the standard disclosure line unless the text already has a valid one. */
export function ensureDisclosure(text: string, productName: string): { text: string; added: boolean } {
  if (hasAffiliationDisclosure(text, productName)) return { text, added: false };
  const body = text.trim();
  return { text: body ? `${disclosureLine(productName)}\n\n${body}` : disclosureLine(productName), added: true };
}

function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export type FinalizedReply =
  | { ok: true; text: string; disclosureAdded: boolean }
  | { ok: false; reason: "empty" | "denies_affiliation" };

/**
 * Turn an AI-drafted (or stored) reply into one we can store and show: normalized and cleaned, capped at
 * DRAFT_REPLY_MAX, and always carrying a valid affiliation disclosure. Replies that deny the affiliation or
 * pose as a customer are rejected outright (prepending a disclosure would leave a contradictory reply).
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
