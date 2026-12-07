import { describe, expect, it } from "vitest";
import { createAnthropicProvider, getAiProvider, isTestEnv, MockProvider, selectAiProviderName } from "@/lib/ai";
import { parseAiConfig } from "@/lib/ai/config";
import { costMicroUsd, getModelPricing, UNKNOWN_MODEL_PRICING } from "@/lib/ai/pricing";

const KEY = "sk-ant-test-provider-key-0000000000";

describe("parseAiConfig", () => {
  it("defaults to the mock provider with a USD cap converted to micro-USD", () => {
    const c = parseAiConfig({});
    expect(c.provider).toBe("mock");
    expect(c.monthlyCapMicroUsd).toBe(50_000_000);
    expect(c.model).toMatch(/^claude-/);
  });

  it("parses decimal caps exactly", () => {
    expect(parseAiConfig({ AI_MONTHLY_CAP_USD: "12.34" }).monthlyCapMicroUsd).toBe(12_340_000);
    expect(parseAiConfig({ AI_MONTHLY_CAP_USD: "0" }).monthlyCapMicroUsd).toBe(0);
  });

  it("rejects bad values naming the variable, never echoing secret values", () => {
    expect(() => parseAiConfig({ AI_MONTHLY_CAP_USD: "-1" })).toThrow(/AI_MONTHLY_CAP_USD/);
    expect(() => parseAiConfig({ AI_PROVIDER: "openai" })).toThrow(/AI_PROVIDER/);
    try {
      parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" , AI_MONTHLY_CAP_USD: KEY });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain(KEY);
    }
  });

  it("requires ANTHROPIC_API_KEY when AI_PROVIDER=anthropic", () => {
    expect(() => parseAiConfig({ AI_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY/);
    expect(parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY }).anthropicApiKey).toBe(KEY);
  });
});

describe("pricing", () => {
  it("uses the table for known models and a conservative high estimate for unknown ones", () => {
    const sonnet = getModelPricing("claude-sonnet-4-6");
    expect(sonnet).not.toBe(UNKNOWN_MODEL_PRICING);
    const unknown = getModelPricing("some-future-model");
    expect(unknown).toBe(UNKNOWN_MODEL_PRICING);
    for (const m of ["claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-4-6"]) {
      const p = getModelPricing(m);
      expect(UNKNOWN_MODEL_PRICING.inputUsdPerMTok).toBeGreaterThanOrEqual(p.inputUsdPerMTok);
      expect(UNKNOWN_MODEL_PRICING.outputUsdPerMTok).toBeGreaterThanOrEqual(p.outputUsdPerMTok);
    }
  });

  it("computes integer micro-USD, rounding up", () => {
    // $3/MTok in, $15/MTok out == 3 and 15 micro-USD per token.
    expect(costMicroUsd("claude-sonnet-4-6", 1000, 100)).toBe(3000 + 1500);
    expect(Number.isInteger(costMicroUsd("claude-haiku-4-5", 1, 1))).toBe(true);
    expect(costMicroUsd("claude-sonnet-4-6", 0, 0)).toBe(0);
  });
});

describe("MockProvider", () => {
  it("is deterministic: same request, same text and usage", async () => {
    const req = { promptName: "summarize-signal", system: "s", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 200 };
    const a = await new MockProvider().complete(req);
    const b = await new MockProvider().complete(req);
    expect(a).toEqual(b);
    expect(a.usage.inputTokens).toBeGreaterThan(0);
    expect(a.usage.outputTokens).toBeLessThanOrEqual(200);
  });

  it("returns a deterministic default for prompts without a fixture", async () => {
    const r = await new MockProvider().complete({
      promptName: "nope",
      messages: [{ role: "user", content: "x" }],
      maxTokens: 50,
    });
    expect(r.text).toContain("nope");
  });
});

describe("provider selection guard (never hit the network from tests)", () => {
  it("detects the test environment", () => {
    expect(isTestEnv()).toBe(true);
    expect(isTestEnv({ NODE_ENV: "test" })).toBe(true);
    expect(isTestEnv({ VITEST: "true", NODE_ENV: "production" })).toBe(true);
    expect(isTestEnv({ NODE_ENV: "production" })).toBe(false);
  });

  it("forces the mock provider in tests even when AI_PROVIDER=anthropic", () => {
    const config = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(getAiProvider(config).name).toBe("mock");
    expect(getAiProvider(config, { env: { NODE_ENV: "test" } }).name).toBe("mock");
    expect(getAiProvider(config, { env: { VITEST: "1", NODE_ENV: "production" } }).name).toBe("mock");
  });

  it("selects Anthropic in tests only when a fake fetch is injected", async () => {
    const config = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    const calls: string[] = [];
    const fakeFetch = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "hello from fixture" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const p = getAiProvider(config, { fetch: fakeFetch });
    expect(p.name).toBe("anthropic");
    const res = await p.complete({
      promptName: "x",
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 20,
    });
    expect(res.text).toBe("hello from fixture");
    expect(res.usage).toEqual({ inputTokens: 15, outputTokens: 5 });
    expect(res.model).toBe("claude-sonnet-4-6");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\/v1\/messages$/);
  });

  it("refuses to construct a network-capable Anthropic client in tests", () => {
    expect(() => createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6" })).toThrow(/test/i);
  });

  it("outside tests, selects Anthropic when configured and mock otherwise", () => {
    const prod = { NODE_ENV: "production" };
    expect(selectAiProviderName(parseAiConfig({}), prod)).toBe("mock");
    const anth = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(selectAiProviderName(anth, prod)).toBe("anthropic");
    expect(selectAiProviderName(anth, { NODE_ENV: "test" })).toBe("mock");
  });

  it("the construction guard looks at the real process env, so a spoofed env can't bypass it", () => {
    const anth = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(() => getAiProvider(anth, { env: { NODE_ENV: "production" } })).toThrow(/test/i);
  });
});
