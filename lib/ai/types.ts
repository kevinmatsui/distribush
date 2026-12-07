/** Provider-neutral request/response types for lib/ai. */

export type AiMessage = { role: "user" | "assistant"; content: string };

export type CompleteRequest = {
  /** Name of the prompt this call renders (used for logging and by the mock provider). */
  promptName: string;
  system?: string;
  messages: AiMessage[];
  maxTokens: number;
  /** Overrides the provider's default model. */
  model?: string;
};

export type AiUsage = {
  /** All input tokens, including cache writes and cache reads. */
  inputTokens: number;
  outputTokens: number;
  /** Of inputTokens, how many were cache writes (billed above the base input rate). Omitted when 0. */
  cacheWriteInputTokens?: number;
};

export type CompleteResult = {
  text: string;
  usage: AiUsage;
  /** Model that actually served the request. */
  model: string;
};

/**
 * How a provider request failed. Providers attach it (plus `status` for HTTP errors) to the
 * errors they throw; lib/ai/billing.ts maps it to "was this billed?" and "may we retry?".
 */
export type ProviderFailureKind = "http" | "timeout" | "connection" | "other";

export interface AiProvider {
  /** Stored in ai_calls.provider. */
  readonly name: "mock" | "anthropic";
  readonly defaultModel: string;
  complete(req: CompleteRequest): Promise<CompleteResult>;
}
