import { platformEnum } from "@/lib/db/schema";
import { truncateText } from "@/lib/text/truncate";
import type { Platform } from "./types";

export const URL_MAX = 2048;
export const TEXT_MAX = 10_000;
export const AUTHOR_MAX = 200;

const TRACKING_PARAM = /^(utm_[a-z]+|fbclid|gclid|igshid|si|share_id|ref_src)$/i;

/**
 * Canonical form of a signal URL, used as the dedupe key. Returns null unless it is an absolute http(s)
 * URL without credentials. Lowercases scheme and host and drops the fragment, default ports, tracking
 * params (utm_*, fbclid, ...) and a trailing slash on non-root paths. Remaining query params are sorted.
 * Paths are kept as given (they can be case-sensitive), and `www.` is not stripped.
 */
export function canonicalUrl(raw: string): string | null {
  const input = raw.trim();
  if (!input || input.length > URL_MAX) return null;
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password || !u.hostname) return null;
  u.hash = "";
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k));
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = "";
  for (const [k, v] of params) u.searchParams.append(k, v);
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
  const out = u.toString();
  return out.length > URL_MAX ? null : out;
}

const PLATFORM_ALIASES: Record<string, Platform> = {
  tiktok: "tiktok",
  "tik tok": "tiktok",
  instagram: "instagram",
  ig: "instagram",
  insta: "instagram",
  youtube: "youtube",
  yt: "youtube",
  "youtube shorts": "youtube",
  shorts: "youtube",
  reddit: "reddit",
  x: "x",
  twitter: "x",
  "x (twitter)": "x",
  facebook: "facebook",
  fb: "facebook",
  linkedin: "linkedin",
  "app store": "app_store",
  appstore: "app_store",
  "apple app store": "app_store",
  ios: "app_store",
  "play store": "play_store",
  playstore: "play_store",
  "google play": "play_store",
  android: "play_store",
  g2: "g2",
  trustpilot: "trustpilot",
  web: "web",
  website: "web",
  blog: "web",
  other: "other",
};

const PLATFORMS = new Set<string>(platformEnum.enumValues);

/** Map a free-text platform name ("TikTok", "Google Play", "app_store") to the enum; null if unknown. */
export function normalizePlatform(raw: string): Platform | null {
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!key) return null;
  if (PLATFORM_ALIASES[key]) return PLATFORM_ALIASES[key];
  const underscored = key.replace(/ /g, "_");
  return PLATFORMS.has(underscored) ? (underscored as Platform) : null;
}

const MAX_COUNT = Number.MAX_SAFE_INTEGER;

/**
 * Parse an engagement count: "1234", "1,234", "1 234", "1.2K", "3.4M", "2B". Returns null for blanks,
 * NaN if it isn't a non-negative count.
 */
export function parseCount(raw: string): number | null {
  const s = raw.trim().replace(/[,\s_]/g, "");
  if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)([kmb])?$/i.exec(s);
  if (!m) return Number.NaN;
  if (!m[2] && m[1]!.includes(".")) return Number.NaN; // "12.5" is not a count; "1.2K" is
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase() as "k" | "m" | "b"] ?? 1;
  const n = Math.round(Number(m[1]) * mult);
  return Number.isSafeInteger(n) && n <= MAX_COUNT ? n : Number.NaN;
}

const MIN_DATE = Date.UTC(2000, 0, 1);

/**
 * Parse a posted-at value: ISO 8601 / RFC 2822 strings, or unix seconds / milliseconds. Dates must be
 * between 2000-01-01 and one day after `now`. Returns null for blanks, an Invalid Date if unparseable.
 */
export function parseDate(raw: string, now: Date = new Date()): Date | null {
  const s = raw.trim();
  if (!s) return null;
  let d: Date;
  if (/^\d{9,13}$/.test(s)) {
    const n = Number(s);
    d = new Date(s.length >= 12 ? n : n * 1000);
  } else if (/^\d{4}-\d{2}-\d{2}/.test(s) || /[a-z]{3}/i.test(s)) {
    d = new Date(s);
  } else {
    return new Date(Number.NaN);
  }
  const t = d.getTime();
  if (Number.isNaN(t) || t < MIN_DATE || t > now.getTime() + 86_400_000) return new Date(Number.NaN);
  return d;
}

/** Trim and cap free text; strips NUL and other C0 control chars except tab/newline. */
export function cleanText(raw: string | null | undefined, max = TEXT_MAX): string {
  if (!raw) return "";
  const s = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  // Cut on a character boundary: slice() could leave half a surrogate pair (an emoji) at the end.
  return truncateText(s, max);
}
