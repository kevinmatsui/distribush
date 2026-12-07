import { z } from "zod";

/**
 * AI settings, parsed from env with Zod. Kept separate from lib/env.ts so the AI layer
 * owns its own variables. Error messages name variables, never their values.
 */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6";
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";

const capUsd = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,6})?$/, "must be a non-negative USD amount with at most 6 decimals")
  .default("50");

/**
 * Where the API key is sent. Must be an https origin (optionally with a path prefix) with no
 * credentials, query or fragment. Read from AI_BASE_URL only: the SDK's own ANTHROPIC_BASE_URL
 * env lookup is bypassed by always passing this explicitly.
 */
const baseUrl = z
  .string()
  .trim()
  .default(DEFAULT_ANTHROPIC_BASE_URL)
  .transform((v, ctx) => {
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a URL" });
      return z.NEVER;
    }
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) {
      ctx.addIssue({ code: "custom", message: "must be an https URL without credentials, query or fragment" });
      return z.NEVER;
    }
    return u.origin + u.pathname.replace(/\/+$/, "");
  });

const aiEnvSchema = z
  .object({
    AI_PROVIDER: z.enum(["mock", "anthropic"]).default("mock"),
    ANTHROPIC_API_KEY: z.string().trim().optional(),
    AI_MODEL: z.string().trim().min(1).default(DEFAULT_ANTHROPIC_MODEL),
    AI_MONTHLY_CAP_USD: capUsd,
    AI_BASE_URL: baseUrl,
  })
  .superRefine((v, ctx) => {
    if (v.AI_PROVIDER === "anthropic" && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: "custom", path: ["ANTHROPIC_API_KEY"], message: "required when AI_PROVIDER=anthropic" });
    }
  });

export type AiConfig = {
  provider: "mock" | "anthropic";
  /** Only ever passed to the Anthropic SDK as a request header. Never log or render it. */
  anthropicApiKey?: string;
  model: string;
  /** Per-workspace monthly cap in integer micro-USD (1e-6 USD). */
  monthlyCapMicroUsd: number;
  /** Anthropic API base URL (validated https). Defaults to https://api.anthropic.com. */
  baseUrl?: string;
};

/** "12.34" -> 12_340_000 without floating point error. */
function usdToMicro(usd: string): number {
  const [whole, frac = ""] = usd.split(".");
  return Number(whole) * 1_000_000 + Number(frac.padEnd(6, "0"));
}

export function parseAiConfig(raw: Record<string, string | undefined>): AiConfig {
  const empty = (v: string | undefined) => (v === undefined || v.trim() === "" ? undefined : v);
  const result = aiEnvSchema.safeParse({
    AI_PROVIDER: empty(raw.AI_PROVIDER),
    ANTHROPIC_API_KEY: empty(raw.ANTHROPIC_API_KEY),
    AI_MODEL: empty(raw.AI_MODEL),
    AI_MONTHLY_CAP_USD: empty(raw.AI_MONTHLY_CAP_USD),
    AI_BASE_URL: empty(raw.AI_BASE_URL),
  });
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`Invalid AI environment variables: ${fields}`);
  }
  const v = result.data;
  return {
    provider: v.AI_PROVIDER,
    anthropicApiKey: v.ANTHROPIC_API_KEY,
    model: v.AI_MODEL,
    monthlyCapMicroUsd: usdToMicro(v.AI_MONTHLY_CAP_USD),
    baseUrl: v.AI_BASE_URL,
  };
}

let cached: AiConfig | undefined;

export function aiConfig(): AiConfig {
  cached ??= parseAiConfig(process.env);
  return cached;
}
