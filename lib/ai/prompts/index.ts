import { summarizeSignalV1 } from "./summarize-signal.v1";

export { definePrompt, type PromptDefinition } from "./types";
export { summarizeSignalV1 };

/** Registry of all prompt versions, keyed "<name>@v<N>". */
export const prompts = {
  "summarize-signal@v1": summarizeSignalV1,
} as const;
