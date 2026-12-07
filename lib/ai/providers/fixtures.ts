/**
 * Canned mock-provider responses keyed by prompt name. Later tasks add fixtures for their
 * prompts here. Responses must be deterministic (no dates, randomness or counters).
 */
export const MOCK_FIXTURES: Record<string, string> = {
  "summarize-signal": JSON.stringify({
    summary: "User reports a recurring product problem and frustration with the current workflow.",
    sentiment: "negative",
    topics: ["reliability", "workflow"],
  }),
};
