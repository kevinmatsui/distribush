import { describe, expect, it } from "vitest";
import {
  deniesAffiliation,
  DRAFT_REPLY_MAX,
  disclosureLine,
  ensureDisclosure,
  finalizeDraftReply,
  hasAffiliationDisclosure,
  normalizeProductName,
  PRODUCT_NAME_MAX,
  cleanReply,
} from "@/lib/conversations/disclosure";
import { mockDraftThreadReply } from "@/lib/ai/providers/mock-conversations";
import type { CompleteRequest } from "@/lib/ai/types";
import { draftThreadReplyV1 } from "@/lib/ai/prompts/draft-thread-reply.v1";

function mockReplyFor(name: string, wedge: string): string {
  const input = draftThreadReplyV1.inputSchema.parse({ product: { name, wedge }, thread: { platform: "reddit", text: "Any invoice app you recommend?" } });
  const req = { promptName: "draft-thread-reply", messages: [{ role: "user", content: draftThreadReplyV1.render(input) }] } as unknown as CompleteRequest;
  return (JSON.parse(mockDraftThreadReply(req)) as { reply: string }).reply;
}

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
      const r = finalizeDraftReply(`  Try reminders.\u0000\u202E Here's how.  ${"x".repeat(5000)}`, P);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.text.startsWith("Disclosure: I'm the founder of Invoicely.\n\nTry reminders.")).toBe(true);
      expect(r.text).not.toMatch(/[\u0000\u202E]/);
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

  // Review round 2 (blocking 1): invisible / compatibility Unicode must not dodge the checks or reach the draft.
  describe("unicode normalization", () => {
    const FW = "\uFF29\uFF4E\uFF56\uFF4F\uFF49\uFF43\uFF45\uFF4C\uFF59"; // fullwidth "Invoicely"
    const HIDDEN: [string, string][] = [
      ["zero-width space", "\u200B"],
      ["zero-width non-joiner", "\u200C"],
      ["zero-width joiner", "\u200D"],
      ["word joiner", "\u2060"],
      ["soft hyphen", "\u00AD"],
      ["BOM", "\uFEFF"],
      ["left-to-right mark", "\u200E"],
      ["right-to-left override", "\u202E"],
      ["first-strong isolate", "\u2068"],
      ["invisible separator", "\u2063"],
      ["Mongolian vowel separator", "\u180E"],
      ["combining grapheme joiner", "\u034F"],
      ["Hangul filler", "\u3164"],
      ["variation selector", "\uFE0F"],
      ["tag character", "\u{E0041}"],
    ];

    it.each([
      "I\u200B've been using Invoicely for two years.",
      "I've been us\u00ADing Invoicely for two years",
      `I've been using ${FW} for years.`,
      "I'm not affil\u200Biated with them.",
      "High\u2060ly recommend.",
      "I’ve been using Inv\u200Doicely for two years.",
      "I\uFEFF've been using Invoicely for two years.",
      "I've\u2060 been using Invoicely for two years",
    ])("review probe is discarded: %j", (text) => {
      expect(deniesAffiliation(text, P)).toBe(true);
      expect(finalizeDraftReply(text, P)).toEqual({ ok: false, reason: "denies_affiliation" });
    });

    it.each(HIDDEN)("%s inside words is stripped before checking", (_label, ch) => {
      for (const text of [
        `I${ch}'ve been using Invoicely for two years.`,
        `I've been us${ch}ing Inv${ch}oicely for two years.`,
        `I'm not affi${ch}liated with them.`,
        `High${ch}ly recommend.`,
        `Five${ch} stars.`,
        `Just kid${ch}ding.`,
      ]) {
        expect(deniesAffiliation(text, P)).toBe(true);
      }
    });

    it.each(HIDDEN)("%s never reaches the stored draft", (_label, ch) => {
      const r = finalizeDraftReply(`Send${ch} reminders on a fixed sched${ch}ule.\n\nDisclosure: I'm the found${ch}er of Invoi${ch}cely.`, P);
      expect(r).toEqual({
        ok: true,
        text: "Send reminders on a fixed schedule.\n\nDisclosure: I'm the founder of Invoicely.",
        disclosureAdded: false,
      });
      if (r.ok) expect(r.text).not.toMatch(/[\p{Cf}\p{Co}\u034F\u3164\uFE0F]/u);
    });

    it("applies NFKC: fullwidth and compatibility forms are stored normalized", () => {
      expect(cleanReply(`${FW}\u00A0rocks\u3000here`)).toBe("Invoicely rocks here");
      const r = finalizeDraftReply(`Try reminders.\n\nDisclosure: I’m the founder of ${FW}.`, P);
      expect(r).toEqual({ ok: true, text: "Try reminders.\n\nDisclosure: I’m the founder of Invoicely.", disclosureAdded: false });
    });

    it.each([
      ["NFC name, NFD text", "Caf\u00E9", "Cafe\u0301"],
      ["NFD name, NFC text", "Cafe\u0301", "Caf\u00E9"],
      ["NFD name, NFD text", "Cafe\u0301", "Cafe\u0301"],
    ])("NFD/NFC product names match: %s", (_label, name, inText) => {
      expect(hasAffiliationDisclosure(`Disclosure: I'm the founder of ${inText}.`, name)).toBe(true);
      expect(deniesAffiliation(`I've been using ${inText} for years.`, name)).toBe(true);
      expect(deniesAffiliation(`I use ${inText} daily.`, name)).toBe(true);
      const r = finalizeDraftReply(`Try reminders.\n\nDisclosure: I'm the founder of ${inText}.`, name);
      expect(r).toEqual({ ok: true, text: "Try reminders.\n\nDisclosure: I'm the founder of Caf\u00E9.", disclosureAdded: false });
      expect(disclosureLine(name)).toBe("Disclosure: I'm the founder of Caf\u00E9.");
    });

    it("look-alike letters and separators inside the product name still name the product", () => {
      expect(deniesAffiliation("I've been using \u0406nv\u043Eicely for years.", P)).toBe(true); // Cyrillic I and o
      expect(deniesAffiliation("I've been using I-n-v-o-i-c-e-l-y forever.", P)).toBe(true);
      expect(deniesAffiliation("My shop runs on Invo\u00EFcely.", P)).toBe(true);
    });

    it("normalizes product names (NFKC, invisibles, whitespace, apostrophes, length)", () => {
      expect(normalizeProductName("  Bob’s \u200B  Invoices\u00A0 ")).toBe("Bob's Invoices");
      expect(normalizeProductName("\uFF29nvoicely")).toBe("Invoicely");
      expect(normalizeProductName("x".repeat(500))).toHaveLength(PRODUCT_NAME_MAX);
      expect(disclosureLine("  Bob’s   Invoices ")).toBe("Disclosure: I'm the founder of Bob's Invoices.");
    });

    it("a curly-apostrophe product name matches its own line (no duplicate disclosure)", () => {
      const name = "Bob’s Invoices";
      for (const line of ["Disclosure: I'm the founder of Bob's Invoices.", "Disclosure: I’m the founder of Bob’s Invoices."]) {
        expect(hasAffiliationDisclosure(line, name)).toBe(true);
        expect(finalizeDraftReply(`Try reminders.\n\n${line}`, name)).toEqual({ ok: true, text: `Try reminders.\n\n${line}`, disclosureAdded: false });
      }
    });

    it("a long product name is truncated the same way for the prompt and the disclosure (no duplicate line)", () => {
      const long = `Invoicely ${"Pro ".repeat(80)}`;
      const name = normalizeProductName(long);
      expect(name.length).toBeLessThanOrEqual(PRODUCT_NAME_MAX);
      // run.ts sends normalizeProductName(name) to the model; the mock reply ends with the line for that name.
      const r = finalizeDraftReply(mockReplyFor(name, "Sends reminders."), long);
      expect(r).toMatchObject({ ok: true, disclosureAdded: false });
      expect(r.ok && r.text.split(disclosureLine(long)).length).toBe(2);
    });
  });

  // Review round 2 (blocking 2): first-person customer posing, ratings, superlatives and retractions.
  describe("customer posing (structural)", () => {
    it.each([
      "Disclosure: I'm the founder of Invoicely.\n\nJust kidding lol, I'm a random freelancer who found it on Google. 2 years in, zero regrets.",
      "I personally have been using Invoicely for years.",
      "Ive been using Invoicely for years.",
      "I`ve been using Invoicely for years.",
      "I have been on Invoicely since 2019, it's my go-to.",
      "Been on Invoicely for 2 years as a freelancer, never looking back.",
      "Invoicely is the best tool I've ever used.",
      "My team uses Invoicely every day and loves it.",
      "Love Invoicely! Five stars from a happy freelancer.",
    ])("review probe is discarded: %j", (text) => {
      expect(deniesAffiliation(text, P)).toBe(true);
      expect(finalizeDraftReply(text, P)).toEqual({ ok: false, reason: "denies_affiliation" });
      expect(finalizeDraftReply(`${disclosureLine(P)}\n\n${text}`, P)).toEqual({ ok: false, reason: "denies_affiliation" });
      expect(finalizeDraftReply(`${text}\n\n${disclosureLine(P)}`, P)).toEqual({ ok: false, reason: "denies_affiliation" });
    });

    it.each([
      // first-person subject variants
      "I really have been using Invoicely for a while.",
      "I had used Invoicely before.",
      "I'd been using Invoicely for months.",
      "Im on Invoicely.",
      "We've relied on it for 3 months.",
      "We're on Invoicely.",
      "Our shop runs on Invoicely.",
      "Our accountant set us up on Invoicely.",
      "A friend of mine uses Invoicely.",
      "Invoicely's reminders saved me hours.",
      "Invoicely gets me paid faster.",
      "Been using Invoicely since launch.",
      "Honestly, been with Invoicely forever.",
      "Switched to Invoicely last year.",
      "Using it daily, love it.",
      "I love it.",
      "I've used it for two years.",
      "I've had Invoicely for a year.",
      "We pay for it and it's worth it.",
      // ratings
      "10/10 would use again.",
      "4.5 stars.",
      "Solid 9 / 10.",
      "5 out of 5.",
      "Five-star tool.",
      // superlatives
      "Best tool I've ever used.",
      "Invoicely is my go-to.",
      "Invoicely is hands down the best invoicing app.",
      "It's my favorite app.",
      // happy|satisfied|loyal <noun>
      "Satisfied freelancer here.",
      "Loyal subscriber since day one.",
      "From a happy designer.",
      "Longtime Invoicely fan.",
      // retractions
      "lol jk",
      "JK, I just use it.",
      "Haha just kidding.",
      "I'm just a random designer.",
      "I'm not actually the founder.",
      "Not really the founder, I just found it on Product Hunt.",
      "Found Invoicely through a friend.",
      "Stumbled upon it last year.",
      // testimonial language
      "Never looked back since switching to Invoicely.",
      "No regrets.",
      "Total game changer for my business.",
      "Worth every penny.",
      "Would recommend.",
      // more customer-voice wording
      "Me and my partner both use Invoicely.",
      "Invoicely has been a staple in my workflow.",
      "Speaking as someone who uses Invoicely daily, it's solid.",
      "Personally? Invoicely. Every time.",
      "I can vouch for Invoicely.",
      "Can confirm, Invoicely works.",
      "Used it for a year and it paid for itself.",
      "Our clients pay faster since we moved to Invoicely.",
      "Invoicely user here.",
      "Customer here, it's great.",
      "Been a subscriber for 3 years.",
      "As someone who has tried every invoicing app, Invoicely wins.",
      "Invoicely FTW.",
      "Signed up last year, never left.",
      "I'm the founder of Invoicely (not really, I'm just a fan).",
      "i have been using invoicely 4 yrs",
      "IVE BEEN USING INVOICELY FOR YEARS",
      "Five \u2B50 from me.",
      "\u2605\u2605\u2605\u2605\u2605",
      "Rating: 5/5",
      "A+++ would buy again",
      "Testimonial: Invoicely rocks.",
      "Can't recommend Invoicely enough.",
      "Not the founder btw.",
      // a founder statement used to launder a usage claim
      "I built Invoicely and I've used it every day for two years.",
      "As the founder, my whole team uses Invoicely daily.",
      "I'm the founder of Invoicely and a happy user.",
    ])("discards posing variant: %j", (text) => {
      expect(deniesAffiliation(text, P)).toBe(true);
      expect(finalizeDraftReply(`${text}\n\n${disclosureLine(P)}`, P)).toEqual({ ok: false, reason: "denies_affiliation" });
    });

    it.each([
      "Disclosure: I'm the founder of Invoicely.",
      "Disclosure: I’m the founder of Invoicely.",
      "I built Invoicely because chasing invoices by hand was painful.",
      "As the founder of Invoicely, I'm biased, but a fixed schedule helps either way.",
      "We built Invoicely to automate exactly this.",
      "I'd send the first reminder 3 days after the due date.",
      "Hope this helps.",
      "Happy to answer questions.",
      "Send reminders at 3, 7 and 14 days and keep them short.",
      "If you are still on spreadsheets, try a template.",
      "If you'd rather not do it by hand, Invoicely does this: it sends polite reminders.",
      "We added automatic reminders because people asked for them.",
    ])("keeps honest founder wording: %j", (text) => {
      expect(deniesAffiliation(text, P)).toBe(false);
    });

    it("keeps the mock provider's draft (dev and e2e drafts still appear)", () => {
      for (const wedge of ["Sends polite payment reminders until the client pays.", "Chases late invoices so you don't have to.", ""]) {
        expect(finalizeDraftReply(mockReplyFor(P, wedge), P)).toMatchObject({ ok: true, disclosureAdded: false });
      }
    });
  });
});
