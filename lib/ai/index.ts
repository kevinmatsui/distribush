import "server-only";

export {
  createAiClient,
  type AiClient,
  type CallOptions,
  type GenerateResult,
  type RetryPolicy,
  type StructuredResult,
} from "./client";
export { aiConfig, parseAiConfig, type AiConfig } from "./config";
export { estimateCallCostMicroUsd, monthWindowUtc } from "./cap";
export { classifyProviderFailure, type FailureClass } from "./billing";
export { AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError } from "./errors";
export { isTestEnv } from "./guard";
export { getAiProvider, selectAiProviderName } from "./provider";
export { createAnthropicProvider, AnthropicRequestError } from "./providers/anthropic";
export { MockProvider, MOCK_MODEL } from "./providers/mock";
export { definePrompt, type PromptDefinition } from "./prompts/types";
export { redactErrorText } from "./redact";
export type { AiMessage, AiProvider, AiUsage, CompleteRequest, CompleteResult } from "./types";
