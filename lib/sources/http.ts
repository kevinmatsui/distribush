import { isTestEnv } from "@/lib/ai/guard";
import type { FetchLike } from "./types";

/**
 * Outbound HTTP for source adapters. Every request:
 * - goes only to the adapter's allowlisted https hosts (no redirects followed),
 * - waits for the adapter's rate limiter,
 * - times out,
 * - is a read (GET), except OAuth token requests the adapter makes explicitly.
 * Errors carry our own message (status + a short reason code), never a raw response body or secret.
 */

export class SourceApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** True when retrying later may succeed (429, 5xx, timeouts). */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "SourceApiError";
  }
}

export class SourceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceConfigError";
  }
}

/**
 * Tests must never reach a real API (CLAUDE.md rule 6). Under a test env, refuse a missing fetch or the
 * real global fetch; tests inject a fixture-backed fetch instead. Reads the real process.env on purpose.
 */
export function assertFetchAllowed(fetchImpl: FetchLike | undefined): FetchLike {
  if (!fetchImpl) throw new SourceConfigError("No fetch implementation provided to the source adapter.");
  if (isTestEnv(process.env) && fetchImpl === (globalThis.fetch as unknown)) {
    throw new SourceConfigError("Source adapters can't use the real network in tests. Inject a fixture fetch.");
  }
  return fetchImpl;
}

/**
 * Spaces requests at least `minIntervalMs` apart and honours "wait until" hints from the API
 * (rate-limit reset headers, Retry-After). Waits longer than `maxWaitMs` throw instead of sleeping,
 * so a job never hangs for a long reset window: it fails and can be retried later.
 */
export class RateLimiter {
  private nextAt = 0;

  constructor(
    private readonly opts: {
      minIntervalMs: number;
      maxWaitMs: number;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  async acquire(): Promise<void> {
    const wait = this.nextAt - this.now();
    if (wait > this.opts.maxWaitMs) {
      throw new SourceApiError(`Rate limit: next request allowed in ${Math.ceil(wait / 1000)}s; try again later.`, 429, true);
    }
    if (wait > 0) await (this.opts.sleep ?? defaultSleep)(wait);
    this.nextAt = Math.max(this.now(), this.nextAt) + this.opts.minIntervalMs;
  }

  /** Don't send another request before now + ms. */
  deferFor(ms: number) {
    if (ms > 0) this.nextAt = Math.max(this.nextAt, this.now() + ms);
  }
}

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type SourceHttp = {
  request(url: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }): Promise<Response>;
  readonly count: number;
};

export function createSourceHttp(opts: {
  name: string;
  fetch: FetchLike;
  allowedHosts: readonly string[];
  limiter: RateLimiter;
  timeoutMs?: number;
}): SourceHttp {
  const fetchImpl = assertFetchAllowed(opts.fetch);
  const hosts = new Set(opts.allowedHosts);
  let count = 0;

  return {
    get count() {
      return count;
    },
    async request(url, init = {}) {
      const u = new URL(url);
      if (u.protocol !== "https:" || !hosts.has(u.hostname) || u.username || u.password) {
        throw new SourceConfigError(`${opts.name}: refusing request to a host that isn't allowlisted.`);
      }
      await opts.limiter.acquire();
      count++;
      try {
        return await fetchImpl(u.toString(), {
          method: init.method ?? "GET",
          headers: init.headers,
          body: init.body,
          redirect: "error",
          signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
        });
      } catch (err) {
        if (err instanceof SourceApiError || err instanceof SourceConfigError) throw err;
        const name = err instanceof Error ? err.name : "Error";
        const reason = name === "TimeoutError" || name === "AbortError" ? "timed out" : "network error";
        throw new SourceApiError(`${opts.name} request ${reason}.`, null, true);
      }
    },
  };
}

/** Short, safe reason code from a JSON error body (only [A-Za-z_] tokens, never free text). */
export async function safeReason(res: Response, pick: (body: unknown) => unknown): Promise<string | null> {
  try {
    const v = pick(await res.json());
    return typeof v === "string" && /^[A-Za-z_]{1,40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Seconds from a Retry-After header (delta-seconds only), or null. */
export function retryAfterMs(res: Response): number | null {
  const v = res.headers.get("retry-after");
  if (!v || !/^\d{1,6}$/.test(v.trim())) return null;
  return Number(v.trim()) * 1000;
}
