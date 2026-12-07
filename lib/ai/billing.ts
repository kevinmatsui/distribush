import type { ProviderFailureKind } from "./types";

export type FailureClass = {
  /**
   * "no" only when the provider definitely did not bill the request. Anything else ("maybe")
   * keeps the call's worst-case estimate counted toward the monthly cap (SPEC security 9).
   */
  billed: "no" | "maybe";
  /** Worth another attempt (each attempt takes a fresh cap reservation). */
  retryable: boolean;
};

/**
 * Classify a provider error for the cost cap.
 *
 * - HTTP 4xx (incl. 408 and 429) and 529 overloaded: rejected before processing, not billed.
 * - Other 5xx, timeouts and connection errors: the request may have been processed and billed
 *   upstream, so the reservation is kept.
 * - Anything else (no status, unknown error shape): treated as possibly billed and not retried.
 */
export function classifyProviderFailure(err: unknown): FailureClass {
  const e = (typeof err === "object" && err !== null ? err : {}) as { status?: unknown; kind?: unknown };
  const status = typeof e.status === "number" ? e.status : undefined;
  if (status !== undefined) {
    const notBilled = (status >= 400 && status < 500) || status === 529;
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return { billed: notBilled ? "no" : "maybe", retryable };
  }
  const kind = e.kind as ProviderFailureKind | undefined;
  return { billed: "maybe", retryable: kind === "timeout" || kind === "connection" };
}
