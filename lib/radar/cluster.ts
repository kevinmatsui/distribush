/**
 * Clustering helpers for the format radar (T09). Pure: no DB or AI.
 *
 * The AI labels each post with a short reusable pattern (and is shown the workspace's known labels so it
 * reuses them). Posts cluster into one format when platform, format type and the slug of that label match.
 */
import type { ExtractedFormatItem } from "@/lib/ai/prompts/extract-formats.v1";

/** Platforms whose signals are short-form video or slideshow posts. Reddit, reviews etc. are not. */
export const SHORT_FORM_PLATFORMS = ["tiktok", "instagram", "youtube", "facebook"] as const;
export type ShortFormPlatform = (typeof SHORT_FORM_PLATFORMS)[number];

export type FormatType = ExtractedFormatItem["formatType"];

export const FORMAT_TYPE_LABELS: Record<FormatType, string> = {
  slideshow: "Slideshow",
  talking_head: "Talking head",
  green_screen: "Green screen",
  pov: "POV",
  skit: "Skit",
  tutorial: "Tutorial",
  meme: "Meme",
  other: "Other",
};

// Control and bidi-override characters: never stored from model output.
const UNSAFE_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g;

/** Trim, drop control characters, collapse whitespace, cap length. */
export function cleanText(s: string | null | undefined, max: number): string {
  return (s ?? "").replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** "POV: Discovery-Reveal!!" -> "pov-discovery-reveal". Empty when nothing usable is left. */
export function slugifyPattern(pattern: string): string {
  return pattern
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

export function clusterKey(platform: string, formatType: FormatType, pattern: string): string {
  return `${platform}:${formatType}:${slugifyPattern(pattern) || formatType.replace(/_/g, "-")}`;
}

/** Display name for a new format: the pattern label, capitalised. */
export function formatName(pattern: string, formatType: FormatType): string {
  const p = cleanText(pattern, 80);
  if (!p) return FORMAT_TYPE_LABELS[formatType];
  return p.charAt(0).toUpperCase() + p.slice(1);
}

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
}

export type Extraction = {
  hook: string;
  formatType: FormatType;
  structure: string;
  sound: string | null;
  pattern: string;
  hookTemplate: string;
};

/** Normalise one AI item for storage. The hook falls back to the post's first line. */
export function normalizeExtraction(item: Omit<ExtractedFormatItem, "i">, postText: string): Extraction {
  const pattern = cleanText(item.pattern, 80).toLowerCase();
  const sound = cleanText(item.sound, 200);
  return {
    hook: cleanText(item.hook, 300) || cleanText(firstLine(postText), 300),
    formatType: item.formatType,
    structure: cleanText(item.structure, 400),
    sound: sound || null,
    pattern: pattern || item.formatType.replace(/_/g, " "),
    hookTemplate: cleanText(item.hookTemplate, 200),
  };
}

/** The most frequent non-empty value (ties: first seen). */
export function mostCommon(values: readonly (string | null | undefined)[]): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  let bestN = 0;
  for (const v of values) {
    if (!v) continue;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n > bestN) {
      best = v;
      bestN = n;
    }
  }
  return best;
}
