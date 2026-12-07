import type { AiUsage } from "./types";

/**
 * Price table used for ai_calls.est_cost_micro_usd and the monthly cap.
 * USD per million tokens == micro-USD per token. Estimates only: the owner should keep
 * this in sync with Anthropic's published pricing. Unknown models use a deliberately
 * high price so the cap errs on the side of blocking.
 */
export type ModelPricing = { inputUsdPerMTok: number; outputUsdPerMTok: number };

export const MODEL_PRICING: Record<string, ModelPricing> = {
  "claude-opus-4-6": { inputUsdPerMTok: 5, outputUsdPerMTok: 25 },
  "claude-opus-4-5": { inputUsdPerMTok: 5, outputUsdPerMTok: 25 },
  "claude-sonnet-4-6": { inputUsdPerMTok: 3, outputUsdPerMTok: 15 },
  "claude-sonnet-4-5": { inputUsdPerMTok: 3, outputUsdPerMTok: 15 },
  "claude-haiku-4-5": { inputUsdPerMTok: 1, outputUsdPerMTok: 5 },
  // Deterministic mock provider: cheap but non-zero so cap logic is exercised in tests.
  "mock-model": { inputUsdPerMTok: 1, outputUsdPerMTok: 2 },
};

/** Conservative fallback (highest Claude list price) for models not in the table. */
export const UNKNOWN_MODEL_PRICING: ModelPricing = { inputUsdPerMTok: 15, outputUsdPerMTok: 75 };

export function getModelPricing(model: string): ModelPricing {
  if (Object.prototype.hasOwnProperty.call(MODEL_PRICING, model)) return MODEL_PRICING[model]!;
  // Dated snapshots, e.g. "claude-haiku-4-5-20251001" -> "claude-haiku-4-5".
  const base = model.replace(/-\d{8}$/, "");
  if (base !== model && Object.prototype.hasOwnProperty.call(MODEL_PRICING, base)) return MODEL_PRICING[base]!;
  return UNKNOWN_MODEL_PRICING;
}

/** Integer micro-USD, rounded up. */
export function costMicroUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = getModelPricing(model);
  return Math.ceil(inputTokens * p.inputUsdPerMTok + outputTokens * p.outputUsdPerMTok);
}

/**
 * Upper bound on the billed cost of a completed call. Cache writes bill at 1.25x (5-minute TTL)
 * or 2x (1-hour TTL) the base input rate, so each cache-write token is counted at 2x. Cache reads
 * bill at 0.1x but are counted at the full base rate (inputTokens already includes them).
 */
export function usageCostMicroUsd(model: string, usage: AiUsage): number {
  return costMicroUsd(model, usage.inputTokens + (usage.cacheWriteInputTokens ?? 0), usage.outputTokens);
}
