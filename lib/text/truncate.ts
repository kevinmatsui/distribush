/**
 * Unicode-safe truncation. `String.prototype.slice` counts UTF-16 code units, so cutting at an arbitrary
 * index can split a surrogate pair (most emoji, many CJK extension characters) and leave a lone surrogate.
 * Postgres rejects a lone surrogate in jsonb ("unsupported Unicode escape sequence") and Node silently
 * turns one into U+FFFD in text columns, so every cut of user or model text goes through here.
 *
 * `max` stays a UTF-16 length limit (the unit Zod `.max()` and `.length` use), so callers can keep their
 * existing limits. The cut lands on a grapheme boundary (an emoji with skin tone or a ZWJ sequence stays
 * whole); if a single grapheme is longer than the budget we fall back to whole code points.
 */

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function graphemes(s: string): Iterable<string> {
  if (segmenter) return (function* () {
    for (const g of segmenter.segment(s)) yield g.segment;
  })();
  return Array.from(s); // code points
}

/** The longest prefix of `s` that is at most `max` UTF-16 units long and never ends inside a character. */
export function safePrefix(s: string, max: number): string {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let out = "";
  for (const g of graphemes(s)) {
    if (out.length + g.length > max) {
      // Stop before a grapheme that doesn't fit. Only when the very first one is bigger than the whole
      // budget (a long ZWJ sequence) take whole code points of it, so the result isn't empty.
      if (out) break;
      for (const cp of Array.from(g)) {
        if (out.length + cp.length > max) break;
        out += cp;
      }
      break;
    }
    out += g;
  }
  return out;
}

/**
 * Cut `s` to at most `max` UTF-16 units including `ellipsis` (default none). Unchanged when it already
 * fits. Trailing whitespace before the ellipsis is trimmed.
 */
export function truncateText(s: string, max: number, ellipsis = ""): string {
  if (s.length <= max) return s;
  const budget = Math.max(0, max - ellipsis.length);
  const cut = safePrefix(s, budget);
  return ellipsis ? `${cut.trimEnd()}${ellipsis}` : cut;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** True when `s` contains an unpaired surrogate (what Postgres jsonb rejects). */
export function hasLoneSurrogate(s: string): boolean {
  LONE_SURROGATE.lastIndex = 0;
  return LONE_SURROGATE.test(s);
}

/**
 * Replace unpaired surrogates with U+FFFD (like `String.prototype.toWellFormed`). Model output is parsed
 * from JSON, where "\\ud83d" alone is legal, so text from the model is made well formed before storing.
 */
export function wellFormed(s: string): string {
  return s.replace(LONE_SURROGATE, "\uFFFD");
}
