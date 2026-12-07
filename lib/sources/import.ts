import { z } from "zod";
import { FIELD_LABELS, IMPORT_MAX_BYTES, MAPPABLE_FIELDS, type MappableField, SIGNAL_PLATFORMS } from "./fields";
import { AUTHOR_MAX, canonicalUrl, cleanText, normalizePlatform, parseCount, parseDate } from "./normalize";
import type { FileSourceAdapter, ImportTable, Platform, SignalDraft, SignalMetrics } from "./types";

/**
 * CSV / JSON import (owner-supplied files, SPEC security 2). Parsing produces a table of string cells;
 * a column mapping turns rows into SignalDrafts. Bad rows are reported, never silently guessed.
 */

export const IMPORT_MAX_ROWS = 10_000;
export const IMPORT_MAX_COLUMNS = 100;
const CELL_MAX = 20_000;
const JSON_MAX_DEPTH = 3;

export { FIELD_LABELS, IMPORT_MAX_BYTES, MAPPABLE_FIELDS, type MappableField };

export class ImportParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportParseError";
  }
}

export type ImportFormat = "csv" | "json";

/**
 * Rows are keyed by column names from an untrusted file, so they have no prototype: a "__proto__"
 * column is an ordinary key and a "toString" or "constructor" column can't resolve to an inherited
 * method. Read cells with cellOf(), which only returns own properties.
 */
function newRow(): Record<string, string> {
  return Object.create(null) as Record<string, string>;
}

/** A row's own cell for a column, or "" (never an inherited Object.prototype member). */
export function cellOf(row: Record<string, string>, column: string): string {
  if (!Object.hasOwn(row, column)) return "";
  const v = row[column];
  return typeof v === "string" ? v : "";
}

// ---------------------------------------------------------------- CSV

/** Pick the delimiter (comma, semicolon or tab) that occurs most in the header line, outside quotes. */
function sniffDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch as keyof typeof counts]++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]!;
  return n > 0 ? best : ",";
}

/** RFC 4180 CSV: quoted fields, "" escapes, embedded newlines, CRLF/LF, optional BOM. */
export function parseCsvRecords(input: string, delimiter = sniffDelimiter(input)): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let quotedField = false;
  let i = 0;

  const endField = () => {
    if (field.length > CELL_MAX) throw new ImportParseError(`A cell is longer than ${CELL_MAX} characters.`);
    record.push(field);
    field = "";
    quotedField = false;
  };
  const endRecord = () => {
    endField();
    // Skip blank lines (a single empty unquoted field).
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
    if (records.length > IMPORT_MAX_ROWS + 1) {
      throw new ImportParseError(`Too many rows (max ${IMPORT_MAX_ROWS.toLocaleString("en-US")}).`);
    }
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "" && !quotedField) {
      inQuotes = true;
      quotedField = true;
      i++;
    } else if (ch === delimiter) {
      endField();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endRecord();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (inQuotes) throw new ImportParseError("The file ends inside a quoted field (unbalanced quotes).");
  if (field !== "" || record.length > 0) endRecord();
  return records;
}

function uniqueColumns(header: string[]): string[] {
  const seen = new Map<string, number>();
  return header.map((raw, idx) => {
    const base = raw.trim() || `column_${idx + 1}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}_${n + 1}`;
  });
}

export function parseCsv(content: string): ImportTable {
  const records = parseCsvRecords(content);
  if (records.length === 0) throw new ImportParseError("The file is empty.");
  const columns = uniqueColumns(records[0]!);
  if (columns.length > IMPORT_MAX_COLUMNS) throw new ImportParseError(`Too many columns (max ${IMPORT_MAX_COLUMNS}).`);
  const rows = records.slice(1).map((rec) => {
    const row = newRow();
    columns.forEach((c, idx) => (row[c] = rec[idx] ?? ""));
    return row;
  });
  return { columns, rows };
}

// ---------------------------------------------------------------- JSON

