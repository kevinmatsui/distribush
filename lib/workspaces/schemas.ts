import { z } from "zod";

/**
 * Input validation for workspace settings (T05): workspace, brand profile, products and owned accounts.
 * Pure (no DB, no server-only imports) so forms, server actions and tests share one source of truth.
 */

export const NAME_MAX = 120;
export const SLUG_MAX = 60;
export const LONG_TEXT_MAX = 2000;
export const WEDGE_MAX = 500;
export const CLAIM_MAX = 280;
export const CLAIMS_MAX = 100;
export const URL_MAX = 2048;
export const HANDLE_MAX = 100;
/** $10,000,000.00: far above any real monthly budget, well inside a Postgres integer. */
export const BUDGET_MAX_CENTS = 1_000_000_000;

/** ISO 4217 codes offered in the UI. Kept short on purpose; add more when a business needs one. */
export const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY"] as const;

/**
 * Platforms an owned brand account can live on. Review sites and app stores are signal sources, not
 * places the brand posts from, so they are excluded (SPEC: `accounts` are brand-owned handles only).
 */
export const ACCOUNT_PLATFORMS = ["tiktok", "instagram", "youtube", "x", "reddit", "facebook", "linkedin"] as const;
export type AccountPlatform = (typeof ACCOUNT_PLATFORMS)[number];

export const PLATFORM_LABELS: Record<AccountPlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  x: "X",
  reddit: "Reddit",
  facebook: "Facebook",
  linkedin: "LinkedIn",
};

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Lowercase, ASCII, hyphen-separated slug derived from a display name. May return "". */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
}

const name = z
  .string({ required_error: "Required", invalid_type_error: "Required" })
  .trim()
  .min(1, "Required")
  .max(NAME_MAX, `At most ${NAME_MAX} characters`);

const longText = (max: number) =>
  z
    .string({ invalid_type_error: "Must be text" })
    .trim()
    .max(max, `At most ${max} characters`)
    .default("");

/** Text form fields send "" for blank; treat blank as "not given". */
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

// ---------- workspace ----------

export const createWorkspaceSchema = z
  .object({
    name,
    slug: z.preprocess(
      blankToUndefined,
      z
        .string()
        .trim()
        .toLowerCase()
        .max(SLUG_MAX, `At most ${SLUG_MAX} characters`)
        .regex(SLUG_RE, "Lowercase letters, numbers and hyphens; must start with a letter or number")
        .optional(),
    ),
  })
  .strict();
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

/**
 * Money arrives from forms as a decimal string ("1250", "1250.5", "1,250.50") and is stored as integer cents
 * (CLAUDE.md: money in integer cents with a currency code). Numbers are accepted for API callers.
 */
export const moneyToCents = z.preprocess(
  (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v.toFixed(2) : "invalid";
    if (typeof v === "string") return v.trim().replace(/,/g, "");
    return v;
  },
  z
    .string({ required_error: "Required", invalid_type_error: "Enter an amount like 500 or 500.00" })
    .regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter an amount like 500 or 500.00")
    .transform((s) => {
      const [whole, frac = ""] = s.split(".");
      return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    })
    .refine((c) => c <= BUDGET_MAX_CENTS, "Budget is too large"),
);

export const updateWorkspaceSchema = z
  .object({
    name,
    monthlyBudgetCents: moneyToCents,
    currency: z.enum(CURRENCIES, { errorMap: () => ({ message: "Pick a currency" }) }),
  })
  .strict();
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;

