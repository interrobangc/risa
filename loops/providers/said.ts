// A finished answer's words as a hash: what a Stop hook is told the agent said, to be found again in the
// conversation's file. No text is kept.
import { createHash } from "node:crypto";

/** The hash of TEXT with all its white space left out: the two copies may differ in it. */
export const saidHash = (text: string): string =>
  createHash("sha256").update(text.replace(/\s+/g, "")).digest("hex");

/** The hash of the answer a Stop hook's input RAW gives, or null when it gives none. */
export function saidAtStop(raw: string): string | null {
  let said: unknown;
  try {
    said = JSON.parse(raw)?.last_assistant_message;
  } catch {
    // fallback: what isn't JSON gives no answer
    return null;
  }
  return typeof said === "string" && said.trim() ? saidHash(said) : null;
}
