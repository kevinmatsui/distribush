import { isEmailAllowed } from "./allowlist";

type MailResult = { rejected?: unknown[]; pending?: unknown[] };
export type SendMail = (msg: { to: string; from: string; subject: string; text: string; html: string }) => Promise<MailResult>;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * Builds Auth.js' `sendVerificationRequest` for the email provider. Last line of defence before an email
 * leaves the app:
 * - never sends to an address that is not on ALLOWED_EMAILS,
 * - refuses links whose origin is not APP_URL (a forged Host header must never put a sign-in token in a
 *   link to someone else's server),
 * - never logs or throws the link, the token or the address.
 */
export function makeSendVerificationRequest(deps: {
  appUrl: string;
  allowlist: () => string;
  from: string;
  sendMail: SendMail;
}) {
  const appOrigin = new URL(deps.appUrl).origin;

  return async function sendVerificationRequest(params: { identifier: string; url: string }): Promise<void> {
    if (!isEmailAllowed(params.identifier, deps.allowlist())) return;

    let origin: string;
    try {
      origin = new URL(params.url).origin;
    } catch {
      throw new Error("Refusing to send sign-in link: malformed URL");
    }
    if (origin !== appOrigin) throw new Error("Refusing to send sign-in link: origin does not match APP_URL");

    const url = params.url;
    const result = await deps.sendMail({
      to: params.identifier,
      from: deps.from,
      subject: "Sign in to Distribution Engine",
      text: `Sign in to Distribution Engine:\n${url}\n\nThe link expires in 24 hours and works once. If you didn't ask for it, ignore this email.\n`,
      html: `<p>Sign in to Distribution Engine:</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p>The link expires in 24 hours and works once. If you didn't ask for it, ignore this email.</p>`,
    });
    const failed = [...(result.rejected ?? []), ...(result.pending ?? [])].filter(Boolean);
    if (failed.length) throw new Error("Sign-in email was not accepted by the SMTP server");
  };
}