function flatten(value: unknown, prefix: string, out: Record<string, string>, depth: number) {
  if (value === null || value === undefined) {
    if (prefix) out[prefix] = "";
    return;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const s = String(value);
    if (s.length > CELL_MAX) throw new ImportParseError(`A value is longer than ${CELL_MAX} characters.`);
    out[prefix] = s;
    return;
  }
  if (typeof value === "object" && !Array.isArray(value) && depth < JSON_MAX_DEPTH) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    }
    return;
  }
  // Arrays and too-deep objects are kept as compact JSON text.
  const s = JSON.stringify(value);
  out[prefix] = s.length > CELL_MAX ? s.slice(0, CELL_MAX) : s;
}

/**
 * JSON import: an array of objects, or an object with exactly one array-of-objects property
 * (e.g. `{ "items": [...] }`). Nested objects become dotted columns (`stats.views`).
 */
export function parseJson(content: string): ImportTable {
  let data: unknown;
  try {
    data = JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
  } catch {
    throw new ImportParseError("The file isn't valid JSON.");
  }
  if (!Array.isArray(data) && data && typeof data === "object") {
    const arrays = Object.values(data as Record<string, unknown>).filter(Array.isArray);
    if (arrays.length === 1) data = arrays[0];
  }
  if (!Array.isArray(data)) {
    throw new ImportParseError("Expected a JSON array of objects (or an object with one array of objects).");
  }
  if (data.length > IMPORT_MAX_ROWS) {
    throw new ImportParseError(`Too many rows (max ${IMPORT_MAX_ROWS.toLocaleString("en-US")}).`);
  }
  const columns: string[] = [];
  const seen = new Set<string>();
  const rows = data.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ImportParseError(`Item ${idx + 1} is not an object.`);
    }
    const row = newRow();
    flatten(item, "", row, 0);
    for (const k of Object.keys(row)) {
      if (!seen.has(k)) {
        seen.add(k);
        columns.push(k);
        if (columns.length > IMPORT_MAX_COLUMNS) {
          throw new ImportParseError(`Too many columns (max ${IMPORT_MAX_COLUMNS}).`);
        }
      }
    }
    return row;
  });
  if (rows.length === 0) throw new ImportParseError("The file has no items.");
  return { columns, rows };
}

export const csvImportAdapter: FileSourceAdapter = { kind: "file", id: "csv_import", label: "CSV file", parse: parseCsv };
export const jsonImportAdapter: FileSourceAdapter = { kind: "file", id: "json_import", label: "JSON file", parse: parseJson };

export function parseImport(format: ImportFormat, content: string): ImportTable {
  if (new TextEncoder().encode(content).length > IMPORT_MAX_BYTES) {
    throw new ImportParseError(`The file is larger than ${IMPORT_MAX_BYTES / 1024 / 1024} MB.`);
  }
  return (format === "csv" ? csvImportAdapter : jsonImportAdapter).parse(content);
}

/** Guess the format from a file name, falling back to sniffing the first character. */
export function detectFormat(fileName: string, content: string): ImportFormat {
  if (/\.json$/i.test(fileName)) return "json";
  if (/\.(csv|tsv|txt)$/i.test(fileName)) return "csv";
  const first = content.replace(/^﻿/, "").trimStart()[0];
  return first === "[" || first === "{" ? "json" : "csv";
}

// ---------------------------------------------------------------- mapping

const columnName = z.string().trim().min(1).max(200);

export const columnMappingSchema = z
  .object({
    columns: z
      .object(Object.fromEntries(MAPPABLE_FIELDS.map((f) => [f, columnName.nullish()])) as Record<
        MappableField,
        z.ZodOptional<z.ZodNullable<typeof columnName>>
      >)
      .strict(),
    /** Used when no platform column is mapped, or the cell is blank. */
    defaultPlatform: z.enum(SIGNAL_PLATFORMS).default("other"),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (!m.columns.url) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["columns", "url"], message: "Choose the URL column" });
  });
export type ColumnMapping = z.infer<typeof columnMappingSchema>;
export type ColumnMappingInput = z.input<typeof columnMappingSchema>;

const GUESSES: Record<MappableField, RegExp> = {
  platform: /^(platform|network|site|source|channel_type|app)$/i,
  url: /^(url|link|permalink|post_?url|video_?url|href|review_?url|web_?url)$/i,
  text: /^(text|body|content|caption|title|review|review_?text|comment|description|message|selftext)$/i,
  views: /^(views?|view_?count|plays?|play_?count|impressions)$/i,
  likes: /^(likes?|like_?count|upvotes?|score|hearts?|reactions?)$/i,
  shares: /^(shares?|share_?count|reposts?|retweets?)$/i,
  comments: /^(comments?|comment_?count|num_?comments|replies|reply_?count)$/i,
  author: /^(author|user(name)?|handle|creator|channel|reviewer|by)$/i,
  posted_at: /^(posted_?at|created(_?at)?|created_?utc|date|published(_?at)?|timestamp|time|review_?date)$/i,
};

