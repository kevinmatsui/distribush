import { describe, expect, it, vi } from "vitest";
import { isJobName, jobNames, runJob } from "@/lib/jobs/registry";

describe("job registry", () => {
  it("declares the heartbeat job", () => {
    expect(jobNames).toContain("system.heartbeat");
    expect(isJobName("system.heartbeat")).toBe(true);
    expect(isJobName("nope")).toBe(false);
    expect(isJobName("toString")).toBe(false);
  });

  it("runs a job with a valid payload", async () => {
    const log = vi.fn();
    await runJob("system.heartbeat", { at: "2026-01-01T00:00:00.000Z" }, { log });
    expect(log).toHaveBeenCalledWith("heartbeat", { at: "2026-01-01T00:00:00.000Z" });
  });

  it("rejects an invalid payload without running the handler", async () => {
    const log = vi.fn();
    await expect(runJob("system.heartbeat", { at: "yesterday" }, { log })).rejects.toThrow(/Invalid payload/);
    expect(log).not.toHaveBeenCalled();
  });

  it("rejects unknown jobs", async () => {
    await expect(runJob("unknown.job", {}, { log: vi.fn() })).rejects.toThrow(/Unknown job/);
  });
});
