import { describe, expect, it } from "vitest";
import {
  deniesAffiliation,
  DRAFT_REPLY_MAX,
  disclosureLine,
  ensureDisclosure,
  finalizeDraftReply,
  hasAffiliationDisclosure,
} from "@/lib/conversations/disclosure";

/**
 * T21: every drafted reply must disclose the founder's affiliation with the product (SPEC security 3/4:
 * no undisclosed promotion). Enforced in code, whatever the AI returned.
 */
describe("affiliation disclosure", () => {
  const P = "Invoicely";

  it("builds the standard disclosure line", () => {
    expect(disclosureLine(P)).toBe("Disclosure: I'm the founder of Invoicely.");
  });

  it.each([
    "Disclosure: I'm the founder of Invoicely.",
    "Full disclosure, I built Invoicely so I'm biased.",
    "I am the co-founder of invoicely, happy to answer questions.",
    "(I founded Invoicely.)",
    "I’m one of the founders of Invoicely.",
    "I work on Invoicely, so take this with a grain of salt.",
    "Hi!\n\nTry a reminder schedule.\n\nDisclosure: I made Invoicely.",
  ])("accepts a real disclosure: %s", (text) => {
    expect(hasAffiliationDisclosure(text, P)).toBe(true);
  });

  it.each([
    ["no mention at all", "Use reminders every 7 days. Works for me."],
    ["product named without affiliation", "Invoicely does this well, I love it."],
    ["affiliation without the product", "I'm the founder of a design studio and we use reminders."],
    ["product and affiliation in different sentences", "I built a spreadsheet for this. Invoicely is also good."],
    ["denial", "Disclosure: I'm not affiliated with Invoicely."],
    ["negated founder", "I'm not the founder of Invoicely, just a user."],
    ["negated work", "I don't work on Invoicely."],
    ["product is a substring of another word", "Disclosure: I'm the founder of Invoicelyzer."],
  ])("rejects %s", (_label, text) => {
    expect(hasAffiliationDisclosure(text, P)).toBe(false);
  });

  it("ensureDisclosure leaves a disclosed reply as is", () => {
    const text = "Automate the reminders.\n\nDisclosure: I'm the founder of Invoicely.";
    expect(ensureDisclosure(text, P)).toEqual({ text, added: false });
  });

  it("ensureDisclosure prepends the standard line when it is missing", () => {
    const r = ensureDisclosure("Automate the reminders. Invoicely can do this.", P);
    expect(r.added).toBe(true);
    expect(r.text).toBe("Disclosure: I'm the founder of Invoicely.\n\nAutomate the reminders. Invoicely can do this.");
    expect(hasAffiliationDisclosure(r.text, P)).toBe(true);
  });

  it("product names with regex characters are matched literally", () => {
    const name = "Pay.me (beta)+";
    expect(hasAffiliationDisclosure("Disclosure: I'm the founder of Pay.me (beta)+.", name)).toBe(true);
    expect(hasAffiliationDisclosure("Disclosure: I'm the founder of PayXme (beta)+.", name)).toBe(false);
    expect(hasAffiliationDisclosure(ensureDisclosure("hi", name).text, name)).toBe(true);
  });

  it("detects replies that deny the affiliation", () => {
    expect(deniesAffiliation("I'm not affiliated with Invoicely, just a happy user.", P)).toBe(true);
    expect(deniesAffiliation("No affiliation with Invoicely.", P)).toBe(true);
    expect(deniesAffiliation("I have nothing to do with Invoicely.", P)).toBe(true);
    expect(deniesAffiliation("As a happy customer of Invoicely, I recommend it.", P)).toBe(true);
    expect(deniesAffiliation("Disclosure: I'm the founder of Invoicely.", P)).toBe(false);
    expect(deniesAffiliation("I'm not sure what you need, but I'm the founder of Invoicely.", P)).toBe(false);
  });

  describe("finalizeDraftReply", () => {
    it("cleans control characters, trims, caps length and guarantees the disclosure", () => {
      const r = finalizeDraftReply(`  Try reminders.\u0000‮ Here's how.  ${"x".repeat(5000)}`, P);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.text.startsWith("Disclosure: I'm the founder of Invoicely.\n\nTry reminders.")).toBe(true);
      expect(r.text).not.toMatch(/[\u0000‮]/);
      expect(r.text.length).toBeLessThanOrEqual(DRAFT_REPLY_MAX);
      expect(hasAffiliationDisclosure(r.text, P)).toBe(true);
      expect(r.disclosureAdded).toBe(true);
    });

    it("keeps a disclosure at the end even when the reply is long (truncation can't cut it off)", () => {
      const long = `${"Helpful advice. ".repeat(400)}\n\nDisclosure: I'm the founder of Invoicely.`;
      const r = finalizeDraftReply(long, P);
      expect(r.ok && hasAffiliationDisclosure(r.text, P)).toBe(true);
    });

    it("keeps paragraph breaks", () => {
      const r = finalizeDraftReply("Para one.\n\nPara two.\n\nDisclosure: I built Invoicely.", P);
      expect(r).toEqual({ ok: true, text: "Para one.\n\nPara two.\n\nDisclosure: I built Invoicely.", disclosureAdded: false });
    });

    it("rejects empty replies and replies that deny or hide the affiliation", () => {
      expect(finalizeDraftReply("   ", P)).toEqual({ ok: false, reason: "empty" });
      expect(finalizeDraftReply("I'm not affiliated with Invoicely but it's great.", P)).toEqual({ ok: false, reason: "denies_affiliation" });
      expect(finalizeDraftReply("As a happy customer of Invoicely, I recommend it.", P)).toEqual({ ok: false, reason: "denies_affiliation" });
    });
  });
});
