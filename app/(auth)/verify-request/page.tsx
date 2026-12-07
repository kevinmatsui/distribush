import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Check your email · Distribution Engine" };

/** Shown after every well-formed sign-in request, whether or not the address is allowed (no allowlist probing). */
export default function VerifyRequestPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Check your email</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        If that address is allowed to sign in, a one-time link is on its way. It expires in 24 hours.
      </p>
      <Link href="/sign-in" className="mt-6 text-sm underline underline-offset-4">
        Use a different email
      </Link>
    </main>
  );
}
