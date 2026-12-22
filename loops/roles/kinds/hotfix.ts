// A hotfix session's prompt. The user's own asks first at each step (ask-first); one anyone else
// started runs through to the landing, sends its questions to the coordinator, or to the orchestrator
// that started it, and ends itself (RISA-1562, RISA-2167).
import type { CommonFacts, Composer, PersonaFacts, Prompt } from "../compose.ts";

const WORDS = new URL("../words/hotfix.md", import.meta.url);

export type HotfixFacts = CommonFacts & {
  name: string;
  /** Who started it; null: the user, or nobody said. */
  by: string | null;
  /** The backlog item it fixes, named in its subject (RISA-2156). */
  item: string | null;
  /** What to fix, in the words it was started with. */
  fix: string | null;
  persona: PersonaFacts | null;
};

export function hotfix(c: Composer, { name, by, item, fix, persona }: HotfixFacts): Prompt {
  c.fill({ topic: name });
  if (by === null) c.choose("ask-first");
  else {
    c.choose("run-through");
    if (by === "orchestrator") c.choose("to-orchestrator");
    c.fill({ by });
    if (item) {
      c.choose("item");
      c.fill({ item });
    }
    c.choose("close");
  }
  if (fix) {
    c.choose("fix");
    c.fill({ fix });
  }
  c.bye("hotfix");
  c.fill({ role_file: c.roleFile("hotfix") });
  return c.print(WORDS, persona ? { persona: { role: "hotfix", ...persona } } : {});
}
