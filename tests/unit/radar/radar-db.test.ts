import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../../helpers/auth";

/**
 * T09 against real Postgres: extraction with the mock AI provider, clustering, weekly scores, the run and
 * weekly jobs, the pg-boss schedule, and Radar service authz. No live AI call is possible here: the AI
 * layer forces the mock provider under Vitest, and every client below is built with a MockProvider.
 */
const emails = {
  owner: uniqueEmail("t09-owner"),
  editor: uniqueEmail("t09-editor"),
  viewer: uniqueEmail("t09-viewer"),
  other: uniqueEmail("t09-other"),
  outsider: uniqueEmail("t09-outsider"),
};
process.env.ALLOWED_EMAILS = [emails.owner, emails.editor, emails.viewer, emails.other].join(",");

const NOW = new Date("2026-12-08T12:00:00Z"); // last complete week: 2026-W49 (Nov 30 - Dec 6)
const W47 = new Date("2026-11-18T10:00:00Z");
const W48 = new Date("2026-11-25T10:00:00Z");
const W49 = new Date("2026-12-02T10:00:00Z");
const W50 = new Date("2026-12-08T09:00:00Z");

type SignalSeed = { key: string; platform?: "tiktok" | "instagram" | "reddit"; text: string; at: Date; author?: string; metrics?: Record<string, number> };

