/**
 * Drizzle schema for the Distribution Engine (SPEC "Core data model").
 *
 * Conventions:
 * - Every workspace-owned row carries `workspace_id` so authz can scope every query (SPEC security 6).
 * - Money is integer cents plus an ISO 4217 currency code (CLAUDE.md conventions).
 * - Timestamps are `timestamptz`.
 * - Auth.js adapter tables are prefixed `auth_` so they never clash with the SPEC `accounts`
 *   table (brand-owned social handles).
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ---------- enums ----------

export const platformEnum = pgEnum("platform", [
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
]);

export const memberRoleEnum = pgEnum("member_role", ["owner", "editor", "viewer"]);

export const sourceAdapterEnum = pgEnum("source_adapter", ["csv_import", "json_import", "reddit_api", "youtube_api"]);

export const formatTypeEnum = pgEnum("format_type", [
  "slideshow",
  "talking_head",
  "green_screen",
  "pov",
  "skit",
  "tutorial",
  "meme",
  "other",
]);

export const contentKindEnum = pgEnum("content_kind", ["script", "slideshow", "ugc_video", "mascot_clip"]);

export const contentStatusEnum = pgEnum("content_status", [
  "idea",
  "draft",
  "needs_changes",
  "approved",
  "scheduled",
  "posted",
  "retired",
]);

export const angleStatusEnum = pgEnum("angle_status", ["new", "starred", "discarded"]);

export const assetKindEnum = pgEnum("asset_kind", ["image", "video", "audio", "storyboard", "document", "other"]);

export const experimentStatusEnum = pgEnum("experiment_status", ["running", "concluded", "abandoned"]);

export const briefStatusEnum = pgEnum("brief_status", ["draft", "sent", "accepted", "delivered", "cancelled"]);

export const campaignStatusEnum = pgEnum("campaign_status", ["draft", "active", "paused", "closed"]);

export const submissionStatusEnum = pgEnum("submission_status", ["pending", "approved", "rejected"]);

export const ledgerEntryKindEnum = pgEnum("ledger_entry_kind", ["accrual", "adjustment", "payout_recorded"]);

export const threadStatusEnum = pgEnum("thread_status", ["new", "replied", "skipped"]);

export const conversionEventEnum = pgEnum("conversion_event", ["signup", "paid"]);

// "pending" = reserved and in flight (T06); counts toward the monthly AI cap like any other row.
export const aiCallStatusEnum = pgEnum("ai_call_status", ["ok", "error", "blocked_by_cap", "pending"]);

// ---------- shared column helpers ----------

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const currency = () => char("currency", { length: 3 }).notNull().default("USD");

// ---------- users + auth (Auth.js Drizzle adapter shape) ----------

export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", { withTimezone: true, mode: "date" }),
  image: text("image"),
  createdAt: createdAt(),
});

export const authAccounts = pgTable(
  "auth_accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const authSessions = pgTable("auth_sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
});

export const authVerificationTokens = pgTable(
  "auth_verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------- workspaces ----------

export const workspaces = pgTable(
  "workspaces",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    monthlyBudgetCents: integer("monthly_budget_cents").notNull().default(0),
    currency: currency(),
    /** Kill rules, e.g. {"no_paying_customer_days": 30}. */
    killRules: jsonb("kill_rules").$type<Record<string, unknown>>().notNull().default({}),
    /** Winner/flop rules for the test loop (T17). */
    testLoopRules: jsonb("test_loop_rules").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("workspaces_budget_nonnegative", sql`${t.monthlyBudgetCents} >= 0`),
    check("workspaces_slug_format", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]*$'`),
  ],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: workspaceId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRoleEnum("role").notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index("workspace_members_user_idx").on(t.userId)],
);

// ---------- brand, products, owned accounts ----------

