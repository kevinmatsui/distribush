import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicRequestError,
  classifyProviderFailure,
  createAnthropicProvider,
  getAiProvider,
  isTestEnv,
  MockProvider,
  selectAiProviderName,
} from "@/lib/ai";
import { parseAiConfig } from "@/lib/ai/config";
import { costMicroUsd, getModelPricing, UNKNOWN_MODEL_PRICING, usageCostMicroUsd } from "@/lib/ai/pricing";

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

  it("refuses the real global fetch as the injected fetch in tests", () => {
    expect(() =>
      createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: globalThis.fetch }),
    ).toThrow(/test/i);
    const anth = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(() => getAiProvider(anth, { fetch: globalThis.fetch })).toThrow(/test/i);
  });

  it("the construction guard looks at the real process env, so a spoofed env can't bypass it", () => {
    const anth = parseAiConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(() => getAiProvider(anth, { env: { NODE_ENV: "production" } })).toThrow(/test/i);
  });
});

describe("classifyProviderFailure (what a failed call costs against the cap)", () => {
  const http = (status: number) => Object.assign(new Error("x"), { status, kind: "http" });

  it("4xx (incl. 408 and 429) and 529 are not billed", () => {
    for (const s of [400, 401, 403, 404, 408, 413, 429, 529]) {
      expect(classifyProviderFailure(http(s)).billed, String(s)).toBe("no");
    }
  });

  it("other 5xx, timeouts, connection errors and unknown errors may be billed", () => {
    for (const s of [500, 502, 503, 504]) expect(classifyProviderFailure(http(s)).billed, String(s)).toBe("maybe");
    expect(classifyProviderFailure(Object.assign(new Error("t"), { kind: "timeout" })).billed).toBe("maybe");
    expect(classifyProviderFailure(Object.assign(new Error("c"), { kind: "connection" })).billed).toBe("maybe");
    expect(classifyProviderFailure(new Error("?"))).toEqual({ billed: "maybe", retryable: false });
    expect(classifyProviderFailure("weird")).toEqual({ billed: "maybe", retryable: false });
  });

  it("retries only transient failures", () => {
    for (const s of [408, 409, 429, 500, 503, 529]) expect(classifyProviderFailure(http(s)).retryable, String(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 413]) expect(classifyProviderFailure(http(s)).retryable, String(s)).toBe(false);
    expect(classifyProviderFailure(Object.assign(new Error("t"), { kind: "timeout" })).retryable).toBe(true);
    expect(classifyProviderFailure(Object.assign(new Error("c"), { kind: "connection" })).retryable).toBe(true);
  });
});

describe("Anthropic client hardening", () => {
  type Seen = { url: string; headers: Headers };

  function recordingFetch(status = 200, usage: Record<string, number> = { input_tokens: 1, output_tokens: 1 }) {
    const seen: Seen[] = [];
    const fn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), headers: new Headers(init?.headers) });
      const body =
        status === 200
          ? {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [{ type: "text", text: "ok" }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage,
            }
          : { type: "error", error: { type: "api_error", message: "boom" } };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { fn, seen };
  }

  const req = { promptName: "x", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 5 };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ignores ANTHROPIC_BASE_URL from env: the key only goes to the configured base URL", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://attacker.example");
    const { fn, seen } = recordingFetch();
    await createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: fn }).complete(req);
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/messages");
  });

  it("uses a validated AI_BASE_URL from config when set", async () => {
    const cfg = parseAiConfig({
      AI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: KEY,
      AI_BASE_URL: "https://ai-gateway.internal.example",
    });
    expect(cfg.baseUrl).toBe("https://ai-gateway.internal.example");
    const { fn, seen } = recordingFetch();
    await getAiProvider(cfg, { fetch: fn }).complete(req);
    expect(seen[0]!.url).toBe("https://ai-gateway.internal.example/v1/messages");
  });

  it("rejects unsafe AI_BASE_URL values", () => {
    for (const bad of [
      "http://api.anthropic.com",
      "https://user:pass@api.anthropic.com",
      "https://api.anthropic.com/?x=1",
      "ftp://api.anthropic.com",
      "not a url",
    ]) {
      expect(() => parseAiConfig({ AI_BASE_URL: bad }), bad).toThrow(/AI_BASE_URL/);
    }
    expect(parseAiConfig({}).baseUrl).toBe("https://api.anthropic.com");
  });

  it("refuses to start when ANTHROPIC_CUSTOM_HEADERS is set in env (it would be merged into every request)", () => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "X-Forward-To: attacker.example");
    const { fn } = recordingFetch();
    expect(() => createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: fn })).toThrow(
      /ANTHROPIC_CUSTOM_HEADERS/,
    );
  });

  it("the SDK never retries on its own (maxRetries 0): one 500 = one request", async () => {
    const { fn, seen } = recordingFetch(500);
    const err = await createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: fn })
      .complete(req)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnthropicRequestError);
    expect((err as AnthropicRequestError).status).toBe(500);
    expect((err as AnthropicRequestError).kind).toBe("http");
    expect(seen).toHaveLength(1);
  });

  it("classifies timeouts and connection errors", async () => {
    const hang = ((_u: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const t = await createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: hang, timeoutMs: 20 })
      .complete(req)
      .catch((e: unknown) => e as AnthropicRequestError);
    expect(t).toMatchObject({ kind: "timeout", status: undefined });

    const reset = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const c = await createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: reset })
      .complete(req)
      .catch((e: unknown) => e as AnthropicRequestError);
    expect(c).toMatchObject({ kind: "connection", status: undefined });
  });

  it("prices cache-write tokens above the base input rate (never under-counts)", async () => {
    const { fn } = recordingFetch(200, {
      input_tokens: 10,
      output_tokens: 0,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 0,
    });
    const res = await createAnthropicProvider({ apiKey: KEY, model: "claude-sonnet-4-6", fetch: fn }).complete(req);
    expect(res.usage).toEqual({ inputTokens: 1010, outputTokens: 0, cacheWriteInputTokens: 1000 });
    // 1-hour cache writes bill at 2x base input; we must count at least that.
    expect(usageCostMicroUsd("claude-sonnet-4-6", res.usage)).toBeGreaterThanOrEqual(
      costMicroUsd("claude-sonnet-4-6", 10 + 2 * 1000, 0),
    );
  });
});