/** Suggest a mapping from column names (last dotted segment, case-insensitive). Each column used once. */
export function guessMapping(columns: string[]): ColumnMapping {
  const used = new Set<string>();
  const out = {} as ColumnMapping["columns"];
  for (const field of MAPPABLE_FIELDS) {
    const match = columns.find((c) => !used.has(c) && GUESSES[field].test(c.split(".").pop()!.trim().replace(/[\s-]+/g, "_")));
    if (match) {
      used.add(match);
      out[field] = match;
    } else {
      out[field] = null;
    }
  }
  return { columns: out, defaultPlatform: "other" };
}

export type RowError = { row: number; field: MappableField; message: string };

export type MappedImport = {
  signals: SignalDraft[];
  errors: RowError[];
  /** Rows that produced a signal. Duplicate URLs inside the file are merged (last row wins). */
  validRows: number;
  duplicateRows: number;
  totalRows: number;
};

const METRIC_FIELDS = ["views", "likes", "shares", "comments"] as const satisfies readonly (MappableField & keyof SignalMetrics)[];

/**
 * Apply a column mapping. Row numbers in errors are 1-based data rows (the CSV header is not counted).
 * A row is skipped (with an error) if its URL is missing/invalid, its platform is unknown, or a mapped
 * number or date doesn't parse. Mapped columns that don't exist in the table are an error up front.
 */
export function applyMapping(table: ImportTable, mappingInput: ColumnMappingInput, now: Date = new Date()): MappedImport {
  const mapping = columnMappingSchema.parse(mappingInput);
  const known = new Set(table.columns);
  for (const f of MAPPABLE_FIELDS) {
    const col = mapping.columns[f];
    if (col && !known.has(col)) throw new ImportParseError(`Column "${col}" (mapped to ${FIELD_LABELS[f]}) isn't in the file.`);
  }
  const cell = (row: Record<string, string>, f: MappableField) => {
    const col = mapping.columns[f];
    return col ? cellOf(row, col) : "";
  };

  const errors: RowError[] = [];
  const byUrl = new Map<string, SignalDraft>();
  let validRows = 0;

  table.rows.forEach((row, idx) => {
    const rowNo = idx + 1;
    const fail = (field: MappableField, message: string) => errors.push({ row: rowNo, field, message });

    const url = canonicalUrl(cell(row, "url"));
    if (!url) return fail("url", cell(row, "url").trim() ? "Not an http(s) URL" : "Missing URL");

    let platform: Platform = mapping.defaultPlatform;
    const rawPlatform = cell(row, "platform").trim();
    if (rawPlatform) {
      const p = normalizePlatform(rawPlatform);
      if (!p) return fail("platform", `Unknown platform "${rawPlatform.slice(0, 40)}"`);
      platform = p;
    }

    const metrics: SignalMetrics = {};
    for (const f of METRIC_FIELDS) {
      const n = parseCount(cell(row, f));
      if (n === null) continue;
      if (Number.isNaN(n)) return fail(f, `"${cell(row, f).trim().slice(0, 20)}" isn't a count`);
      metrics[f] = n;
    }

    let postedAt: Date | null = null;
    const rawDate = cell(row, "posted_at");
    if (rawDate.trim()) {
      const d = parseDate(rawDate, now);
      if (!d || Number.isNaN(d.getTime())) return fail("posted_at", `"${rawDate.trim().slice(0, 40)}" isn't a valid date`);
      postedAt = d;
    }

    const author = cleanText(cell(row, "author"), AUTHOR_MAX) || null;
    validRows++;
    byUrl.set(url, { platform, url, author, text: cleanText(cell(row, "text")), metrics, postedAt });
  });

  return {
    signals: [...byUrl.values()],
    errors,
    validRows,
    duplicateRows: validRows - byUrl.size,
    totalRows: table.rows.length,
  };
}
