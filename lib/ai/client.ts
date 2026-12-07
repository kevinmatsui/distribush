import "server-only";
import type { z } from "zod";
import { getDb } from "@/lib/db";
import { finalizeCall, logRejectedCall, reserveWithinCap, estimateCallCostMicroUsd, type AiDb, type CallMeta } from "./cap";
import { aiConfig, type AiConfig } from "./config";
import { AiCostCapError, AiProviderError, AiSecretLeakError, AiStructuredOutputError } from "./errors";
import { extractJson } from "./json";
import { getAiProvider } from "./provider";
import type { PromptDefinition } from "./prompts/types";
import { classifyProviderFailure } from "./billing";
import { usageCostMicroUsd } from "./pricing";
import { collectSecrets, describeError, findLeakedSecrets, redactErrorText } from "./redact";
import type { AiMessage, AiProvider, AiUsage } from "./types";

const DEFAULT_MAX_TOKENS = 1024;

export type CallOptions = {
  workspaceId: string;
  model?: string;
  maxTokens?: number;
};

export type GenerateResult = {
  text: string;
  usage: AiUsage;
  model: string;
  costMicroUsd: number;
  callId: string;
};

export type StructuredResult<T> = {
  data: T;
  text: string;
  /** 1, or 2 if the single retry was needed. */
  attempts: number;
  /** Summed over attempts. */
  usage: AiUsage;
  costMicroUsd: number;
};

export type AiClientDeps = {
  db?: AiDb;
  provider?: AiProvider;
  config?: AiConfig;
  /** Clock, injectable for month-boundary tests. */
  now?: () => Date;
  /** Retries for transient provider failures (lib/ai/billing.ts). Each attempt is reserved and capped separately. */
  retry?: Partial<RetryPolicy>;
};

export type RetryPolicy = {
  /** Total attempts per call, including the first. 1 disables retries. */
  maxAttempts: number;
  /** Delay before retry n (1-based) is baseDelayMs * 2^(n-1). */
  baseDelayMs: number;
  sleep: (ms: number) => Promise<void>;
};

const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * Server-side entry point for every AI call. Each call:
 * 1. validates prompt input with the prompt's Zod schema;
 * 2. refuses to send text containing a secret env value;
 * 3. checks the workspace's monthly cap and reserves a worst-case estimate as a pending row (lib/ai/cap.ts);
 * 4. calls the provider and records the outcome in ai_calls (ok / error / blocked_by_cap). Failed
 *    calls release the reservation only when definitely not billed (lib/ai/billing.ts);
 * 5. retries transient failures, re-checking the cap and taking a new reservation per attempt.
 */
