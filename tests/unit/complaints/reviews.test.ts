import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyReviewMapping,
  guessReviewMapping,
  isSyntheticReviewUrl,
  parseRating,
  reviewMappingSchema,
  syntheticReviewUrl,
} from "@/lib/complaints/reviews";
import { parseCsv } from "@/lib/sources/import";

const fixture = (name: string) => readFileSync(path.join(__dirname, "..", "..", "fixtures", "complaints", name), "utf8");
const NOW = new Date("2026-12-01T00:00:00Z");

describe("review mapping guess", () => {
  it("recognises an App Store export (no subject column, no URLs)", () => {
    const t = parseCsv(fixture("appstore-fakeflow.csv"));
    const m = guessReviewMapping(t.columns, "appstore-fakeflow.csv");
    expect(m.platform).toBe("app_store");
    expect(m.columns).toMatchObject({ text: "Review", title: "Title", rating: "Rating", author: "Author", posted_at: "Date", url: null, subject: null });
  });

  it("recognises a Trustpilot export", () => {
    const t = parseCsv(fixture("trustpilot-billbot.csv"));
    const m = guessReviewMapping(t.columns, "reviews.csv");
    expect(m.platform).toBe("trustpilot");
    expect(m.columns).toMatchObject({
      text: "Review Content",
      title: "Review Title",
      rating: "Review Stars",
      author: "Consumer Name",
      posted_at: "Review Created (UTC)",
      url: "Review URL",
      review_id: "Review Id",
    });
  });

  it("recognises a G2 export with a product column and a dislikes column", () => {
    const t = parseCsv(fixture("g2-export.csv"));
    const m = guessReviewMapping(t.columns, "export.csv");
    expect(m.platform).toBe("g2");
    expect(m.columns).toMatchObject({
      text: null,
      title: "Title",
      cons: "What do you dislike?",
      rating: "Star Rating",
      subject: "Product",
      posted_at: "Submitted At",
      review_id: "Review ID",
    });
  });
});

describe("parseRating", () => {
  it.each([
    ["4", 4],
    ["4.5", 4.5],
    ["4,5", 4.5],
    ["4/5", 4],
    ["8/10", 4],
    ["3 stars", 3],
    ["1 star", 1],
    ["★★★☆☆", 3],
    ["0", 0],
  ])("%s -> %s", (raw, want) => expect(parseRating(raw)).toBe(want));

  it("blank is null; junk and out-of-scale values are NaN", () => {
    expect(parseRating("  ")).toBeNull();
    for (const bad of ["seven", "6", "11/10", "-1", "4/0", "★★★★★★"]) expect(parseRating(bad)).toBeNaN();
  });
});

