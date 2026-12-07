import { isEmailAllowed } from "./allowlist";
import { VERIFY_REQUEST_PATH } from "./paths";

/** The "check your email" page. Shown whether or not an email was actually sent. */
export const GENERIC_SENT_PATH = VERIFY_REQUEST_PATH;

/**
 * Where Auth.js itself redirects after sending a link (`${basePath}/verify-request?provider=…&type=email`,
 * which then forwards to GENERIC_SENT_PATH). Non-allowlisted requests to the raw Auth.js endpoint must get
 * byte-for-byte the same Location, or the endpoint becomes an allowlist oracle.
 */
export const AUTHJS_VERIFY_REQUEST_URL = "/api/auth/verify-request?provider=nodemailer&type=email";

/**
 * Auth.js `signIn` callback logic.
 * - Link request (`verificationRequest`): allowlisted -> true (send the email). Otherwise return Auth.js' own
 *   "link sent" URL as a redirect: Auth.js then skips sending and creating a token, and the response matches
 *   what an allowlisted address gets, so the allowlist can't be probed.
 * - Link click: allowlisted -> true; otherwise false (AccessDenied), e.g. when removed from the list after
 *   the link was sent.
 */
export function authorizeSignIn(
  params: { email: string | null | undefined; verificationRequest: boolean },
  allowlistRaw: string,
): boolean | string {
  const allowed = isEmailAllowed(params.email, allowlistRaw);
  if (params.verificationRequest) return allowed ? true : AUTHJS_VERIFY_REQUEST_URL;
  return allowed;
}
