import type { z } from "zod";
import type { platformEnum, sourceAdapterEnum } from "@/lib/db/schema";

/**
 * Source adapters (SPEC "Data sources"). Data enters only through official APIs, owner-configured
 * licensed providers or files the owner imports (SPEC security 2). Adapters only READ: there is no
 * posting, commenting or voting code here (SPEC security 1).
 */

export type Platform = (typeof platformEnum.enumValues)[number];
export type SourceAdapterId = (typeof sourceAdapterEnum.enumValues)[number];

/** Engagement numbers we keep on a signal. Every value is a non-negative integer. */
export type SignalMetrics = Partial<Record<"views" | "likes" | "shares" | "comments", number>>;

/** One normalized post/thread/review, before it is stored in `signals`. */
export type SignalDraft = {
  platform: Platform;
  /** Canonical http(s) URL (see canonicalUrl); the dedupe key within a workspace. */
  url: string;
  author?: string | null;
  text: string;
  metrics: SignalMetrics;
  postedAt?: Date | null;
  /** Product or competitor the signal is about (review imports, T08). */
  subject?: string | null;
  /** Review star rating, 0..5 (review imports, T08). */
  rating?: number | null;
};

/** Minimal fetch signature so tests can inject a fixture-backed fetch. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type AdapterDeps = {
  /** Required. In tests this must be a fixture fetch (see lib/sources/http.ts guard). */
  fetch: FetchLike;
  /** Credentials, read from env by the caller. Never stored in `sources.config`. */
  credentials: Record<string, string | undefined>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string, extra?: Record<string, unknown>) => void;
};

export type FetchResult = {
  signals: SignalDraft[];
  /** Non-fatal notes for the run log (e.g. a skipped item). Never contains secrets or raw bodies. */
  warnings: string[];
  requests: number;
};

/** An official-API adapter: owner-configured, run as a background job. */
export type ApiSourceAdapter<C = unknown> = {
  kind: "api";
  id: Extract<SourceAdapterId, "reddit_api" | "youtube_api">;
  label: string;
  platform: Platform;
  /** Env var names that must be set for the adapter to run (values are never exposed). */
  requiredEnv: readonly string[];
  configSchema: z.ZodType<C, z.ZodTypeDef, unknown>;
  fetchSignals(config: C, deps: AdapterDeps): Promise<FetchResult>;
};

/** A table of string cells parsed from an imported file. */
export type ImportTable = { columns: string[]; rows: Record<string, string>[] };

/** A file-import adapter: parses an owner-supplied file into a table for column mapping. */
export type FileSourceAdapter = {
  kind: "file";
  id: Extract<SourceAdapterId, "csv_import" | "json_import">;
  label: string;
  parse(content: string): ImportTable;
};

export type SourceAdapter = ApiSourceAdapter<unknown> | FileSourceAdapter;
