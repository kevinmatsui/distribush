import "server-only";

import { DrizzleAdapter } from "@auth/drizzle-adapter";
import NextAuth from "next-auth";
import Nodemailer from "next-auth/providers/nodemailer";
import { createTransport, type Transporter } from "nodemailer";
import { getDb } from "@/lib/db";
import { authAccounts, authSessions, authVerificationTokens, users } from "@/lib/db/schema";
import { serverEnv } from "@/lib/env";
import { authorizeSignIn } from "./callbacks";
import { makeSendVerificationRequest } from "./email";
import { SIGN_IN_PATH, VERIFY_REQUEST_PATH } from "./paths";
import { usesSecureCookies } from "./session";

let transport: Transporter | undefined;

/**
 * Auth.js (next-auth v5): email magic link + Drizzle adapter + database sessions.
 *
 * Why database sessions (not JWT): a session is a row we can revoke, and the middleware runs on the
 * Node.js runtime (see middleware.ts) so it can check that row plus the allowlist on every request.
 *
 * Lazy config so env is read at request time, never at build time.
 */
export const { handlers, signIn, signOut } = NextAuth(() => {
  const env = serverEnv();
  // Every URL Auth.js builds (including the magic link) uses APP_URL, never the request's Host header.
  process.env.AUTH_URL = new URL("/api/auth", env.APP_URL).href;
  transport ??= createTransport(env.EMAIL_SERVER);
  const mailer = transport;

  return {
    adapter: DrizzleAdapter(getDb(), {
      usersTable: users,
      accountsTable: authAccounts,
      sessionsTable: authSessions,
      verificationTokensTable: authVerificationTokens,
    }),
    secret: env.AUTH_SECRET,
    trustHost: true, // safe: AUTH_URL above pins the origin, so the Host header is ignored
    useSecureCookies: usesSecureCookies(),
    session: { strategy: "database", maxAge: 30 * 24 * 60 * 60 },
    pages: { signIn: SIGN_IN_PATH, verifyRequest: VERIFY_REQUEST_PATH, error: SIGN_IN_PATH },
    providers: [
      Nodemailer({
        server: env.EMAIL_SERVER,
        from: env.EMAIL_FROM,
        maxAge: 24 * 60 * 60,
        sendVerificationRequest: makeSendVerificationRequest({
          appUrl: env.APP_URL,
          allowlist: () => serverEnv().ALLOWED_EMAILS,
          from: env.EMAIL_FROM,
          sendMail: (msg) => mailer.sendMail(msg),
        }),
      }),
    ],
    callbacks: {
      signIn: ({ user, email }) =>
        authorizeSignIn(
          { email: user.email, verificationRequest: email?.verificationRequest === true },
          serverEnv().ALLOWED_EMAILS,
        ),
    },
    // Error names / warning codes only: Auth.js error metadata can include URLs with tokens or emails.
    logger: {
      error: (error) => console.error(`[auth] ${error.name}`),
      warn: (code) => console.warn(`[auth] ${code}`),
      debug: () => {},
    },
    debug: false,
  };
});
