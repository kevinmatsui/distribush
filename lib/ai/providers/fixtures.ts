import type { CompleteRequest } from "../types";
import { mockDraftThreadReply, mockRankConversations } from "./mock-conversations";
import { mockExtractFormats } from "./mock-extract-formats";

/**
 * Canned mock-provider responses keyed by prompt name. Later tasks add fixtures for their
 * prompts here. Responses must be deterministic (no dates, randomness or counters): either a fixed
 * text, or a pure function of the request.
 */
export const MOCK_FIXTURES: Record<string, string | ((req: CompleteRequest) => string)> = {
  "summarize-signal": JSON.stringify({
    summary: "User reports a recurring product problem and frustration with the current workflow.",
    sentiment: "negative",
    topics: ["reliability", "workflow"],
  }),
  "extract-formats": mockExtractFormats,
  "rank-conversations": mockRankConversations,
  "draft-thread-reply": mockDraftThreadReply,
};
