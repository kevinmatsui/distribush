import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  AiCostCapError,
  AiProviderError,
  createAiClient,
  createAnthropicProvider,
  definePrompt,
  estimateCallCostMicroUsd,
  MockProvider,
} from "@/lib/ai";
import type { AiConfig } from "@/lib/ai/config";
import { costMicroUsd } from "@/lib/ai/pricing";

/**
 * SPEC security 9: failed provider calls must not open a hole in the monthly cap.
 * Only errors that are definitely not billed (4xx incl. 429, 529 overloaded) release the
 * reservation. Timeouts, connection errors and other 5xx may have been billed upstream, so
 * their worst-case estimate keeps counting. The SDK never retries on its own; our retries
 * take a fresh reservation per attempt.
 */
describe.runIf(!!process.env.DATABASE_URL)("AI cost cap: failed and retried calls", () => {
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  const createdWorkspaces: string[] = [];

  const NOW = new Date("2026-12-15T12:00:00Z");
  const MODEL = "claude-sonnet-4-6";
  const KEY = "sk-ant-test-failures-key-000000000000";
  const noSleep = async () => {};

  const prompt = definePrompt({
    name: "fail-test",
    version: 1,
    system: "You are a test.",
    inputSchema: z.object({ q: z.string() }),
    render: (input) => `Question: ${input.q}`,
    maxTokens: 100,
  });

  const EST = estimateCallCostMicroUsd(MODEL, {
    system: prompt.system,
    messages: [{ role: "user", content: prompt.render({ q: "hi" }) }],
    maxTokens: 100,
  });
  const OK_USAGE = { input_tokens: 20, output_tokens: 10 };
  const OK_COST = costMicroUsd(MODEL, 20, 10);

  function config(capMicroUsd = EST * 100): AiConfig {
    return { provider: "anthropic", anthropicApiKey: KEY, model: MODEL, monthlyCapMicroUsd: capMicroUsd };
  }

  type Step =
    | { kind: "ok" }
    | { kind: "status"; status: number }
    | { kind: "timeout" }
    | { kind: "connection" }
    | { kind: "gate"; wait: Promise<void> };

  /** Fake fetch that plays a script of upstream behaviours (last step repeats). Never touches the network. */
  function scriptedFetch(steps: Step[]) {
    const urls: string[] = [];
    const fn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const step = steps[Math.min(urls.length, steps.length - 1)]!;
      urls.push(String(url));
      if (step.kind === "gate") {
        await step.wait;
        return okResponse();
      }
      if (step.kind === "ok") return okResponse();
      if (step.kind === "connection") throw new TypeError("fetch failed: ECONNRESET");
      if (step.kind === "timeout") {
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
          if (signal?.aborted) abort();
          signal?.addEventListener("abort", abort);
        });
      }
      return new Response(
        JSON.stringify({ type: "error", error: { type: "api_error", message: `upstream said ${step.status}` } }),
        { status: step.status, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    return { fetch: fn, urls };
  }

  function okResponse() {
    return new Response(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: MODEL,
        content: [{ type: "text", text: "pong" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: OK_USAGE,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  function aiWith(steps: Step[], opts: { cap?: number; maxAttempts?: number; sleeps?: number[] } = {}) {
    const fake = scriptedFetch(steps);
    const provider = createAnthropicProvider({ apiKey: KEY, model: MODEL, fetch: fake.fetch, timeoutMs: 30 });
    // Ticks 1 ms per reservation so rows sort in attempt order.
    let tick = 0;
    const ai = createAiClient({
      db,
      provider,
      config: config(opts.cap),
      now: () => new Date(NOW.getTime() + tick++),
      retry: {
        maxAttempts: opts.maxAttempts ?? 1,
        sleep: async (ms) => {
          opts.sleeps?.push(ms);
        },
      },
    });
    return { ai, fake };
  }

  async function makeWorkspace() {
    const [ws] = await db
      .insert(schema.workspaces)
      .values({ name: "AI cap failures WS", slug: `ai-capf-${randomUUID().slice(0, 8)}` })
      .returning();
    createdWorkspaces.push(ws!.id);
    return ws!.id;
  }

  async function rows(ws: string) {
    return db
      .select()
      .from(schema.aiCalls)
      .where(eq(schema.aiCalls.workspaceId, ws))
      .orderBy(asc(schema.aiCalls.createdAt), asc(schema.aiCalls.id));
  }

  /** What counts toward the month's spend: the same sum the cap check uses. */
  async function monthSpend(ws: string) {
    const [r] = await db
      .select({ spent: sql<string>`coalesce(sum(${schema.aiCalls.estCostMicroUsd}), 0)` })
      .from(schema.aiCalls)
      .where(
        and(
          eq(schema.aiCalls.workspaceId, ws),
          gte(schema.aiCalls.createdAt, new Date("2026-12-01T00:00:00Z")),
          lt(schema.aiCalls.createdAt, new Date("2027-01-01T00:00:00Z")),
        ),
      );
    return Number(r?.spent ?? 0);
  }

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
    db = drizzle(client, { schema });
  });

  afterAll(async () => {
    if (createdWorkspaces.length) {
      await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, createdWorkspaces));
    }
    await client.end({ timeout: 5 });
  });

  it("a client-side timeout keeps the worst-case estimate counted (the request may have been billed)", async () => {
    const ws = await makeWorkspace();
    const { ai, fake } = aiWith([{ kind: "timeout" }]);
    const err = await ai.generate(prompt, { q: "hi" }, { workspaceId: ws }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(fake.urls).toHaveLength(1); // no hidden SDK retries
    const [row] = await rows(ws);
    expect(row).toMatchObject({ status: "error", estCostMicroUsd: EST });
    expect(row!.error).toMatch(/possibly billed/i);
    expect(await monthSpend(ws)).toBe(EST);
  });

  it("a connection error keeps the worst-case estimate counted", async () => {
    const ws = await makeWorkspace();
    const { ai, fake } = aiWith([{ kind: "connection" }]);
    await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
    expect(fake.urls).toHaveLength(1);
    expect(await monthSpend(ws)).toBe(EST);
  });

  it("a 500 keeps the worst-case estimate counted, and the SDK does not retry it", async () => {
    const ws = await makeWorkspace();
    const { ai, fake } = aiWith([{ kind: "status", status: 500 }]);
    await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
    expect(fake.urls).toHaveLength(1);
    const [row] = await rows(ws);
    expect(row).toMatchObject({ status: "error", estCostMicroUsd: EST });
    expect(await monthSpend(ws)).toBe(EST);
  });

  it("a 429 is not billed: the reservation is released and the SDK does not retry it", async () => {
    const ws = await makeWorkspace();
    const { ai, fake } = aiWith([{ kind: "status", status: 429 }], { cap: EST });
    await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
    expect(fake.urls).toHaveLength(1);
    const [row] = await rows(ws);
    expect(row).toMatchObject({ status: "error", estCostMicroUsd: 0 });
    expect(await monthSpend(ws)).toBe(0);

    // Released: a call that needs the whole cap still fits.
    const next = aiWith([{ kind: "ok" }], { cap: EST });
    await expect(next.ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).resolves.toBeTruthy();
  });

  it("529 overloaded and other 4xx are released", async () => {
    for (const status of [529, 400, 401, 404]) {
      const ws = await makeWorkspace();
      const { ai } = aiWith([{ kind: "status", status }]);
      await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
      expect(await monthSpend(ws), `status ${status}`).toBe(0);
    }
  });

  it("other 5xx (502, 503, 504) keep the estimate", async () => {
    for (const status of [502, 503, 504]) {
      const ws = await makeWorkspace();
      const { ai } = aiWith([{ kind: "status", status }]);
      await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
      expect(await monthSpend(ws), `status ${status}`).toBe(EST);
    }
  });

  it("a provider error without an HTTP status is treated as possibly billed", async () => {
    const ws = await makeWorkspace();
    const ai = createAiClient({
      db,
      provider: new MockProvider({ fail: new Error("upstream went away") }),
      config: { provider: "mock", model: "mock-model", monthlyCapMicroUsd: 1_000_000 },
      now: () => NOW,
      retry: { maxAttempts: 3, sleep: noSleep },
    });
    await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toThrow(/AI provider call failed/);
    const logged = await rows(ws);
    expect(logged).toHaveLength(1); // unknown errors are not retried
    expect(logged[0]!.estCostMicroUsd).toBeGreaterThan(0);
  });

  it("retries take a fresh reservation per attempt: 500 then 529 then ok counts estimate + actual", async () => {
    const ws = await makeWorkspace();
    const sleeps: number[] = [];
    const { ai, fake } = aiWith(
      [{ kind: "status", status: 500 }, { kind: "status", status: 529 }, { kind: "ok" }],
      { maxAttempts: 3, sleeps },
    );
    const res = await ai.generate(prompt, { q: "hi" }, { workspaceId: ws });
    expect(res.text).toBe("pong");
    expect(fake.urls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);

    const logged = await rows(ws);
    expect(logged.map((r) => [r.status, r.estCostMicroUsd])).toEqual([
      ["error", EST], // 500: possibly billed
      ["error", 0], // 529: not billed
      ["ok", OK_COST],
    ]);
    expect(await monthSpend(ws)).toBe(EST + OK_COST);
  });

  it("repeated timeouts are each counted, and retries stop at the cap", async () => {
    const ws = await makeWorkspace();
    // Room for two worst-case attempts, not three.
    const { ai, fake } = aiWith([{ kind: "timeout" }], { cap: EST * 2 + Math.floor(EST / 2), maxAttempts: 3 });
    const err = await ai.generate(prompt, { q: "hi" }, { workspaceId: ws }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiCostCapError);
    expect(fake.urls).toHaveLength(2);
    const logged = await rows(ws);
    expect(logged.map((r) => r.status)).toEqual(["error", "error", "blocked_by_cap"]);
    expect(await monthSpend(ws)).toBe(EST * 2);
    expect(await monthSpend(ws)).toBeLessThanOrEqual(EST * 2 + Math.floor(EST / 2));
  });

  it("does not retry non-retryable errors (400)", async () => {
    const ws = await makeWorkspace();
    const { ai, fake } = aiWith([{ kind: "status", status: 400 }], { maxAttempts: 3 });
    await expect(ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiProviderError);
    expect(fake.urls).toHaveLength(1);
  });

  it("an in-flight call is stored as pending with the worst-case estimate, which counts toward the cap", async () => {
    const ws = await makeWorkspace();
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const fake = scriptedFetch([{ kind: "gate", wait }]);
    const provider = createAnthropicProvider({ apiKey: KEY, model: MODEL, fetch: fake.fetch, timeoutMs: 5_000 });
    const ai = createAiClient({ db, provider, config: config(EST), now: () => NOW, retry: { maxAttempts: 1, sleep: noSleep } });

    const inFlight = ai.generate(prompt, { q: "hi" }, { workspaceId: ws });
    await expect.poll(() => fake.urls.length).toBe(1);
    const [pending] = await rows(ws);
    expect(pending).toMatchObject({ status: "pending", estCostMicroUsd: EST, error: null });
    expect(await monthSpend(ws)).toBe(EST);

    // A second call can't fit while the first is in flight.
    const second = aiWith([{ kind: "ok" }], { cap: EST });
    await expect(second.ai.generate(prompt, { q: "hi" }, { workspaceId: ws })).rejects.toBeInstanceOf(AiCostCapError);
    expect(second.fake.urls).toHaveLength(0);

    release();
    await inFlight;
    const final = (await rows(ws)).find((r) => r.id === pending!.id);
    expect(final).toMatchObject({ status: "ok", estCostMicroUsd: OK_COST });
  });
});
