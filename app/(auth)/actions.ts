"use server";

import { redirect } from "next/navigation";
import { signIn, signOut } from "@/lib/auth/config";
import { requestMagicLink } from "@/lib/auth/magic-link";
import { SIGN_IN_PATH } from "@/lib/auth/paths";
import { serverEnv } from "@/lib/env";

/** Sign-in form: same response whether or not the email is allowlisted (see lib/auth/magic-link.ts). */
export async function requestMagicLinkAction(formData: FormData) {
  const to = await requestMagicLink(
    { email: formData.get("email"), callbackUrl: formData.get("callbackUrl") },
    {
      allowlist: serverEnv().ALLOWED_EMAILS,
      sendLink: async (email, redirectTo) => {
        await signIn("nodemailer", { email, redirectTo, redirect: false });
      },
    },
  );
  redirect(to);
}

/** Deletes the database session and its cookie. */
export async function signOutAction() {
  await signOut({ redirect: false });
  redirect(SIGN_IN_PATH);
}
