// Which role a prompt's text belongs to (RISA-4803), for a reader with nothing else to go by: an old
// transcript names no role. Told by how that role's own prompt opens: its first words, up to the
// first value filled in.
import { wordsAt } from "../shared/prompt-text.ts";

/** The roles told apart, each by its prompt's words (loops/prompts/ until they move here). */
const PROMPTS = {
  builder: new URL("../prompts/builder.md", import.meta.url),
  orchestrator: new URL("../prompts/orchestrator.md", import.meta.url),
};
export type OpeningRole = keyof typeof PROMPTS;

const known = new Map<OpeningRole, string>();

/** How ROLE's prompt opens. Words that open with a mark would match any text: a fault. */
export function openingOf(role: OpeningRole): string {
  let words = known.get(role);
  if (words === undefined) {
    const { file, text } = wordsAt(PROMPTS[role]);
    words = text.split(/\{\{|\n/, 1)[0] ?? "";
    if (!words.trim()) throw new Error(`agent roles: ${file} opens with no words of its own`);
    known.set(role, words);
  }
  return words;
}

/** The role TEXT is a prompt of, by a line opening so, as a hand-over brief can stand before it; null: neither. */
export function roleOfPrompt(text: string | undefined): OpeningRole | null {
  const lines = (text ?? "").split("\n");
  const roles = Object.keys(PROMPTS) as OpeningRole[];
  return roles.find((role) => lines.some((l) => l.startsWith(openingOf(role)))) ?? null;
}
