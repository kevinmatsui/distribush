import type { Metadata } from "next";
import { Button } from "@/components/ui/button";
import { safeCallbackPath } from "@/lib/auth/paths";
import { requestMagicLinkAction } from "../actions";

export const metadata: Metadata = { title: "Sign in · Distribution Engine" };

const ERRORS: Record<string, string> = {
  InvalidEmail: "Enter a valid email address.",
  Verification: "That sign-in link is invalid or has expired. Request a new one.",
};

type Props = { searchParams: Promise<{ callbackUrl?: string | string[]; error?: string | string[] }> };

export default async function SignInPage({ searchParams }: Props) {
  const sp = await searchParams;
  const callbackUrl = safeCallbackPath(typeof sp.callbackUrl === "string" ? sp.callbackUrl : undefined);
  const errorCode = typeof sp.error === "string" ? sp.error : undefined;
  const error = errorCode ? (ERRORS[errorCode] ?? "Sign-in failed. Request a new link.") : undefined;

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-2 text-sm text-muted-foreground">We&apos;ll email you a one-time sign-in link.</p>
      <form action={requestMagicLinkAction} className="mt-6 grid gap-3" noValidate>
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        <label htmlFor="email" className="text-sm font-medium">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={errorCode === "InvalidEmail" || undefined}
          aria-describedby={error ? "sign-in-error" : undefined}
          className="h-9 rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        {error ? (
          <p id="sign-in-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit">Email me a sign-in link</Button>
      </form>
    </main>
  );
}
