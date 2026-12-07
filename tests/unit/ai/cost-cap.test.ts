import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { AiCostCapError, createAiClient, definePrompt, estimateCallCostMicroUsd, MockProvider } from "@/lib/ai";
import type { AiConfig } from "@/lib/ai/config";

// In CI the DB-backed cap tests are mandatory: a missing DATABASE_URL must fail the run, not skip them.
describe("AI cost cap test prerequisites", () => {
  it("DATABASE_URL is set whenever CI is set", () => {
    if (process.env.CI) {
      expect(process.env.DATABASE_URL, "DB-backed AI cost cap tests must not be skipped in CI").toBeTruthy();
    }
  });
});

// Cost-cap enforcement (SPEC security 9) against a real Postgres (migrated in tests/global-setup.ts).
describe.runIf(!!process.env.DATABASE_URL)("AI monthly cost cap", () => {
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  const createdWorkspaces: string[] = [];

  const NOW = new Date("2026-12-15T12:00:00Z");
  const CAP = 10_000; // micro-USD = $0.01

  const pingPrompt = definePrompt({
    name: "cap-test",
    version: 1,
    system: "You are a test.",
    inputSchema: z.object({ q: z.string() }),
    render: (input) => `Question: ${input.q}`,
    maxTokens: 100,
  });

  function config(over: Partial<AiConfig> = {}): AiConfig {
    return { provider: "mock", model: "mock-model", monthlyCapMicroUsd: CAP, ...over };
  }

  /** Estimated worst-case cost of one pingPrompt call, as computed by the client before calling. */
  function oneCallEstimate() {
    return estimateCallCostMicroUsd("mock-model", {
      system: pingPrompt.system,
      messages: [{ role: "user", content: pingPrompt.render({ q: "hi" }) }],
      maxTokens: 100,
    });
  }

  async function makeWorkspace() {
    const [ws] = await db
      .insert(schema.workspaces)
      .values({ name: "AI cap WS", slug: `ai-cap-${randomUUID().slice(0, 8)}` })
      .returning();
    createdWorkspaces.push(ws!.id);
    return ws!.id;
  }

  async function addSpend(workspaceId: string, micro: number, createdAt: Date) {
    await db.insert(schema.aiCalls).values({
      workspaceId,
      provider: "mock",
      model: "mock-model",
      promptName: "prior",
      promptVersion: 1,
      estCostMicroUsd: micro,
      status: "ok",
      createdAt,
    });
  }

  async function rows(workspaceId: string) {
    return db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, workspaceId));
  }

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 8, onnotice: () => {} });
    db = drizzle(client, { schema });
  });

  afterAll(async () => {
    if (createdWorkspaces.length) {
      await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, createdWorkspaces));
    }
    await client.end({ timeout: 5 });
  });

  it("allows a call under the cap and logs an ok row with tokens and cost", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({ responses: { "cap-test": "pong" } });
    const ai = createAiClient({ db, provider, config: config(), now: () => NOW });

    const res = await ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws });
    expect(res.text).toBe("pong");
    expect(provider.calls).toHaveLength(1);

    const logged = await rows(ws);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      status: "ok",
      provider: "mock",
      model: "mock-model",
      promptName: "cap-test",
      promptVersion: 1,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      error: null,
    });
    expect(logged[0]!.inputTokens).toBeGreaterThan(0);
    expect(logged[0]!.estCostMicroUsd).toBeGreaterThan(0);
    // Actual cost never exceeds the pre-call worst-case estimate.
    expect(logged[0]!.estCostMicroUsd).toBeLessThanOrEqual(oneCallEstimate());
    expect(logged[0]!.createdAt.toISOString()).toBe(NOW.toISOString());
  });

  it("blocks when the month's spend is exactly at the cap, logs blocked_by_cap and never calls the provider", async () => {
    const ws = await makeWorkspace();
    await addSpend(ws, CAP, new Date("2026-12-02T00:00:00Z"));
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: config(), now: () => NOW });

    const err = await ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiCostCapError);
    expect((err as AiCostCapError).message).toMatch(/monthly AI cost cap reached/i);
    expect((err as AiCostCapError).spentMicroUsd).toBe(CAP);
    expect((err as AiCostCapError).capMicroUsd).toBe(CAP);
    expect(provider.calls).toHaveLength(0);

    const blocked = (await rows(ws)).filter((r) => r.status === "blocked_by_cap");
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ estCostMicroUsd: 0, inputTokens: 0, outputTokens: 0, promptName: "cap-test" });
    expect(blocked[0]!.error).toMatch(/cap/i);
  });

  it("blocks when the month's spend is over the cap", async () => {
    const ws = await makeWorkspace();
    await addSpend(ws, CAP + 5_000, new Date("2026-12-10T00:00:00Z"));
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: config(), now: () => NOW });

    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiCostCapError);
    expect(provider.calls).toHaveLength(0);
  });

  it("blocks when the pre-call estimate would push spend past the cap", async () => {
    const ws = await makeWorkspace();
    await addSpend(ws, CAP - oneCallEstimate() + 1, new Date("2026-12-10T00:00:00Z"));
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: config(), now: () => NOW });

    const err = await ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiCostCapError);
    // Spend is still under the cap: it is the estimate that trips it.
    expect((err as AiCostCapError).message).toMatch(/would exceed the monthly AI cap/i);
    expect((err as AiCostCapError).message).not.toMatch(/cap reached/i);
    expect(provider.calls).toHaveLength(0);
  });

  it("allows a call whose estimate lands exactly on the cap", async () => {
    const ws = await makeWorkspace();
    await addSpend(ws, CAP - oneCallEstimate(), new Date("2026-12-10T00:00:00Z"));
    const ai = createAiClient({ db, provider: new MockProvider(), config: config(), now: () => NOW });

    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).resolves.toBeTruthy();
  });

  it("only counts the current calendar month (UTC)", async () => {
    const ws = await makeWorkspace();
    // Last instant of November counts for November only.
    await addSpend(ws, CAP * 10, new Date("2026-11-30T23:59:59.999Z"));
    const firstOfDec = new Date("2026-12-01T00:00:00.000Z");
    const ai = createAiClient({ db, provider: new MockProvider(), config: config(), now: () => firstOfDec });
    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).resolves.toBeTruthy();

    // Spend stamped exactly at the start of December counts for December.
    await addSpend(ws, CAP, firstOfDec);
    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiCostCapError);

    // ...and is forgotten again on January 1st.
    const jan = createAiClient({
      db,
      provider: new MockProvider(),
      config: config(),
      now: () => new Date("2027-01-01T00:00:00Z"),
    });
    await expect(jan.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).resolves.toBeTruthy();
  });

  it("does not count another workspace's spend", async () => {
    const rich = await makeWorkspace();
    const other = await makeWorkspace();
    await addSpend(rich, CAP * 3, new Date("2026-12-05T00:00:00Z"));
    const ai = createAiClient({ db, provider: new MockProvider(), config: config(), now: () => NOW });

    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: rich })).rejects.toBeInstanceOf(AiCostCapError);
    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: other })).resolves.toBeTruthy();
  });

  it("blocks every call when the cap is 0", async () => {
    const ws = await makeWorkspace();
    const ai = createAiClient({
      db,
      provider: new MockProvider(),
      config: config({ monthlyCapMicroUsd: 0 }),
      now: () => NOW,
    });
    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiCostCapError);
  });

  it("serialises concurrent calls so in-flight reservations count against the cap", async () => {
    const ws = await makeWorkspace();
    const est = oneCallEstimate();
    // Room for exactly 2 worst-case calls.
    const ai = createAiClient({
      db,
      provider: new MockProvider({ delayMs: 300 }),
      config: config({ monthlyCapMicroUsd: est * 2 + Math.floor(est / 2) }),
      now: () => NOW,
    });

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const capped = results.filter((r) => r.status === "rejected" && r.reason instanceof AiCostCapError);
    expect(ok).toHaveLength(2);
    expect(capped).toHaveLength(4);

    const logged = await rows(ws);
    expect(logged.filter((r) => r.status === "ok")).toHaveLength(2);
    expect(logged.filter((r) => r.status === "blocked_by_cap")).toHaveLength(4);
    const total = logged.reduce((s, r) => s + r.estCostMicroUsd, 0);
    expect(total).toBeLessThanOrEqual(est * 2 + Math.floor(est / 2));
  });

  it("logs a not-billed provider failure (429) as an error row with no cost, and releases the reservation", async () => {
    const ws = await makeWorkspace();
    const est = oneCallEstimate();
    const failing = new MockProvider({ fail: Object.assign(new Error("upstream overloaded"), { status: 429 }) });
    const ai = createAiClient({
      db,
      provider: failing,
      config: config({ monthlyCapMicroUsd: est }),
      now: () => NOW,
      retry: { maxAttempts: 1, sleep: async () => {} },
    });

    await expect(ai.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).rejects.toThrow(/AI provider call failed/);
    const [row] = await db
      .select()
      .from(schema.aiCalls)
      .where(and(eq(schema.aiCalls.workspaceId, ws), eq(schema.aiCalls.status, "error")));
    expect(row).toMatchObject({ estCostMicroUsd: 0, inputTokens: 0, outputTokens: 0 });
    expect(row!.error).toContain("upstream overloaded");

    // The failed call's reservation no longer counts, so a call that fits exactly is still allowed.
    const ok = createAiClient({
      db,
      provider: new MockProvider(),
      config: config({ monthlyCapMicroUsd: est }),
      now: () => NOW,
    });
    await expect(ok.generate(pingPrompt, { q: "hi" }, { workspaceId: ws })).resolves.toBeTruthy();
  });
});
