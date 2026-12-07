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

export type AiUsage = { inputTokens: number; outputTokens: number };

export type CompleteResult = {
  text: string;
  usage: AiUsage;
  /** Model that actually served the request. */
  model: string;
};

export interface AiProvider {
  /** Stored in ai_calls.provider. */
  readonly name: "mock" | "anthropic";
  readonly defaultModel: string;
  complete(req: CompleteRequest): Promise<CompleteResult>;
}