export const brands = pgTable(
  "brands",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    voice: text("voice").notNull().default(""),
    audience: text("audience").notNull().default(""),
    mascotNotes: text("mascot_notes").notNull().default(""),
    approvedClaims: jsonb("approved_claims").$type<string[]>().notNull().default([]),
    bannedClaims: jsonb("banned_claims").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("brands_workspace_idx").on(t.workspaceId)],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    workspaceId: workspaceId(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    wedge: text("wedge").notNull().default(""),
    url: text("url"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("products_workspace_idx").on(t.workspaceId)],
);

/** Brand-owned social handles only (SPEC security 3). Never sockpuppets. */
export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    workspaceId: workspaceId(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    platform: platformEnum("platform").notNull(),
    handle: text("handle").notNull(),
    ownedByBrand: boolean("owned_by_brand").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    check("accounts_owned_by_brand", sql`${t.ownedByBrand} = true`),
    unique("accounts_workspace_platform_handle").on(t.workspaceId, t.platform, t.handle),
  ],
);

// ---------- sources and signals ----------

export type SourceLastRun = {
  status: "queued" | "running" | "ok" | "error";
  at: string;
  inserted?: number;
  updated?: number;
  skipped?: number;
  requests?: number;
  warnings?: string[];
  error?: string;
};

export const sources = pgTable(
  "sources",
  {
    id: id(),
    workspaceId: workspaceId(),
    adapter: sourceAdapterEnum("adapter").notNull(),
    name: text("name").notNull(),
    /** Non-secret adapter config (subreddits, keywords, column mapping). Credentials stay in env. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    /** Outcome of the latest ingestion job (status, counts, a safe error message). Never secrets. */
    lastRun: jsonb("last_run").$type<SourceLastRun>(),
    createdAt: createdAt(),
  },
  (t) => [index("sources_workspace_idx").on(t.workspaceId)],
);

export const signals = pgTable(
  "signals",
  {
    id: id(),
    workspaceId: workspaceId(),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    platform: platformEnum("platform").notNull(),
    url: text("url").notNull(),
    author: text("author"),
    text: text("text").notNull().default(""),
    metrics: jsonb("metrics").$type<Record<string, number>>().notNull().default({}),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
    /** Competitor or product the signal is about (set by review imports, T08). Null = not tagged. */
    subject: text("subject"),
    /** Review star rating normalised to 0..5 (T08). Null for non-review signals. */
    rating: real("rating"),
  },
  (t) => [
    unique("signals_workspace_url").on(t.workspaceId, t.url),
    index("signals_workspace_platform_idx").on(t.workspaceId, t.platform),
    index("signals_workspace_subject_idx").on(t.workspaceId, t.subject),
    check("signals_rating_range", sql`${t.rating} is null or (${t.rating} >= 0 and ${t.rating} <= 5)`),
  ],
);

// ---------- complaints, formats, angles ----------

