import { describe, expect, it } from "vitest";
import {
  applyMapping,
  columnMappingSchema,
  detectFormat,
  guessMapping,
  IMPORT_MAX_BYTES,
  ImportParseError,
  parseCsv,
  parseCsvRecords,
  parseImport,
  parseJson,
} from "@/lib/sources/import";
import { platformEnum } from "@/lib/db/schema";
import { SIGNAL_PLATFORM_LABELS, SIGNAL_PLATFORMS } from "@/lib/sources/fields";
import { canonicalUrl, cleanText, normalizePlatform, parseCount, parseDate } from "@/lib/sources/normalize";
import { readFixture } from "../../helpers/fixture-fetch";

const NOW = new Date("2026-12-07T12:00:00Z");

describe("client-safe fields", () => {
  it("SIGNAL_PLATFORMS matches the platform enum, with a label each", () => {
    expect([...SIGNAL_PLATFORMS]).toEqual(platformEnum.enumValues);
    expect(Object.keys(SIGNAL_PLATFORM_LABELS)).toEqual([...SIGNAL_PLATFORMS]);
  });
});

describe("canonicalUrl (dedupe key)", () => {
  it("normalizes host, fragment, tracking params, trailing slash and param order", () => {
    expect(canonicalUrl(" HTTPS://WWW.TikTok.com/@a/video/1/?utm_source=x&b=2&a=1#c ")).toBe("https://www.tiktok.com/@a/video/1?a=1&b=2");
    expect(canonicalUrl("https://example.com/")).toBe("https://example.com/");
    expect(canonicalUrl("http://example.com:80/x")).toBe("http://example.com/x");
    expect(canonicalUrl("https://example.com/Case/Path")).toBe("https://example.com/Case/Path");
  });

  it("rejects non-http(s), credentials, relative and oversized URLs", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.com/a", "/relative", "not a url", "", "https://u:p@x.com/"]) {
      expect(canonicalUrl(bad)).toBeNull();
    }
    expect(canonicalUrl(`https://x.com/${"a".repeat(2100)}`)).toBeNull();
  });
});

