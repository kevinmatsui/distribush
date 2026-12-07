import type { SourceAdapterId } from "./types";

const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** One-line, human description of a source's stored config for the sources list. */
export function describeSourceConfig(adapter: SourceAdapterId, config: Record<string, unknown>): string {
  switch (adapter) {
    case "reddit_api": {
      const subs = list(config.subreddits).map((s) => `r/${s}`);
      const kws = list(config.keywords).map((k) => `"${k}"`);
      const where = subs.length ? subs.join(", ") : "all of Reddit";
      return kws.length ? `Search ${kws.join(", ")} in ${where}` : `Newest posts in ${where}`;
    }
    case "youtube_api": {
      const qs = list(config.queries).map((q) => `"${q}"`);
      const extras = [config.shortsOnly ? "short videos" : null, typeof config.order === "string" ? `by ${config.order}` : null].filter(Boolean);
      return `Search ${qs.join(", ")}${extras.length ? ` (${extras.join(", ")})` : ""}`;
    }
    case "csv_import":
    case "json_import": {
      const rows = typeof config.rows === "number" ? config.rows : null;
      const valid = typeof config.validRows === "number" ? config.validRows : null;
      if (config.kind === "reviews") {
        // Review exports imported from the complaints page (T08).
        const about = typeof config.subject === "string" && config.subject ? ` about ${config.subject}` : "";
        return rows !== null && valid !== null ? `Imported reviews${about}: ${valid} of ${rows} row(s) valid` : `Imported reviews${about}`;
      }
      return rows !== null && valid !== null ? `Imported file: ${valid} of ${rows} row(s) valid` : "Imported file";
    }
  }
}
