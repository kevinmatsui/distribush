import { describe, expect, it } from "vitest";
import { hasLoneSurrogate, safePrefix, truncateText, wellFormed } from "@/lib/text/truncate";

const GRIN = "\u{1F600}"; // 2 UTF-16 units
const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // ZWJ sequence, 8 units, one grapheme
const THUMBS_TONE = "\u{1F44D}\u{1F3FD}"; // emoji + skin tone, 4 units, one grapheme

describe("safePrefix / truncateText", () => {
  it("never ends with half a surrogate pair when the cut lands inside an emoji", () => {
    const s = `abcd${GRIN}efg`;
    // "abcd" is 4 units, the emoji occupies units 4-5: cutting at 5 used to keep a lone high surrogate.
    expect(s.slice(0, 5)).not.toBe(safePrefix(s, 5));
    expect(hasLoneSurrogate(s.slice(0, 5))).toBe(true);
    expect(safePrefix(s, 5)).toBe("abcd");
    expect(safePrefix(s, 6)).toBe(`abcd${GRIN}`);
    expect(truncateText(s, 6, "…")).toBe("abcd…");
  });

  it("keeps grapheme clusters (ZWJ sequences, skin tones) whole", () => {
    expect(safePrefix(`a${FAMILY}b`, 5)).toBe("a");
    expect(safePrefix(`a${FAMILY}b`, 9)).toBe(`a${FAMILY}`);
    expect(safePrefix(`${THUMBS_TONE}x`, 3)).toBe("\u{1F44D}"); // a lone grapheme bigger than the budget: whole code points
  });

  it("cuts long CJK text without spaces on a character boundary, including astral ideographs", () => {
    const cjk = "这个应用每次打开发票都会崩溃".repeat(20);
    expect(safePrefix(cjk, 100)).toHaveLength(100);
    const astral = "\u{20000}".repeat(100); // CJK Extension B: 2 units each
    expect(safePrefix(astral, 99)).toHaveLength(98);
    expect(hasLoneSurrogate(safePrefix(astral, 99))).toBe(false);
  });

  it("never produces a lone surrogate or exceeds max, for every cut point", () => {
    const s = `Sync ${GRIN} lost ${FAMILY} my 数据 ${THUMBS_TONE} \u{20000}\u{20001} data!`;
    for (let max = 0; max <= s.length + 2; max++) {
      const p = safePrefix(s, max);
      expect(p.length).toBeLessThanOrEqual(max);
      expect(s.startsWith(p)).toBe(true);
      expect(hasLoneSurrogate(p)).toBe(false);
      const t = truncateText(s, max, "…");
      expect(t.length).toBeLessThanOrEqual(Math.max(max, 1));
      expect(hasLoneSurrogate(t)).toBe(false);
    }
  });

  it("returns short strings unchanged", () => {
    expect(truncateText("ok", 5, "…")).toBe("ok");
    expect(safePrefix("ok", 0)).toBe("");
  });
});

describe("wellFormed", () => {
  it("replaces unpaired surrogates (e.g. from a model's JSON escape) and keeps pairs", () => {
    const lone = JSON.parse('"bad \\ud83d end"') as string;
    expect(hasLoneSurrogate(lone)).toBe(true);
    expect(wellFormed(lone)).toBe("bad \uFFFD end");
    expect(wellFormed(`ok ${GRIN}`)).toBe(`ok ${GRIN}`);
    expect(hasLoneSurrogate(`ok ${GRIN}`)).toBe(false);
  });
});
