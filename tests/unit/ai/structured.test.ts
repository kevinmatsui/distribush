import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { AiStructuredOutputError, createAiClient, definePrompt, MockProvider } from "@/lib/ai";
import { extractJson } from "@/lib/ai/json";
import { summarizeSignalV1 } from "@/lib/ai/prompts/summarize-signal.v1";

describe("extractJson", () => {
  it("parses bare JSON, fenced JSON and JSON surrounded by prose", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here you go:\n```json\n{"a":[1,2]}\n```\nThanks')).toEqual({ a: [1, 2] });
    expect(extractJson('Sure! {"a":"}"} done')).toEqual({ a: "}" });
    expect(extractJson("[1,2,3]")).toEqual([1, 2, 3]);
  });

  it("throws on output without JSON", () => {
    expect(() => extractJson("no json here")).toThrow();
    expect(() => extractJson("{not: valid}")).toThrow();
  });
});

describe.runIf(!!process.env.DATABASE_URL)("generateStructured", () => {
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase<typeof schema>;
  const createdWorkspaces: string[] = [];
  const cfg = { provider: "mock" as const, model: "mock-model", monthlyCapMicroUsd: 1_000_000 };

  const scorePrompt = definePrompt({
    name: "score-test",
    version: 3,
    system: "Return JSON.",
    inputSchema: z.object({ text: z.string() }),
    render: (i) => `Score: ${i.text}`,
    outputSchema: z.object({ score: z.number().int().min(0).max(10), label: z.string() }),
  });

  async function makeWorkspace() {
    const [ws] = await db
      .insert(schema.workspaces)
      .values({ name: "AI structured WS", slug: `ai-st-${randomUUID().slice(0, 8)}` })
      .returning();
    createdWorkspaces.push(ws!.id);
    return ws!.id;
  }

  async function rows(ws: string) {
    return db
      .select()
      .from(schema.aiCalls)
      .where(eq(schema.aiCalls.workspaceId, ws))
      .orderBy(asc(schema.aiCalls.createdAt));
  }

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

  it("returns validated data on the first valid answer (one call)", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({ responses: { "score-test": '{"score": 7, "label": "good"}' } });
    const ai = createAiClient({ db, provider, config: cfg });
    const res = await ai.generateStructured(scorePrompt, { text: "x" }, undefined, { workspaceId: ws });
    expect(res.data).toEqual({ score: 7, label: "good" });
    expect(res.attempts).toBe(1);
    expect(provider.calls).toHaveLength(1);
    const logged = await rows(ws);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ status: "ok", promptName: "score-test", promptVersion: 3 });
  });

  it("retries once with the validation error fed back, then succeeds", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({
      responses: { "score-test": ['{"score": 42, "label": "too high"}', '{"score": 9, "label": "fixed"}'] },
    });
    const ai = createAiClient({ db, provider, config: cfg });
    const res = await ai.generateStructured(scorePrompt, { text: "x" }, undefined, { workspaceId: ws });
    expect(res.data).toEqual({ score: 9, label: "fixed" });
    expect(res.attempts).toBe(2);
    expect(provider.calls).toHaveLength(2);

    const retry = provider.calls[1]!;
    expect(retry.messages).toHaveLength(3);
    expect(retry.messages[1]).toEqual({ role: "assistant", content: '{"score": 42, "label": "too high"}' });
    expect(retry.messages[2]!.role).toBe("user");
    expect(retry.messages[2]!.content).toMatch(/score/);
    expect(retry.messages[2]!.content).toMatch(/10/); // the Zod "max 10" message

    expect((await rows(ws)).map((r) => r.status)).toEqual(["ok", "ok"]);
  });

  it("throws a typed error after the single retry also fails, without a third call", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({ responses: { "score-test": ["not json at all", '{"score": "seven"}'] } });
    const ai = createAiClient({ db, provider, config: cfg });
    const err = await ai
      .generateStructured(scorePrompt, { text: "x" }, undefined, { workspaceId: ws })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiStructuredOutputError);
    const e = err as AiStructuredOutputError;
    expect(e.promptName).toBe("score-test");
    expect(e.attempts).toBe(2);
    expect(e.issues.join(" ")).toMatch(/score|label/);
    expect(provider.calls).toHaveLength(2);
    expect(await rows(ws)).toHaveLength(2);
  });

  it("does not send an empty assistant turn on the retry", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({ responses: { "score-test": ["", '{"score": 3, "label": "ok"}'] } });
    const ai = createAiClient({ db, provider, config: cfg });
    const res = await ai.generateStructured(scorePrompt, { text: "x" }, undefined, { workspaceId: ws });
    expect(res.data).toEqual({ score: 3, label: "ok" });
    const retry = provider.calls[1]!;
    expect(retry.messages.every((m) => m.content.trim() !== "")).toBe(true);
    expect(retry.messages.some((m) => m.role === "assistant")).toBe(false);
    // Roles still alternate, starting and ending with the user.
    expect(retry.messages.map((m) => m.role)).toEqual(["user"]);
    expect(retry.messages[0]!.content).toContain("Score: x");
    expect(retry.messages[0]!.content).toMatch(/did not match the required JSON format/);
  });

  it("AiStructuredOutputError carries issue paths and codes only, never Zod messages that echo model output", async () => {
    const ws = await makeWorkspace();
    const echo = "MODEL_SAID_SOMETHING_SENSITIVE";
    const provider = new MockProvider({ responses: { "score-test": `{"score": 1, "label": "${echo}"}` } });
    const ai = createAiClient({ db, provider, config: cfg });
    const strict = z.object({ score: z.number(), label: z.enum(["good", "bad"]) });
    const err = (await ai
      .generateStructured(scorePrompt, { text: "x" }, strict, { workspaceId: ws })
      .catch((e: unknown) => e)) as AiStructuredOutputError;
    expect(err).toBeInstanceOf(AiStructuredOutputError);
    expect(err.issues).toEqual(["label: invalid_enum_value"]);
    expect(err.message).not.toContain(echo);
    expect(JSON.stringify(err)).not.toContain(echo);
  });

  it("an explicit schema overrides the prompt's outputSchema", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider({ responses: { "score-test": '{"anything": true}' } });
    const ai = createAiClient({ db, provider, config: cfg });
    const res = await ai.generateStructured(scorePrompt, { text: "x" }, z.object({ anything: z.boolean() }), {
      workspaceId: ws,
    });
    expect(res.data).toEqual({ anything: true });
  });

  it("the example summarize-signal prompt works end to end with the mock fixture", async () => {
    const ws = await makeWorkspace();
    const ai = createAiClient({ db, provider: new MockProvider(), config: cfg });
    const input = { platform: "reddit", url: "https://example.com/r/2", text: "Sync breaks every Monday" };
    const a = await ai.generateStructured(summarizeSignalV1, input, undefined, { workspaceId: ws });
    const b = await ai.generateStructured(summarizeSignalV1, input, undefined, { workspaceId: ws });
    expect(a.data).toEqual(b.data); // deterministic
    expect(a.usage).toEqual(b.usage);
    expect(summarizeSignalV1.outputSchema!.parse(a.data)).toBeTruthy();
  });

  it("rejects invalid prompt input before any call or cap check", async () => {
    const ws = await makeWorkspace();
    const provider = new MockProvider();
    const ai = createAiClient({ db, provider, config: cfg });
    await expect(
      ai.generate(scorePrompt, { text: 5 } as unknown as { text: string }, { workspaceId: ws }),
    ).rejects.toThrow();
    expect(provider.calls).toHaveLength(0);
    expect(await rows(ws)).toHaveLength(0);
  });
});
