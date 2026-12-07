import { describe, expect, it, vi } from "vitest";
import { isJobName, runJob } from "@/lib/jobs/registry";
import { safeErrorMessage } from "@/lib/sources/jobs";
import { SourceApiError } from "@/lib/sources/http";
import { describeSourceConfig } from "@/lib/sources/summary";

describe("ingestion jobs (registry)", () => {
  it("registers the fetch and import jobs", () => {
    expect(isJobName("sources.fetch")).toBe(true);
    expect(isJobName("sources.import")).toBe(true);
  });

  it("rejects invalid payloads before touching the DB", async () => {
    const log = vi.fn();
    await expect(runJob("sources.fetch", { workspaceId: "nope", sourceId: "x" }, { log })).rejects.toThrow(/Invalid payload/);
    await expect(
      runJob("sources.fetch", { workspaceId: crypto.randomUUID(), sourceId: crypto.randomUUID(), extra: 1 }, { log }),
    ).rejects.toThrow(/Invalid payload/);
    await expect(
      runJob("sources.import", { workspaceId: crypto.randomUUID(), sourceId: crypto.randomUUID(), format: "xml", content: "", mapping: {} }, { log }),
    ).rejects.toThrow(/Invalid payload/);
    expect(log).not.toHaveBeenCalled();
  });

  it("stores only safe error messages", () => {
    expect(safeErrorMessage(new SourceApiError("Reddit API returned HTTP 500.", 500, true))).toBe("Reddit API returned HTTP 500.");
    expect(safeErrorMessage(new Error("password=hunter2 at db:5432"))).toBe("Unexpected error while ingesting. Check the worker log.");
  });
});

describe("describeSourceConfig", () => {
  it("summarizes each adapter's config", () => {
    expect(describeSourceConfig("reddit_api", { subreddits: ["freelance"], keywords: ["invoice"] })).toBe('Search "invoice" in r/freelance');
    expect(describeSourceConfig("reddit_api", { subreddits: ["freelance"], keywords: [] })).toBe("Newest posts in r/freelance");
    expect(describeSourceConfig("reddit_api", { keywords: ["invoice"] })).toBe('Search "invoice" in all of Reddit');
    expect(describeSourceConfig("youtube_api", { queries: ["a b"], shortsOnly: true, order: "date" })).toBe('Search "a b" (short videos, by date)');
    expect(describeSourceConfig("csv_import", { rows: 7, validRows: 4 })).toBe("Imported file: 4 of 7 row(s) valid");
    expect(describeSourceConfig("csv_import", { kind: "reviews", subject: "Fakeflow", rows: 7, validRows: 5 })).toBe(
      "Imported reviews about Fakeflow: 5 of 7 row(s) valid",
    );
  });
});
