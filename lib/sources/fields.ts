/**
 * Client-safe constants for the import UI (no DB or server imports). lib/sources/import.ts re-uses them;
 * a unit test keeps SIGNAL_PLATFORMS in sync with the `platform` enum in lib/db/schema.ts.
 */

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;

export const SIGNAL_PLATFORMS = [
  "tiktok",
  "instagram",
  "youtube",
  "reddit",
  "x",
  "facebook",
  "linkedin",
  "app_store",
  "play_store",
  "g2",
  "trustpilot",
  "web",
  "other",
] as const;
export type SignalPlatform = (typeof SIGNAL_PLATFORMS)[number];

export const SIGNAL_PLATFORM_LABELS: Record<SignalPlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  reddit: "Reddit",
  x: "X",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  app_store: "App Store",
  play_store: "Google Play",
  g2: "G2",
  trustpilot: "Trustpilot",
  web: "Web",
  other: "Other",
};

/** The fields an import can fill (T07 accept: platform, url, text, views, likes, shares, posted_at). */
export const MAPPABLE_FIELDS = ["platform", "url", "text", "views", "likes", "shares", "comments", "author", "posted_at"] as const;
export type MappableField = (typeof MAPPABLE_FIELDS)[number];

export const FIELD_LABELS: Record<MappableField, string> = {
  platform: "Platform",
  url: "URL",
  text: "Text",
  views: "Views",
  likes: "Likes",
  shares: "Shares",
  comments: "Comments",
  author: "Author",
  posted_at: "Posted at",
};
