import type { CompleteRequest } from "../types";

/**
 * Deterministic mock reply for the "extract-formats" prompt (T09). Reads the posts JSON the prompt
 * renders between <<<POSTS and POSTS>>> and classifies each with keyword rules, so dev and e2e runs
 * cluster sensibly without a live model. Same input -> same output; no dates or randomness.
 */
type Post = { i: number; platform: string; text: string };

const RULES: { re: RegExp; formatType: string; pattern: string; structure: string }[] = [
  { re: /\bpov\b/i, formatType: "pov", pattern: "pov discovery reveal", structure: "POV setup -> relatable moment -> reveal" },
  { re: /green ?screen/i, formatType: "green_screen", pattern: "green screen reaction", structure: "screenshot behind -> reaction -> takeaway" },
  { re: /\b(slide|slides|carousel|swipe)\b/i, formatType: "slideshow", pattern: "numbered tips slideshow", structure: "title slide -> one tip per slide -> CTA slide" },
  { re: /\b(how to|tutorial|step \d|steps)\b/i, formatType: "tutorial", pattern: "quick how-to", structure: "promise -> steps -> result" },
  { re: /\b(skit|me:|boss:|client:)/i, formatType: "skit", pattern: "two-character skit", structure: "setup line -> reply -> punchline" },
  { re: /\bmeme\b/i, formatType: "meme", pattern: "relatable meme", structure: "caption -> image -> punchline" },
];

function readPosts(req: CompleteRequest): Post[] {
  const user = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const m = /<<<POSTS\n([\s\S]*?)\nPOSTS>>>/.exec(user);
  if (!m) return [];
  try {
    const parsed: unknown = JSON.parse(m[1]!);
    return Array.isArray(parsed) ? (parsed as Post[]) : [];
  } catch {
    return [];
  }
}

export function mockExtractFormats(req: CompleteRequest): string {
  const items = readPosts(req).map((p) => {
    const firstLine = p.text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
    const rule = RULES.find((r) => r.re.test(p.text));
    const sound = /(?:♬|sound:)\s*([^\n]+)/i.exec(p.text)?.[1]?.trim() ?? null;
    return {
      i: p.i,
      hook: firstLine.slice(0, 300),
      formatType: rule?.formatType ?? "talking_head",
      structure: rule?.structure ?? "hook -> story -> CTA",
      sound: sound ? sound.slice(0, 200) : null,
      pattern: rule?.pattern ?? "talking head story",
      hookTemplate: firstLine.split(/\s+/).slice(0, 3).join(" ") + " ___",
    };
  });
  return JSON.stringify({ items });
}
