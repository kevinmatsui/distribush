import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { isTestEnv } from "../guard";
import { describeError, redactErrorText } from "../redact";
import type { AiProvider, CompleteRequest, CompleteResult } from "../types";

export type AnthropicProviderOptions = {
  /** From ANTHROPIC_API_KEY only. Sent as the x-api-key header by the SDK; never logged or rendered. */
  apiKey: string;
  model: string;
  /** Inject a fake fetch (tests/recorded fixtures). Required when running under a test runner. */
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Error thrown by the Anthropic provider; message already scrubbed of the key and prompt text. */
export class AnthropicRequestError extends Error {
  readonly name = "AnthropicRequestError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Anthropic Messages API provider (official SDK). */
export function createAnthropicProvider(opts: AnthropicProviderOptions): AiProvider {
  // Guard: tests and CI must never be able to reach the live API (CLAUDE.md rule 6).
  // Checks the real process env, so callers can't spoof their way past it.
  if (isTestEnv() && !opts.fetch) {
    throw new Error("Anthropic provider cannot be constructed in a test environment without an injected fake fetch");
  }
  if (!opts.apiKey) throw new Error("ANTHROPIC_API_KEY is not set");

  const client = new Anthropic({
    apiKey: opts.apiKey,
    fetch: opts.fetch,
    maxRetries: 2,
    timeout: opts.timeoutMs ?? 60_000,
    // The SDK must not log requests/headers.
    logLevel: "off",
  });

  return {
    name: "anthropic",
    defaultModel: opts.model,
    async complete(req: CompleteRequest): Promise<CompleteResult> {
      try {
        const msg = await client.messages.create({
          model: req.model ?? opts.model,
          max_tokens: req.maxTokens,
          ...(req.system ? { system: req.system } : {}),
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        });
        const text = msg.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("");
        const u = msg.usage;
        return {
          text,
          usage: {
            // Cached input tokens are billed too; counting them at the full input rate keeps estimates conservative.
            inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
            outputTokens: u.output_tokens,
          },
          model: msg.model,
        };
      } catch (err) {
        // Re-throw a fresh error (no `cause`) so the SDK error, its headers and any echoed
        // request body can't leak into logs via the cause chain.
        const status = (err as { status?: unknown }).status;
        const promptTexts = [req.system ?? "", ...req.messages.map((m) => m.content)];
        throw new AnthropicRequestError(
          redactErrorText(describeError(err), { secrets: [opts.apiKey], promptTexts }),
          typeof status === "number" ? status : undefined,
        );
      }
    },
  };
}