describe("value parsing", () => {
  it("parses counts with separators and K/M/B suffixes", () => {
    expect(parseCount("1234")).toBe(1234);
    expect(parseCount("1,234")).toBe(1234);
    expect(parseCount(" 1 234 ")).toBe(1234);
    expect(parseCount("1.2K")).toBe(1200);
    expect(parseCount("3.4m")).toBe(3_400_000);
    expect(parseCount("2B")).toBe(2_000_000_000);
    expect(parseCount("")).toBeNull();
    expect(parseCount("-5")).toBeNaN();
    expect(parseCount("12.5")).toBeNaN();
    expect(parseCount("lots")).toBeNaN();
  });

  it("parses ISO dates and unix seconds/millis, rejecting nonsense and far-future dates", () => {
    expect(parseDate("2026-11-01T10:00:00Z", NOW)?.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    expect(parseDate("2026-11-03", NOW)?.toISOString()).toBe("2026-11-03T00:00:00.000Z");
    expect(parseDate("1762300800", NOW)?.toISOString()).toBe("2025-11-05T00:00:00.000Z");
    expect(parseDate("1762300800000", NOW)?.toISOString()).toBe("2025-11-05T00:00:00.000Z");
    expect(parseDate("", NOW)).toBeNull();
    expect(Number.isNaN(parseDate("yesterday-ish", NOW)!.getTime())).toBe(true);
    expect(Number.isNaN(parseDate("2031-01-01", NOW)!.getTime())).toBe(true);
    expect(Number.isNaN(parseDate("1999-12-31", NOW)!.getTime())).toBe(true);
  });

  it("maps platform names to the enum", () => {
    expect(normalizePlatform("TikTok")).toBe("tiktok");
    expect(normalizePlatform("YouTube Shorts")).toBe("youtube");
    expect(normalizePlatform("Google Play")).toBe("play_store");
    expect(normalizePlatform("app_store")).toBe("app_store");
    expect(normalizePlatform("Twitter")).toBe("x");
    expect(normalizePlatform("Myspace")).toBeNull();
    expect(normalizePlatform("  ")).toBeNull();
  });

  it("cleans text: control chars, CRLF, cap", () => {
    expect(cleanText("a\u0000b\r\nc\u0007 ")).toBe("ab\nc");
    expect(cleanText("x".repeat(20), 5)).toBe("xxxxx");
    // An emoji at the cut point is dropped whole, never left as half a surrogate pair.
    expect(cleanText(`xxxx${"\u{1F600}"}yy`, 5)).toBe("xxxx");
  });
});

describe("CSV parsing", () => {
  it("handles quotes, escaped quotes, embedded newlines/commas, CRLF and a BOM", () => {
    const recs = parseCsvRecords('﻿a,b,c\r\n1,"x, ""y""",3\r\n"multi\nline",,\r\n\r\n');
    expect(recs).toEqual([
      ["a", "b", "c"],
      ["1", 'x, "y"', "3"],
      ["multi\nline", "", ""],
    ]);
  });

  it("sniffs semicolon and tab delimiters", () => {
    expect(parseCsv("url;views\nhttps://x.com/1;5\n").rows).toEqual([{ url: "https://x.com/1", views: "5" }]);
    expect(parseCsv("url\tviews\nhttps://x.com/1\t5").rows).toEqual([{ url: "https://x.com/1", views: "5" }]);
  });

  it("names blank and duplicate headers and pads short rows", () => {
    const t = parseCsv("url,,url\nhttps://x.com\n");
    expect(t.columns).toEqual(["url", "column_2", "url_2"]);
    expect(t.rows[0]).toEqual({ url: "https://x.com", column_2: "", url_2: "" });
  });

  it("rejects unbalanced quotes, empty files and oversize files", () => {
    expect(() => parseCsv('a\n"open')).toThrow(ImportParseError);
    expect(() => parseCsv("")).toThrow(/empty/);
    expect(() => parseImport("csv", `url\n${"x".repeat(IMPORT_MAX_BYTES)}`)).toThrow(/larger than/);
  });
});

describe("JSON parsing", () => {
  it("accepts an array or a wrapper object and flattens nested fields", () => {
    const t = parseJson(readFixture("import-sample.json"));
    expect(t.columns).toEqual(["network", "link", "review", "stats.likes", "date", "reviewer"]);
    expect(t.rows[1]!["stats.likes"]).toBe("11");
    expect(parseJson('[{"url":"https://x.com","tags":["a","b"],"n":null}]').rows[0]).toEqual({
      url: "https://x.com",
      tags: '["a","b"]',
      n: "",
    });
  });

  it("rejects invalid JSON and non-object items", () => {
    expect(() => parseJson("{nope")).toThrow(/valid JSON/);
    expect(() => parseJson('"str"')).toThrow(/array of objects/);
    expect(() => parseJson("[1,2]")).toThrow(/not an object/);
    expect(() => parseJson("[]")).toThrow(/no items/);
  });

  it("detects the format from the file name or content", () => {
    expect(detectFormat("x.JSON", "")).toBe("json");
    expect(detectFormat("x.csv", "[")).toBe("csv");
    expect(detectFormat("upload", '  [{"a":1}]')).toBe("json");
    expect(detectFormat("upload", "a,b")).toBe("csv");
  });
});

describe("column mapping", () => {
  const csv = parseCsv(readFixture("import-sample.csv"));

  it("guesses a mapping from common header names", () => {
    const m = guessMapping(csv.columns);
    expect(m.columns).toEqual({
      platform: "Platform",
      url: "Post URL",
      text: "Caption",
      views: "Views",
      likes: "Likes",
      shares: "Shares",
      comments: null,
      author: "Creator",
      posted_at: "Posted At",
    });
    expect(guessMapping(["network", "link", "review", "stats.likes", "date", "reviewer"]).columns).toMatchObject({
      platform: "network",
      url: "link",
      text: "review",
      likes: "stats.likes",
      posted_at: "date",
      author: "reviewer",
    });
  });

  it("requires a URL column", () => {
    expect(columnMappingSchema.safeParse({ columns: { text: "Caption" } }).success).toBe(false);
  });

  it("maps rows to signals, reports bad rows and merges duplicate URLs (last wins)", () => {
    const r = applyMapping(csv, guessMapping(csv.columns), NOW);
    expect(r.totalRows).toBe(7);
    expect(r.errors).toEqual([
      { row: 4, field: "platform", message: 'Unknown platform "Myspace"' },
      { row: 5, field: "url", message: "Not an http(s) URL" },
      { row: 7, field: "views", message: '"lots" isn\'t a count' },
    ]);
    expect(r.validRows).toBe(4);
    expect(r.duplicateRows).toBe(1);
    expect(r.signals).toHaveLength(3);
    const tiktok = r.signals.find((s) => s.platform === "tiktok")!;
    expect(tiktok).toEqual({
      platform: "tiktok",
      url: "https://www.tiktok.com/@fakecreator/video/7000000000000000001",
      author: "@fakecreator",
      text: "Duplicate of row 1 (updated)",
      metrics: { views: 1_300_000, likes: 85_000, shares: 1300 },
      postedAt: new Date("2026-11-01T10:00:00Z"),
    });
    const ig = r.signals.find((s) => s.platform === "instagram")!;
    expect(ig.text).toBe("Slideshow: 5 signs a client won't pay\n(multi-line caption)");
    const yt = r.signals.find((s) => s.platform === "youtube")!;
    expect(yt.metrics).toEqual({ views: 9100, likes: 640 });
    expect(yt.author).toBeNull();
  });

  it("uses the default platform when no platform column is mapped", () => {
    const t = parseJson(readFixture("import-sample.json"));
    const m = guessMapping(t.columns);
    const r = applyMapping(t, { ...m, columns: { ...m.columns, platform: null }, defaultPlatform: "trustpilot" }, NOW);
    expect(r.signals.map((s) => s.platform)).toEqual(["trustpilot", "trustpilot"]);
    expect(r.signals[1]!.metrics).toEqual({ likes: 11 });
  });

  it("rejects a mapping that names a column the file doesn't have", () => {
    expect(() => applyMapping(csv, { columns: { url: "nope" } }, NOW)).toThrow(/isn't in the file/);
  });
});

describe("column names that collide with Object.prototype", () => {
  // Rows are keyed by header text from an untrusted file; prototype keys must be plain columns.
  const csvText = [
    "__proto__,toString,constructor,url,hasOwnProperty",
    "proto cell,str cell,ctor cell,https://example.com/a,own cell",
    "p2,,,https://example.com/b,",
  ].join("\n");

  it("CSV keeps __proto__/toString/constructor as ordinary columns", () => {
    const t = parseCsv(csvText);
    expect(t.columns).toEqual(["__proto__", "toString", "constructor", "url", "hasOwnProperty"]);
    expect(Object.keys(t.rows[0]!)).toEqual(t.columns);
    expect(t.rows[0]!["__proto__"]).toBe("proto cell");
    expect(t.rows[0]!.toString).toBe("str cell");
    expect(t.rows[1]!.constructor).toBe("");
    // No row inherits anything: a missing cell can't resolve to an Object.prototype method.
    expect(Object.getPrototypeOf(t.rows[0]!)).toBeNull();
  });

  it("JSON keeps __proto__ keys as data and missing keys don't fall through to the prototype", () => {
    const t = parseJson('[{"__proto__":"x","url":"https://example.com/a"},{"url":"https://example.com/b","toString":"y"}]');
    expect(t.columns).toEqual(["__proto__", "url", "toString"]);
    expect(t.rows[0]!["__proto__"]).toBe("x");
    expect(Object.hasOwn(t.rows[0]!, "toString")).toBe(false);
    expect(Object.getPrototypeOf(t.rows[0]!)).toBeNull();
  });

  it("maps prototype-named columns without throwing", () => {
    const t = parseCsv(csvText);
    const r = applyMapping(t, { columns: { url: "url", text: "toString", author: "__proto__", platform: null } }, NOW);
    expect(r.errors).toEqual([]);
    expect(r.signals.map((s) => [s.text, s.author])).toEqual([
      ["str cell", "proto cell"],
      ["", "p2"],
    ]);
  });

  it("a mapped column missing from a JSON row reads as blank, not as an inherited method", () => {
    const t = parseJson('[{"url":"https://example.com/a","constructor":"c"},{"url":"https://example.com/b"}]');
    const r = applyMapping(t, { columns: { url: "url", text: "constructor" } }, NOW);
    expect(r.errors).toEqual([]);
    expect(r.signals.map((s) => s.text)).toEqual(["c", ""]);
  });

  it("also works on tables built outside the parsers (plain objects)", () => {
    const r = applyMapping(
      { columns: ["url", "toString"], rows: [{ url: "https://example.com/a" }] },
      { columns: { url: "url", text: "toString" } },
      NOW,
    );
    expect(r.signals[0]!.text).toBe("");
  });
});