describe.runIf(!!process.env.DATABASE_URL)("format radar (T09)", async () => {
  const { runRadar, RADAR_WEEKS } = await import("@/lib/radar/run");
  const radarJobs = await import("@/lib/radar/jobs");
  const svc = await import("@/lib/radar/service");
  const { createAiClient, MockProvider, MOCK_MODEL } = await import("@/lib/ai");
  const { mockExtractFormats } = await import("@/lib/ai/providers/mock-extract-formats");
  const { runJob } = await import("@/lib/jobs/registry");
  const { enqueue, getBoss, registerSchedules, stopBoss } = await import("@/lib/jobs/boss");
  const { sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  type Ws = Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let A: Ws, B: Ws, Empty: Ws;
  const tokens = {} as Record<keyof typeof emails, string>;
  let cookieName: string;
  const as = (who: keyof typeof emails) => ({ cookies: cookieJar(cookieName, tokens[who]) });
  const anon = { cookies: cookieJar("nope", undefined) };
  const ids = new Map<string, string>();

  const aiFor = (provider = new MockProvider(), capMicroUsd = 1_000_000_000) =>
    createAiClient({ provider, config: { provider: "mock", model: MOCK_MODEL, monthlyCapMicroUsd: capMicroUsd }, retry: { maxAttempts: 1 } });

  async function seed(workspaceId: string, rows: SignalSeed[]) {
    const inserted = await db
      .insert(schema.signals)
      .values(
        rows.map((r) => ({
          workspaceId,
          platform: r.platform ?? "tiktok",
          url: `https://www.tiktok.com/@fake/video/${r.key}-${workspaceId.slice(0, 8)}`,
          author: r.author ?? null,
          text: r.text,
          metrics: r.metrics ?? {},
          postedAt: r.at,
        })),
      )
      .returning({ id: schema.signals.id, url: schema.signals.url });
    rows.forEach((r, i) => ids.set(`${workspaceId}:${r.key}`, inserted[i]!.id));
  }
  const sid = (ws: Ws, key: string) => ids.get(`${ws.ws.id}:${key}`)!;
  const formatsOf = (workspaceId: string) => db.select().from(schema.formats).where(eq(schema.formats.workspaceId, workspaceId));
  const byKey = async (workspaceId: string) => new Map((await formatsOf(workspaceId)).map((f) => [f.clusterKey, f]));

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);
    const users = Object.fromEntries(
      await Promise.all(Object.entries(emails).map(async ([k, e]) => [k, await fx.user(e)] as const)),
    ) as unknown as Record<keyof typeof emails, { id: string }>;
    A = await fx.workspace("T09 A");
    B = await fx.workspace("T09 B");
    await fx.member(A.ws.id, users.owner.id, "owner");
    await fx.member(A.ws.id, users.editor.id, "editor");
    await fx.member(A.ws.id, users.viewer.id, "viewer");
    await fx.member(A.ws.id, users.outsider.id, "owner");
    await fx.member(B.ws.id, users.other.id, "owner");
    Empty = await fx.workspace("T09 empty");
    await fx.member(Empty.ws.id, users.other.id, "owner");
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tokens[k] = await fx.session(users[k].id);

    await seed(A.ws.id, [
      // An account with a steady talking-head habit in W47 (also gives the platform a baseline).
      ...[1, 2, 3].map((n) => ({ key: `talk${n}`, text: `Just talking about my day ${n}`, at: W47, author: "steady", metrics: { views: 1000, likes: 40 } })),
      // POV: 1 post in W48, 3 in W49 (one far above baseline, one naming a sound).
      { key: "pov48", text: "POV: you finally send invoices on time", at: W48, author: "a", metrics: { views: 1000, likes: 40 } },
      { key: "pov49a", text: "POV: your client pays the same day\n♬ original sound - lofi", at: W49, author: "b", metrics: { views: 20_000, likes: 900 } },
      { key: "pov49b", text: "POV: you stopped chasing payments", at: W49, author: "c", metrics: { views: 3000, likes: 100 } },
      { key: "pov49c", text: "pov: late fees are automatic now", at: W49, author: "a", metrics: { views: 1000 } },
      // Tutorial: 2 posts in W48, 1 in W49 at baseline -> cooling.
      { key: "tut48a", text: "How to send an invoice in 3 steps", at: W48, author: "d", metrics: { views: 1000, likes: 40 } },
      { key: "tut48b", text: "Tutorial: set up reminders", at: W48, author: "e", metrics: { views: 1000, likes: 40 } },
      { key: "tut49", text: "How to chase a late payment politely", at: W49, author: "d", metrics: { views: 1000, likes: 40 } },
      // Same POV pattern on Instagram is a separate format.
      { key: "ig49", platform: "instagram", text: "POV: invoices that send themselves", at: W49, metrics: { views: 500 } },
      // Not short-form: never analysed.
      { key: "reddit49", platform: "reddit", text: "POV: I hate invoicing", at: W49, metrics: { likes: 5 } },
      // No text: counts toward baselines, not analysed.
      { key: "notext", text: "", at: W49, metrics: { views: 10 } },
      // After the target week: out of the window.
      { key: "future", text: "POV: next week", at: W50, metrics: { views: 1 } },
    ]);
    await seed(B.ws.id, [{ key: "b-pov", text: "POV: workspace B only", at: W49, metrics: { views: 10 } }]);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await client?.end({ timeout: 5 });
    await stopBoss();
    await closeDb();
  });

  describe("runRadar", () => {
    let provider: InstanceType<typeof MockProvider>;
    let first: Awaited<ReturnType<typeof runRadar>>;

    beforeAll(async () => {
      provider = new MockProvider();
      first = await runRadar(A.ws.id, {}, { ai: aiFor(provider), now: () => NOW });
    });

    it("analyses only short-form signals with text inside the window, in batches", () => {
      expect(first).toMatchObject({ week: "2026-W49", analysed: 11, pending: 0, warnings: [] });
      expect(first.signals).toBe(12); // incl. the text-less one; excl. reddit and W50
      expect(provider.calls).toHaveLength(2); // 11 posts, 10 per call
      expect(provider.calls.every((c) => c.promptName === "extract-formats")).toBe(true);
      const sent = provider.calls.map((c) => c.messages[0]!.content).join("\n");
      expect(sent).not.toContain("I hate invoicing");
      expect(sent).not.toContain("next week");
    });

    it("logs every call to ai_calls under the workspace", async () => {
      const calls = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, A.ws.id));
      expect(calls.map((c) => [c.promptName, c.promptVersion, c.status])).toEqual([
        ["extract-formats", 1, "ok"],
        ["extract-formats", 1, "ok"],
      ]);
    });

    it("stores hook, format type, structure and sound per signal", async () => {
      const [row] = await db.select().from(schema.signalFormats).where(eq(schema.signalFormats.signalId, sid(A, "pov49a")));
      expect(row).toMatchObject({
        workspaceId: A.ws.id,
        hook: "POV: your client pays the same day",
        formatType: "pov",
        sound: "original sound - lofi",
        pattern: "pov discovery reveal",
        promptVersion: 1,
      });
      expect(row!.structure).not.toBe("");
      const none = await db.select().from(schema.signalFormats).where(inArray(schema.signalFormats.signalId, [sid(A, "reddit49"), sid(A, "notext"), sid(A, "future")]));
      expect(none).toEqual([]);
    });

    it("clusters signals into formats per platform, type and pattern", async () => {
      const f = await byKey(A.ws.id);
      expect([...f.keys()].sort()).toEqual([
        "instagram:pov:pov-discovery-reveal",
        "tiktok:pov:pov-discovery-reveal",
        "tiktok:talking_head:talking-head-story",
        "tiktok:tutorial:quick-how-to",
      ]);
      const pov = f.get("tiktok:pov:pov-discovery-reveal")!;
      expect(pov).toMatchObject({ platform: "tiktok", formatType: "pov", name: "Pov discovery reveal", sound: "original sound - lofi" });
      const members = await db.select().from(schema.signalFormats).where(eq(schema.signalFormats.formatId, pov.id));
      expect(members).toHaveLength(4);
    });

    it("scores weekly with growth and marks rising formats", async () => {
      const f = await byKey(A.ws.id);
      const pov = f.get("tiktok:pov:pov-discovery-reveal")!;
      expect(pov.scoredWeek).toBe("2026-W49");
      expect(pov.weeklyScores.map((w) => [w.week, w.n])).toEqual([
        ["2026-W48", 1],
        ["2026-W49", 3],
      ]);
      const cur = pov.weeklyScores[1]!;
      expect(cur.growth).toBeGreaterThan(1); // 3x the posts, better performance
      expect(cur.perf).toBeGreaterThan(1);
      expect(pov.currentScore).toBe(cur.score);
      expect(pov.rising).toBe(true);
      expect(pov.exampleSignalIds[0]).toBe(sid(A, "pov49a")); // best relative performance first
      expect(pov.exampleSignalIds).toHaveLength(4);

      const tut = f.get("tiktok:tutorial:quick-how-to")!;
      expect(tut.weeklyScores.at(-1)).toMatchObject({ week: "2026-W49", n: 1 });
      expect(tut.weeklyScores.at(-1)!.growth).toBeLessThan(0);
      expect(tut.rising).toBe(false);

      const talk = f.get("tiktok:talking_head:talking-head-story")!;
      expect(talk.weeklyScores.map((w) => w.week)).toEqual(["2026-W47"]);
      expect(talk.currentScore).toBe(0);
      expect(talk.rising).toBe(false);
      expect(first.rising).toBe(2); // tiktok POV + new instagram POV at baseline
      expect(first.formats).toBe(4);
    });

    it("is idempotent: a second run makes no AI calls and keeps the scores", async () => {
      const before = await formatsOf(A.ws.id);
      const again = new MockProvider();
      const second = await runRadar(A.ws.id, { week: "2026-W49" }, { ai: aiFor(again), now: () => NOW });
      expect(again.calls).toHaveLength(0);
      expect(second).toMatchObject({ analysed: 0, pending: 0, formats: 4, rising: 2 });
      const after = await formatsOf(A.ws.id);
      const pick = (rows: typeof before) =>
        rows.map((r) => [r.id, r.currentScore, r.weeklyScores, r.rising, r.exampleSignalIds]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
      expect(pick(after)).toEqual(pick(before));
    });

    it("keeps older weekly entries outside the window and reuses known pattern labels", async () => {
      const pov = (await byKey(A.ws.id)).get("tiktok:pov:pov-discovery-reveal")!;
      await db
        .update(schema.formats)
        .set({ weeklyScores: [{ week: "2026-W30", score: 9, growth: null }, ...pov.weeklyScores] })
        .where(eq(schema.formats.id, pov.id));
      await seed(A.ws.id, [{ key: "pov49d", text: "POV: one more", at: W49, metrics: { views: 1000 } }]);
      const p = new MockProvider();
      await runRadar(A.ws.id, {}, { ai: aiFor(p), now: () => NOW });
      expect(p.calls).toHaveLength(1);
      expect(p.calls[0]!.messages[0]!.content).toContain('"pov discovery reveal"');
      const after = (await byKey(A.ws.id)).get("tiktok:pov:pov-discovery-reveal")!;
      expect(after.weeklyScores.map((w) => w.week)).toEqual(["2026-W30", "2026-W48", "2026-W49"]);
      expect(after.weeklyScores.at(-1)!.n).toBe(4);
      expect(RADAR_WEEKS).toBe(8);
    });

    it("keeps workspaces apart", async () => {
      await runRadar(B.ws.id, {}, { ai: aiFor(), now: () => NOW });
      const a = await formatsOf(A.ws.id);
      const b = await formatsOf(B.ws.id);
      expect(b).toHaveLength(1);
      expect(a.map((f) => f.id)).not.toContain(b[0]!.id);
      expect(b[0]!.exampleSignalIds).toEqual([sid(B, "b-pov")]);
    });
  });

  describe("AI failures don't break the run", () => {
    it("stops at the cost cap, logs the blocked call and still scores", async () => {
      const C = await fx.workspace("T09 cap");
      await seed(C.ws.id, [{ key: "c1", text: "POV: capped", at: W49, metrics: { views: 1 } }]);
      const p = new MockProvider();
      const r = await runRadar(C.ws.id, {}, { ai: aiFor(p, 0), now: () => NOW });
      expect(p.calls).toHaveLength(0);
      expect(r).toMatchObject({ analysed: 0, pending: 1, formats: 0 });
      expect(r.warnings).toEqual(["The monthly AI cost cap was reached; remaining signals wait for the next run."]);
      const calls = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, C.ws.id));
      expect(calls.map((c) => c.status)).toEqual(["blocked_by_cap"]);
    });

    it("skips a batch with unusable output and continues with the next", async () => {
      const D = await fx.workspace("T09 bad output");
      await seed(D.ws.id, Array.from({ length: 12 }, (_, i) => ({ key: `d${i}`, text: `POV: number ${i}`, at: W49, metrics: { views: i } })));
      let n = 0;
      const p = new MockProvider({ responses: { "extract-formats": (req) => (++n <= 2 ? "not json" : mockExtractFormats(req)) } });
      const r = await runRadar(D.ws.id, {}, { ai: aiFor(p), now: () => NOW });
      expect(p.calls).toHaveLength(3); // batch 1: attempt + one retry; batch 2: ok
      expect(r).toMatchObject({ analysed: 2, pending: 10, formats: 1 });
      expect(r.warnings).toEqual(["The AI returned an unusable answer for one batch; it is retried next run."]);
    });

    it("stops after a provider failure", async () => {
      const E = await fx.workspace("T09 provider down");
      await seed(E.ws.id, Array.from({ length: 12 }, (_, i) => ({ key: `e${i}`, text: `POV ${i}`, at: W49 })));
      const p = new MockProvider({ fail: Object.assign(new Error("boom"), { status: 500 }) });
      const r = await runRadar(E.ws.id, {}, { ai: aiFor(p), now: () => NOW });
      expect(p.calls).toHaveLength(1);
      expect(r).toMatchObject({ analysed: 0, pending: 12 });
      expect(r.warnings).toEqual(["The AI provider failed; remaining signals wait for the next run."]);
    });

    it("analyses at most maxExtract signals per run, newest first", async () => {
      const F = await fx.workspace("T09 limit");
      await seed(F.ws.id, [
        { key: "old", text: "POV old", at: W48 },
        { key: "mid", text: "POV mid", at: new Date("2026-12-01T00:00:00Z") },
        { key: "new", text: "POV new", at: W49 },
      ]);
      const r = await runRadar(F.ws.id, {}, { ai: aiFor(), now: () => NOW, maxExtract: 2 });
      expect(r).toMatchObject({ analysed: 2, pending: 1 });
      expect(r.warnings).toEqual(["1 signal(s) are over this run's analysis limit of 2; they are analysed next run."]);
      const done = await db.select().from(schema.signalFormats).where(eq(schema.signalFormats.workspaceId, F.ws.id));
      expect(done.map((d) => d.signalId).sort()).toEqual([sid(F, "mid"), sid(F, "new")].sort());
    });
  });

  describe("jobs and schedule", () => {
    it("radar.run validates its payload", async () => {
      const log = vi.fn();
      await expect(runJob("radar.run", { workspaceId: "nope" }, { log })).rejects.toThrow(/Invalid payload/);
      await expect(runJob("radar.run", { workspaceId: crypto.randomUUID(), week: "2025-W53" }, { log })).rejects.toThrow(/Invalid payload/);
      await expect(runJob("radar.run", { workspaceId: crypto.randomUUID(), extra: 1 }, { log })).rejects.toThrow(/Invalid payload/);
      expect(log).not.toHaveBeenCalled();
    });

    it("radar.run ignores a deleted workspace", async () => {
      const log = vi.fn();
      await runJob("radar.run", { workspaceId: crypto.randomUUID() }, { log });
      expect(log).toHaveBeenCalledWith("workspace not found (deleted?)", expect.anything());
    });

    it("radar.run (mock provider under test) records the outcome in the audit log", async () => {
      await runJob("radar.run", { workspaceId: B.ws.id, week: "2026-W49" }, { log: () => {} });
      const [entry] = await db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.workspaceId, B.ws.id), eq(schema.auditLog.action, "radar.ran")));
      expect(entry!.data).toMatchObject({ week: "2026-W49", formats: 1, analysed: 0 });
    });

    it("an unexpected failure is audited with a safe message and rethrown for pg-boss", async () => {
      const failing = { generateStructured: vi.fn(async () => Promise.reject(new Error("db password=hunter2"))) };
      const G = await fx.workspace("T09 crash");
      await seed(G.ws.id, [{ key: "g", text: "POV crash", at: W49 }]);
      const err = await radarJobs.runRadarJob({ workspaceId: G.ws.id }, () => {}, { ai: failing, now: () => NOW }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe("The radar run failed unexpectedly. Check the worker log.");
      const [entry] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, G.ws.id), eq(schema.auditLog.action, "radar.failed")));
      expect(entry!.data).toEqual({ error: "The radar run failed unexpectedly. Check the worker log." });
    });

    it("the weekly job queues one run per workspace with short-form signals, for the week that ended", async () => {
      const H = await fx.workspace("T09 reddit only");
      await seed(H.ws.id, [{ key: "h", platform: "reddit", text: "hi", at: W49 }]);
      const send = vi.fn(async () => "job");
      const r = await radarJobs.runRadarWeeklyJob(() => {}, { send, now: () => NOW });
      const sent = send.mock.calls.map((c) => (c as unknown as [{ workspaceId: string; week: string }])[0]);
      expect(sent.every((p) => p.week === "2026-W49")).toBe(true);
      const wsIds = sent.map((p) => p.workspaceId);
      expect(wsIds).toContain(A.ws.id);
      expect(wsIds).toContain(B.ws.id);
      expect(wsIds).not.toContain(H.ws.id);
      expect(r.queued).toBe(sent.length);
    });

    it("the worker registers the weekly schedule with pg-boss (UTC)", async () => {
      const boss = await getBoss();
      await registerSchedules(boss);
      await registerSchedules(boss); // idempotent
      const schedules = (await boss.getSchedules()).filter((s) => s.name === "radar.weekly");
      expect(schedules).toHaveLength(1);
      expect(schedules[0]).toMatchObject({ cron: "0 6 * * 1", timezone: "UTC" });
      await boss.unschedule("radar.weekly");
    });
  });

  describe("service", () => {
    const noEnqueue = vi.fn(async () => "job-id");

    it("401s anonymous and non-allowlisted users, 404s non-members", async () => {
      for (const o of [anon, as("outsider")]) {
        await expect(svc.getRadar(A.ws.id, o)).rejects.toMatchObject({ status: 401 });
        await expect(svc.requestRadarRun(A.ws.id, { ...o, enqueue: noEnqueue })).rejects.toMatchObject({ status: 401 });
      }
      await expect(svc.getRadar(A.ws.id, as("other"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.requestRadarRun(A.ws.id, { ...as("other"), enqueue: noEnqueue })).rejects.toMatchObject({ status: 404 });
      await expect(svc.getRadar("not a ref!", as("owner"))).rejects.toMatchObject({ status: 404 });
    });

    it("viewers can read the radar but not run it", async () => {
      await expect(svc.requestRadarRun(A.ws.id, { ...as("viewer"), enqueue: noEnqueue })).rejects.toMatchObject({ status: 403 });
      expect(noEnqueue).not.toHaveBeenCalled();
      const r = await svc.getRadar(A.ws.id, as("viewer"));
      expect(r.role).toBe("viewer");
      expect(r.week).toBe("2026-W49");
      expect(r.rising.map((f) => f.name)).toEqual(expect.arrayContaining(["Pov discovery reveal"]));
      const pov = r.rising.find((f) => f.platform === "tiktok")!;
      expect(r.rising[0]!.id).toBe(pov.id); // highest score first
      expect(pov.current).toMatchObject({ week: "2026-W49", n: 4 });
      expect(pov.examples[0]).toMatchObject({ id: sid(A, "pov49a"), hook: "POV: your client pays the same day", author: "b" });
      expect(r.cooling.map((f) => f.formatType)).toEqual(["tutorial"]);
      // Talking head had no posts in W49: not listed. Workspace B's format never shows here.
      expect([...r.rising, ...r.cooling].map((f) => f.formatType)).not.toContain("talking_head");
      expect(r.stats).toEqual({ shortFormSignals: 14, analysed: 12 });
    });

    it("an empty workspace has no week and no formats", async () => {
      const e = await svc.getRadar(Empty.ws.id, as("other"));
      expect(e).toMatchObject({ week: null, rising: [], cooling: [], lastRun: null, stats: { shortFormSignals: 0, analysed: 0 } });
    });

    it("editors queue one run per workspace (stately queue + singleton key), audited", async () => {
      const first = await svc.requestRadarRun(A.ws.id, { ...as("editor"), enqueue });
      const second = await svc.requestRadarRun(A.ws.id, { ...as("owner"), enqueue });
      expect(first).toMatchObject({ ok: true, data: { jobId: expect.any(String) } });
      expect(second).toEqual({ ok: true, data: { jobId: null } });
      const r = await svc.getRadar(A.ws.id, as("owner"));
      expect(r.lastRun).toMatchObject({ status: "queued" });

      // Run it as the worker would; the result is newer than the request.
      const boss = await getBoss();
      const jobs = await boss.fetch<{ workspaceId: string }>("radar.run", { batchSize: 10 });
      const mine = jobs.filter((j) => j.data.workspaceId === A.ws.id);
      expect(mine).toHaveLength(1);
      for (const j of jobs) {
        await runJob("radar.run", j.data, { log: () => {} });
        await boss.complete("radar.run", j.id);
      }
      // The job scores the last complete week by the real clock, so only the outcome type is asserted.
      const after = await svc.getRadar(A.ws.id, as("owner"));
      expect(after.lastRun).toMatchObject({ status: "ok" });
    });
  });
});
