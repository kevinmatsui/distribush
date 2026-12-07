import "server-only";

import { z } from "zod";

/**
 * Server-side environment. Never import this from a client component:
 * values here (DATABASE_URL, API keys) must not reach the browser bundle.
 */
const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_URL: z.string().url().default("http://localhost:3000"),
    DATABASE_URL: z
      .string()
      .url()
      .refine((v) => v.startsWith("postgres://") || v.startsWith("postgresql://"), {
        message: "DATABASE_URL must be a postgres:// URL",
      }),
    /** Auth.js secret (CSRF + verification-token hashing). Required in production. */
    AUTH_SECRET: z.string().min(32).optional(),
    /** Comma-separated emails allowed to sign in. Empty means nobody can (deny by default). */
    ALLOWED_EMAILS: z.string().default(""),
    EMAIL_SERVER: z.string().default("smtp://localhost:1025"),
    EMAIL_FROM: z.string().default("Distribution Engine <noreply@localhost>"),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.AUTH_SECRET) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["AUTH_SECRET"], message: "required in production" });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(raw);
  if (!result.success) {
    // Report which variables are wrong, never their values.
    const fields = result.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment variables: ${fields}`);
  }
  return result.data;
}

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