describe("applyReviewMapping", () => {
  const appstore = parseCsv(fixture("appstore-fakeflow.csv"));
  const guess = guessReviewMapping(appstore.columns, "appstore-fakeflow.csv");

  it("requires a subject (form default or column) and a text column", () => {
    expect(reviewMappingSchema.safeParse(guess).success).toBe(false);
    const noText = { ...guess, subject: "Fakeflow", columns: { ...guess.columns, text: null, title: null, cons: null } };
    expect(reviewMappingSchema.safeParse(noText).error?.issues[0]?.message).toBe("Choose the review text column");
    expect(reviewMappingSchema.safeParse({ ...guess, subject: "Fakeflow" }).success).toBe(true);
  });

  it("maps reviews with subject, rating and title + text; skips bad rows with reasons", () => {
    const r = applyReviewMapping(appstore, { ...guess, subject: "Fakeflow" }, NOW);
    expect(r.totalRows).toBe(7);
    expect(r.validRows).toBe(5);
    expect(r.errors).toEqual([
      { row: 6, field: "text", message: "Missing review text" },
      { row: 7, field: "rating", message: '"seven" isn\'t a star rating' },
    ]);
    const first = r.signals[0]!;
    expect(first).toMatchObject({
      platform: "app_store",
      subject: "Fakeflow",
      rating: 1,
      author: "fake_user_1",
      text: "Crashes constantly\nThe app crashes every time I open an invoice. Unusable!",
      metrics: {},
    });
    expect(first.postedAt?.toISOString()).toBe("2026-11-02T00:00:00.000Z");
    // No URL column: a stable synthetic key on the reserved .invalid TLD.
    expect(first.url).toMatch(/^https:\/\/reviews\.invalid\/app_store\/[0-9a-f]{32}$/);
    expect(isSyntheticReviewUrl(first.url)).toBe(true);
    expect(applyReviewMapping(appstore, { ...guess, subject: "Fakeflow" }, NOW).signals[0]!.url).toBe(first.url);
  });

  it("uses real review URLs when present and review ids for the key otherwise", () => {
    const t = parseCsv(fixture("trustpilot-billbot.csv"));
    const r = applyReviewMapping(t, { ...guessReviewMapping(t.columns, "x.csv"), subject: "Billbot" }, NOW);
    expect(r.validRows).toBe(3);
    expect(r.signals[0]!.url).toBe("https://www.trustpilot.com/reviews/fake0000000000000001");
    expect(isSyntheticReviewUrl(r.signals[0]!.url)).toBe(false);
    expect(r.signals[1]!.url).toBe(syntheticReviewUrl("trustpilot", { subject: "Billbot", reviewId: "tp-fake-0002", text: "ignored" }));
    // The key depends on the subject: the same review id for another product is a different review.
    expect(syntheticReviewUrl("trustpilot", { subject: "Other", reviewId: "tp-fake-0002", text: "" })).not.toBe(r.signals[1]!.url);
  });

  it("takes the subject per row from a column, falling back to the form's subject", () => {
    const t = parseCsv(fixture("g2-export.csv"));
    const g = guessReviewMapping(t.columns, "g2.csv");
    const withoutDefault = applyReviewMapping(t, g, NOW);
    expect(withoutDefault.signals.map((s) => s.subject)).toEqual(["Fakeflow", "Billbot"]);
    expect(withoutDefault.errors).toEqual([{ row: 3, field: "subject", message: "Missing product / competitor" }]);
    expect(withoutDefault.signals[0]!.text).toBe("Good but pricey\nDislikes: Pricing per seat is steep for small teams");
    expect(withoutDefault.signals[0]!.rating).toBe(3.5);

    const withDefault = applyReviewMapping(t, { ...g, subject: "Unknown product" }, NOW);
    expect(withDefault.signals.map((s) => s.subject)).toEqual(["Fakeflow", "Billbot", "Unknown product"]);
  });

  it("merges duplicate reviews in one file and rejects bad URLs and unknown columns", () => {
    const t = parseCsv("id,text,url\n1,Too slow,\n1,Too slow (edited),\n2,Bad link,javascript:alert(1)\n");
    const r = applyReviewMapping(t, { columns: { text: "text", review_id: "id", url: "url" }, platform: "other", subject: "X" }, NOW);
    expect(r.validRows).toBe(2);
    expect(r.duplicateRows).toBe(1);
    expect(r.signals).toHaveLength(1);
    expect(r.signals[0]!.text).toBe("Too slow (edited)");
    expect(r.errors).toEqual([{ row: 3, field: "url", message: "Not an http(s) URL" }]);
    expect(() => applyReviewMapping(t, { columns: { text: "nope" }, platform: "other", subject: "X" }, NOW)).toThrow(/isn't in the file/);
  });

  it("treats __proto__ / toString columns as plain data", () => {
    const t = parseCsv("__proto__,toString\nhello there,4\n");
    const r = applyReviewMapping(t, { columns: { text: "__proto__", rating: "toString" }, platform: "other", subject: "X" }, NOW);
    expect(r.signals[0]).toMatchObject({ text: "hello there", rating: 4 });
  });
});
