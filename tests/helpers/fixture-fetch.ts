import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * A fetch replacement that replays recorded fixtures (tests/fixtures/sources). Any request without a
 * matching route throws, so a test can never fall through to the network.
 */
export type FixtureRoute = {
  method?: "GET" | "POST";
  /** Matched against `${host}${pathname}`. */
  match: string | RegExp;
  status?: number;
  headers?: Record<string, string>;
  /** Fixture file name, or an inline JSON body. */
  fixture?: string;
  json?: unknown;
  /** Serve this route only this many times (then later routes can match). */
  times?: number;
};

export type RecordedCall = { method: string; url: URL; headers: Record<string, string>; body?: string };

export const fixturePath = (name: string) => path.join(__dirname, "..", "fixtures", "sources", name);
export const readFixture = (name: string) => readFileSync(fixturePath(name), "utf8");

export function fixtureFetch(routes: FixtureRoute[]) {
  const calls: RecordedCall[] = [];
  const used = new Map<FixtureRoute, number>();
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ method, url, headers, body: typeof init.body === "string" ? init.body : undefined });
    const key = `${url.host}${url.pathname}`;
    const route = routes.find((r) => {
      if ((r.method ?? "GET") !== method) return false;
      if (r.times !== undefined && (used.get(r) ?? 0) >= r.times) return false;
      return typeof r.match === "string" ? key === r.match : r.match.test(key);
    });
    if (!route) throw new Error(`fixtureFetch: no fixture for ${method} ${key}`);
    used.set(route, (used.get(route) ?? 0) + 1);
    const body = route.fixture ? readFixture(route.fixture) : JSON.stringify(route.json ?? {});
    return new Response(body, {
      status: route.status ?? 200,
      headers: { "content-type": "application/json", ...route.headers },
    });
  };
  return { fetch, calls };
}

/** A fake clock + sleep so rate-limit waits are instant and observable. */
export function fakeClock(start = new Date("2026-12-07T12:00:00Z")) {
  let t = start.getTime();
  const sleeps: number[] = [];
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}
