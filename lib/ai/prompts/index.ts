import { draftThreadReplyV1 } from "./draft-thread-reply.v1";
import { extractFormatsV1 } from "./extract-formats.v1";
import { rankConversationsV1 } from "./rank-conversations.v1";
import { summarizeSignalV1 } from "./summarize-signal.v1";

export { definePrompt, type PromptDefinition } from "./types";
export { draftThreadReplyV1, extractFormatsV1, rankConversationsV1, summarizeSignalV1 };

/** Registry of all prompt versions, keyed "<name>@v<N>". */
export const prompts = {
  "draft-thread-reply@v1": draftThreadReplyV1,
  "extract-formats@v1": extractFormatsV1,
  "rank-conversations@v1": rankConversationsV1,
  "summarize-signal@v1": summarizeSignalV1,
} as const;
