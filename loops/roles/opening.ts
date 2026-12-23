// Which role a prompt's text belongs to (RISA-4803), for a reader with nothing else to go by: an old
// transcript names no role. Told by how that role's own prompt opens: its first words, up to the
// first value filled in.
import { wordsAt } from "../shared/prompt-text.ts";

/** The roles told apart, each by its prompt's words. */
const PROMPTS = {
  builder: new URL("./words/builder.md", import.meta.url),
  orchestrator: new URL("./words/orchestrator.md", import.meta.url),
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

/** TEXT for a RegExp. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether TEXT, a prompt written by hand, names TOPIC's work: its PRD, or one of its slices' worktrees (RISA-3186). */
export const namesTopic = (text: string, topic: string) =>
  text.includes(`"${topic}" PRD`) || new RegExp(`\\.loops/${escaped(topic)}-\\d`).test(text);

/**
 * The number of the slice of TOPIC that TEXT is the prompt of, or null: by how a slice's prompt opens
 * (`You are the agent for slice <n> of the "<topic>" PRD`), one written by hand to it included, or by
 * the command that prints it. BY WORKTREE: also by the worktree it names, which a helper's or a
 * reviewer's brief names too (RISA-1484).
 */
export function sliceOfPrompt(text: string, topic: string, byWorktree = false): number | null {
  const t = escaped(topic);
  const says = [
    new RegExp(`agent for slice (\\d+) of the "?${t}"? PRD`),
    ...(byWorktree ? [new RegExp(`[Ww]orktree(?: is|:)? \\S*/\\.loops/${t}-(\\d+)\\b`)] : []),
    new RegExp(`\\bprompt slice ${t} (\\d+)\\b`),
  ];
  for (const re of says) {
    const m = re.exec(text);
    if (m) return Number(m[1]);
  }
  return null;
}
