"use client";

import "./globals.css";

/** Last-resort 500 page: replaces the root layout when it fails to render. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
          <p className="text-sm font-medium text-muted-foreground">500</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            An unexpected error occurred.{error.digest ? ` Reference: ${error.digest}.` : ""}
          </p>
          {/*
            Plain <button> on purpose: global-error replaces the root layout when that layout (or
            anything it imports) fails, so keep this page free of shared UI components that might be
            the thing that broke. The classes mirror the default Button variant.
          */}
          <button
            type="button"
            onClick={() => reset()}
            className="mt-6 h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
