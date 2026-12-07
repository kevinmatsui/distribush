import type { z } from "zod";

/**
 * A versioned prompt. Each file lib/ai/prompts/<name>.v<N>.ts exports one of these;
 * changing a prompt means adding a new version file, never editing an old one.
 * Prompts receive only the validated input: never env values, keys or tokens.
 */
export type PromptDefinition<I, O = unknown> = {
  name: string;
  version: number;
  system: string;
  inputSchema: z.ZodType<I, z.ZodTypeDef, unknown>;
  /** Renders the user message from validated input. */
  render: (input: I) => string;
  /** Expected JSON shape for generateStructured. */
  outputSchema?: z.ZodType<O, z.ZodTypeDef, unknown>;
  /** Default max output tokens for this prompt. */
  maxTokens?: number;
};

export function definePrompt<I, O = unknown>(def: PromptDefinition<I, O>): PromptDefinition<I, O> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(def.name)) throw new Error(`Invalid prompt name: ${def.name}`);
  if (!Number.isInteger(def.version) || def.version < 1) throw new Error(`Invalid prompt version for ${def.name}`);
  return def;
}
