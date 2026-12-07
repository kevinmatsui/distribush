import { extractComplaintsV1 } from "./extract-complaints.v1";
import { summarizeSignalV1 } from "./summarize-signal.v1";

export { definePrompt, type PromptDefinition } from "./types";
export { extractComplaintsV1, summarizeSignalV1 };

/** Registry of all prompt versions, keyed "<name>@v<N>". */
export const prompts = {
  "summarize-signal@v1": summarizeSignalV1,
  "extract-complaints@v1": extractComplaintsV1,
} as const;