export const complaints = pgTable(
  "complaints",
  {
    id: id(),
    workspaceId: workspaceId(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    /** Competitor or product the complaint is about. */
    subject: text("subject").notNull().default(""),
    clusterLabel: text("cluster_label").notNull(),
    examples: jsonb("examples").$type<string[]>().notNull().default([]),
    exampleSignalIds: jsonb("example_signal_ids").$type<string[]>().notNull().default([]),
    frequency: integer("frequency").notNull().default(0),
    /** 0..1 */
    intensity: real("intensity").notNull().default(0),
    /** frequency x intensity */
    score: doublePrecision("score").notNull().default(0),
    /** Platforms the clustered signals came from (T08), e.g. ["app_store", "reddit"]. */
    platforms: jsonb("platforms").$type<string[]>().notNull().default([]),
    /** The complaint_runs row that last produced this cluster (T08). */
    runId: uuid("run_id").references((): AnyPgColumn => complaintRuns.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("complaints_frequency_nonnegative", sql`${t.frequency} >= 0`),
    check("complaints_intensity_range", sql`${t.intensity} >= 0 and ${t.intensity} <= 1`),
    index("complaints_workspace_score_idx").on(t.workspaceId, t.score),
    uniqueIndex("complaints_workspace_subject_label_unique").on(t.workspaceId, t.subject, sql`lower(${t.clusterLabel})`),
  ],
);

export type ComplaintRunFilter = {
  /** Only signals about this subject (case-insensitive); null = every subject, including untagged signals. */
  subject: string | null;
  platforms: string[];
};

export type ComplaintRunStats = {
  signals?: number;
  batches?: number;
  clusters?: number;
  subjects?: string[];
  aiCalls?: number;
  costMicroUsd?: number;
  /** Quotes the model returned that weren't found verbatim in the signal text (dropped). */
  droppedQuotes?: number;
  /** More signals matched than the per-run cap; only the newest were read (lib/complaints/mine.ts). */
  truncated?: boolean;
  /** Stored clusters rewritten in place / inserted / deleted by the run (lib/complaints/coverage.ts). */
  updated?: number;
  inserted?: number;
  deleted?: number;
  /** Stored clusters the run didn't fully cover (other platforms, untagged signals, cap): left as they were. */
  preserved?: number;
  /** Clusters from the run that matched a preserved cluster, so weren't written. */
  skipped?: number;
};

/** One complaint-mining run (T08): queued by an editor, run by the worker with the AI layer. */
export const complaintRuns = pgTable(
  "complaint_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    requestedBy: text("requested_by").references(() => users.id, { onDelete: "set null" }),
    status: text("status").$type<"queued" | "running" | "ok" | "error">().notNull().default("queued"),
    filter: jsonb("filter").$type<ComplaintRunFilter>().notNull(),
    stats: jsonb("stats").$type<ComplaintRunStats>().notNull().default({}),
    /** Safe, redacted message for the UI. */
    error: text("error"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("complaint_runs_workspace_created_idx").on(t.workspaceId, t.createdAt),
    check("complaint_runs_status", sql`${t.status} in ('queued', 'running', 'ok', 'error')`),
  ],
);

export type FormatWeeklyScore = {
  week: string;
  score: number;
  growth?: number | null;
  perf?: number;
  n?: number;
  scored?: number;
};

export const formats = pgTable(
  "formats",
  {
    id: id(),
    /** Null = shared format library entry (T24); otherwise workspace-owned. */
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: platformEnum("platform").notNull(),
    formatType: formatTypeEnum("format_type").notNull().default("other"),
    structure: text("structure").notNull().default(""),
    hookPattern: text("hook_pattern").notNull().default(""),
    sound: text("sound"),
    exampleSignalIds: jsonb("example_signal_ids").$type<string[]>().notNull().default([]),
    /** [{week: "2026-W49", score: 1.4, growth: 0.2, perf: 1.1, n: 4, scored: 4}] (lib/radar/scoring.ts) */
    weeklyScores: jsonb("weekly_scores").$type<FormatWeeklyScore[]>().notNull().default([]),
    currentScore: doublePrecision("current_score").notNull().default(0),
    /** Radar clustering key "<platform>:<format_type>:<pattern-slug>" (T09). Null for library entries. */
    clusterKey: text("cluster_key"),
    /** ISO week that current_score refers to (T09). */
    scoredWeek: text("scored_week"),
    /** Rising in scored_week (T09). */
    rising: boolean("rising").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("formats_workspace_score_idx").on(t.workspaceId, t.currentScore),
    uniqueIndex("formats_workspace_cluster_key")
      .on(t.workspaceId, t.clusterKey)
      .where(sql`${t.clusterKey} is not null`),
  ],
);

/**
 * What the format radar's AI extraction found in one short-form signal (T09). One row per analysed
 * signal; `format_id` is the cluster it was assigned to.
 */
export const signalFormats = pgTable(
  "signal_formats",
  {
    signalId: uuid("signal_id")
      .primaryKey()
      .references(() => signals.id, { onDelete: "cascade" }),
    workspaceId: workspaceId(),
    formatId: uuid("format_id").references(() => formats.id, { onDelete: "set null" }),
    /** The opening line or spoken hook. */
    hook: text("hook").notNull().default(""),
    formatType: formatTypeEnum("format_type").notNull().default("other"),
    structure: text("structure").notNull().default(""),
    /** Sound or track, only if the signal names one. */
    sound: text("sound"),
    /** Short reusable pattern label the cluster key is built from. */
    pattern: text("pattern").notNull().default(""),
    /** Generalised hook, e.g. "POV: you finally ___". */
    hookTemplate: text("hook_template").notNull().default(""),
    promptVersion: integer("prompt_version").notNull(),
    extractedAt: timestamp("extracted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signal_formats_workspace_format_idx").on(t.workspaceId, t.formatId)],
);

export const angles = pgTable(
  "angles",
  {
    id: id(),
    workspaceId: workspaceId(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    complaintId: uuid("complaint_id").references(() => complaints.id, { onDelete: "set null" }),
    formatId: uuid("format_id").references(() => formats.id, { onDelete: "set null" }),
    hookIdea: text("hook_idea").notNull(),
    rationale: text("rationale").notNull().default(""),
    rank: integer("rank").notNull().default(0),
    status: angleStatusEnum("status").notNull().default("new"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("angles_workspace_product_idx").on(t.workspaceId, t.productId)],
);

// ---------- content ----------

export type Disclosure = {
  /** Synthetic/AI presenter or voice is used. */
  aiGenerated: boolean;
  /** Visible label text shown on the content, e.g. "AI-generated". */
  aiLabel?: string;
  /** Paid creator or clipper content. */
  paidPartnership: boolean;
  /** e.g. "#ad" */
  paidLabel?: string;
  /** Real source for any testimonial (URL or record id). */
  testimonialSource?: string;
  notes?: string;
};

export type ClaimsCheck = {
  checkedAt: string;
  passed: boolean;
  flags: { code: string; blocking: boolean; reason: string; suggestion?: string }[];
};

export const contentItems = pgTable(
  "content_items",
  {
    id: id(),
    workspaceId: workspaceId(),
    angleId: uuid("angle_id").references(() => angles.id, { onDelete: "set null" }),
    kind: contentKindEnum("kind").notNull(),
    title: text("title").notNull().default(""),
    body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
    variantOf: uuid("variant_of").references((): AnyPgColumn => contentItems.id, { onDelete: "set null" }),
    status: contentStatusEnum("status").notNull().default("draft"),
    disclosure: jsonb("disclosure")
      .$type<Disclosure>()
      .notNull()
      .default({ aiGenerated: false, paidPartnership: false }),
    claimsCheck: jsonb("claims_check").$type<ClaimsCheck | null>(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("content_items_workspace_status_idx").on(t.workspaceId, t.status),
    index("content_items_variant_of_idx").on(t.variantOf),
  ],
);

export const assets = pgTable(
  "assets",
  {
    id: id(),
    workspaceId: workspaceId(),
    contentItemId: uuid("content_item_id").references(() => contentItems.id, { onDelete: "cascade" }),
    kind: assetKindEnum("kind").notNull(),
    url: text("url").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("assets_content_item_idx").on(t.contentItemId)],
);

// ---------- posts and metrics ----------

/** Recorded after a human posts outside the app (SPEC security 1). */
export const posts = pgTable(
  "posts",
  {
    id: id(),
    workspaceId: workspaceId(),
    contentItemId: uuid("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "restrict" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    url: text("url"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("posts_workspace_posted_idx").on(t.workspaceId, t.postedAt),
    uniqueIndex("posts_url_unique").on(t.url).where(sql`${t.url} is not null`),
  ],
);

export const metricSnapshots = pgTable(
  "metric_snapshots",
  {
    id: id(),
    workspaceId: workspaceId(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    views: bigint("views", { mode: "number" }).notNull().default(0),
    likes: integer("likes").notNull().default(0),
    comments: integer("comments").notNull().default(0),
    shares: integer("shares").notNull().default(0),
    saves: integer("saves").notNull().default(0),
    avgWatchS: real("avg_watch_s"),
    source: text("source").notNull().default("manual"),
    createdAt: createdAt(),
  },
  (t) => [
    index("metric_snapshots_post_taken_idx").on(t.postId, t.takenAt),
    check(
      "metric_snapshots_nonnegative",
      sql`${t.views} >= 0 and ${t.likes} >= 0 and ${t.comments} >= 0 and ${t.shares} >= 0 and ${t.saves} >= 0`,
    ),
  ],
);

export const experiments = pgTable(
  "experiments",
  {
    id: id(),
    workspaceId: workspaceId(),
    hypothesis: text("hypothesis").notNull(),
    variantContentIds: jsonb("variant_content_ids").$type<string[]>().notNull().default([]),
    status: experimentStatusEnum("status").notNull().default("running"),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    createdAt: createdAt(),
    concludedAt: timestamp("concluded_at", { withTimezone: true }),
  },
  (t) => [index("experiments_workspace_idx").on(t.workspaceId)],
);

// ---------- amplify: creators, briefs, clippers ----------

export const creators = pgTable(
  "creators",
  {
    id: id(),
    workspaceId: workspaceId(),
    handle: text("handle").notNull(),
    platform: platformEnum("platform").notNull(),
    niche: text("niche").notNull().default(""),
    audienceSize: integer("audience_size"),
    rateCents: integer("rate_cents"),
    currency: currency(),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    unique("creators_workspace_platform_handle").on(t.workspaceId, t.platform, t.handle),
    check("creators_rate_nonnegative", sql`${t.rateCents} is null or ${t.rateCents} >= 0`),
  ],
);

export const creatorBriefs = pgTable(
  "creator_briefs",
  {
    id: id(),
    workspaceId: workspaceId(),
    creatorId: uuid("creator_id").references(() => creators.id, { onDelete: "set null" }),
    formatId: uuid("format_id").references(() => formats.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
    /** Required paid-partnership disclosure text; cannot be empty (SPEC security 4). */
    disclosureText: text("disclosure_text").notNull().default("#ad"),
    deadline: timestamp("deadline", { withTimezone: true }),
    status: briefStatusEnum("status").notNull().default("draft"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("creator_briefs_disclosure_required", sql`length(trim(${t.disclosureText})) > 0`)],
);

export const clipCampaigns = pgTable(
  "clip_campaigns",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    sourceContentItemId: uuid("source_content_item_id").references(() => contentItems.id, { onDelete: "set null" }),
    ratePer1kViewsCents: integer("rate_per_1k_views_cents").notNull(),
    capCents: integer("cap_cents").notNull(),
    currency: currency(),
    rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
    disclosureText: text("disclosure_text").notNull().default("#ad"),
    status: campaignStatusEnum("status").notNull().default("draft"),
    createdAt: createdAt(),
  },
  (t) => [
    check("clip_campaigns_rate_nonnegative", sql`${t.ratePer1kViewsCents} >= 0`),
    check("clip_campaigns_cap_nonnegative", sql`${t.capCents} >= 0`),
    check("clip_campaigns_disclosure_required", sql`length(trim(${t.disclosureText})) > 0`),
  ],
);

export const clipSubmissions = pgTable(
  "clip_submissions",
  {
    id: id(),
    workspaceId: workspaceId(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => clipCampaigns.id, { onDelete: "cascade" }),
    clipperHandle: text("clipper_handle").notNull(),
    platform: platformEnum("platform").notNull(),
    postUrl: text("post_url").notNull(),
    views: bigint("views", { mode: "number" }).notNull().default(0),
    status: submissionStatusEnum("status").notNull().default("pending"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("clip_submissions_campaign_url").on(t.campaignId, t.postUrl),
    check("clip_submissions_views_nonnegative", sql`${t.views} >= 0`),
  ],
);

/** Ledger only. No code sends money (SPEC security 5). Rows are append-only by convention. */
export const payoutLedger = pgTable(
  "payout_ledger",
  {
    id: id(),
    workspaceId: workspaceId(),
    payeeHandle: text("payee_handle").notNull(),
    creatorId: uuid("creator_id").references(() => creators.id, { onDelete: "restrict" }),
    clipSubmissionId: uuid("clip_submission_id").references(() => clipSubmissions.id, { onDelete: "restrict" }),
    kind: ledgerEntryKindEnum("kind").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: currency(),
    memo: text("memo").notNull().default(""),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("payout_ledger_workspace_idx").on(t.workspaceId, t.createdAt)],
);

// ---------- conversation finder ----------

export const threads = pgTable(
  "threads",
  {
    id: id(),
    workspaceId: workspaceId(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    signalId: uuid("signal_id").references(() => signals.id, { onDelete: "set null" }),
    platform: platformEnum("platform").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull().default(""),
    intentScore: real("intent_score").notNull().default(0),
    draftReply: text("draft_reply").notNull().default(""),
    status: threadStatusEnum("status").notNull().default("new"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("threads_workspace_url").on(t.workspaceId, t.url)],
);

// ---------- measurement ----------

export const trackingLinks = pgTable(
  "tracking_links",
  {
    id: id(),
    workspaceId: workspaceId(),
    slug: text("slug").notNull().unique(),
    destinationUrl: text("destination_url").notNull(),
    utm: jsonb("utm").$type<Record<string, string>>().notNull().default({}),
    postId: uuid("post_id").references(() => posts.id, { onDelete: "set null" }),
    creatorId: uuid("creator_id").references(() => creators.id, { onDelete: "set null" }),
    clipCampaignId: uuid("clip_campaign_id").references(() => clipCampaigns.id, { onDelete: "set null" }),
    clicks: integer("clicks").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [check("tracking_links_slug_format", sql`${t.slug} ~ '^[A-Za-z0-9_-]{3,64}$'`)],
);

export const promoCodes = pgTable(
  "promo_codes",
  {
    id: id(),
    workspaceId: workspaceId(),
    code: text("code").notNull(),
    postId: uuid("post_id").references(() => posts.id, { onDelete: "set null" }),
    creatorId: uuid("creator_id").references(() => creators.id, { onDelete: "set null" }),
    clipCampaignId: uuid("clip_campaign_id").references(() => clipCampaigns.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [unique("promo_codes_workspace_code").on(t.workspaceId, t.code)],
);

export const conversions = pgTable(
  "conversions",
  {
    id: id(),
    workspaceId: workspaceId(),
    event: conversionEventEnum("event").notNull(),
    /** Idempotency key from the webhook sender (SPEC security 7). */
    idempotencyKey: text("idempotency_key").notNull(),
    trackingLinkId: uuid("tracking_link_id").references(() => trackingLinks.id, { onDelete: "set null" }),
    promoCodeId: uuid("promo_code_id").references(() => promoCodes.id, { onDelete: "set null" }),
    valueCents: integer("value_cents").notNull().default(0),
    currency: currency(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique("conversions_workspace_idempotency").on(t.workspaceId, t.idempotencyKey),
    check("conversions_value_nonnegative", sql`${t.valueCents} >= 0`),
    index("conversions_workspace_occurred_idx").on(t.workspaceId, t.occurredAt),
  ],
);

// ---------- AI usage and audit ----------

export const aiCalls = pgTable(
  "ai_calls",
  {
    id: id(),
    workspaceId: workspaceId(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptName: text("prompt_name").notNull(),
    promptVersion: integer("prompt_version").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Estimated cost in integer micro-USD (1e-6 USD): per-call costs are fractions of a cent. */
    estCostMicroUsd: bigint("est_cost_micro_usd", { mode: "number" }).notNull().default(0),
    status: aiCallStatusEnum("status").notNull().default("ok"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [
    index("ai_calls_workspace_created_idx").on(t.workspaceId, t.createdAt),
    check("ai_calls_nonnegative", sql`${t.inputTokens} >= 0 and ${t.outputTokens} >= 0 and ${t.estCostMicroUsd} >= 0`),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_workspace_created_idx").on(t.workspaceId, t.createdAt)],
);
