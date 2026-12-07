import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  AiSecretLeakError,
  createAiClient,
  createAnthropicProvider,
  definePrompt,
  MockProvider,
  redactErrorText,
} from "@/lib/ai";
import { summarizeSignalV1 } from "@/lib/ai/prompts/summarize-signal.v1";
import { z } from "zod";

// SPEC security 8: secrets never in prompts sent to AI providers, logs, or stored ai_calls rows.
const SENTINEL = "sk-ant-api03-SENTINEL-DO-NOT-LEAK-7f3a9c1e5b";

let consoleOutput: string[] = [];
let savedKey: string | undefined;

beforeEach(() => {
  savedKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = SENTINEL;
  consoleOutput = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
  expect(consoleOutput.join("\n")).not.toContain(SENTINEL);
});

describe("secret redaction (no DB)", () => {
  it("rendered prompts never contain the API key", () => {
    const rendered = summarizeSignalV1.render({
      platform: "reddit",
      url: "https://example.com/r/1",
      text: "I hate how slow the export is",
    });
    expect(rendered).not.toContain(SENTINEL);
    expect(summarizeSignalV1.system).not.toContain(SENTINEL);
  });

  it("redactErrorText removes keys, auth headers, known secrets and prompt text", () => {
    const prompt = "Summarise this very private customer review text please";
    const raw =
      `401 {"error":"invalid x-api-key: ${SENTINEL}"} Authorization: Bearer abc.def.ghi ` +
      `x-api-key: ${SENTINEL} sk-ant-other-key-12345678901234 while sending: ${prompt}`;
    const out = redactErrorText(raw, { secrets: [SENTINEL], promptTexts: [prompt] });
    expect(out).not.toContain(SENTINEL);
    expect(out).not.toContain("sk-ant-other-key");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain(prompt);
    expect(out).toContain("[REDACTED]");
    expect(out.length).toBeLessThanOrEqual(500);
  });

  it("the Anthropic provider sends the key only as a header, never in the body, and redacts it from errors", async () => {
    const seen: { headers: Headers; body: string }[] = [];
    const fakeFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ headers: new Headers(init?.headers), body: String(init?.body ?? "") });
      // A hostile/buggy upstream echoing the key back.
      return new Response(
        JSON.stringify({ type: "error", error: { type: "authentication_error", message: `bad key ${SENTINEL}` } }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const provider = createAnthropicProvider({ apiKey: SENTINEL, model: "claude-sonnet-4-6", fetch: fakeFetch });
    const err = await provider
      .complete({ promptName: "x", system: "sys", messages: [{ role: "user", content: "hello" }], maxTokens: 10 })
      .catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(seen).toHaveLength(1);
    // The SDK sends the key as an auth header (x-api-key or "Authorization: Bearer", depending on SDK version).
    const authHeader = seen[0]!.headers.get("x-api-key") ?? seen[0]!.headers.get("authorization");
    expect(authHeader?.replace(/^Bearer /, "")).toBe(SENTINEL);
    expect(seen[0]!.body).not.toContain(SENTINEL);
    expect((err as Error).message).not.toContain(SENTINEL);
    expect(String((err as Error).stack)).not.toContain(SENTINEL);
  });
});

describe.runIf(!!process.env.DATABASE_URL)("secrets never reach providers or ai_calls (DB)", () => {
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  const createdWorkspaces: string[] = [];

  async function makeWorkspace() {
    const [ws] = await db
      .insert(schema.workspaces)
      .values({ name: "AI secrets WS", slug: `ai-sec-${randomUUID().slice(0, 8)}` })
      .returning();
    createdWorkspaces.push(ws!.id);
    return ws!.id;
  }

  const cfg = { provider: "mock" as const, model: "mock-model", monthlyCapMicroUsd: 1_000_000 };

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    db = drizzle(client, { schema });
  });

  afterAll(async () => {
    if (createdWorkspaces.length) {
      await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, createdWorkspaces));
    }
    await client.end({ timeout: 5 });
  });

  it("requests sent to the provider and stored rows never contain the key", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: cfg });
    await ai.generateStructured(summarizeSignalV1, {
      platform: "reddit",
      url: "https://example.com/r/1",
      text: "Export takes forever and the support never replies",
    }, undefined, { workspaceId: ws });

    expect(provider.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(provider.calls)).not.toContain(SENTINEL);
    const stored = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, ws));
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toContain(SENTINEL);
  });

  it("refuses to send a prompt that contains a secret, and logs a redacted error row", async () => {
    const ws = await makeWorkspace();
    const leaky = definePrompt({
      name: "leaky",
      version: 1,
      system: "You are a test.",
      inputSchema: z.object({ note: z.string() }),
      render: (i) => `Note: ${i.note}`,
    });
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: cfg });

    // e.g. a pasted signal that happens to contain the key
    const err = await ai
      .generate(leaky, { note: `see ${process.env.ANTHROPIC_API_KEY}` }, { workspaceId: ws })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiSecretLeakError);
    expect((err as Error).message).not.toContain(SENTINEL);
    expect(provider.calls).toHaveLength(0);

    const stored = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, ws));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.status).toBe("error");
    expect(stored[0]!.estCostMicroUsd).toBe(0);
    expect(JSON.stringify(stored)).not.toContain(SENTINEL);
  });

  it("provider errors that echo the key or the prompt are stored redacted", async () => {
    const ws = await makeWorkspace();
    const userText = "Confidential: our launch date is the 14th and the price is 49 dollars";
    const provider = new MockProvider({
      fail: new Error(`request failed (x-api-key: ${SENTINEL}) body=Signal text: ${userText}`),
    });
    const ai = createAiClient({ db, provider, config: cfg });
    const p = definePrompt({
      name: "echo",
      version: 1,
      system: "sys",
      inputSchema: z.object({ t: z.string() }),
      render: (i) => `Signal text: ${i.t}`,
    });
    const err = await ai.generate(p, { t: userText }, { workspaceId: ws }).catch((e: unknown) => e as Error);
    expect((err as Error).message).not.toContain(SENTINEL);
    expect((err as Error).message).not.toContain(userText);

    const [row] = await db.select().from(schema.aiCalls).where(eq(schema.aiCalls.workspaceId, ws));
    expect(row!.status).toBe("error");
    expect(row!.error).not.toContain(SENTINEL);
    expect(row!.error).not.toContain(userText);
    expect(row!.error).toContain("[REDACTED]");
  });
});
