import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/lib/env";

describe("parseServerEnv", () => {
  it("accepts a postgres URL and applies defaults", () => {
    const env = parseServerEnv({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_URL).toBe("http://localhost:3000");
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(() => parseServerEnv({ DATABASE_URL: "mysql://u:p@localhost/db" })).toThrow(/DATABASE_URL/);
  });

  it("never includes secret values in the error message", () => {
    const secret = "postgres-but-not-a-url-s3cr3t";
    try {
      parseServerEnv({ DATABASE_URL: secret });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toContain("DATABASE_URL");
      expect((err as Error).message).not.toContain(secret);
    }
  });
});

describe("parseServerEnv auth variables", () => {
  const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

  it("defaults ALLOWED_EMAILS to empty (nobody allowed)", () => {
    expect(parseServerEnv(base).ALLOWED_EMAILS).toBe("");
  });

  it("requires AUTH_SECRET in production", () => {
    expect(() => parseServerEnv({ ...base, NODE_ENV: "production" })).toThrow(/AUTH_SECRET/);
  });

  it("rejects a short AUTH_SECRET without echoing it", () => {
    const short = "too-short-s3cr3t";
    try {
      parseServerEnv({ ...base, AUTH_SECRET: short });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toContain("AUTH_SECRET");
      expect((err as Error).message).not.toContain(short);
    }
  });

  it("accepts a 32+ char AUTH_SECRET in production", () => {
    const env = parseServerEnv({ ...base, NODE_ENV: "production", AUTH_SECRET: "x".repeat(32) });
    expect(env.AUTH_SECRET).toHaveLength(32);
  });
});
