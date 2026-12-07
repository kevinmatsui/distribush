/**
 * Client-safe constants for the complaint miner (T08). No DB or server imports: the review import form
 * and the complaints page use these too.
 */
import type { SignalPlatform } from "@/lib/sources/fields";

/** Review exports we know how to import. "other" covers any review site not listed. */
export const REVIEW_PLATFORMS = ["app_store", "play_store", "g2", "trustpilot", "other"] as const satisfies readonly SignalPlatform[];
export type ReviewPlatform = (typeof REVIEW_PLATFORMS)[number];

/** Columns a review import can map. Only `text` is required (plus a subject, from a column or the form). */
export const REVIEW_FIELDS = ["text", "title", "cons", "rating", "author", "posted_at", "url", "review_id", "subject"] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

export const REVIEW_FIELD_LABELS: Record<ReviewField, string> = {
  text: "Review text",
  title: "Review title",
  cons: "Dislikes / cons",
  rating: "Star rating",
  author: "Reviewer",
  posted_at: "Review date",
  url: "Review URL",
  review_id: "Review ID",
  subject: "Product / competitor",
};

/** Maximum length of an example quote shown for a complaint cluster. Quotes stay short (T08 accept). */
export const QUOTE_MAX = 140;
/** Example quotes kept per cluster. */
export const EXAMPLES_PER_COMPLAINT = 3;
export const SUBJECT_MAX = 80;
export const LABEL_MAX = 80;

/** Platforms the miner offers by default: reviews and forum threads, not short-form video (that's the radar). */
export const DEFAULT_MINING_PLATFORMS = ["app_store", "play_store", "g2", "trustpilot", "reddit", "web", "other"] as const satisfies readonly SignalPlatform[];

export const COMPLAINT_SORTS = ["score", "frequency", "intensity", "newest", "label"] as const;
export type ComplaintSort = (typeof COMPLAINT_SORTS)[number];

export const COMPLAINT_SORT_LABELS: Record<ComplaintSort, string> = {
  score: "Score",
  frequency: "Frequency",
  intensity: "Intensity",
  newest: "Most recently mined",
  label: "Label (A to Z)",
};

/** Subject used when neither the signal nor the model names a product or competitor. */
export const GENERAL_SUBJECT = "General";
