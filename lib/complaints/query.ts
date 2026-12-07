import { z } from "zod";
import { SIGNAL_PLATFORMS } from "@/lib/sources/fields";
import { COMPLAINT_SORTS, type ComplaintSort, SUBJECT_MAX } from "./fields";

/**
 * Sort and filter for the complaints page, read from URL search params. Invalid values fall back to the
 * defaults instead of erroring (it's a GET form and links get edited by hand).
 */
export type ComplaintQuery = {
  sort: ComplaintSort;
  subject: string | null;
  platform: (typeof SIGNAL_PLATFORMS)[number] | null;
  q: string | null;
  minFrequency: number | null;
};

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const blank = (v: unknown) => {
  const f = first(v);
  return typeof f === "string" && f.trim() ? f.trim() : undefined;
};

const fields = {
  sort: z.enum(COMPLAINT_SORTS),
  subject: z.string().max(SUBJECT_MAX),
  platform: z.enum(SIGNAL_PLATFORMS),
  q: z.string().max(100),
  minFrequency: z.coerce.number().int().min(1).max(100_000),
};

export function parseComplaintQuery(params: Record<string, string | string[] | undefined> = {}): ComplaintQuery {
  const pick = <K extends keyof typeof fields>(key: K, raw: unknown): z.infer<(typeof fields)[K]> | null => {
    const v = blank(raw);
    if (v === undefined) return null;
    const r = fields[key].safeParse(v);
    return r.success ? (r.data as z.infer<(typeof fields)[K]>) : null;
  };
  return {
    sort: pick("sort", params.sort) ?? "score",
    subject: pick("subject", params.subject),
    platform: pick("platform", params.platform),
    q: pick("q", params.q),
    minFrequency: pick("minFrequency", params.min),
  };
}

/** Escape LIKE wildcards in user search text. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
