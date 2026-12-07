import { isEmailAllowed } from "./allowlist";
import { VERIFY_REQUEST_PATH } from "./paths";

/** The "check your email" page. Shown whether or not an email was actually sent. */
export const GENERIC_SENT_PATH = VERIFY_REQUEST_PATH;

/**
 * Auth.js `signIn` callback logic.
 * - Link request (`verificationRequest`): allowlisted -> true (send the email). Otherwise return the generic
 *   page as a redirect: Auth.js then skips sending and creating a token, and the response is the same
 *   redirect an allowlisted address gets, so the allowlist can't be probed.
 * - Link click: allowlisted -> true; otherwise false (AccessDenied), e.g. when removed from the list after
 *   the link was sent.
 */
export function authorizeSignIn(
  params: { email: string | null | undefined; verificationRequest: boolean },
  allowlistRaw: string,
): boolean | string {
  const allowed = isEmailAllowed(params.email, allowlistRaw);
  if (params.verificationRequest) return allowed ? true : GENERIC_SENT_PATH;
  return allowed;
}
