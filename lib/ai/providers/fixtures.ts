import type { CompleteRequest } from "../types";
import { mockExtractComplaints } from "./mock-complaints";
import { mockExtractFormats } from "./mock-extract-formats";

/**
 * Canned mock-provider responses keyed by prompt name. Later tasks add fixtures for their
 * prompts here. Responses must be deterministic (no dates, randomness or counters): a fixed string, or
 * a pure function of the request for prompts whose output must refer to their input (e.g. signal refs).
 */
export const MOCK_FIXTURES: Record<string, string | ((req: CompleteRequest) => string)> = {
  "summarize-signal": JSON.stringify({
    summary: "User reports a recurring product problem and frustration with the current workflow.",
    sentiment: "negative",
    topics: ["reliability", "workflow"],
  }),
  "extract-complaints": mockExtractComplaints,
  "extract-formats": mockExtractFormats,
};
