/** True under Vitest/Jest or NODE_ENV=test. The Anthropic provider is never auto-selected here. */
export function isTestEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === "test" || !!env.VITEST || !!env.JEST_WORKER_ID;
}
