import type { AiConfig } from "./config";
import { isTestEnv } from "./guard";
import { createAnthropicProvider } from "./providers/anthropic";
import { MockProvider } from "./providers/mock";
import type { AiProvider } from "./types";

/**
 * Which provider to use. In tests this is always "mock": the live provider can only be used
 * there by passing a fake fetch to getAiProvider explicitly.
 */
export function selectAiProviderName(
  config: AiConfig,
  env: Record<string, string | undefined> = process.env,
): AiProvider["name"] {
  if (isTestEnv(env)) return "mock";
  return config.provider;
}

export function getAiProvider(
  config: AiConfig,
  opts: { env?: Record<string, string | undefined>; fetch?: typeof fetch } = {},
): AiProvider {
  const wantsAnthropic = config.provider === "anthropic";
  if (wantsAnthropic && opts.fetch) {
    return createAnthropicProvider({
      apiKey: config.anthropicApiKey ?? "",
      model: config.model,
      baseUrl: config.baseUrl,
      fetch: opts.fetch,
    });
  }
  if (selectAiProviderName(config, opts.env) === "anthropic") {
    return createAnthropicProvider({ apiKey: config.anthropicApiKey ?? "", model: config.model, baseUrl: config.baseUrl });
  }
  return new MockProvider();
}
