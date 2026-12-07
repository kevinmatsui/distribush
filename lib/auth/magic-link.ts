import { z } from "zod";
import { isEmailAllowed, normalizeEmail } from "./allowlist";
import { GENERIC_SENT_PATH } from "./callbacks";
import { SIGN_IN_PATH, safeCallbackPath } from "./paths";

const emailSchema = z.string().trim().max(254).email();

/**
 * Sign-in form logic. Returns the path to redirect to. Allowlisted or not, a well-formed address always
 * lands on the same generic "check your email" page; only allowlisted addresses trigger `sendLink`.
 */
export async function requestMagicLink(
  form: { email: unknown; callbackUrl?: unknown },
  deps: { allowlist: string; sendLink: (email: string, redirectTo: string) => Promise<void> },
): Promise<string> {
  const parsed = emailSchema.safeParse(form.email);
  if (!parsed.success) return `${SIGN_IN_PATH}?error=InvalidEmail`;
  const email = normalizeEmail(parsed.data);

  if (isEmailAllowed(email, deps.allowlist)) {
    try {
      await deps.sendLink(email, safeCallbackPath(form.callbackUrl));
    } catch (err) {
      // Never log the address, the link or the error message (it may contain either).
      console.error(`[auth] sending a sign-in link failed (${err instanceof Error ? err.name : "unknown"})`);
    }
  }
  return GENERIC_SENT_PATH;
}
