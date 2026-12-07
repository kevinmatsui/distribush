import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTHJS_VERIFY_REQUEST_URL, authorizeSignIn, GENERIC_SENT_PATH } from "@/lib/auth/callbacks";
import { makeSendVerificationRequest } from "@/lib/auth/email";
import { requestMagicLink } from "@/lib/auth/magic-link";

const ALLOW = "Owner@Example.com, second@example.com";
const APP_URL = "http://localhost:3000";
const link = (origin = APP_URL, token = "tok_SECRET_123") =>
  `${origin}/api/auth/callback/nodemailer?callbackUrl=%2F&token=${token}&email=owner%40example.com`;

/** Capture everything written to the console so we can prove tokens and links never reach logs. */
function spyConsole() {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  return () => spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(" "))).join("\n");
}

afterEach(() => vi.restoreAllMocks());

describe("authorizeSignIn (Auth.js signIn callback)", () => {
  it("allows an allowlisted email to request a link", () => {
    expect(authorizeSignIn({ email: "owner@example.com", verificationRequest: true }, ALLOW)).toBe(true);
  });

  it("answers a non-allowlisted link request with Auth.js' own 'link sent' redirect (no email is sent)", () => {
    expect(authorizeSignIn({ email: "intruder@example.com", verificationRequest: true }, ALLOW)).toBe(
      AUTHJS_VERIFY_REQUEST_URL,
    );
  });

  it("denies completing sign-in for an email removed from the allowlist", () => {
    expect(authorizeSignIn({ email: "intruder@example.com", verificationRequest: false }, ALLOW)).toBe(false);
    expect(authorizeSignIn({ email: null, verificationRequest: false }, ALLOW)).toBe(false);
    expect(authorizeSignIn({ email: "second@example.com", verificationRequest: false }, ALLOW)).toBe(true);
  });
});

describe("sendVerificationRequest", () => {
  const make = () => {
    const sendMail = vi.fn(async (_msg: { to: string; text: string; html: string }) => ({ rejected: [], pending: [] }));
    const send = makeSendVerificationRequest({ appUrl: APP_URL, allowlist: () => ALLOW, from: "x@y.test", sendMail });
    return { sendMail, send };
  };

  it("sends the link to an allowlisted address", async () => {
    const { sendMail, send } = make();
    await send({ identifier: "owner@example.com", url: link() });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const msg = sendMail.mock.calls[0]![0];
    expect(msg.to).toBe("owner@example.com");
    expect(msg.text).toContain(link());
  });

  it("never sends to a non-allowlisted address", async () => {
    const { sendMail, send } = make();
    await send({ identifier: "intruder@example.com", url: link() });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("refuses a link whose origin is not APP_URL (Host header injection) without logging it", async () => {
    const logs = spyConsole();
    const { sendMail, send } = make();
    const evil = link("http://evil.test");
    await expect(send({ identifier: "owner@example.com", url: evil })).rejects.toThrow(/origin/);
    expect(sendMail).not.toHaveBeenCalled();
    expect(logs()).not.toContain("tok_SECRET_123");
  });

  it("escapes the link in HTML", async () => {
    const { sendMail, send } = make();
    await send({ identifier: "owner@example.com", url: link() });
    expect(sendMail.mock.calls[0]![0].html).toContain("&amp;token=tok_SECRET_123");
  });

  it("fails when the SMTP server rejects the recipient, without echoing the address or link", async () => {
    const sendMail = vi.fn(async () => ({ rejected: ["owner@example.com"], pending: [] }));
    const send = makeSendVerificationRequest({ appUrl: APP_URL, allowlist: () => ALLOW, from: "x@y.test", sendMail });
    const err = await send({ identifier: "owner@example.com", url: link() }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("owner@example.com");
    expect((err as Error).message).not.toContain("tok_SECRET_123");
  });
});

describe("requestMagicLink (sign-in form action)", () => {
  const form = (email: unknown, callbackUrl?: unknown) => ({ email, callbackUrl });

  it("sends a link for an allowlisted email (normalized) and shows the generic page", async () => {
    const sendLink = vi.fn(async () => {});
    const to = await requestMagicLink(form("  OWNER@example.com ", "/radar"), { allowlist: ALLOW, sendLink });
    expect(sendLink).toHaveBeenCalledWith("owner@example.com", "/radar");
    expect(to).toBe(GENERIC_SENT_PATH);
  });

  it("sends nothing for a non-allowlisted email and shows the exact same page", async () => {
    const sendLink = vi.fn(async () => {});
    const to = await requestMagicLink(form("intruder@example.com", "/radar"), { allowlist: ALLOW, sendLink });
    expect(sendLink).not.toHaveBeenCalled();
    expect(to).toBe(GENERIC_SENT_PATH);
  });

  it("drops off-site callback URLs", async () => {
    const sendLink = vi.fn(async () => {});
    await requestMagicLink(form("owner@example.com", "https://evil.test/"), { allowlist: ALLOW, sendLink });
    expect(sendLink).toHaveBeenCalledWith("owner@example.com", "/");
  });

  it("sends the user back to the form for a malformed email", async () => {
    const sendLink = vi.fn(async () => {});
    for (const bad of ["not-an-email", "", 42, undefined, "a@b.c,evil@x.test"]) {
      expect(await requestMagicLink(form(bad), { allowlist: ALLOW, sendLink })).toBe("/sign-in?error=InvalidEmail");
    }
    expect(sendLink).not.toHaveBeenCalled();
  });

  it("keeps the generic response when sending fails, and logs neither email nor link", async () => {
    const logs = spyConsole();
    const sendLink = vi.fn(async () => {
      throw new Error("SMTP down for owner@example.com token=tok_SECRET_123");
    });
    const to = await requestMagicLink(form("owner@example.com"), { allowlist: ALLOW, sendLink });
    expect(to).toBe(GENERIC_SENT_PATH);
    expect(logs()).not.toContain("owner@example.com");
    expect(logs()).not.toContain("tok_SECRET_123");
  });
});