export function createAiClient(deps: AiClientDeps = {}) {
  const config = deps.config ?? aiConfig();
  const provider = deps.provider ?? getAiProvider(config);
  const now = deps.now ?? (() => new Date());
  const db = () => deps.db ?? getDb();
  const retry: RetryPolicy = { ...DEFAULT_RETRY, ...deps.retry };
  if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1) throw new Error("retry.maxAttempts must be >= 1");

  function secretValues() {
    const vals = collectSecrets().map((s) => s.value);
    if (config.anthropicApiKey) vals.push(config.anthropicApiKey);
    return vals;
  }

  async function call(
    prompt: Pick<PromptDefinition<unknown>, "name" | "version" | "system" | "maxTokens">,
    messages: AiMessage[],
    opts: CallOptions,
  ): Promise<GenerateResult> {
    const model = opts.model ?? provider.defaultModel;
    const maxTokens = opts.maxTokens ?? prompt.maxTokens ?? DEFAULT_MAX_TOKENS;
    const meta: CallMeta = {
      workspaceId: opts.workspaceId,
      provider: provider.name,
      model,
      promptName: prompt.name,
      promptVersion: prompt.version,
    };
    const promptTexts = [prompt.system, ...messages.map((m) => m.content)];

    // SPEC security 8: secrets never go into prompts sent to AI providers.
    const leaked = findLeakedSecrets(
      promptTexts,
      collectSecrets().concat(config.anthropicApiKey ? [{ name: "ANTHROPIC_API_KEY", value: config.anthropicApiKey }] : []),
    );
    if (leaked.length) {
      const err = new AiSecretLeakError(prompt.name, leaked);
      await logRejectedCall(db(), meta, err.message, now());
      throw err;
    }

    // SPEC security 9: server-side cap, checked before EVERY attempt with a worst-case estimate.
    // The provider never retries on its own; each retry here takes a fresh reservation.
    const estimate = estimateCallCostMicroUsd(model, { system: prompt.system, messages, maxTokens });
    for (let attempt = 1; ; attempt++) {
      const reservation = await reserveWithinCap(db(), meta, {
        estimateMicroUsd: estimate,
        capMicroUsd: config.monthlyCapMicroUsd,
        now: now(),
      });
      if (!reservation.ok) {
        throw new AiCostCapError(opts.workspaceId, config.monthlyCapMicroUsd, reservation.spentMicroUsd, estimate);
      }

      let res;
      try {
        res = await provider.complete({ promptName: prompt.name, system: prompt.system, messages, maxTokens, model });
      } catch (err) {
        const failure = classifyProviderFailure(err);
        const detail = redactErrorText(describeError(err), { secrets: secretValues(), promptTexts });
        await finalizeCall(db(), reservation.callId, { status: "error", error: detail, billed: failure.billed });
        if (failure.retryable && attempt < retry.maxAttempts) {
          await retry.sleep(retry.baseDelayMs * 2 ** (attempt - 1));
          continue;
        }
        throw new AiProviderError(prompt.name, detail);
      }

      const cost = usageCostMicroUsd(res.model, res.usage);
      await finalizeCall(db(), reservation.callId, {
        status: "ok",
        model: res.model,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        costMicroUsd: cost,
      });
      return { text: res.text, usage: res.usage, model: res.model, costMicroUsd: cost, callId: reservation.callId };
    }
  }

  /** Render a prompt and return the model's text. */
  async function generate<I>(prompt: PromptDefinition<I, unknown>, input: I, opts: CallOptions) {
    const parsed = prompt.inputSchema.parse(input);
    return call(prompt, [{ role: "user", content: prompt.render(parsed) }], opts);
  }

  /**
   * Render a prompt, parse JSON from the reply and validate it with Zod (the given schema,
   * else the prompt's outputSchema). On failure, retries ONCE with the validation errors fed
   * back to the model, then throws AiStructuredOutputError. Both attempts are logged and capped.
   */
  async function generateStructured<I, O, T = O>(
    prompt: PromptDefinition<I, O>,
    input: I,
    schema: z.ZodType<T, z.ZodTypeDef, unknown> | undefined,
    opts: CallOptions,
  ): Promise<StructuredResult<T>> {
    const outSchema = (schema ?? prompt.outputSchema) as z.ZodType<T, z.ZodTypeDef, unknown> | undefined;
    if (!outSchema) throw new Error(`Prompt "${prompt.name}" has no outputSchema; pass one to generateStructured`);
    const parsed = prompt.inputSchema.parse(input);
    const rendered = prompt.render(parsed);
    let messages: AiMessage[] = [{ role: "user", content: rendered }];
    const usage: AiUsage = { inputTokens: 0, outputTokens: 0 };
    let cost = 0;
    let codes: string[] = [];

    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await call(prompt, messages, opts);
      usage.inputTokens += res.usage.inputTokens;
      usage.outputTokens += res.usage.outputTokens;
      if (res.usage.cacheWriteInputTokens) {
        usage.cacheWriteInputTokens = (usage.cacheWriteInputTokens ?? 0) + res.usage.cacheWriteInputTokens;
      }
      cost += res.costMicroUsd;

      const validated = validate(res.text, outSchema);
      if (validated.ok) return { data: validated.data, text: res.text, attempts: attempt, usage, costMicroUsd: cost };
      codes = validated.codes;

      const feedback =
        "Your previous reply did not match the required JSON format:\n" +
        validated.feedback.map((i) => `- ${i}`).join("\n") +
        "\nReply with only the corrected JSON, no prose or code fences.";
      messages = res.text.trim()
        ? [
            { role: "user", content: rendered },
            { role: "assistant", content: res.text },
            { role: "user", content: feedback },
          ]
        : // An empty assistant turn is rejected by the API: fold the feedback into the user turn instead.
          [{ role: "user", content: `${rendered}\n\n${feedback}` }];
    }
    throw new AiStructuredOutputError(prompt.name, 2, codes);
  }

  return { generate, generateStructured, provider, config };
}

export type AiClient = ReturnType<typeof createAiClient>;

function validate<O>(
  text: string,
  schema: z.ZodType<O, z.ZodTypeDef, unknown>,
): { ok: true; data: O } | { ok: false; codes: string[]; feedback: string[] } {
  let json: unknown;
  try {
    json = extractJson(text);
  } catch {
    return { ok: false, codes: ["(root): invalid_json"], feedback: ["(root): response was not valid JSON"] };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, data: r.data };
  const path = (p: (string | number)[]) => p.join(".") || "(root)";
  return {
    ok: false,
    // For errors/logs: path + Zod code only. Zod messages can quote the received value (model output).
    codes: r.error.issues.map((i) => `${path(i.path)}: ${i.code}`),
    // For the model's retry turn only (never logged): the messages say what was expected.
    feedback: r.error.issues.map((i) => `${path(i.path)}: ${i.message}`),
  };
}
