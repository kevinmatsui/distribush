import type { AiProvider, CompleteRequest, CompleteResult } from "../types";
import { MOCK_FIXTURES } from "./fixtures";

export const MOCK_MODEL = "mock-model";

type MockResponse = string | string[] | ((req: CompleteRequest) => string);

export type MockProviderOptions = {
  /** Per prompt name: a fixed text, a sequence (last one repeats), or a function. Falls back to MOCK_FIXTURES. */
  responses?: Record<string, MockResponse>;
  /** Simulated latency, for concurrency tests. */
  delayMs?: number;
  /** Make every call reject with this error. */
  fail?: Error;
};

/** ~4 chars per token, deterministic. */
export function mockTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Deterministic provider used by default in dev and always in tests. Never touches the network.
 * Records requests in `calls` so tests can inspect exactly what would have been sent.
 */
export class MockProvider implements AiProvider {
  readonly name = "mock" as const;
  readonly defaultModel = MOCK_MODEL;
  readonly calls: CompleteRequest[] = [];
  private readonly counters = new Map<string, number>();

  constructor(private readonly opts: MockProviderOptions = {}) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.calls.push(structuredClone(req));
    if (this.opts.delayMs) await new Promise((r) => setTimeout(r, this.opts.delayMs));
    if (this.opts.fail) throw this.opts.fail;

    const text = this.respond(req);
    const inputText = [req.system ?? "", ...req.messages.map((m) => m.content)].join("\n");
    return {
      text,
      usage: { inputTokens: mockTokens(inputText), outputTokens: Math.min(req.maxTokens, mockTokens(text)) },
      model: req.model ?? MOCK_MODEL,
    };
  }

  private respond(req: CompleteRequest): string {
    const configured = this.opts.responses?.[req.promptName];
    if (typeof configured === "function") return configured(req);
    if (Array.isArray(configured)) {
      const n = this.counters.get(req.promptName) ?? 0;
      this.counters.set(req.promptName, n + 1);
      return configured[Math.min(n, configured.length - 1)] ?? "";
    }
    if (typeof configured === "string") return configured;
    const fixture = MOCK_FIXTURES[req.promptName];
    if (typeof fixture === "function") return fixture(req);
    return fixture ?? `[mock response for ${req.promptName}]`;
  }
}
