import { describe, expect, it } from "vitest";
import { isFullyCovered, planComplaintWrites, type RunCoverage, type StoredCluster } from "@/lib/complaints/coverage";

/**
 * Which stored clusters a mining run may rewrite or delete. A run that didn't re-read all of a cluster's
 * evidence (other platforms, untagged signals behind a subject filter, signals cut by the cap) must leave
 * it alone (review round 1, blocking 1).
 */
const full = (over: Partial<RunCoverage> = {}): RunCoverage => ({
  platforms: null,
  subject: null,
  unreadUntaggedPlatforms: new Set(),
  truncated: false,
  cutSubjects: new Set(),
  cutUntagged: false,
  ...over,
});
const stored = (id: string, subject: string, label: string, platforms: string[]): StoredCluster => ({ id, subject, label, platforms });

const existing = [
  stored("ff-crash", "Fakeflow", "Crashes and bugs", ["app_store"]),
  stored("ff-price", "Fakeflow", "Too expensive for what it does", ["app_store", "g2"]),
  stored("ff-sync", "Fakeflow", "Sync loses data", ["app_store", "reddit"]),
  stored("ff-g2", "Fakeflow", "Slow onboarding", ["g2"]),
  stored("bb-support", "Billbot", "Slow or missing support", ["g2", "reddit"]),
  stored("gen", "General", "Hard to export", ["reddit"]),
];

describe("isFullyCovered", () => {
  it("a full run (all platforms, untagged signals, no cap cut) covers everything with known platforms", () => {
    for (const e of existing) expect(isFullyCovered(e, full())).toBe(true);
    // Pre-T08 rows have no platforms recorded: provenance unknown, never replaced.
    expect(isFullyCovered(stored("old", "Fakeflow", "Old", []), full())).toBe(false);
  });

  it("a platform-filtered run only covers clusters whose platforms it all read", () => {
    const reddit = full({ platforms: new Set(["reddit"]) });
    expect(isFullyCovered(existing[0]!, reddit)).toBe(false);
    expect(isFullyCovered(existing[2]!, reddit)).toBe(false); // app_store + reddit: half read
    expect(isFullyCovered(existing[5]!, reddit)).toBe(true);
  });

  it("a subject-filtered run skips untagged signals, other subjects and General", () => {
    const ff = full({ subject: "fakeflow", unreadUntaggedPlatforms: new Set(["reddit", "tiktok"]) });
    expect(isFullyCovered(existing[0]!, ff)).toBe(true); // App Store only, no untagged App Store signals
    expect(isFullyCovered(existing[2]!, ff)).toBe(false); // may hold untagged Reddit threads the run didn't read
    expect(isFullyCovered(existing[4]!, ff)).toBe(false); // other subject
    expect(isFullyCovered(existing[5]!, full({ subject: "general" }))).toBe(false);
  });

  it("the cap: a cut subject is never covered, and a cut untagged signal uncovers every subject", () => {
    const cut = full({ truncated: true, cutSubjects: new Set(["fakeflow"]) });
    expect(isFullyCovered(existing[0]!, cut)).toBe(false);
    expect(isFullyCovered(existing[4]!, cut)).toBe(true);
    const cutUntagged = full({ truncated: true, cutUntagged: true });
    for (const e of existing) expect(isFullyCovered(e, cutUntagged)).toBe(false);
  });
});

describe("planComplaintWrites", () => {
  const found = (subject: string, label: string) => ({ subject, label });

  it("a reddit-only run attributing one thread to Fakeflow keeps all its App Store / G2 clusters", () => {
    const plan = planComplaintWrites(existing, [found("Fakeflow", "Sync loses data"), found("Fakeflow", "Login loops")], full({ platforms: new Set(["reddit"]) }));
    expect(plan.update).toEqual([]);
    expect(plan.remove).toEqual(["gen"]); // the only cluster fully re-read, and not found again
    expect(plan.insert.map((c) => c.label)).toEqual(["Login loops"]);
    expect(plan.skipped).toBe(1); // "Sync loses data" also has App Store evidence the run didn't read
    expect(plan.preserved).toBe(5);
  });

  it("a full run rewrites matches in place (case-insensitive), inserts new ones and deletes the rest", () => {
    const plan = planComplaintWrites(existing, [found("fakeflow", "CRASHES AND BUGS"), found("Billbot", "Hidden fees")], full());
    expect(plan.update.map((u) => u.id)).toEqual(["ff-crash"]);
    expect(plan.insert.map((c) => c.label)).toEqual(["Hidden fees"]);
    expect(plan.remove.sort()).toEqual(["bb-support", "ff-g2", "ff-price", "ff-sync", "gen"]);
    expect(plan.preserved).toBe(0);
  });

  it("a truncated run with untagged signals cut is purely additive", () => {
    const plan = planComplaintWrites(existing, [found("Fakeflow", "Crashes and bugs"), found("Fakeflow", "New thing")], full({ truncated: true, cutUntagged: true }));
    expect(plan.update).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.insert.map((c) => c.label)).toEqual(["New thing"]);
    expect(plan.preserved).toBe(existing.length);
  });
});
