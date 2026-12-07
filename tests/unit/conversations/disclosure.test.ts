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
    "Disclosure: I’m the founder of Invoicely.",
    "Hi!\n\nTry a reminder schedule.\n\nDisclosure: I'm the founder of Invoicely.",
    "Disclosure: I'm the founder of Invoicely.\n\nTry a reminder schedule.",
  ])("accepts only the exact standard disclosure line: %s", (text) => {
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
    ["the standard line buried in a sentence", "Not really. Disclosure: I'm the founder of Invoicely. Just kidding."],
    ["another product's line", "Disclosure: I'm the founder of Paydash."],
    // Review round 1: looser "affiliation" wording that is not a disclosure (SPEC security 3/4).
    ["free-floating 'run'", "I run my whole shop on Invoicely and it cut my invoicing time in half."],
    ["free-floating 'made'", "I made the switch to Invoicely last year, totally worth it."],
    ["bare 'disclosure' token", "Full disclosure, Invoicely changed my life."],
    ["'work at' something else", "I work at a bakery and Invoicely saves me hours."],
    ["'work at' something else, no testimonial verb", "I work at a bakery and Invoicely handles our reminders."],
    ["'created' an account", "I created an account on Invoicely and it worked great for me as a freelancer."],
    ["looser founder wording", "Full disclosure, I built Invoicely so I'm biased."],
    ["co-founder wording", "I am the co-founder of invoicely, happy to answer questions."],
    ["'I work on'", "I work on Invoicely, so take this with a grain of salt."],
  ])("is not a disclosure: %s", (_label, text) => {
    expect(hasAffiliationDisclosure(text, P)).toBe(false);
  });

  it.each([
    "I run my whole shop on Invoicely and it cut my invoicing time in half.",
    "I made the switch to Invoicely last year, totally worth it.",
    "Full disclosure, Invoicely changed my life.",
    "I work at a bakery and Invoicely saves me hours.",
    "I work at a bakery and Invoicely handles our reminders.",
    "I created an account on Invoicely and it worked great for me as a freelancer.",
    "Full disclosure, I built Invoicely so I'm biased.",
    "I work on Invoicely, so take this with a grain of salt.",
  ])("finalizeDraftReply never stores the bypass without the standard line: %s", (text) => {
    const r = finalizeDraftReply(text, P);
    if (r.ok) {
      expect(r.disclosureAdded).toBe(true);
      expect(r.text.startsWith(`${disclosureLine(P)}\n\n`)).toBe(true);
      expect(hasAffiliationDisclosure(r.text, P)).toBe(true);
    } else {
      expect(r.reason).toBe("denies_affiliation");
    }
  });

  it("the read-time re-check (ensureDisclosure) uses the same strict rule", () => {
    for (const text of [
      "I run my whole shop on Invoicely and it cut my invoicing time in half.",
      "Full disclosure, Invoicely changed my life.",
      "I work at a bakery and Invoicely handles our reminders.",
    ]) {
      expect(ensureDisclosure(text, P)).toEqual({ text: `${disclosureLine(P)}\n\n${text}`, added: true });
    }
  });

  it.each([
    "I've been using Invoicely for two years, highly recommend.",
    "I’ve been using Invoicely since 2022.",
    "I switched to Invoicely and never looked back.",
    "We switched over to Invoicely last spring.",
    "I use Invoicely for all my clients.",
    "I made the switch to Invoicely last year, totally worth it.",
    "I run my whole shop on Invoicely and it cut my invoicing time in half.",
    "I work at a bakery and Invoicely saves me hours.",
    "I work at a bakery and Invoicely handles our reminders.",
    "I created an account on Invoicely and it worked great for me as a freelancer.",
    "Full disclosure, Invoicely changed my life.",
    "Highly recommend it for freelancers.",
    "Since switching to Invoicely my clients pay on time.",
    "As an Invoicely user, I can say the reminders work.",
    "Disclosure: I'm the founder of Invoicely.\n\nI've been using Invoicely for two years.",
  ])("discards first-person customer-posing claims: %s", (text) => {
    expect(deniesAffiliation(text, P)).toBe(true);
    expect(finalizeDraftReply(text, P)).toEqual({ ok: false, reason: "denies_affiliation" });
  });

  it("customer-posing checks use the product name", () => {
    expect(deniesAffiliation("I switched to Invoicely last year.", P)).toBe(true);
    // Switching to something else is not a claim about the product.
    expect(deniesAffiliation("I switched to weekly reminders last year.", P)).toBe(false);
    expect(deniesAffiliation("I use Paydash for my invoices.", P)).toBe(false);
    expect(deniesAffiliation("I use Paydash for my invoices.", "Paydash")).toBe(true);
  });

  it.each([
    "Been there. Send reminders on a fixed schedule.\n\nIf you'd rather not do it by hand, Invoicely does this: automated reminders.\n\nDisclosure: I'm the founder of Invoicely.",
    "I built Invoicely for exactly this. Set reminders at 3, 7 and 14 days.",
    "You can use Invoicely to automate the reminders.",
    "I'm not sure what you need, but I'm the founder of Invoicely.",
  ])("does not discard an honest founder reply: %s", (text) => {
    expect(deniesAffiliation(text, P)).toBe(false);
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
      const r = finalizeDraftReply("Para one.\n\nPara two.\n\nDisclosure: I'm the founder of Invoicely.", P);
      expect(r).toEqual({ ok: true, text: "Para one.\n\nPara two.\n\nDisclosure: I'm the founder of Invoicely.", disclosureAdded: false });
    });

    it("adds the standard line to a looser self-written disclosure", () => {
      const r = finalizeDraftReply("Para one.\n\nDisclosure: I built Invoicely.", P);
      expect(r).toEqual({ ok: true, text: "Disclosure: I'm the founder of Invoicely.\n\nPara one.\n\nDisclosure: I built Invoicely.", disclosureAdded: true });
    });

    it("rejects empty replies and replies that deny or hide the affiliation", () => {
      expect(finalizeDraftReply("   ", P)).toEqual({ ok: false, reason: "empty" });
      expect(finalizeDraftReply("I'm not affiliated with Invoicely but it's great.", P)).toEqual({ ok: false, reason: "denies_affiliation" });
      expect(finalizeDraftReply("As a happy customer of Invoicely, I recommend it.", P)).toEqual({ ok: false, reason: "denies_affiliation" });
    });
  });
});
