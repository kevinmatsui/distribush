import { createHash } from "node:crypto";
import { z } from "zod";
import { cellOf } from "@/lib/sources/import";
import { AUTHOR_MAX, canonicalUrl, cleanText, parseDate } from "@/lib/sources/normalize";
import type { ImportTable, SignalDraft } from "@/lib/sources/types";
import { truncateText } from "@/lib/text/truncate";
import { REVIEW_FIELD_LABELS, REVIEW_FIELDS, REVIEW_PLATFORMS, type ReviewField, type ReviewPlatform, SUBJECT_MAX } from "./fields";

/**
 * Review exports (App Store, Google Play, G2, Trustpilot or any review CSV/JSON the owner exports) turned
 * into signals (T08). Files are parsed by the T07 importer (lib/sources/import.ts); this module maps
 * review columns. Each review is tagged with the product or competitor it is about (`subject`), which
 * the complaint miner groups by.
 *
 * Review exports often have no per-review URL. Signals are deduplicated by URL, so such rows get a
 * stable key URL on the reserved `.invalid` TLD (RFC 2606), derived from the review id or content. It
 * never resolves and the UI never renders it as a link (isSyntheticReviewUrl).
 */

export const SYNTHETIC_REVIEW_HOST = "reviews.invalid";

export type ReviewDraft = SignalDraft & { subject: string; rating: number | null };

const columnName = z.string().trim().min(1).max(200);

export const reviewMappingSchema = z
  .object({
    columns: z
      .object(Object.fromEntries(REVIEW_FIELDS.map((f) => [f, columnName.nullish()])) as Record<
        ReviewField,
        z.ZodOptional<z.ZodNullable<typeof columnName>>
      >)
      .strict(),
    platform: z.enum(REVIEW_PLATFORMS),
    /** Product or competitor the reviews are about; used when no subject column is mapped or the cell is blank. */
    subject: z.string().trim().max(SUBJECT_MAX, `At most ${SUBJECT_MAX} characters`).default(""),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (!m.columns.text && !m.columns.cons && !m.columns.title) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["columns", "text"], message: "Choose the review text column" });
    }
    if (!m.subject && !m.columns.subject) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["subject"],
        message: "Enter the product or competitor these reviews are about",
      });
    }
  });
export type ReviewMapping = z.infer<typeof reviewMappingSchema>;
export type ReviewMappingInput = z.input<typeof reviewMappingSchema>;

const norm = (c: string) =>
  c
    .split(".")
    .pop()!
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const GUESSES: Record<ReviewField, RegExp> = {
  text: /^(review(_(text|content|body))?|content|body|text|comment|message|description|review_comment)$/,
  title: /^((review_)?title|headline|review_headline|summary|review_summary)$/,
  cons: /(dislike|^cons$|^hate$|^negatives?$|^pain_?points?$)/,
  rating: /^((review_)?(rating|stars?|star_rating|score)|rating_value|review_stars|star_rating)$/,
  author: /^(author|reviewer(_name)?|user(_?name)?|consumer_name|nickname|reviewer_nickname)$/,
  posted_at: /^(date|review_date|created(_at)?|review_created(_utc)?|submitted(_at)?|review_submit_date(_and_time)?|published(_at)?|review_published(_at)?)$/,
  url: /^(url|link|review_(url|link)|permalink)$/,
  review_id: /^(review_?id|id)$/,
  subject: /^(product(_name)?|app(_name)?|company|business(_name)?|webshop_name|competitor|brand|subject)$/,
};

/** Guess the review platform from the file name and headers; "other" when nothing matches. */
export function guessReviewPlatform(fileName: string, columns: string[]): ReviewPlatform {
  const f = fileName.toLowerCase();
  const cols = new Set(columns.map(norm));
  if (/trustpilot/.test(f) || cols.has("webshop_name") || cols.has("review_stars") || cols.has("consumer_name")) return "trustpilot";
  if (/\bg2\b|g2[-_]/.test(f) || [...cols].some((c) => c.includes("dislike"))) return "g2";
  if (/play|android|google/.test(f) || cols.has("package_name") || cols.has("review_submit_date_and_time")) return "play_store";
  if (/app[-_ ]?store|appstore|\bios\b|itunes/.test(f)) return "app_store";
  return "other";
}

/** Suggest a review mapping from the headers. Each column is used once; text is matched before title. */
export function guessReviewMapping(columns: string[], fileName = ""): ReviewMapping {
  const used = new Set<string>();
  const out = {} as ReviewMapping["columns"];
  for (const field of REVIEW_FIELDS) {
    const match = columns.find((c) => !used.has(c) && GUESSES[field].test(norm(c)));
    out[field] = match ?? null;
    if (match) used.add(match);
  }
  return { columns: out, platform: guessReviewPlatform(fileName, columns), subject: "" };
}

/**
 * Star ratings normalised to 0..5: "4", "4.5", "4/5", "8/10", "4 stars", "★★★★☆". Returns null for blanks
 * and NaN for anything else (including values above the scale).
 */
