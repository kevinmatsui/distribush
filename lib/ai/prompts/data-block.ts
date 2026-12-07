/**
 * JSON for a `<<<NAME ... NAME>>>` data block in a prompt. Untrusted text (thread bodies, brand voice) can't
 * fake a block boundary: every "<" and ">" is written as a JSON unicode escape, so no "<<<" or ">>>" marker can
 * appear inside the block, while JSON.parse still returns the exact original data.
 */
export function dataBlockJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e");
}
