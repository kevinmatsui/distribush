import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { authFixtures, cookieJar, uniqueEmail } from "../../helpers/auth";
import { fakeClock, type FixtureRoute, fixtureFetch, type RecordedCall } from "../../helpers/fixture-fetch";
import type { CompleteRequest } from "@/lib/ai/types";

/**
 * T21 conversation finder against real Postgres. Reddit is replayed from recorded fixtures (official API
 * shapes) and every AI client uses the MockProvider: no live API or model is ever called (CLAUDE.md rule 6).
 */
const emails = {
  owner: uniqueEmail("t21-owner"),
  editor: uniqueEmail("t21-editor"),
  viewer: uniqueEmail("t21-viewer"),
  other: uniqueEmail("t21-other"),
  outsider: uniqueEmail("t21-outsider"),
};
process.env.ALLOWED_EMAILS = [emails.owner, emails.editor, emails.viewer, emails.other].join(",");

const NOW = new Date("2026-12-07T12:00:00Z");
const RECENT = new Date("2026-12-05T10:00:00Z");

const redditCreds = {
  REDDIT_CLIENT_ID: "fixture-client-id",
  REDDIT_CLIENT_SECRET: "fixture-client-secret",
  REDDIT_USER_AGENT: "web:distribution-engine-test:0.1 (by /u/fixture)",
};
const redditRoutes = (): FixtureRoute[] => [
  { method: "POST", match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
  { match: "oauth.reddit.com/r/freelance/search", fixture: "reddit-search-invoicing.json" },
  { match: "oauth.reddit.com/r/smallbusiness/search", fixture: "reddit-new-smallbusiness.json" },
];
const FX1 = "https://www.reddit.com/r/freelance/comments/fx0001/is_there_an_invoicing_app_that_chases_late";
const FX3 = "https://www.reddit.com/r/freelance/comments/fx0003/late_invoices_are_killing_my_cash_flow";
const FX4 = "https://www.reddit.com/r/smallbusiness/comments/fx0004/what_do_you_use_to_send_invoices";

/** Every request the finder made is a read (GET search on oauth.reddit.com) or the OAuth token POST. */
function expectReadOnly(calls: RecordedCall[]) {
  for (const c of calls) {
    if (c.method === "POST") {
      expect(c.url.toString()).toBe("https://www.reddit.com/api/v1/access_token");
      expect(c.body).toBe("grant_type=client_credentials");
    } else {
      expect(c.method).toBe("GET");
      expect(c.url.host).toBe("oauth.reddit.com");
      expect(c.url.pathname).toMatch(/^\/(?:r\/[A-Za-z0-9_]+\/)?search$/);
    }
  }
}

describe.runIf(!!process.env.DATABASE_URL)("conversation finder (T21)", async () => {
  const { runFinder } = await import("@/lib/conversations/run");
  const { runConversationsFindJob } = await import("@/lib/conversations/jobs");
  const svc = await import("@/lib/conversations/service");
  const { hasAffiliationDisclosure } = await import("@/lib/conversations/disclosure");
  const { createAiClient, MockProvider, MOCK_MODEL } = await import("@/lib/ai");
  const { runJob } = await import("@/lib/jobs/registry");
  const { getBoss, stopBoss } = await import("@/lib/jobs/boss");
  const { sessionCookieName } = await import("@/lib/auth/session");
  const { closeDb } = await import("@/lib/db");

  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  let fx: ReturnType<typeof authFixtures>;
  type Ws = Awaited<ReturnType<ReturnType<typeof authFixtures>["workspace"]>>;
  let A: Ws, B: Ws;
  let productA: string, productB: string;
  const tokens = {} as Record<keyof typeof emails, string>;
  let cookieName: string;
  const as = (who: keyof typeof emails) => ({ cookies: cookieJar(cookieName, tokens[who]) });
  const anon = { cookies: cookieJar("nope", undefined) };

  const aiFor = (provider = new MockProvider(), capMicroUsd = 1_000_000_000) =>
    createAiClient({ provider, config: { provider: "mock", model: MOCK_MODEL, monthlyCapMicroUsd: capMicroUsd }, retry: { maxAttempts: 1 } });

  async function product(workspaceId: string, name: string, wedge = "Sends polite payment reminders until the client pays.", brandId?: string) {
    const [p] = await db.insert(schema.products).values({ workspaceId, name, wedge, brandId }).returning({ id: schema.products.id });
    return p!.id;
  }

  async function seed(workspaceId: string, rows: { key: string; platform?: (typeof schema.platformEnum.enumValues)[number]; text: string; at?: Date }[]) {
    await db.insert(schema.signals).values(
      rows.map((r) => ({
        workspaceId,
        platform: r.platform ?? "reddit",
        url: `https://www.reddit.com/r/test/comments/${r.key}-${workspaceId.slice(0, 8)}`,
        text: r.text,
        author: `fake_${r.key}`,
        postedAt: r.at ?? RECENT,
      })),
    );
  }
  const threadsOf = (workspaceId: string) => db.select().from(schema.threads).where(eq(schema.threads.workspaceId, workspaceId));

  beforeAll(async () => {
    cookieName = sessionCookieName();
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
    fx = authFixtures(db);
    const users = Object.fromEntries(
      await Promise.all(Object.entries(emails).map(async ([k, e]) => [k, await fx.user(e)] as const)),
    ) as unknown as Record<keyof typeof emails, { id: string }>;
    A = await fx.workspace("T21 A");
    B = await fx.workspace("T21 B");
    await fx.member(A.ws.id, users.owner.id, "owner");
    await fx.member(A.ws.id, users.editor.id, "editor");
    await fx.member(A.ws.id, users.viewer.id, "viewer");
    await fx.member(A.ws.id, users.outsider.id, "owner");
    await fx.member(B.ws.id, users.other.id, "owner");
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tokens[k] = await fx.session(users[k].id);
    productA = await product(A.ws.id, "Invoicely", undefined, A.brand.id);
    productB = await product(B.ws.id, "Bproduct");
    await db.update(schema.brands).set({ voice: "Plain and friendly", approvedClaims: ["Sends reminders automatically"] }).where(eq(schema.brands.id, A.brand.id));

    await seed(A.ws.id, [
      { key: "imp-ask", text: "Any good tool to send invoice reminders automatically?" },
      { key: "imp-x", platform: "x", text: "Anyone have recommendations for invoice software?" },
      { key: "imp-review", platform: "app_store", text: "Invoice app crashes on launch?" },
      { key: "imp-tiktok", platform: "tiktok", text: "POV: you finally send every invoice on time" },
      { key: "imp-unrelated", text: "My cat learned to open doors" },
      { key: "imp-empty", text: "" },
      { key: "imp-wildcard", text: "100% free?" },
    ]);
    await seed(B.ws.id, [{ key: "b-ask", text: "Is there an invoice tool for workspace B?" }]);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await fx?.cleanup();
    await client?.end({ timeout: 5 });
    await stopBoss();
    await closeDb();
  });

  describe("runFinder", () => {
    let provider: InstanceType<typeof MockProvider>;
    let first: Awaited<ReturnType<typeof runFinder>>;
    let calls: RecordedCall[];
    let globalFetch: { mock: { calls: unknown[] } };

    beforeAll(async () => {
      // Nothing may use the real network: the global fetch throws if anything reaches for it.
      globalFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw new Error("network access in a test");
      });
      provider = new MockProvider();
      const f = fixtureFetch(redditRoutes());
      calls = f.calls;
      const clock = fakeClock(NOW);
      first = await runFinder(
        A.ws.id,
        { productId: productA, keywords: ["invoice"], subreddits: ["freelance", "smallbusiness"] },
        { ai: aiFor(provider), fetch: f.fetch, env: redditCreds, now: clock.now, sleep: clock.sleep },
      );
    });

    it("searches Reddit through the official API with read-only requests only", () => {
      expect(first.reddit).toBe("searched");
      expect(first.fetched).toBe(3); // fx0001 (in both listings), fx0003, fx0004; the NSFW post is skipped
      expect(calls.map((c) => `${c.method} ${c.url.host}${c.url.pathname}`)).toEqual([
        "POST www.reddit.com/api/v1/access_token",
        "GET oauth.reddit.com/r/freelance/search",
        "GET oauth.reddit.com/r/smallbusiness/search",
      ]);
      expectReadOnly(calls);
      expect(globalFetch.mock.calls).toHaveLength(0);
    });

    it("stores Reddit results as signals and scores them together with matching imported signals", async () => {
      const stored = await db.select().from(schema.signals).where(and(eq(schema.signals.workspaceId, A.ws.id), eq(schema.signals.url, FX4)));
      expect(stored).toHaveLength(1);
      expect(first).toMatchObject({ candidates: 5, scored: 5, more: false, drafted: 4 });
      const rows = await threadsOf(A.ws.id);
      const urls = rows.map((r) => r.url);
      expect(urls).toEqual(expect.arrayContaining([FX1, FX3, FX4]));
      expect(urls.some((u) => u.includes("imp-ask"))).toBe(true);
      expect(urls.some((u) => u.includes("imp-x"))).toBe(true);
      // Review sites, short-form video, unrelated, empty, and other workspaces' signals are never candidates.
      for (const k of ["imp-review", "imp-tiktok", "imp-unrelated", "imp-empty", "imp-wildcard", "b-ask"]) {
        expect(urls.some((u) => u.includes(k))).toBe(false);
      }
      for (const r of rows) {
        expect(r).toMatchObject({ status: "new", productId: productA });
        expect(r.signalId).toEqual(expect.any(String));
      }
      expect(rows.find((r) => r.url === FX1)).toMatchObject({ title: "Is there an invoicing app that chases late clients for me?", intentScore: expect.closeTo(0.9, 5) });
    });

    it("ranks by AI-scored intent and drafts replies only for high-intent threads", async () => {
      const rows = await threadsOf(A.ws.id);
      const low = rows.find((r) => r.url === FX3)!;
      expect(low.intentScore).toBeCloseTo(0.2, 5);
      expect(low.intentReason).toBe("Related topic, but not asking for a solution.");
      expect(low.draftReply).toBe("");
      const high = rows.filter((r) => r.url !== FX3);
      expect(high).toHaveLength(4);
      for (const r of high) {
        expect(r.intentScore).toBeGreaterThanOrEqual(0.5);
        expect(r.draftReply).not.toBe("");
        expect(r.draftedAt).toBeInstanceOf(Date);
      }
      expect(provider.calls.map((c) => c.promptName)).toEqual(["rank-conversations", ...Array(4).fill("draft-thread-reply")]);
      const logged = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, A.ws.id));
      expect(logged).toHaveLength(5);
      expect(logged.every((c) => c.status === "ok")).toBe(true);
    });

    it("every drafted reply discloses the founder's affiliation", async () => {
      const rows = await threadsOf(A.ws.id);
      for (const r of rows.filter((x) => x.draftReply)) expect(hasAffiliationDisclosure(r.draftReply, "Invoicely")).toBe(true);
    });

    it("sends thread text to the AI as data, with the product and brand context", () => {
      const rank = provider.calls[0]!.messages[0]!.content;
      expect(rank).toContain('"name":"Invoicely"');
      expect(rank).toMatch(/<<<THREADS\n[\s\S]*Is there an invoicing app[\s\S]*\nTHREADS>>>/);
      const draft = provider.calls[1]!.messages[0]!.content;
      expect(draft).toContain('"approvedClaims":["Sends reminders automatically"]');
      expect(draft).toContain('Brand voice: "Plain and friendly"');
      expect(draft).toMatch(/<<<THREAD\n[\s\S]*\nTHREAD>>>/);
    });

    it("is idempotent: a re-run scores no thread twice and redrafts nothing", async () => {
      const p = new MockProvider();
      const f = fixtureFetch(redditRoutes());
      const clock = fakeClock(NOW);
      const again = await runFinder(
        A.ws.id,
        { productId: productA, keywords: ["invoice"], subreddits: ["freelance", "smallbusiness"] },
        { ai: aiFor(p), fetch: f.fetch, env: redditCreds, now: clock.now, sleep: clock.sleep },
      );
      expect(again).toMatchObject({ candidates: 0, scored: 0, drafted: 0 });
      expect(p.calls).toHaveLength(0);
      expectReadOnly(f.calls);
      expect(await threadsOf(A.ws.id)).toHaveLength(5);
    });
  });

  describe("disclosure is enforced in code", () => {
    it("adds the disclosure when the AI leaves it out, and discards replies that deny the affiliation", async () => {
      const C = await fx.workspace("T21 disclosure");
      const pid = await product(C.ws.id, "Paydash");
      await seed(C.ws.id, [
        { key: "c1", text: "Is there an invoice tool that does reminders?" },
        { key: "c2", text: "Looking for an invoice app recommendation" },
      ]);
      const replies = ["Set reminders at 3, 7 and 14 days. Paydash can automate it.", "I'm not affiliated with Paydash, but it's great."];
      let n = 0;
      const p = new MockProvider({ responses: { "draft-thread-reply": () => JSON.stringify({ reply: replies[n++ % 2] }) } });
      const r = await runFinder(C.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(p), env: {}, now: () => NOW });
      expect(r).toMatchObject({ reddit: "not_configured", scored: 2, drafted: 1 });
      expect(r.warnings).toEqual([
        "Reddit isn't configured (set REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET, REDDIT_USER_AGENT); only imported signals were searched.",
        "A drafted reply was discarded because it hid or denied the founder's affiliation or posed as a customer; it is redrafted next run.",
      ]);
      const rows = await threadsOf(C.ws.id);
      const drafted = rows.filter((x) => x.draftReply);
      expect(drafted).toHaveLength(1);
      expect(drafted[0]!.draftReply).toBe("Disclosure: I'm the founder of Paydash.\n\nSet reminders at 3, 7 and 14 days. Paydash can automate it.");
      expect(rows.filter((x) => !x.draftReply)).toHaveLength(1);
    });
  });

  describe("brand context and owner actions during a run", () => {
    it("a product without its own brand gets no brand voice or claims (never another brand's)", async () => {
      const K = await fx.workspace("T21 no brand");
      await db.update(schema.brands).set({ voice: "Other voice", approvedClaims: ["Other brand claim"] }).where(eq(schema.brands.id, K.brand.id));
      const pid = await product(K.ws.id, "Brandless");
      await seed(K.ws.id, [{ key: "k1", text: "Any invoice app you recommend?" }]);
      const p = new MockProvider();
      const r = await runFinder(K.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(p), env: {}, now: () => NOW });
      expect(r).toMatchObject({ scored: 1, drafted: 1 });
      const draft = p.calls.find((c) => c.promptName === "draft-thread-reply")!.messages[0]!.content;
      expect(draft).toContain('"approvedClaims":[]');
      expect(draft).not.toContain("Other brand claim");
      expect(draft).not.toContain("Other voice");
    });

    it("does not draft a thread the owner skipped while the run was drafting", async () => {
      const S = await fx.workspace("T21 skipped mid-run");
      const pid = await product(S.ws.id, "Skippy");
      await seed(S.ws.id, [{ key: "s1", text: "Any invoice app you recommend?" }]);
      class SkipWhileDrafting extends MockProvider {
        override async complete(req: CompleteRequest) {
          if (req.promptName === "draft-thread-reply") {
            await db.update(schema.threads).set({ status: "skipped" }).where(eq(schema.threads.workspaceId, S.ws.id));
          }
          return super.complete(req);
        }
      }
      const r = await runFinder(S.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(new SkipWhileDrafting()), env: {}, now: () => NOW });
      expect(r).toMatchObject({ scored: 1, drafted: 0 });
      const rows = await threadsOf(S.ws.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "skipped", draftReply: "", draftedAt: null });
    });

    it("discards drafts that pose as a customer of the product (none are stored)", async () => {
      const T = await fx.workspace("T21 posing");
      const pid = await product(T.ws.id, "Paydash");
      await seed(T.ws.id, [
        { key: "t1", text: "Is there an invoice tool that does reminders?" },
        { key: "t2", text: "Looking for an invoice app recommendation" },
        { key: "t3", text: "Which invoice app do you use?" },
      ]);
      const replies = [
        "I've been using Paydash for two years, highly recommend.",
        "I made the switch to Paydash last year, totally worth it.",
        "Full disclosure, Paydash changed my life.",
      ];
      let n = 0;
      const p = new MockProvider({ responses: { "draft-thread-reply": () => JSON.stringify({ reply: replies[n++ % replies.length] }) } });
      const r = await runFinder(T.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(p), env: {}, now: () => NOW });
      expect(r).toMatchObject({ scored: 3, drafted: 0 });
      expect(r.warnings).toContain("A drafted reply was discarded because it hid or denied the founder's affiliation or posed as a customer; it is redrafted next run.");
      expect((await threadsOf(T.ws.id)).every((x) => x.draftReply === "")).toBe(true);
    });

    it("re-checks stored drafts strictly at read time", async () => {
      const R = await fx.workspace("T21 read-time");
      const users = await db.select().from(schema.users).where(eq(schema.users.email, emails.other));
      await fx.member(R.ws.id, users[0]!.id, "owner");
      const pid = await product(R.ws.id, "Invoicely");
      await seed(R.ws.id, [{ key: "r1", text: "Any invoice app you recommend?" }]);
      await runFinder(R.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(), env: {}, now: () => NOW });
      const setDraft = (draftReply: string) => db.update(schema.threads).set({ draftReply }).where(eq(schema.threads.workspaceId, R.ws.id));
      const view = async () => (await svc.getConversations(R.ws.id, as("other"))).threads[0]!;

      // An honest row written before this fix (or by hand) without the standard line gets it prepended.
      const undisclosed = "Send reminders at 3, 7 and 14 days. Invoicely can automate it.";
      await setDraft(undisclosed);
      expect(await view()).toMatchObject({ draftReply: `Disclosure: I'm the founder of Invoicely.\n\n${undisclosed}`, draftWithheld: false });

      // Hidden characters never reach the copied draft.
      await setDraft("Send\u200B reminders.\n\nDisclosure: I\u2060'm the founder of Invoi\u00ADcely.");
      expect(await view()).toMatchObject({ draftReply: "Send reminders.\n\nDisclosure: I'm the founder of Invoicely.", draftWithheld: false });

      // Older stored drafts that pose as a customer (review round 2 probes) are withheld, never offered for copying.
      for (const posing of [
        "I run my whole shop on Invoicely and it cut my invoicing time in half.",
        "Disclosure: I'm the founder of Invoicely.\n\nJust kidding lol, I'm a random freelancer who found it on Google. 2 years in, zero regrets.",
        "Disclosure: I'm the founder of Invoicely.\n\nMy team uses Invoicely every day and loves it.",
        "I\u200B've been using Invoicely for two years.\n\nDisclosure: I'm the founder of Invoicely.",
        "Love Invoicely! Five stars from a happy freelancer.",
      ]) {
        await setDraft(posing);
        expect(await view(), posing).toMatchObject({ draftReply: "", draftWithheld: true });
      }

      // A draft whose product was deleted has nothing to disclose against: withheld too.
      await setDraft(`Disclosure: I'm the founder of Invoicely.\n\n${undisclosed}`);
      await db.delete(schema.products).where(eq(schema.products.id, pid));
      expect(await view()).toMatchObject({ draftReply: "", draftWithheld: true, productName: null });
    });

    it("uses one normalized product name for the prompt and the disclosure check (no duplicate line)", async () => {
      for (const [label, name, expected] of [
        ["curly apostrophe", "Bob’s Invoices", "Bob's Invoices"],
        ["long name", `Invoicely ${"Pro ".repeat(80)}`, null],
        ["hidden characters", "Invo\u200Bicely\u00A0 Pro", "Invoicely Pro"],
      ] as const) {
        const W = await fx.workspace(`T21 name ${label}`);
        const pid = await product(W.ws.id, name);
        await seed(W.ws.id, [{ key: "n1", text: "Any invoice app you recommend?" }]);
        const p = new MockProvider();
        const r = await runFinder(W.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(p), env: {}, now: () => NOW });
        expect(r, label).toMatchObject({ scored: 1, drafted: 1 });
        const sent = JSON.parse(/<<<PRODUCT\n([\s\S]*?)\nPRODUCT>>>/.exec(p.calls.find((c) => c.promptName === "draft-thread-reply")!.messages[0]!.content)![1]!) as { name: string };
        if (expected) expect(sent.name, label).toBe(expected);
        expect(sent.name.length, label).toBeLessThanOrEqual(200);
        const [row] = await threadsOf(W.ws.id);
        expect(row!.draftReply.split("Disclosure: I'm the founder of").length, label).toBe(2);
        expect(row!.draftReply.endsWith(`Disclosure: I'm the founder of ${sent.name}.`), label).toBe(true);
      }
    });
  });

  describe("failures don't break the run", () => {
    it("a Reddit API error becomes a warning; imported signals are still scored", async () => {
      const D = await fx.workspace("T21 reddit down");
      const pid = await product(D.ws.id, "Downly");
      await seed(D.ws.id, [{ key: "d1", text: "Any invoice app you recommend?" }]);
      const f = fixtureFetch([
        { method: "POST", match: "www.reddit.com/api/v1/access_token", fixture: "reddit-token.json" },
        { match: /oauth\.reddit\.com\/.*/, status: 500, json: { message: "Internal Server Error" } },
      ]);
      const clock = fakeClock(NOW);
      const r = await runFinder(D.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(), fetch: f.fetch, env: redditCreds, now: clock.now, sleep: clock.sleep });
      expect(r).toMatchObject({ reddit: "failed", fetched: 0, scored: 1, drafted: 1 });
      expect(r.warnings[0]).toMatch(/^Reddit search failed: Reddit API returned HTTP 500\..*Imported signals were still searched\.$/);
      expectReadOnly(f.calls);
    });

    it("stops at the cost cap and logs the blocked call", async () => {
      const E = await fx.workspace("T21 cap");
      const pid = await product(E.ws.id, "Capped");
      await seed(E.ws.id, [{ key: "e1", text: "Any invoice app you recommend?" }]);
      const p = new MockProvider();
      const r = await runFinder(E.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(p, 0), env: {}, now: () => NOW });
      expect(p.calls).toHaveLength(0);
      expect(r).toMatchObject({ scored: 0, drafted: 0 });
      expect(r.warnings).toContain("The monthly AI cost cap was reached; the rest waits for the next run.");
      const logged = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, E.ws.id));
      expect(logged.map((c) => c.status)).toEqual(["blocked_by_cap"]);
    });

    it("limits candidates per run", async () => {
      const F = await fx.workspace("T21 limit");
      const pid = await product(F.ws.id, "Limity");
      await seed(F.ws.id, Array.from({ length: 4 }, (_, i) => ({ key: `f${i}`, text: `invoice question ${i}?` })));
      const r = await runFinder(F.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(), env: {}, now: () => NOW, maxCandidates: 3, maxDrafts: 2 });
      expect(r).toMatchObject({ candidates: 3, scored: 3, more: true, drafted: 2 });
      expect(r.warnings).toContain("More than 3 matching threads; the rest are scored next run.");
    });

    it("keyword wildcards match literally", async () => {
      const G = await fx.workspace("T21 like");
      const pid = await product(G.ws.id, "Likey");
      await seed(G.ws.id, [
        { key: "g1", text: "Is 100% automation possible?" },
        { key: "g2", text: "Is 100 automation possible?" },
      ]);
      const r = await runFinder(G.ws.id, { productId: pid, keywords: ["100%"], subreddits: [] }, { ai: aiFor(), env: {}, now: () => NOW });
      expect(r.candidates).toBe(1);
    });

    it("refuses a product from another workspace", async () => {
      await expect(runFinder(A.ws.id, { productId: productB, keywords: ["invoice"], subreddits: [] }, { ai: aiFor(), env: {} })).rejects.toThrow(
        "The product was deleted before the search ran.",
      );
    });
  });

  describe("job", () => {
    it("validates payloads", async () => {
      const log = () => {};
      await expect(runJob("conversations.find", { workspaceId: "nope" }, { log })).rejects.toThrow(/Invalid payload/);
      await expect(
        runJob("conversations.find", { workspaceId: A.ws.id, request: { productId: productA, keywords: [] } }, { log }),
      ).rejects.toThrow(/Invalid payload/);
      await expect(
        runJob("conversations.find", { workspaceId: A.ws.id, request: { productId: productA, keywords: ["ok"], post: true } }, { log }),
      ).rejects.toThrow(/Invalid payload/);
    });

    it("audits the outcome, and a missing product as a failure", async () => {
      const H = await fx.workspace("T21 job");
      const pid = await product(H.ws.id, "Joby");
      await seed(H.ws.id, [{ key: "h1", text: "Any invoice app you recommend?" }]);
      await runConversationsFindJob({ workspaceId: H.ws.id, request: { productId: pid, keywords: ["invoice"], subreddits: [] } }, () => {}, { ai: aiFor(), env: {} });
      await runConversationsFindJob({ workspaceId: H.ws.id, request: { productId: productA, keywords: ["invoice"], subreddits: [] } }, () => {}, { ai: aiFor(), env: {} });
      const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.workspaceId, H.ws.id)).orderBy(schema.auditLog.createdAt);
      expect(audit.map((a) => a.action)).toEqual(["conversations.found", "conversations.failed"]);
      expect(audit[0]!.data).toMatchObject({ productId: pid, reddit: "not_configured", scored: 1, drafted: 1 });
      expect(audit[1]!.data).toEqual({ error: "The product was deleted before the search ran." });
    });
  });

  describe("service authz and statuses", () => {
    const noEnqueue = vi.fn(async () => "job-id");
    const req = () => ({ productId: productA, keywords: ["invoice"], subreddits: [] });

    it("401s anonymous and non-allowlisted users, 404s non-members", async () => {
      for (const o of [anon, as("outsider")]) {
        await expect(svc.getConversations(A.ws.id, o)).rejects.toMatchObject({ status: 401 });
        await expect(svc.requestFinderRun(A.ws.id, req(), { ...o, enqueue: noEnqueue })).rejects.toMatchObject({ status: 401 });
        await expect(svc.setThreadStatus(A.ws.id, { threadId: crypto.randomUUID(), status: "skipped" }, o)).rejects.toMatchObject({ status: 401 });
      }
      await expect(svc.getConversations(A.ws.id, as("other"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.requestFinderRun(A.ws.id, req(), { ...as("other"), enqueue: noEnqueue })).rejects.toMatchObject({ status: 404 });
      expect(noEnqueue).not.toHaveBeenCalled();
    });

    it("a member of workspace B can't read or change workspace A's threads", async () => {
      const [t] = await threadsOf(A.ws.id);
      // Through A's ref: not a member.
      await expect(svc.setThreadStatus(A.ws.id, { threadId: t!.id, status: "skipped" }, as("other"))).rejects.toMatchObject({ status: 404 });
      // Through B's own ref with A's thread id: not in B.
      await expect(svc.setThreadStatus(B.ws.id, { threadId: t!.id, status: "skipped" }, as("other"))).rejects.toMatchObject({ status: 404 });
      const b = await svc.getConversations(B.ws.id, as("other"));
      expect(b.threads).toEqual([]);
      expect(b.counts).toEqual({ new: 0, replied: 0, skipped: 0 });
      const [after] = await db.select().from(schema.threads).where(eq(schema.threads.id, t!.id));
      expect(after!.status).toBe("new");
      // And B's product can't be used for a search in A.
      await expect(
        svc.requestFinderRun(A.ws.id, { ...req(), productId: productB }, { ...as("owner"), enqueue: noEnqueue }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("viewers can read, ranked by intent, but not run or change status", async () => {
      const r = await svc.getConversations(A.ws.id, as("viewer"));
      expect(r.role).toBe("viewer");
      expect(r.status).toBe("new");
      expect(r.counts).toEqual({ new: 5, replied: 0, skipped: 0 });
      const scores = r.threads.map((t) => t.intentScore);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      expect(r.threads.at(-1)!.url).toBe(FX3);
      const top = r.threads.find((t) => t.url === FX1)!;
      expect(top).toMatchObject({ productName: "Invoicely", author: "fake_user_alpha", platform: "reddit" });
      // fx0001 appears in both listings; the later copy (smallbusiness) wins, as in storeSignals.
      expect(top.excerpt).toBe("Cross-posted. Updated numbers.");
      expect(hasAffiliationDisclosure(top.draftReply, "Invoicely")).toBe(true);
      expect(r.products).toEqual([{ id: productA, name: "Invoicely" }]);
      await expect(svc.requestFinderRun(A.ws.id, req(), { ...as("viewer"), enqueue: noEnqueue })).rejects.toMatchObject({ status: 403 });
      await expect(svc.setThreadStatus(A.ws.id, { threadId: top.id, status: "replied" }, as("viewer"))).rejects.toMatchObject({ status: 403 });
    });

    it("editors move threads between new, replied and skipped, audited", async () => {
      const r = await svc.getConversations(A.ws.id, as("editor"));
      const [t1, t2] = r.threads;
      expect(await svc.setThreadStatus(A.ws.id, { threadId: t1!.id, status: "replied" }, as("editor"))).toEqual({ ok: true, data: { status: "replied" } });
      await svc.setThreadStatus(A.ws.id, { threadId: t2!.id, status: "skipped" }, as("owner"));
      await svc.setThreadStatus(A.ws.id, { threadId: t2!.id, status: "skipped" }, as("owner")); // no-op, not audited twice
      const counts = (await svc.getConversations(A.ws.id, as("viewer"))).counts;
      expect(counts).toEqual({ new: 3, replied: 1, skipped: 1 });
      expect((await svc.getConversations(A.ws.id, { ...as("viewer"), status: "replied" })).threads.map((t) => t.id)).toEqual([t1!.id]);
      expect((await svc.getConversations(A.ws.id, { ...as("viewer"), status: "skipped" })).threads.map((t) => t.id)).toEqual([t2!.id]);
      // Unknown status filter falls back to "new".
      expect((await svc.getConversations(A.ws.id, { ...as("viewer"), status: "posted" })).status).toBe("new");
      await svc.setThreadStatus(A.ws.id, { threadId: t2!.id, status: "new" }, as("editor"));
      const audit = await db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.workspaceId, A.ws.id), eq(schema.auditLog.action, "thread.status_changed")))
        .orderBy(schema.auditLog.createdAt);
      expect(audit.map((a) => a.data)).toEqual([
        { from: "new", to: "replied" },
        { from: "new", to: "skipped" },
        { from: "skipped", to: "new" },
      ]);
      expect(audit[0]).toMatchObject({ entityType: "thread", entityId: t1!.id });
    });

    it("rejects bad status input", async () => {
      const [t] = await threadsOf(A.ws.id);
      const bad = await svc.setThreadStatus(A.ws.id, { threadId: t!.id, status: "posted" }, as("editor"));
      expect(bad.ok).toBe(false);
      await expect(svc.setThreadStatus(A.ws.id, { threadId: "not-a-uuid", status: "new" }, as("editor"))).rejects.toMatchObject({ status: 404 });
      await expect(svc.setThreadStatus(A.ws.id, { threadId: crypto.randomUUID(), status: "new" }, as("editor"))).rejects.toMatchObject({ status: 404 });
    });

    it("validates the search request and queues one run per workspace, audited", async () => {
      const bad = await svc.requestFinderRun(A.ws.id, { productId: productA, keywords: [], subreddits: ["no spaces"] }, { ...as("editor"), enqueue: noEnqueue });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(Object.keys(bad.fieldErrors ?? {})).toEqual(expect.arrayContaining(["keywords", "subreddits"]));
      const many = await svc.requestFinderRun(
        A.ws.id,
        { productId: productA, keywords: ["aa", "bb", "cc", "dd", "ee", "ff"], subreddits: ["a1", "b1", "c1", "d1", "e1"] },
        { ...as("editor"), enqueue: noEnqueue },
      );
      expect(many.ok).toBe(false);
      expect(noEnqueue).not.toHaveBeenCalled();

      const sent: unknown[] = [];
      let n = 0;
      const enqueue = vi.fn(async (name: string, payload: unknown, opts: unknown) => {
        sent.push({ name, payload, opts });
        return n++ === 0 ? "job-1" : null;
      }) as unknown as typeof noEnqueue;
      const ok = await svc.requestFinderRun(A.ws.id, { productId: productA, keywords: ["invoice", " late payment "], subreddits: ["r/freelance"] }, { ...as("editor"), enqueue });
      expect(ok).toEqual({ ok: true, data: { jobId: "job-1" } });
      expect(sent[0]).toEqual({
        name: "conversations.find",
        payload: { workspaceId: A.ws.id, request: { productId: productA, keywords: ["invoice", "late payment"], subreddits: ["freelance"] } },
        opts: { singletonKey: A.ws.id },
      });
      const again = await svc.requestFinderRun(A.ws.id, req(), { ...as("owner"), enqueue });
      expect(again).toEqual({ ok: true, data: { jobId: null } });
      const r = await svc.getConversations(A.ws.id, as("viewer"));
      expect(r.lastRun).toMatchObject({ status: "queued" });
      // The deduped request was not queued: the form keeps showing the request that actually is.
      expect(r.lastRequest).toEqual({ productId: productA, keywords: ["invoice", "late payment"], subreddits: ["freelance"] });
      const audit = await db
        .select({ action: schema.auditLog.action, data: schema.auditLog.data })
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.workspaceId, A.ws.id), inArray(schema.auditLog.action, ["conversations.run_requested", "conversations.run_deduped"])))
        .orderBy(schema.auditLog.createdAt, schema.auditLog.id);
      expect(audit).toEqual([
        { action: "conversations.run_requested", data: { productId: productA, keywords: ["invoice", "late payment"], subreddits: ["freelance"] } },
        { action: "conversations.run_deduped", data: { productId: productA, keywords: ["invoice"], subreddits: [] } },
      ]);
    });

    it("a failed enqueue leaves no run_requested entry, only the failure", async () => {
      const W = await fx.workspace("T21 enqueue fails");
      const users = await db.select().from(schema.users).where(eq(schema.users.email, emails.other));
      await fx.member(W.ws.id, users[0]!.id, "owner");
      const pid = await product(W.ws.id, "Faily");
      const enqueue = vi.fn(async () => {
        throw new Error("queue down");
      }) as unknown as typeof noEnqueue;
      await expect(svc.requestFinderRun(W.ws.id, { productId: pid, keywords: ["invoice"], subreddits: [] }, { ...as("other"), enqueue })).rejects.toThrow("queue down");
      const audit = await db.select({ action: schema.auditLog.action }).from(schema.auditLog).where(eq(schema.auditLog.workspaceId, W.ws.id));
      expect(audit.map((a) => a.action)).toEqual(["conversations.failed"]);
    });

    it("the real stately queue keeps one queued search per workspace; the worker runs it", async () => {
      const Q = await fx.workspace("T21 queue");
      const users = await db.select().from(schema.users).where(eq(schema.users.email, emails.other));
      await fx.member(Q.ws.id, users[0]!.id, "owner");
      const pid = await product(Q.ws.id, "Queuey");
      await seed(Q.ws.id, [{ key: "q1", text: "Any invoice app you recommend?" }]);
      const body = { productId: pid, keywords: ["invoice"], subreddits: [] };
      const first = await svc.requestFinderRun(Q.ws.id, body, as("other"));
      const second = await svc.requestFinderRun(Q.ws.id, body, as("other"));
      expect(first).toMatchObject({ ok: true, data: { jobId: expect.any(String) } });
      expect(second).toEqual({ ok: true, data: { jobId: null } });

      const boss = await getBoss();
      const jobs = await boss.fetch<{ workspaceId: string }>("conversations.find", { batchSize: 10 });
      expect(jobs.filter((j) => j.data.workspaceId === Q.ws.id)).toHaveLength(1);
      // Under Vitest the AI layer always uses the mock provider; no Reddit credentials -> imported signals only.
      for (const j of jobs) {
        await runJob("conversations.find", j.data, { log: () => {} });
        await boss.complete("conversations.find", j.id);
      }
      const r = await svc.getConversations(Q.ws.id, as("other"));
      expect(r.lastRun).toMatchObject({ status: "ok", scored: 1, drafted: 1 });
      expect(hasAffiliationDisclosure(r.threads[0]!.draftReply, "Queuey")).toBe(true);
    });

    it("reports Reddit readiness as booleans only", async () => {
      const r = await svc.getConversations(A.ws.id, { ...as("viewer"), env: redditCreds });
      expect(r.reddit).toEqual({ ready: true, missing: [] });
      const r2 = await svc.getConversations(A.ws.id, { ...as("viewer"), env: {} });
      expect(r2.reddit).toEqual({ ready: false, missing: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "REDDIT_USER_AGENT"] });
      expect(JSON.stringify(r)).not.toContain("fixture-client-secret");
    });
  });
});