export function parseRating(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^[★☆]+$/.test(s)) return [...s].filter((c) => c === "★").length > 5 ? Number.NaN : [...s].filter((c) => c === "★").length;
  const m = /^(\d+(?:[.,]\d+)?)\s*(?:\/\s*(\d+)|stars?|out of\s*(\d+))?$/i.exec(s);
  if (!m) return Number.NaN;
  const value = Number(m[1]!.replace(",", "."));
  const scale = Number(m[2] ?? m[3] ?? 5);
  if (!Number.isFinite(value) || !Number.isFinite(scale) || scale <= 0 || value < 0 || value > scale) return Number.NaN;
  return Math.round((value / scale) * 5 * 100) / 100;
}

/** A stable `.invalid` key URL for a review that has no URL of its own. */
export function syntheticReviewUrl(platform: ReviewPlatform, parts: { subject: string; reviewId?: string; author?: string; date?: string; text: string }) {
  const basis = parts.reviewId
    ? ["id", platform, parts.subject.toLowerCase(), parts.reviewId]
    : ["row", platform, parts.subject.toLowerCase(), parts.author ?? "", parts.date ?? "", parts.text];
  const digest = createHash("sha256").update(basis.join("\u0000")).digest("hex").slice(0, 32);
  return `https://${SYNTHETIC_REVIEW_HOST}/${platform}/${digest}`;
}

/** True for key URLs made by syntheticReviewUrl: never link to them. */
export function isSyntheticReviewUrl(url: string): boolean {
  try {
    return new URL(url).hostname === SYNTHETIC_REVIEW_HOST;
  } catch {
    return false;
  }
}

export type ReviewRowError = { row: number; field: ReviewField; message: string };

export type MappedReviews = {
  signals: ReviewDraft[];
  errors: ReviewRowError[];
  validRows: number;
  duplicateRows: number;
  totalRows: number;
};

export class ReviewMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewMappingError";
  }
}

/**
 * Apply a review mapping. Row numbers are 1-based data rows. A row is skipped (with an error) if it has
 * no text, no subject, a rating or date that doesn't parse, or a URL that isn't http(s).
 */
export function applyReviewMapping(table: ImportTable, input: ReviewMappingInput, now: Date = new Date()): MappedReviews {
  const mapping = reviewMappingSchema.parse(input);
  const known = new Set(table.columns);
  for (const f of REVIEW_FIELDS) {
    const col = mapping.columns[f];
    if (col && !known.has(col)) throw new ReviewMappingError(`Column "${col}" (mapped to ${REVIEW_FIELD_LABELS[f]}) isn't in the file.`);
  }
  const cell = (row: Record<string, string>, f: ReviewField) => {
    const col = mapping.columns[f];
    return col ? cellOf(row, col) : "";
  };

  const errors: ReviewRowError[] = [];
  const byUrl = new Map<string, ReviewDraft>();
  let validRows = 0;

  table.rows.forEach((row, idx) => {
    const rowNo = idx + 1;
    const fail = (field: ReviewField, message: string) => errors.push({ row: rowNo, field, message });

    const title = cleanText(cell(row, "title"), 500);
    const body = cleanText(cell(row, "text"));
    const cons = cleanText(cell(row, "cons"));
    const text = [title, body, cons ? `Dislikes: ${cons}` : ""].filter(Boolean).join("\n");
    if (!text) return fail("text", "Missing review text");

    const subject = cleanText(cell(row, "subject"), SUBJECT_MAX).replace(/\s+/g, " ") || mapping.subject;
    if (!subject) return fail("subject", "Missing product / competitor");

    const rating = parseRating(cell(row, "rating"));
    if (rating !== null && Number.isNaN(rating)) return fail("rating", `"${truncateText(cell(row, "rating").trim(), 20)}" isn't a star rating`);

    let postedAt: Date | null = null;
    const rawDate = cell(row, "posted_at");
    if (rawDate.trim()) {
      const d = parseDate(rawDate, now);
      if (!d || Number.isNaN(d.getTime())) return fail("posted_at", `"${truncateText(rawDate.trim(), 40)}" isn't a valid date`);
      postedAt = d;
    }

    const author = cleanText(cell(row, "author"), AUTHOR_MAX) || null;
    const rawUrl = cell(row, "url").trim();
    let url: string | null = null;
    if (rawUrl) {
      url = canonicalUrl(rawUrl);
      if (!url) return fail("url", "Not an http(s) URL");
    } else {
      url = syntheticReviewUrl(mapping.platform, {
        subject,
        reviewId: cleanText(cell(row, "review_id"), 200) || undefined,
        author: author ?? undefined,
        date: postedAt?.toISOString(),
        text,
      });
    }

    validRows++;
    byUrl.set(url, { platform: mapping.platform, url, author, text, metrics: {}, postedAt, subject, rating });
  });

  return { signals: [...byUrl.values()], errors, validRows, duplicateRows: validRows - byUrl.size, totalRows: table.rows.length };
}