/** Integer cents to a plain decimal string for form inputs ("50000" -> "500.00"). */
export function centsToDecimal(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

// ---------- brand ----------

/** Textarea "one per line" (or an array from API callers) -> trimmed, non-empty lines. */
export function splitLines(v: unknown): unknown {
  if (typeof v === "string") return v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (Array.isArray(v)) return v.map((l) => (typeof l === "string" ? l.trim() : l)).filter((l) => l !== "");
  if (v === undefined || v === null) return [];
  return v;
}

const claimKey = (c: string) => c.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");

const claimList = (label: string) =>
  z.preprocess(
    splitLines,
    z
      .array(z.string().max(CLAIM_MAX, `Each ${label} claim must be at most ${CLAIM_MAX} characters`), {
        invalid_type_error: "One claim per line",
      })
      .max(CLAIMS_MAX, `At most ${CLAIMS_MAX} ${label} claims`)
      // Drop case-insensitive duplicates, keeping the first spelling.
      .transform((list) => {
        const seen = new Set<string>();
        return list.filter((c) => {
          const k = claimKey(c);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }),
  );

export const brandSchema = z
  .object({
    name,
    voice: longText(LONG_TEXT_MAX),
    audience: longText(LONG_TEXT_MAX),
    mascotNotes: longText(LONG_TEXT_MAX),
    /** The claims checker (T12) blocks product claims not on this list (SPEC security 4). */
    approvedClaims: claimList("approved"),
    bannedClaims: claimList("banned"),
  })
  .strict()
  .superRefine((b, ctx) => {
    const banned = new Set(b.bannedClaims.map(claimKey));
    const both = b.approvedClaims.filter((c) => banned.has(claimKey(c)));
    if (both.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bannedClaims"],
        message: `A claim can't be both approved and banned: ${both.map((c) => `"${c}"`).join(", ")}`,
      });
    }
  });
export type BrandInput = z.infer<typeof brandSchema>;

// ---------- products ----------

/** Optional public http(s) URL. Blank means none. No credentials, no other schemes (javascript:, data:, ...). */
const productUrl = z.preprocess(
  blankToUndefined,
  z
    .string({ invalid_type_error: "Enter a URL" })
    .trim()
    .max(URL_MAX, `At most ${URL_MAX} characters`)
    .refine((s) => {
      try {
        const u = new URL(s);
        return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !!u.hostname;
      } catch {
        return false;
      }
    }, "Enter a full http(s) URL, like https://example.com")
    .optional(),
);

export const productSchema = z
  .object({
    name,
    /** The one-line reason this product wins (feeds angles, T10). */
    wedge: longText(WEDGE_MAX),
    url: productUrl,
  })
  .strict();
export type ProductInput = z.infer<typeof productSchema>;

// ---------- owned accounts ----------

/**
 * A bare handle: letters, numbers, dot, underscore, hyphen. A leading "@" is accepted and normalized away;
 * profile URLs are rejected (we want the handle, and never fetch it). Stored as "@" + lowercase so the
 * same handle can't be added twice with different casing.
 */
const handle = z
  .string({ required_error: "Required", invalid_type_error: "Required" })
  .trim()
  .min(1, "Required")
  .transform((h) => h.replace(/^@/, ""))
  .pipe(
    z
      .string()
      .min(1, "Required")
      .max(HANDLE_MAX, `At most ${HANDLE_MAX} characters`)
      .regex(/^[A-Za-z0-9._-]+$/, "Just the handle (letters, numbers, . _ -), not a URL"),
  )
  .transform((h) => `@${h.toLowerCase()}`);

/** Form checkboxes send "on"; API callers send true. Anything else is "not confirmed". */
const confirmed = z.preprocess(
  (v) => v === true || v === "on" || v === "true",
  z.literal(true, {
    errorMap: () => ({ message: "Confirm the brand owns and operates this account" }),
  }),
);

export const accountSchema = z
  .object({
    platform: z.enum(ACCOUNT_PLATFORMS, { errorMap: () => ({ message: "Pick a platform" }) }),
    handle,
    /** SPEC security 3: brand-owned handles only, never personal, fake or sockpuppet accounts. */
    ownedByBrand: confirmed,
  })
  .strict();
export type AccountInput = z.infer<typeof accountSchema>;

// ---------- results ----------

export type FieldErrors = Record<string, string[]>;

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: FieldErrors };

/** Zod error -> `{ field: [messages] }` plus a form-level message. */
export function invalid(err: z.ZodError): { ok: false; error: string; fieldErrors: FieldErrors } {
  const fieldErrors: FieldErrors = {};
  for (const issue of err.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "_form";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return { ok: false, error: "Please fix the highlighted fields.", fieldErrors };
}
