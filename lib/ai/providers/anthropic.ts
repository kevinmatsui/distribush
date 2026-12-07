import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_ANTHROPIC_BASE_URL } from "../config";
import { isTestEnv } from "../guard";
import { describeError, redactErrorText } from "../redact";
import type { AiProvider, CompleteRequest, CompleteResult, ProviderFailureKind } from "../types";

export type AnthropicProviderOptions = {
  /** From ANTHROPIC_API_KEY only. Sent as an auth header by the SDK; never logged or rendered. */
  apiKey: string;
  model: string;
  /** Validated AI_BASE_URL (lib/ai/config.ts). Always passed to the SDK so env can't redirect the key. */
  baseUrl?: string;
  /** Inject a fake fetch (tests/recorded fixtures). Required when running under a test runner. */
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Error thrown by the Anthropic provider; message already scrubbed of the key and prompt text. */
export class AnthropicRequestError extends Error {
  readonly name = "AnthropicRequestError";
  constructor(
    message: string,
    /** How the request failed; lib/ai/billing.ts decides what that means for the cap. */
    readonly kind: ProviderFailureKind,
    readonly status?: number,
  ) {
    super(message);
  }
}

function failureKind(err: unknown): ProviderFailureKind {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (err instanceof Anthropic.APIConnectionError) return "connection";
  if (err instanceof Anthropic.APIError && typeof err.status === "number") return "http";
  return "other";
}

/** Anthropic Messages API provider (official SDK). */
export function createAnthropicProvider(opts: AnthropicProviderOptions): AiProvider {
  // Guard: tests and CI must never be able to reach the live API (CLAUDE.md rule 6).
  // Checks the real process env, so callers can't spoof their way past it. The real global
  // fetch doesn't count as a fake.
  if (isTestEnv() && (!opts.fetch || opts.fetch === globalThis.fetch)) {
    throw new Error("Anthropic provider cannot be constructed in a test environment without an injected fake fetch");
  }
  if (!opts.apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  // The SDK merges ANTHROPIC_CUSTOM_HEADERS from env into every request and has no option to turn
  // that off. Refuse to start rather than let env add headers next to the API key.
  if (process.env.ANTHROPIC_CUSTOM_HEADERS) {
    throw new Error("ANTHROPIC_CUSTOM_HEADERS is set; unset it (lib/ai does not allow env-injected request headers)");
  }

  const client = new Anthropic({
    apiKey: opts.apiKey,
    // Explicit, so ANTHROPIC_BASE_URL in env is never used.
    baseURL: opts.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL,
    defaultHeaders: {},
    fetch: opts.fetch,
    // No SDK retries: every attempt must take its own cap reservation (retries live in lib/ai/client.ts).
    maxRetries: 0,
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
        const cacheWrite = u.cache_creation_input_tokens ?? 0;
        return {
          text,
          usage: {
            // Total input tokens. Cache writes bill above the base input rate (1.25x-2x), so they
            // are also reported on their own and priced at 2x by usageCostMicroUsd (lib/ai/pricing.ts).
            inputTokens: u.input_tokens + cacheWrite + (u.cache_read_input_tokens ?? 0),
            outputTokens: u.output_tokens,
            ...(cacheWrite > 0 ? { cacheWriteInputTokens: cacheWrite } : {}),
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
          failureKind(err),
          typeof status === "number" ? status : undefined,
        );
      }
    },
  };
}
