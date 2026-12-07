import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../../helpers/auth";
import { fakeClock, fixtureFetch, readFixture } from "../../helpers/fixture-fetch";

/**
 * T07 against real Postgres: service authz (401/404/403), import preview + start, ingestion jobs through
 * pg-boss, dedupe by URL, and API sources run with fixture fetches only.
 */
const emails = {
  owner: uniqueEmail("t07-owner"),
  editor: uniqueEmail("t07-editor"),
  viewer: uniqueEmail("t07-viewer"),
  other: uniqueEmail("t07-other"),
  outsider: uniqueEmail("t07-outsider"), // member with a session but NOT allowlisted
};
process.env.ALLOWED_EMAILS = [emails.owner, emails.editor, emails.viewer, emails.other].join(",");

const REDDIT_ENV = {
  REDDIT_CLIENT_ID: "fixture-client-id",
  REDDIT_CLIENT_SECRET: "fixture-client-secret-value",
  REDDIT_USER_AGENT: "web:distribution-engine-test:0.1 (by /u/fixture)",
};

describe.runIf(!!process.env.DATABASE_URL)("sources + ingestion (T07)", async () => {
  const svc = await import("@/lib/sources/service");
  const jobs = await import("@/lib/sources/jobs");
  const { storeSignals } = await import("@/lib/sources/ingest");
  const { runJob } = await import("@/lib/jobs/registry");
  const { getBoss, stopBoss } = await import("@/lib/jobs/boss");
  const { sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  let A: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let B: Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  const tokens = {} as Record<keyof typeof emails, string>;
  let cookieName: string;
  const as = (who: keyof typeof emails) => ({ cookies: cookieJar(cookieName, tokens[who]) });
  const anon = { cookies: cookieJar("nope", undefined) };
  const noEnqueue = vi.fn(async () => "job-id");

  const csv = readFixture("import-sample.csv");
  const csvMapping = {
    columns: {
      platform: "Platform",
      url: "Post URL",
      text: "Caption",
      views: "Views",
      likes: "Likes",
      shares: "Shares",
      posted_at: "Posted At",
      author: "Creator",
    },
    defaultPlatform: "other" as const,
  };
  const signalsOf = (workspaceId: string) => db.select().from(schema.signals).where(eq(schema.signals.workspaceId, workspaceId));
  const sourcesOf = (workspaceId: string) => db.select().from(schema.sources).where(eq(schema.sources.workspaceId, workspaceId));

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);
    const users = Object.fromEntries(
      await Promise.all(Object.entries(emails).map(async ([k, e]) => [k, await fx.user(e)] as const)),
    ) as unknown as Record<keyof typeof emails, { id: string }>;
    A = await fx.workspace("T07 A");
    B = await fx.workspace("T07 B");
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
    const calls = {
      overview: (o: object) => svc.getSourcesOverview(A.ws.id, o),
      create: (o: object) => svc.createApiSource(A.ws.id, "reddit_api", { name: "R", subreddits: "freelance" }, o),
      preview: (o: object) => svc.previewImport(A.ws.id, { fileName: "a.csv", content: csv }, o),
      start: (o: object) => svc.startImport(A.ws.id, { fileName: "a.csv", content: csv, mapping: csvMapping }, { ...o, enqueue: noEnqueue }),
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

    it("lets viewers read but not create, import, run or delete", async () => {
      await expect(calls.overview(as("viewer"))).resolves.toMatchObject({ role: "viewer" });
      for (const k of ["create", "preview", "start"] as const) {
        await expect(calls[k](as("viewer"))).rejects.toMatchObject({ status: 403 });
      }
      const [src] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "reddit_api", name: "viewer-test", config: { subreddits: ["freelance"] } })
        .returning();
      await expect(svc.runSourceNow(A.ws.id, src!.id, as("viewer"))).rejects.toMatchObject({ status: 403 });
      await expect(svc.deleteSource(A.ws.id, src!.id, as("viewer"))).rejects.toMatchObject({ status: 403 });
      await db.delete(schema.sources).where(eq(schema.sources.id, src!.id));
      expect(noEnqueue).not.toHaveBeenCalled();
      expect(await sourcesOf(A.ws.id)).toHaveLength(0);
    });

    it("404s for another workspace's source id, and for malformed ids", async () => {
      const [foreign] = await db
        .insert(schema.sources)
        .values({ workspaceId: B.ws.id, adapter: "reddit_api", name: "B's", config: { subreddits: ["freelance"] } })
        .returning();
      await expect(svc.runSourceNow(A.ws.id, foreign!.id, as("owner"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.deleteSource(A.ws.id, foreign!.id, as("owner"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.deleteSource(A.ws.id, "not-a-uuid", as("owner"))).rejects.toMatchObject({ status: 404 });
      expect(await sourcesOf(B.ws.id)).toHaveLength(1);
    });
  });

  describe("API sources", () => {
    it("validates config, stores no credentials, audits creation", async () => {
      const bad = await svc.createApiSource(A.ws.id, "reddit_api", { name: "", subreddits: "", keywords: "" }, as("editor"));
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.fieldErrors?.name).toBeDefined();
        expect(bad.fieldErrors?.subreddits).toEqual(["Add at least one subreddit or keyword"]);
      }
      const wrong = await svc.createApiSource(A.ws.id, "tiktok_scraper", { name: "x" }, as("editor"));
      expect(wrong.ok).toBe(false);

      const ok = await svc.createApiSource(
        A.ws.id,
        "reddit_api",
        { name: "Freelance pain", subreddits: "r/freelance, smallbusiness", keywords: "invoice\nlate payment", sort: "new" },
        as("editor"),
      );
      expect(ok.ok).toBe(true);
      const [row] = await db.select().from(schema.sources).where(eq(schema.sources.id, ok.ok ? ok.data.id : ""));
      expect(row!.config).toMatchObject({ subreddits: ["freelance", "smallbusiness"], keywords: ["invoice", "late payment"] });
      expect(JSON.stringify(row!.config)).not.toMatch(/secret|client_id|token/i);
      const audits = await db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "source.created")));
      expect(audits).toHaveLength(1);

      const yt = await svc.createApiSource(A.ws.id, "youtube_api", { name: "YT", queries: "invoice skit", maxResults: "10", shortsOnly: "on" }, as("owner"));
      expect(yt.ok).toBe(true);
    });

    it("refuses to queue a run when credentials aren't configured, and queues one singleton job when they are", async () => {
      const [src] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "reddit_api", name: "run-test", config: { subreddits: ["freelance"] } })
        .returning();
      const saved = { ...process.env };
      try {
        for (const k of Object.keys(REDDIT_ENV)) delete process.env[k];
        const refused = await svc.runSourceNow(A.ws.id, src!.id, { ...as("editor"), enqueue: noEnqueue });
        expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("REDDIT_CLIENT_ID") });
        expect(noEnqueue).not.toHaveBeenCalled();

        Object.assign(process.env, REDDIT_ENV);
        const enqueue = vi.fn(async () => "job-1");
        const res = await svc.runSourceNow(A.ws.id, src!.id, { ...as("editor"), enqueue: enqueue as never });
        expect(res).toEqual({ ok: true, data: { jobId: "job-1" } });
        expect(enqueue).toHaveBeenCalledWith(
          "sources.fetch",
          { workspaceId: A.ws.id, sourceId: src!.id },
          expect.objectContaining({ singletonKey: `sources.fetch:${src!.id}` }),
        );
        const [after] = await db.select().from(schema.sources).where(eq(schema.sources.id, src!.id));
        expect(after!.lastRun?.status).toBe("queued");
      } finally {
        process.env = saved;
      }
    });

    it("a second Run now while a run is queued doesn't queue another (real pg-boss queue)", async () => {
      const [src] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "reddit_api", name: "double-click", config: { subreddits: ["freelance"] } })
        .returning();
      const [other] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "reddit_api", name: "other source", config: { subreddits: ["smallbusiness"] } })
        .returning();
      const saved = { ...process.env };
      const boss = await getBoss();
      const ids: string[] = [];
      try {
        Object.assign(process.env, REDDIT_ENV);
        // Default enqueue: the real producer instance and the real queue policy.
        const first = await svc.runSourceNow(A.ws.id, src!.id, as("editor"));
        const second = await svc.runSourceNow(A.ws.id, src!.id, as("owner"));
        const otherRun = await svc.runSourceNow(A.ws.id, other!.id, as("editor"));
        expect(first).toMatchObject({ ok: true, data: { jobId: expect.any(String) } });
        expect(second).toEqual({ ok: true, data: { jobId: null } });
        // The key is per source: another source still queues.
        expect(otherRun).toMatchObject({ ok: true, data: { jobId: expect.any(String) } });
        for (const r of [first, otherRun]) if (r.ok && r.data.jobId) ids.push(r.data.jobId);

        const audits = await db
          .select()
          .from(schema.auditLog)
          .where(and(eq(schema.auditLog.entityId, src!.id), eq(schema.auditLog.action, "source.run_requested")));
        expect(audits.map((a) => (a.data as { queued: boolean }).queued).sort()).toEqual([false, true]);

        // While the first run is active, one more may queue (stately: one queued + one active per source).
        const [active] = await boss.fetch("sources.fetch", { batchSize: 10 }).then((js) => js.filter((j) => j.id === ids[0]));
        expect(active?.id).toBe(ids[0]);
        const third = await svc.runSourceNow(A.ws.id, src!.id, as("editor"));
        const fourth = await svc.runSourceNow(A.ws.id, src!.id, as("editor"));
        expect(third).toMatchObject({ ok: true, data: { jobId: expect.any(String) } });
        expect(fourth).toEqual({ ok: true, data: { jobId: null } });
        if (third.ok && third.data.jobId) ids.push(third.data.jobId);
      } finally {
        process.env = saved;
        // Leave nothing for other tests or a worker: these jobs would call Reddit.
        if (ids.length) await boss.cancel("sources.fetch", ids);
      }
    });

    it("queues sources.fetch with the stately policy, and repairs a queue created without it", async () => {
      const { ensureQueues } = await import("@/lib/jobs/boss");
      const boss = await getBoss();
      expect((await boss.getQueue("sources.fetch"))?.policy).toBe("stately");
      await boss.updateQueue("sources.fetch", { name: "sources.fetch", policy: "standard" });
      expect((await boss.getQueue("sources.fetch"))?.policy).toBe("standard");
      await ensureQueues(boss);
      expect((await boss.getQueue("sources.fetch"))?.policy).toBe("stately");
      expect((await boss.getQueue("sources.import"))?.policy).toBe("standard");
    });

    it("Reddit fetch job stores signals from fixtures, dedupes by URL and records the run", async () => {
      const [src] = await db
        .insert(schema.sources)
        .values({
          workspaceId: A.ws.id,
          adapter: "reddit_api",
          name: "reddit-job",
          config: { subreddits: ["freelance", "smallbusiness"], keywords: ["invoice"] },
        })
        .returning();
      const { fetch } = fixtureFetch([
        { method: "POST", match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
        { match: "oauth.reddit.com/r/freelance/search", fixture: "reddit-search-invoicing.json" },
        { match: "oauth.reddit.com/r/smallbusiness/search", fixture: "reddit-new-smallbusiness.json" },
      ]);
      const clock = fakeClock();
      const log = vi.fn();
      const run = await jobs.runSourceFetchJob({ workspaceId: A.ws.id, sourceId: src!.id }, log, {
        fetch,
        env: REDDIT_ENV,
        now: clock.now,
        sleep: clock.sleep,
      });
      expect(run).toMatchObject({ status: "ok", inserted: 3, updated: 0, skipped: 0, requests: 3 });

      const stored = (await signalsOf(A.ws.id)).filter((s) => s.platform === "reddit");
      expect(stored).toHaveLength(3); // fx0001 appeared in both listings: one row
      const dup = stored.find((s) => s.url.includes("fx0001"))!;
      expect(dup.metrics).toEqual({ likes: 150, comments: 45 }); // later listing's numbers win
      expect(dup.sourceId).toBe(src!.id);

      // A second run updates in place instead of inserting duplicates.
      const again = fixtureFetch([
        { method: "POST", match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
        { match: /oauth\.reddit\.com\/r\/\w+\/search/, fixture: "reddit-new-smallbusiness.json" },
      ]);
      const run2 = await jobs.runSourceFetchJob({ workspaceId: A.ws.id, sourceId: src!.id }, log, {
        fetch: again.fetch,
        env: REDDIT_ENV,
        now: clock.now,
        sleep: clock.sleep,
      });
      expect(run2).toMatchObject({ status: "ok", inserted: 0, updated: 2 });
      expect((await signalsOf(A.ws.id)).filter((s) => s.platform === "reddit")).toHaveLength(3);

      const [after] = await db.select().from(schema.sources).where(eq(schema.sources.id, src!.id));
      expect(after!.lastRun).toMatchObject({ status: "ok", inserted: 0, updated: 2 });
      expect(after!.lastRunAt).not.toBeNull();
      const audits = await db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.entityId, src!.id), eq(schema.auditLog.action, "source.ingested")));
      expect(audits).toHaveLength(2);
    });

    it("records a safe error when an API run fails, and only rethrows retryable errors", async () => {
      const [src] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "youtube_api", name: "yt-quota", config: { queries: ["invoice"] } })
        .returning();
      const { fetch } = fixtureFetch([{ match: "www.googleapis.com/youtube/v3/search", status: 403, fixture: "youtube-quota-error.json" }]);
      const env = { YOUTUBE_API_KEY: "fixture-yt-key-SHOULD-NOT-LEAK" };
      const res = await jobs.runSourceFetchJob({ workspaceId: A.ws.id, sourceId: src!.id }, vi.fn(), { fetch, env });
      expect(res).toMatchObject({ status: "error", error: expect.stringMatching(/quota exceeded/) });
      const [after] = await db.select().from(schema.sources).where(eq(schema.sources.id, src!.id));
      expect(JSON.stringify(after!.lastRun)).not.toContain("SHOULD-NOT-LEAK");

      const flaky = fixtureFetch([{ match: "www.googleapis.com/youtube/v3/search", status: 503, json: {} }]);
      await expect(
        jobs.runSourceFetchJob({ workspaceId: A.ws.id, sourceId: src!.id }, vi.fn(), { fetch: flaky.fetch, env }),
      ).rejects.toThrow(/HTTP 503/);
    });

    it("ignores a job whose source belongs to another workspace", async () => {
      const [foreign] = await db
        .insert(schema.sources)
        .values({ workspaceId: B.ws.id, adapter: "reddit_api", name: "B-src", config: { subreddits: ["freelance"] } })
        .returning();
      const { fetch, calls } = fixtureFetch([]);
      const log = vi.fn();
      await jobs.runSourceFetchJob({ workspaceId: A.ws.id, sourceId: foreign!.id }, log, { fetch, env: REDDIT_ENV });
      expect(calls).toHaveLength(0);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/not found/), expect.anything());
    });

    it("deletes a source but keeps its signals", async () => {
      const [src] = await db
        .insert(schema.sources)
        .values({ workspaceId: A.ws.id, adapter: "reddit_api", name: "to-delete", config: { subreddits: ["freelance"] } })
        .returning();
      await storeSignals(A.ws.id, src!.id, [{ platform: "reddit", url: "https://www.reddit.com/r/x/comments/keep", text: "k", metrics: {} }]);
      expect(await svc.deleteSource(A.ws.id, src!.id, as("editor"))).toEqual({ ok: true, data: undefined });
      const kept = (await signalsOf(A.ws.id)).find((s) => s.url.endsWith("/keep"));
      expect(kept?.sourceId).toBeNull();
    });
  });

  describe("file import", () => {
    it("previews with a guessed mapping, then with an explicit one; stores nothing", async () => {
      const before = (await signalsOf(A.ws.id)).length;
      const guessed = await svc.previewImport(A.ws.id, { fileName: "C:\\exports\\tiktok.csv", content: csv }, as("editor"));
      expect(guessed.ok).toBe(true);
      if (!guessed.ok) return;
      expect(guessed.data.fileName).toBe("tiktok.csv");
      expect(guessed.data.format).toBe("csv");
      expect(guessed.data.totalRows).toBe(7);
      expect(guessed.data.mapping.columns.url).toBe("Post URL");
      expect(guessed.data.result).toMatchObject({ validRows: 4, duplicateRows: 1, errorCount: 3 });
      expect(guessed.data.result.sample).toHaveLength(3);

      const textOnly = await svc.previewImport(
        A.ws.id,
        { fileName: "tiktok.csv", content: csv, mapping: { columns: { url: "Post URL" }, defaultPlatform: "tiktok" } },
        as("editor"),
      );
      expect(textOnly.ok && textOnly.data.result.sample.every((s) => Object.keys(s.metrics).length === 0)).toBe(true);

      const badCol = await svc.previewImport(A.ws.id, { fileName: "t.csv", content: csv, mapping: { columns: { url: "Nope" } } }, as("editor"));
      expect(badCol).toMatchObject({ ok: false, error: expect.stringMatching(/isn't in the file/) });
      const badFile = await svc.previewImport(A.ws.id, { fileName: "t.json", content: "{nope" }, as("editor"));
      expect(badFile).toMatchObject({ ok: false, error: expect.stringMatching(/valid JSON/) });
      expect((await signalsOf(A.ws.id)).length).toBe(before);
    });

    it("previews and imports a file whose columns are named __proto__/toString; the preview is plain data", async () => {
      // Server action results must be plain objects/arrays (React rejects null-prototype objects).
      const isPlainData = (v: unknown): boolean => {
        if (v === null || typeof v !== "object") return typeof v !== "function";
        if (v instanceof Date) return true;
        const proto = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== Array.prototype) return false;
        return Object.values(v).every(isPlainData);
      };
      const content = "__proto__,toString,url\nalice,hello,https://example.com/proto-1\n";
      const preview = await svc.previewImport(A.ws.id, { fileName: "proto.csv", content }, as("editor"));
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      expect(preview.data.columns).toEqual(["__proto__", "toString", "url"]);
      expect(preview.data.sampleRows).toEqual([["alice", "hello", "https://example.com/proto-1"]]);
      expect(isPlainData(preview.data)).toBe(true);

      const mapping = { columns: { url: "url", text: "toString", author: "__proto__" } };
      const mapped = await svc.previewImport(A.ws.id, { fileName: "proto.csv", content, mapping }, as("editor"));
      expect(mapped.ok && mapped.data.result.sample).toEqual([
        expect.objectContaining({ url: "https://example.com/proto-1", text: "hello", author: "alice" }),
      ]);
      const enqueue = vi.fn(async () => "job-proto");
      const started = await svc.startImport(A.ws.id, { fileName: "proto.csv", content, mapping }, { ...as("editor"), enqueue: enqueue as never });
      expect(started).toMatchObject({ ok: true, data: { validRows: 1, errorCount: 0 } });
      // The job re-parses the file text and stores the signal with the mapped prototype-named columns.
      const payload = (enqueue.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
      await expect(jobs.runImportJob(payload as never, vi.fn())).resolves.toMatchObject({ status: "ok", inserted: 1 });
      const [stored] = (await signalsOf(A.ws.id)).filter((s) => s.url === "https://example.com/proto-1");
      expect(stored).toMatchObject({ text: "hello", author: "alice" });
    });

    it("refuses an import where no row is valid", async () => {
      const res = await svc.startImport(
        A.ws.id,
        { fileName: "t.csv", content: "url,text\nnope,x\n", mapping: { columns: { url: "url", text: "text" } } },
        { ...as("editor"), enqueue: noEnqueue },
      );
      expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/No rows would import/) });
      expect(noEnqueue).not.toHaveBeenCalled();
    });

    it("runs end to end through pg-boss: startImport queues, the worker handler stores deduped signals", async () => {
      const res = await svc.startImport(A.ws.id, { fileName: "tiktok.csv", content: csv, mapping: csvMapping }, as("editor"));
      expect(res).toMatchObject({ ok: true, data: { validRows: 4, errorCount: 3 } });
      if (!res.ok) return;
      const [src] = await db.select().from(schema.sources).where(eq(schema.sources.id, res.data.sourceId));
      expect(src).toMatchObject({ adapter: "csv_import", name: "tiktok.csv" });
      expect(src!.lastRun?.status).toBe("queued");

      // Pick the job up from the real queue, like the worker does.
      const boss = await getBoss();
      const [job] = await boss.fetch<Record<string, unknown>>("sources.import");
      expect(job?.data).toMatchObject({ workspaceId: A.ws.id, sourceId: res.data.sourceId, format: "csv" });
      await runJob("sources.import", job!.data, { log: vi.fn() });
      await boss.complete("sources.import", job!.id);

      const stored = (await signalsOf(A.ws.id)).filter((s) => s.sourceId === res.data.sourceId);
      expect(stored.map((s) => s.url).sort()).toEqual([
        "https://www.instagram.com/reel/FAKEreel01",
        "https://www.tiktok.com/@fakecreator/video/7000000000000000001",
        "https://www.youtube.com/shorts/FAKEshort1",
      ]);
      const [after] = await db.select().from(schema.sources).where(eq(schema.sources.id, res.data.sourceId));
      expect(after!.lastRun).toMatchObject({ status: "ok", inserted: 3, updated: 0, skipped: 3 });

      // Importing the same file again updates the same rows (dedupe by URL), no new signals.
      const second = await svc.startImport(A.ws.id, { fileName: "tiktok.csv", content: csv, mapping: csvMapping }, { ...as("owner"), enqueue: noEnqueue });
      expect(second.ok).toBe(true);
      const payload = noEnqueue.mock.calls.at(-1) as unknown as [string, Record<string, unknown>];
      const out = await jobs.runImportJob(payload[1] as never, vi.fn());
      expect(out).toMatchObject({ status: "ok", inserted: 0, updated: 3 });

      const overview = await svc.getSourcesOverview(A.ws.id, as("viewer"));
      expect(overview.totalSignals).toBeGreaterThanOrEqual(3);
      expect(overview.sources.find((s) => s.id === res.data.sourceId)?.signalCount).toBe(3);
      expect(overview.readiness.youtube_api).toHaveProperty("ready");
      expect(JSON.stringify(overview.readiness)).not.toContain("fixture-client-secret-value");
    });

    it("JSON import with a default platform", async () => {
      const mapping = {
        columns: { url: "link", text: "review", likes: "stats.likes", posted_at: "date", author: "reviewer" },
        defaultPlatform: "trustpilot" as const,
      };
      const res = await svc.startImport(A.ws.id, { fileName: "reviews.json", content: readFixture("import-sample.json"), mapping }, { ...as("editor"), enqueue: noEnqueue });
      expect(res.ok).toBe(true);
      const [, payload] = noEnqueue.mock.calls.at(-1) as unknown as [string, Record<string, unknown>];
      expect(payload.format).toBe("json");
      await jobs.runImportJob(payload as never, vi.fn());
      const rows = (await signalsOf(A.ws.id)).filter((s) => s.platform === "trustpilot");
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.author).sort()).toEqual(["Fake Reviewer A", "Fake Reviewer B"]);
    });
  });

  it("storeSignals scopes dedupe to the workspace", async () => {
    const url = "https://example.com/shared-post";
    await storeSignals(A.ws.id, null, [{ platform: "web", url, text: "a", metrics: { views: 1 } }]);
    const r = await storeSignals(B.ws.id, null, [{ platform: "web", url, text: "b", metrics: { views: 2 } }]);
    expect(r.inserted).toBe(1);
    const both = await db.select().from(schema.signals).where(inArray(schema.signals.workspaceId, [A.ws.id, B.ws.id]));
    expect(both.filter((s) => s.url === url)).toHaveLength(2);
    // Merge keeps existing metrics and text when the update is blank.
    const merged = await storeSignals(A.ws.id, null, [{ platform: "web", url, text: "", metrics: { likes: 4 } }]);
    expect(merged).toEqual({ inserted: 0, updated: 1, skipped: 0 });
    const [row] = await db
      .select()
      .from(schema.signals)
      .where(and(eq(schema.signals.workspaceId, A.ws.id), eq(schema.signals.url, url)));
    expect(row).toMatchObject({ text: "a", metrics: { views: 1, likes: 4 } });
  });
});
