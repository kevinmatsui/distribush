/**
 * Secret hygiene for the AI layer (SPEC security 8).
 * - collectSecrets: env values that must never be sent to a provider or stored.
 * - findLeakedSecrets: which of those appear in outgoing prompt text.
 * - redactErrorText: scrub error text before it is stored in ai_calls or rethrown.
 */

const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|DATABASE_URL|EMAIL_SERVER)/i;
const MIN_SECRET_LENGTH = 8;
const MAX_ERROR_LENGTH = 500;
export const REDACTED = "[REDACTED]";

export type NamedSecret = { name: string; value: string };

export function collectSecrets(env: Record<string, string | undefined> = process.env): NamedSecret[] {
  const out: NamedSecret[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < MIN_SECRET_LENGTH || !SECRET_NAME.test(name)) continue;
    out.push({ name, value });
  }
  return out;
}

export function findLeakedSecrets(texts: string[], secrets: NamedSecret[]): string[] {
  const names = new Set<string>();
  for (const s of secrets) {
    if (texts.some((t) => t.includes(s.value))) names.add(s.name);
  }
  return [...names].sort();
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{6,}/g, // Anthropic keys
  /\b(x-api-key|api[_-]?key|authorization|proxy-authorization)\b\s*["']?\s*[:=]\s*["']?(bearer\s+)?[^\s"',}]+/gi,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/gi, // credentials in URLs
];

/**
 * Remove secrets and prompt text from an error message. Prompt texts are removed whole and
 * line by line (lines of 12+ chars), so an upstream error that echoes the request body
 * doesn't put customer data into ai_calls.
 */
export function redactErrorText(
  raw: string,
  opts: { secrets?: string[]; promptTexts?: string[] } = {},
): string {
  let out = raw;
  const literals = new Set<string>();
  for (const s of opts.secrets ?? []) if (s && s.length >= MIN_SECRET_LENGTH) literals.add(s);
  for (const t of opts.promptTexts ?? []) {
    if (!t) continue;
    if (t.trim().length >= 12) literals.add(t);
    for (const line of t.split(/\r?\n/)) if (line.trim().length >= 12) literals.add(line.trim());
  }
  // Longest first so whole prompts are removed before their lines.
  for (const lit of [...literals].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRegExp(lit), "g"), REDACTED);
  }
  for (const p of PATTERNS) out = out.replace(p, REDACTED);
  if (out.length > MAX_ERROR_LENGTH) out = `${out.slice(0, MAX_ERROR_LENGTH - 1)}…`;
  return out;
}

/** Best-effort, secret-free description of an unknown thrown value (class, status, message). */
export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const e = err as Error & { status?: unknown };
    const status = typeof e.status === "number" ? ` status=${e.status}` : "";
    return `${e.name || "Error"}${status}: ${e.message}`;
  }
  return typeof err === "string" ? err : "Unknown error";
}
