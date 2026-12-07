import { readFileSync } from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AiConfig } from "@/lib/ai/config";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../../helpers/auth";

/**
 * T08 against real Postgres: authz (401/404/403), review import through the real pg-boss queue, and the
 * mining job with the deterministic mock AI provider (never a live model): clusters per competitor,
 * frequency / intensity / score, short verbatim quotes, re-runs, cost cap and bad model output.
 */
const emails = {
  owner: uniqueEmail("t08-owner"),
  editor: uniqueEmail("t08-editor"),
  viewer: uniqueEmail("t08-viewer"),
  other: uniqueEmail("t08-other"),
  outsider: uniqueEmail("t08-outsider"), // member with a session but NOT allowlisted
};
process.env.ALLOWED_EMAILS = [emails.owner, emails.editor, emails.viewer, emails.other].join(",");

const fixture = (name: string) => readFileSync(path.join(__dirname, "..", "..", "fixtures", "complaints", name), "utf8");

describe.runIf(!!process.env.DATABASE_URL)("complaint miner (T08)", async () => {
  const svc = await import("@/lib/complaints/service");
  const { runMiningJob } = await import("@/lib/complaints/mine");
  const { runReviewImportJob } = await import("@/lib/complaints/jobs");
  const { guessReviewMapping } = await import("@/lib/complaints/reviews");
  const { parseComplaintQuery } = await import("@/lib/complaints/query");
  const { storeSignals } = await import("@/lib/sources/ingest");
  const { parseCsv } = await import("@/lib/sources/import");
  const { runJob } = await import("@/lib/jobs/registry");
  const { getBoss, stopBoss } = await import("@/lib/jobs/boss");
  const { createAiClient, MockProvider } = await import("@/lib/ai");
  const { sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  let A: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let B: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let C: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  const users = {} as Record<keyof typeof emails, { id: string }>;
  const tokens = {} as Record<keyof typeof emails, string>;
  let cookieName: string;
  const as = (who: keyof typeof emails) => ({ cookies: cookieJar(cookieName, tokens[who]) });
  const anon = { cookies: cookieJar("nope", undefined) };
  const noEnqueue = vi.fn(async () => "job-id");
  const log = () => {};

  const appstore = fixture("appstore-fakeflow.csv");
  const appstoreMapping = { ...guessReviewMapping(parseCsv(appstore).columns, "appstore-fakeflow.csv"), subject: "Fakeflow" };
  const aiConfig = (over: Partial<AiConfig> = {}): AiConfig => ({ provider: "mock", model: "mock-model", monthlyCapMicroUsd: 50_000_000, ...over });
  const mockAi = (provider = new MockProvider(), over: Partial<AiConfig> = {}) => ({ provider, ai: createAiClient({ provider, config: aiConfig(over) }) });

  const complaintsOf = (workspaceId: string) =>
    db.select().from(schema.complaints).where(eq(schema.complaints.workspaceId, workspaceId)).orderBy(desc(schema.complaints.score), schema.complaints.clusterLabel);
  const runsOf = (workspaceId: string) =>
    db.select().from(schema.complaintRuns).where(eq(schema.complaintRuns.workspaceId, workspaceId)).orderBy(desc(schema.complaintRuns.createdAt));
  async function queuedRun(workspaceId: string, filter: schema.ComplaintRunFilter = { subject: null, platforms: ["app_store", "reddit", "trustpilot", "g2"] }) {
    const [run] = await db.insert(schema.complaintRuns).values({ workspaceId, requestedBy: users.owner.id, filter }).returning();
    return run!;
  }

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);
    for (const [k, e] of Object.entries(emails) as [keyof typeof emails, string][]) users[k] = await fx.user(e);
    A = await fx.workspace("T08 A");
    B = await fx.workspace("T08 B");
    C = await fx.workspace("T08 C");
    await fx.member(A.ws.id, users.owner.id, "owner");
    await fx.member(A.ws.id, users.editor.id, "editor");
    await fx.member(A.ws.id, users.viewer.id, "viewer");
    await fx.member(A.ws.id, users.outsider.id, "owner");
    await fx.member(B.ws.id, users.other.id, "owner");
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tokens[k] = await fx.session(users[k].id);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await client?.end({ timeout: 5 });
    await stopBoss();
    await closeDb();
  });

  describe("authorization", () => {
    const query = parseComplaintQuery({});
    const calls = {
      overview: (o: object) => svc.getComplaintsOverview(A.ws.id, query, o),
      preview: (o: object) => svc.previewReviewImport(A.ws.id, { fileName: "a.csv", content: appstore }, o),
      start: (o: object) => svc.startReviewImport(A.ws.id, { fileName: "a.csv", content: appstore, mapping: appstoreMapping }, { ...o, enqueue: noEnqueue }),
      mine: (o: object) => svc.startMining(A.ws.id, {}, { ...o, enqueue: noEnqueue }),
    };

    it("401s without a session and for a non-allowlisted member", async () => {
      for (const call of Object.values(calls)) {
        await expect(call(anon)).rejects.toMatchObject({ status: 401 });
        await expect(call(as("outsider"))).rejects.toMatchObject({ status: 401 });
      }
    });

    it("404s for non-members (workspace existence doesn't leak)", async () => {
      for (const call of Object.values(calls)) await expect(call(as("other"))).rejects.toMatchObject({ status: 404 });
    });

    it("lets viewers read complaints but not import or mine", async () => {
      await expect(calls.overview(as("viewer"))).resolves.toMatchObject({ role: "viewer" });
      for (const k of ["preview", "start", "mine"] as const) await expect(calls[k](as("viewer"))).rejects.toMatchObject({ status: 403 });
      expect(noEnqueue).not.toHaveBeenCalled();
      expect(await runsOf(A.ws.id)).toHaveLength(0);
    });
  });

  describe("review import", () => {
    it("previews a guessed mapping and asks for the subject before showing results", async () => {
      const r = await svc.previewReviewImport(A.ws.id, { fileName: "appstore-fakeflow.csv", content: appstore }, as("editor"));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.mapping.platform).toBe("app_store");
      expect(r.data.result).toBeNull();
      expect(r.data.mappingError).toBe("Enter the product or competitor these reviews are about");

      const withSubject = await svc.previewReviewImport(A.ws.id, { fileName: "appstore-fakeflow.csv", content: appstore, mapping: appstoreMapping }, as("editor"));
      expect(withSubject.ok && withSubject.data.result).toMatchObject({ validRows: 5, errorCount: 2, duplicateRows: 0 });
      expect(withSubject.ok && withSubject.data.result!.sample[0]).toMatchObject({ subject: "Fakeflow", rating: 1, hasUrl: false });

      const bad = await svc.previewReviewImport(A.ws.id, { fileName: "x.json", content: "{nope" }, as("editor"));
      expect(bad).toEqual({ ok: false, error: "The file isn't valid JSON." });
    });

    it("queues an import job on the real queue; the job stores reviews with subject and rating, and re-imports dedupe", async () => {
      const started = await svc.startReviewImport(A.ws.id, { fileName: "appstore-fakeflow.csv", content: appstore, mapping: appstoreMapping }, as("editor"));
      expect(started).toMatchObject({ ok: true, data: { validRows: 5, errorCount: 2 } });
      const boss = await getBoss();
      const jobs = await boss.fetch<object>("complaints.import-reviews", { batchSize: 10 });
      expect(jobs).toHaveLength(1);
      await runJob("complaints.import-reviews", jobs[0]!.data, { log });
      await boss.complete("complaints.import-reviews", jobs[0]!.id);

      const stored = await db.select().from(schema.signals).where(eq(schema.signals.workspaceId, A.ws.id));
      expect(stored).toHaveLength(5);
      expect(stored.every((s) => s.subject === "Fakeflow" && s.platform === "app_store")).toBe(true);
      expect(stored.map((s) => s.rating).sort()).toEqual([1, 1, 2, 2, 5]);
      const [source] = await db.select().from(schema.sources).where(eq(schema.sources.workspaceId, A.ws.id));
      expect(source!.config).toMatchObject({ kind: "reviews", subject: "Fakeflow", platform: "app_store" });
      expect(source!.lastRun).toMatchObject({ status: "ok", inserted: 5, updated: 0, skipped: 2 });
      const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "source.import_started")));
      expect(audit[0]!.actorUserId).toBe(users.editor.id);

      // Same file again: updated in place, not duplicated.
      const again = await svc.startReviewImport(A.ws.id, { fileName: "appstore-fakeflow.csv", content: appstore, mapping: appstoreMapping }, as("editor"));
      expect(again.ok).toBe(true);
      const jobs2 = await boss.fetch<object>("complaints.import-reviews", { batchSize: 10 });
      await runJob("complaints.import-reviews", jobs2[0]!.data, { log });
      await boss.complete("complaints.import-reviews", jobs2[0]!.id);
      expect(await db.select().from(schema.signals).where(eq(schema.signals.workspaceId, A.ws.id))).toHaveLength(5);
    });

    it("imports Trustpilot and G2 exports; a cross-workspace job payload is ignored", async () => {
      const tp = fixture("trustpilot-billbot.csv");
      const tpMapping = { ...guessReviewMapping(parseCsv(tp).columns, "trustpilot-billbot.csv"), subject: "Billbot" };
      const r = await svc.startReviewImport(A.ws.id, { fileName: "trustpilot-billbot.csv", content: tp, mapping: tpMapping }, { ...as("owner"), enqueue: noEnqueue });
      expect(r.ok).toBe(true);
      const payload = (noEnqueue.mock.calls.at(-1) as unknown as [string, Record<string, unknown>])[1] as never;
      // A payload naming another workspace finds no source there and writes nothing.
      await runReviewImportJob({ ...(payload as object), workspaceId: B.ws.id } as never, log);
      expect(await db.select().from(schema.signals).where(eq(schema.signals.workspaceId, B.ws.id))).toHaveLength(0);
      await runReviewImportJob(payload, log);

      const g2 = fixture("g2-export.csv");
      const g2Mapping = guessReviewMapping(parseCsv(g2).columns, "g2.csv");
      const r2 = await svc.startReviewImport(A.ws.id, { fileName: "g2.csv", content: g2, mapping: g2Mapping }, { ...as("owner"), enqueue: noEnqueue });
      expect(r2).toMatchObject({ ok: true, data: { validRows: 2, errorCount: 1 } });
      await runReviewImportJob((noEnqueue.mock.calls.at(-1) as unknown as [string, never])[1], log);

      const bySubject = await db.select({ subject: schema.signals.subject, platform: schema.signals.platform }).from(schema.signals).where(eq(schema.signals.workspaceId, A.ws.id));
      expect(bySubject.filter((s) => s.subject === "Billbot")).toHaveLength(4); // 3 Trustpilot + 1 G2
      expect(bySubject.filter((s) => s.subject === "Fakeflow")).toHaveLength(6); // 5 App Store + 1 G2
    });
  });

  describe("mining", () => {
    it("refuses when nothing matches (no AI spend) and while a run is active", async () => {
      const none = await svc.startMining(A.ws.id, { subject: "Nobody", platforms: ["app_store"] }, { ...as("editor"), enqueue: noEnqueue });
      expect(none).toEqual({ ok: false, error: "No signals with text match. Import reviews or add a source first." });
      const invalid = await svc.startMining(A.ws.id, { platforms: [] }, { ...as("editor"), enqueue: noEnqueue });
      expect(invalid).toMatchObject({ ok: false, fieldErrors: { platforms: ["Choose at least one platform"] } });
      const bogus = await svc.startMining(A.ws.id, { platforms: ["myspace" as never] }, { ...as("editor"), enqueue: noEnqueue });
      expect(bogus.ok).toBe(false);
      expect(await runsOf(A.ws.id)).toHaveLength(0);

      const ok = await svc.startMining(A.ws.id, {}, { ...as("editor"), enqueue: noEnqueue });
      expect(ok.ok).toBe(true);
      expect(noEnqueue).toHaveBeenLastCalledWith(
        "complaints.mine",
        { workspaceId: A.ws.id, runId: ok.ok ? ok.data.runId : "" },
        { singletonKey: `complaints.mine:${A.ws.id}`, retryLimit: 0 },
      );
      const again = await svc.startMining(A.ws.id, {}, { ...as("editor"), enqueue: noEnqueue });
      expect(again).toEqual({ ok: false, error: "A mining run is already queued or running. Wait for it to finish." });
      const [run] = await runsOf(A.ws.id);
      expect(run).toMatchObject({ status: "queued", requestedBy: users.editor.id });
      expect(run!.filter.platforms).toEqual(["app_store", "g2", "other", "play_store", "reddit", "trustpilot", "web"]);
      const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "complaints.mine_requested")));
      expect(audit).toHaveLength(1);
      await db.delete(schema.complaintRuns).where(eq(schema.complaintRuns.workspaceId, A.ws.id));
    });

    it("clusters reviews and Reddit threads per competitor with frequency, intensity, score and short verbatim quotes", async () => {
      // Untagged Reddit threads: the miner attributes them to a known competitor named in the text.
      await storeSignals(A.ws.id, null, [
        { platform: "reddit", url: "https://www.reddit.com/r/freelance/comments/fake1/", text: "Fakeflow sync lost my invoices again. Switching.", metrics: {} },
        { platform: "reddit", url: "https://www.reddit.com/r/freelance/comments/fake2/", text: "Anyone else find Billbot support useless?", metrics: {} },
        { platform: "tiktok", url: "https://www.tiktok.com/@fake/video/1", text: "this app crashes lol", metrics: {} },
      ]);
      const run = await queuedRun(A.ws.id);
      const { provider, ai } = mockAi();
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai, batchSize: 4 });

      const [done] = await runsOf(A.ws.id);
      expect(done).toMatchObject({ status: "ok", error: null });
      // 12 signals with text on the chosen platforms (the TikTok video is out of scope), 3 batches of 4.
      expect(done!.stats).toMatchObject({ signals: 12, batches: 3, aiCalls: 3, droppedQuotes: 0, subjects: ["Billbot", "Fakeflow"] });
      expect(provider.calls).toHaveLength(3);
      expect(provider.calls.every((c) => c.promptName === "extract-complaints")).toBe(true);
      expect(provider.calls.some((c) => c.messages[0]!.content.includes("this app crashes lol"))).toBe(false);
      // Later batches are told the labels found so far.
      expect(provider.calls[2]!.messages[0]!.content).toMatch(/- Fakeflow: /);

      const rows = await complaintsOf(A.ws.id);
      // intensity is a float4 column: compare at 2 decimals, as the page shows it.
      const table = rows.map((c) => [c.subject, c.clusterLabel, c.frequency, Math.round(c.intensity * 100) / 100, c.score]);
      expect(table).toEqual([
        ["Fakeflow", "Crashes and bugs", 2, 0.8, 1.6], // App Store 0.9 (1 star, "Unusable!") + 0.7
        ["Fakeflow", "Sync loses data", 2, 0.7, 1.4], // App Store review + an untagged Reddit thread naming Fakeflow
        ["Billbot", "Slow or missing support", 2, 0.6, 1.2], // G2 + Reddit
        ["Fakeflow", "Too expensive for what it does", 2, 0.6, 1.2], // App Store + G2
        ["Billbot", "Too expensive for what it does", 1, 0.9, 0.9],
        ["Billbot", "Confusing interface", 1, 0.7, 0.7],
        ["Fakeflow", "Slow or missing support", 1, 0.7, 0.7],
      ]);
      for (const c of rows) {
        expect(c.score).toBeCloseTo(c.frequency * c.intensity, 5);
        expect(c.runId).toBe(run.id);
        expect(c.examples.length).toBeGreaterThan(0);
        expect(c.examples.length).toBe(c.exampleSignalIds.length);
        for (const q of c.examples) expect(q.length).toBeLessThanOrEqual(140);
      }
      // Quotes are verbatim excerpts of the linked signal.
      const sync = rows.find((c) => c.clusterLabel === "Sync loses data")!;
      expect(sync.platforms).toEqual(["app_store", "reddit"]);
      const linked = await db.select().from(schema.signals).where(eq(schema.signals.id, sync.exampleSignalIds[0]!));
      expect(linked[0]!.text.toLowerCase()).toContain(sync.examples[0]!.toLowerCase());

      // Every attempt is logged in ai_calls against the workspace (cost cap accounting).
      const calls = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, A.ws.id));
      expect(calls.filter((c) => c.promptName === "extract-complaints" && c.status === "ok")).toHaveLength(3);
      const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "complaints.mined")));
      expect(audit).toHaveLength(1);
    });

    it("lists, sorts and filters complaints for any member, linking quotes only to real URLs", async () => {
      const all = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({}), as("viewer"));
      expect(all.total).toBe(7);
      expect(all.complaints.map((c) => c.score)).toEqual([...all.complaints.map((c) => c.score)].sort((a, b) => b - a));
      expect(all.subjects).toEqual(["Billbot", "Fakeflow"]);
      expect(all.runs[0]!.status).toBe("ok");
      expect(all.minable.byPlatform).toMatchObject({ app_store: 5, trustpilot: 3, g2: 2, reddit: 2, tiktok: 1 });

      const byFreq = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ sort: "frequency" }), as("viewer"));
      expect(byFreq.complaints.map((c) => c.frequency)).toEqual([2, 2, 2, 2, 1, 1, 1]);
      const byIntensity = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ sort: "intensity" }), as("viewer"));
      expect(byIntensity.complaints[0]!.intensity).toBeCloseTo(0.9, 5);
      const byLabel = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ sort: "label" }), as("viewer"));
      expect(byLabel.complaints[0]!.label).toBe("Confusing interface");

      const billbot = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ subject: "Billbot" }), as("viewer"));
      expect(billbot.complaints.map((c) => c.label)).toEqual(["Slow or missing support", "Too expensive for what it does", "Confusing interface"]);
      expect(billbot.complaints.map((c) => c.intensity)).toEqual([0.6, 0.9, 0.7]);
      const reddit = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ platform: "reddit" }), as("viewer"));
      expect(reddit.complaints.map((c) => `${c.subject}: ${c.label}`).sort()).toEqual(["Billbot: Slow or missing support", "Fakeflow: Sync loses data"]);
      const search = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ q: "SYNC" }), as("viewer"));
      expect(search.complaints).toHaveLength(1);
      const wildcard = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ q: "%" }), as("viewer"));
      expect(wildcard.complaints).toHaveLength(0);
      const frequent = await svc.getComplaintsOverview(A.ws.id, parseComplaintQuery({ min: "2" }), as("viewer"));
      expect(frequent.complaints).toHaveLength(4);

      const examples = all.complaints.flatMap((c) => c.examples);
      // App Store reviews have synthetic key URLs: never linked. Reddit and Trustpilot URLs are.
      expect(examples.filter((e) => e.platform === "app_store").every((e) => e.url === null)).toBe(true);
      expect(examples.some((e) => e.url?.startsWith("https://www.reddit.com/"))).toBe(true);
      expect(examples.some((e) => e.url === "https://www.trustpilot.com/reviews/fake0000000000000001")).toBe(true);

      // Another workspace sees none of it.
      const other = await svc.getComplaintsOverview(B.ws.id, parseComplaintQuery({}), as("other"));
      expect(other.total).toBe(0);
    });

    it("a filtered re-run rewrites only clusters it fully re-read (stable ids, product link) and preserves clusters from un-mined platforms", async () => {
      const before = await complaintsOf(A.ws.id);
      const find = (rows: typeof before, label: string, subject = "Fakeflow") => rows.find((c) => c.subject === subject && c.clusterLabel === label);
      expect(find(before, "Crashes and bugs")!.platforms).toEqual(["app_store"]);
      expect(find(before, "Slow or missing support")!.platforms).toEqual(["app_store"]);
      expect(find(before, "Too expensive for what it does")!.platforms).toEqual(["app_store", "g2"]);
      expect(find(before, "Sync loses data")!.platforms).toEqual(["app_store", "reddit"]);
      const [product] = await db.insert(schema.products).values({ workspaceId: A.ws.id, name: "fakeflow" }).returning();
      // An App Store-only run for Fakeflow. The model now only finds crash and pricing complaints.
      const provider = new MockProvider({
        responses: {
          "extract-complaints": JSON.stringify({
            complaints: [
              { subject: "Fakeflow", label: "crashes and bugs", mentions: [{ ref: "S1", quote: null, intensity: 1 }] },
              { subject: "Fakeflow", label: "too expensive for what it does", mentions: [{ ref: "S2", quote: null, intensity: 1 }] },
            ],
          }),
        },
      });
      const run = await queuedRun(A.ws.id, { subject: "fakeflow", platforms: ["app_store"] });
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai: createAiClient({ provider, config: aiConfig() }) });
      const [done] = await runsOf(A.ws.id);
      expect(done).toMatchObject({ status: "ok" });
      // 7 stored clusters: 2 fully re-read (App Store only), the other 5 preserved; the pricing match is skipped.
      expect(done!.stats).toMatchObject({ signals: 5, truncated: false, updated: 1, inserted: 0, deleted: 1, preserved: 5, skipped: 1 });

      const after = await complaintsOf(A.ws.id);
      // Fully re-read (all its evidence is tagged App Store reviews): rewritten in place, same id, linked to the product.
      const crashes = find(before, "Crashes and bugs")!;
      expect(find(after, "Crashes and bugs")).toMatchObject({ id: crashes.id, frequency: 1, intensity: 1, score: 1, productId: product!.id, runId: run.id });
      // Fully re-read and not found again: deleted.
      expect(find(after, "Slow or missing support")).toBeUndefined();
      // Evidence on G2 / untagged Reddit threads the run never read: preserved exactly as they were.
      for (const label of ["Too expensive for what it does", "Sync loses data"]) expect(find(after, label)).toEqual(find(before, label));
      // Billbot wasn't in this run: untouched.
      expect(after.filter((c) => c.subject === "Billbot")).toEqual(before.filter((c) => c.subject === "Billbot"));
    });

    it("drops invented quotes and ignores refs outside the batch", async () => {
      const provider = new MockProvider({
        responses: {
          "extract-complaints": JSON.stringify({
            complaints: [
              {
                subject: "Billbot",
                label: "Hidden fees",
                mentions: [
                  { ref: "S1", quote: "They charge hidden fees on every invoice", intensity: 0.8 },
                  { ref: "S99", quote: "made up", intensity: 1 },
                ],
              },
            ],
          }),
        },
      });
      const before = (await complaintsOf(A.ws.id)).filter((c) => c.subject === "Billbot");
      const run = await queuedRun(A.ws.id, { subject: "Billbot", platforms: ["trustpilot"] });
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai: createAiClient({ provider, config: aiConfig() }) });
      const [done] = await runsOf(A.ws.id);
      expect(done!.stats).toMatchObject({ droppedQuotes: 1, clusters: 1 });
      const billbot = (await complaintsOf(A.ws.id)).filter((c) => c.subject === "Billbot");
      // The Trustpilot-only clusters were re-read and replaced; the G2 + Reddit support cluster wasn't mined: kept.
      expect(billbot.map((c) => [c.clusterLabel, c.frequency, c.examples.length])).toEqual([
        ["Slow or missing support", 2, 2],
        ["Hidden fees", 1, 0],
      ]);
      expect(billbot[0]).toEqual(before.find((c) => c.clusterLabel === "Slow or missing support"));
    });

    it("cost cap reached: the provider is never called, nothing changes, and the run says why", async () => {
      const before = await complaintsOf(A.ws.id);
      const { provider, ai } = mockAi(new MockProvider(), { monthlyCapMicroUsd: 0 });
      const run = await queuedRun(A.ws.id);
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai });
      expect(provider.calls).toHaveLength(0);
      const [done] = await runsOf(A.ws.id);
      expect(done).toMatchObject({ status: "error", error: "The workspace's monthly AI cost cap is reached. Nothing was changed." });
      expect(await complaintsOf(A.ws.id)).toEqual(before);
      const blocked = await db.select().from(schema.aiCalls).where(and(eq(schema.aiCalls.workspaceId, A.ws.id), eq(schema.aiCalls.status, "blocked_by_cap")));
      expect(blocked.length).toBeGreaterThan(0);
    });

    it("bad model output twice: the run fails safely without writing", async () => {
      const before = await complaintsOf(A.ws.id);
      const provider = new MockProvider({ responses: { "extract-complaints": "Sorry, I can't help with that. password=hunter2" } });
      const run = await queuedRun(A.ws.id);
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai: createAiClient({ provider, config: aiConfig() }) });
      expect(provider.calls).toHaveLength(2); // one retry
      const [done] = await runsOf(A.ws.id);
      expect(done!.status).toBe("error");
      expect(done!.error).toBe("The AI reply didn't match the expected format, even after a retry. Nothing was changed; try again.");
      expect(done!.error).not.toContain("hunter2");
      expect(await complaintsOf(A.ws.id)).toEqual(before);
    });

    it("a run is handled once, and a payload for another workspace is ignored", async () => {
      const run = await queuedRun(A.ws.id);
      const { provider, ai } = mockAi();
      await runMiningJob({ workspaceId: B.ws.id, runId: run.id }, log, { ai });
      expect(provider.calls).toHaveLength(0);
      expect((await runsOf(A.ws.id))[0]!.status).toBe("queued");
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai });
      const n = provider.calls.length;
      expect(n).toBeGreaterThan(0);
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai });
      expect(provider.calls).toHaveLength(n);
    });

    it("a filter that matches nothing at run time records a clear error and calls no model", async () => {
      const run = await queuedRun(A.ws.id, { subject: "Nobody", platforms: ["app_store"] });
      const { provider, ai } = mockAi();
      await runMiningJob({ workspaceId: A.ws.id, runId: run.id }, log, { ai });
      expect(provider.calls).toHaveLength(0);
      expect((await runsOf(A.ws.id))[0]).toMatchObject({ status: "error", error: expect.stringMatching(/^No signals with text match/) });
    });

    it("runs through the job registry (payload validated) with the default mock provider", async () => {
      await expect(runJob("complaints.mine", { workspaceId: A.ws.id, runId: "nope" }, { log })).rejects.toThrow(/Invalid payload/);
      const run = await queuedRun(A.ws.id, { subject: "Fakeflow", platforms: ["app_store", "g2", "reddit"] });
      await runJob("complaints.mine", { workspaceId: A.ws.id, runId: run.id }, { log });
      expect((await runsOf(A.ws.id))[0]).toMatchObject({ status: "ok" });
      const fakeflow = (await complaintsOf(A.ws.id)).filter((c) => c.subject === "Fakeflow");
      expect(fakeflow.map((c) => c.clusterLabel)).toContain("Crashes and bugs");
    });
  });

  // Review round 1, blocking 1: partial runs must never delete or undercount clusters they didn't read.
  describe("partial runs (workspace C)", () => {
    const reset = async () => {
      await db.delete(schema.complaints).where(eq(schema.complaints.workspaceId, C.ws.id));
      await db.delete(schema.complaintRuns).where(eq(schema.complaintRuns.workspaceId, C.ws.id));
      await db.delete(schema.signals).where(eq(schema.signals.workspaceId, C.ws.id));
    };
    const mine = async (filter: schema.ComplaintRunFilter, deps: Parameters<typeof runMiningJob>[2] = {}) => {
      const run = await queuedRun(C.ws.id, filter);
      await runMiningJob({ workspaceId: C.ws.id, runId: run.id }, log, { ai: mockAi().ai, ...deps });
      return (await runsOf(C.ws.id))[0]!;
    };
    const all = { subject: null, platforms: ["app_store", "g2", "reddit", "trustpilot"] };

    it("a reddit-only run attributing a thread to Fakeflow keeps its App Store and G2 clusters", async () => {
      await reset();
      await storeSignals(C.ws.id, null, [
        { platform: "app_store", url: "https://reviews.invalid/c/1", text: "Sync deleted three weeks of entries.", metrics: {}, subject: "Fakeflow", rating: 1 },
        { platform: "g2", url: "https://reviews.invalid/c/2", text: "Pricing per seat is steep.", metrics: {}, subject: "Fakeflow", rating: 3 },
        { platform: "reddit", url: "https://www.reddit.com/r/freelance/comments/cfake1/", text: "Fakeflow sync lost my invoices again.", metrics: {} },
      ]);
      expect(await mine(all)).toMatchObject({ status: "ok" });
      const before = await complaintsOf(C.ws.id);
      expect(before.map((c) => [c.clusterLabel, c.frequency, c.platforms])).toEqual([
        ["Sync loses data", 2, ["app_store", "reddit"]],
        ["Too expensive for what it does", 1, ["g2"]],
      ]);

      const reddit = await mine({ subject: null, platforms: ["reddit"] });
      expect(reddit).toMatchObject({ status: "ok", stats: { signals: 1, subjects: ["Fakeflow"], updated: 0, inserted: 0, deleted: 0, preserved: 2, skipped: 1 } });
      // Nothing deleted, nothing undercounted: Sync keeps its App Store evidence (frequency 2, not 1).
      expect(await complaintsOf(C.ws.id)).toEqual(before);

      // A full run still replaces: the model now finds nothing, so both clusters go.
      const empty = new MockProvider({ responses: { "extract-complaints": JSON.stringify({ complaints: [] }) } });
      const full = await mine(all, { ai: createAiClient({ provider: empty, config: aiConfig() }) });
      expect(full.stats).toMatchObject({ deleted: 2, preserved: 0 });
      expect(await complaintsOf(C.ws.id)).toEqual([]);
    });

    it("the cap reads the newest signals first, records `truncated`, and never replaces a cut subject's clusters", async () => {
      await reset();
      const day = (d: string) => ({ now: new Date(`2026-11-${d}T00:00:00Z`) });
      await storeSignals(C.ws.id, null, [{ platform: "g2", url: "https://reviews.invalid/c/old", text: "Support takes days to answer.", metrics: {}, subject: "Billbot" }], day("01"));
      await storeSignals(C.ws.id, null, [{ platform: "app_store", url: "https://reviews.invalid/c/new1", text: "Crashes on launch!", metrics: {}, subject: "Fakeflow" }], day("10"));
      await storeSignals(C.ws.id, null, [{ platform: "app_store", url: "https://reviews.invalid/c/new2", text: "Way too expensive now.", metrics: {}, subject: "Fakeflow" }], day("11"));
      const stored = (subject: string, label: string, platforms: string[]) => ({ workspaceId: C.ws.id, subject, clusterLabel: label, frequency: 3, intensity: 0.5, score: 1.5, platforms });
      await db.insert(schema.complaints).values([stored("Billbot", "Slow or missing support", ["g2"]), stored("Fakeflow", "Sync loses data", ["app_store"])]);
      const before = await complaintsOf(C.ws.id);

      const { provider, ai } = mockAi();
      const run = await mine(all, { ai, maxSignals: 2 });
      expect(run).toMatchObject({ status: "ok", stats: { signals: 2, truncated: true } });
      // Newest first: the two November 10/11 Fakeflow reviews were read, the older Billbot one was cut
      // (ordering by subject would have read Billbot first).
      const sent = provider.calls.map((c) => c.messages[0]!.content).join("\n");
      expect(sent).toContain("Crashes on launch!");
      expect(sent).toContain("Way too expensive now.");
      expect(sent).not.toContain("Support takes days");

      const after = await complaintsOf(C.ws.id);
      // Billbot was cut by the cap: preserved. Fakeflow was read in full: its stale cluster is replaced.
      expect(after.find((c) => c.subject === "Billbot")).toEqual(before.find((c) => c.subject === "Billbot"));
      expect(after.filter((c) => c.subject === "Fakeflow").map((c) => c.clusterLabel).sort()).toEqual(["Crashes and bugs", "Too expensive for what it does"]);
      expect(run.stats).toMatchObject({ deleted: 1, inserted: 2, preserved: 1 });

      // An untagged signal past the cap could belong to any subject: the run becomes purely additive.
      await storeSignals(C.ws.id, null, [{ platform: "reddit", url: "https://www.reddit.com/r/x/comments/cold/", text: "Fakeflow is broken", metrics: {} }], day("02"));
      const snapshot = await complaintsOf(C.ws.id);
      const additive = await mine(all, { maxSignals: 2, ai: createAiClient({ provider: new MockProvider({ responses: { "extract-complaints": JSON.stringify({ complaints: [] }) } }), config: aiConfig() }) });
      expect(additive.stats).toMatchObject({ truncated: true, deleted: 0, updated: 0, preserved: snapshot.length });
      expect(await complaintsOf(C.ws.id)).toEqual(snapshot);
    });

    // Review round 1, blocking 2: a lone surrogate in the jsonb columns made Postgres reject the whole run.
    it("round-trips emoji and CJK cut at the limit through Postgres (examples, labels, subjects, run stats)", async () => {
      await reset();
      const GRIN = "\u{1F600}";
      const emojiQuote = `${"a".repeat(138)}${GRIN}${"b".repeat(30)}`; // emoji exactly at the 140-char quote cut
      const cjkQuote = "这个应用每次打开发票都会崩溃，我已经丢了三周的数据".repeat(8); // long, no spaces
      const longSubject = `${"S".repeat(79)}${GRIN}`; // emoji at the 80-char subject cut
      await storeSignals(C.ws.id, null, [
        { platform: "app_store", url: "https://reviews.invalid/c/emoji", text: emojiQuote, metrics: {}, subject: longSubject },
        { platform: "app_store", url: "https://reviews.invalid/c/cjk", text: cjkQuote, metrics: {}, subject: "数据应用" },
      ]);
      // Batches are ordered by subject: "sss…" (S1) before "数据应用" (S2).
      const provider = new MockProvider({
        responses: {
          "extract-complaints": JSON.stringify({
            complaints: [
              { subject: longSubject, label: `${"x".repeat(78)}${GRIN} tail`, mentions: [{ ref: "S1", quote: emojiQuote, intensity: 0.9 }] },
              { subject: "数据应用", label: "崩溃".repeat(60), mentions: [{ ref: "S2", quote: cjkQuote, intensity: 0.8 }] },
            ],
          }),
        },
      });
      const run = await mine({ subject: null, platforms: ["app_store"] }, { ai: createAiClient({ provider, config: aiConfig() }) });
      expect(run).toMatchObject({ status: "ok", error: null, stats: { clusters: 2, droppedQuotes: 0 } });

      const rows = await complaintsOf(C.ws.id);
      expect(rows).toHaveLength(2);
      const emoji = rows.find((c) => c.subject.startsWith("S"))!;
      expect(emoji.subject).toBe("S".repeat(79));
      expect(emoji.examples).toEqual([`${"a".repeat(138)}…`]);
      expect(emoji.clusterLabel).toBe(`X${"x".repeat(77)}…`);
      const cjk = rows.find((c) => c.subject === "数据应用")!;
      expect(cjk.examples[0]!.length).toBeLessThanOrEqual(140);
      expect(cjk.examples[0]!.endsWith("…")).toBe(true);
      expect(cjkQuote.startsWith(cjk.examples[0]!.slice(0, -1))).toBe(true);
      expect(cjk.clusterLabel.length).toBeLessThanOrEqual(80);
      expect(run.stats.subjects).toEqual(["S".repeat(79), "数据应用"].sort());
      const { hasLoneSurrogate } = await import("@/lib/text/truncate");
      for (const c of rows) for (const v of [c.subject, c.clusterLabel, ...c.examples]) expect(hasLoneSurrogate(v)).toBe(false);
    });
  });
});
