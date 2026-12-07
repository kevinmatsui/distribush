"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // Error monitoring hook lands in T25; log the digest only (no message details to the client UI).
    console.error("Route error", error.digest ?? "");
  }, [error]);

  return (
    <ErrorState
      description={`The page could not be loaded.${error.digest ? ` Reference: ${error.digest}.` : ""} Try again.`}
      action={<Button onClick={() => reset()}>Try again</Button>}
    />
  );
}
