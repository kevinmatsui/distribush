"use client";

import { useEffect, useState } from "react";

declare global {
  interface Window {
    __e2eRecover?: boolean;
  }
}

/**
 * Throws once mounted in the browser. Client errors keep their message (server errors are
 * redacted by Next in production), so this proves error.tsx never renders error.message.
 * The e2e sets window.__e2eRecover before clicking "Try again" to check that reset() re-renders.
 */
export function ClientThrower() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (mounted && !window.__e2eRecover) {
    throw new Error("E2E_SECRET_CLIENT_ERROR_MESSAGE");
  }
  return <h1 className="text-2xl font-semibold tracking-tight">{mounted ? "Recovered" : "Loading test page"}</h1>;
}
