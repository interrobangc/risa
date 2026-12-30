// The prompts of the standing roles that turn on little: the tender, the coordinator, the recovery
// agent, the cleanup agent, a researcher, an area's lead and a task.
//
// The tender and the coordinator have no role doc: their rules are their prompt's. Neither talks to
// the user, so neither wears a persona; neither rotates, so neither has a brief: past its limit it
// ends, and a fresh one is opened. The tender is the coordinator's peer below it (RISA-1429).
import type { CommonFacts, Composer, PersonaFacts, Prompt, Wait } from "../compose.ts";

const COORDINATOR = new URL("../words/coordinator.md", import.meta.url);
const LEAD = new URL("../words/lead.md", import.meta.url);
const RECOVER = new URL("../words/recover.md", import.meta.url);
const RESEARCHER = new URL("../words/researcher.md", import.meta.url);
const TASK = new URL("../words/task.md", import.meta.url);
const TENDER = new URL("../words/tender.md", import.meta.url);
const TIDY = new URL("../words/tidy.md", import.meta.url);

export type CoordinatorFacts = CommonFacts & {
  waits: readonly Wait[];
  /** The project whose backlog chat this one shares, keeping none of its own; null: it has its own. */
  chat: string | null;
};
/** BRIEF: what the session that asked for this one wrote; null: none. */
export type ResearcherFacts = CommonFacts & {
  name: string;
  brief: string | null;
  persona: PersonaFacts | null;
  /** The user asked for it as interactive: it talks to them itself. */
  interactive: boolean;
  /** Whether messages have a hub to go through. */
  hub: boolean;
};
/** The lead of AREA (RISA-1427). BRIEF: what the one before it wrote as it rotated; null: none. */
export type LeadFacts = CommonFacts & {
  area: string;
  brief: string | null;
  /** Its two research notes: the charter, and where the area stands. */
  notes: { charter: string; standing: string };
  /** The project whose backlog session reaches the user: this one, or the one whose chat it shares. */
  chat: string;
};
/** NOTBACK: what recover couldn't bring back, or left to the project, as recover.sh names it (`stack t`). */
export type RecoverFacts = CommonFacts & { notBack?: readonly string[] };
/** A task is its brief, so it always has one. */
export type TaskFacts = CommonFacts & { name: string; brief: string };

export function coordinator(c: Composer, facts: CoordinatorFacts): Prompt {
  // The project's own additions, which it reads first.
  const additions = facts.roleDocs.config.roles?.coordinator?.additions;
  if (additions) {
    c.choose("additions");
    c.fill({ additions_file: additions });
  }
  if (facts.chat !== null) {
    c.choose("shares-chat");
    c.fill({ chat_project: facts.chat });
  }
  c.prefsRead();
  return c.print(COORDINATOR, { waits: facts.waits });
}

export function tender(c: Composer): Prompt {
  c.prefsRead();
  return c.print(TENDER);
}

export function recover(c: Composer, { notBack = [] }: RecoverFacts): Prompt {
  if (notBack.length) {
    c.choose("not-back");
    c.fill({ not_back: notBack.join(", ") });
  }
  c.bye("recovery");
  return c.print(RECOVER);
}

export const tidy = (c: Composer): Prompt => c.print(TIDY);

export function researcher(c: Composer, { name, brief, persona, interactive, hub }: ResearcherFacts): Prompt {
  if (brief !== null) c.brief("researcher", brief);
  if (!interactive) c.choose("unmarked");
  if (hub) c.switch("hub");
  c.fill({ name });
  return c.print(RESEARCHER, persona ? { persona: { role: "researcher", ...persona } } : {});
}

export function lead(c: Composer, { area, brief, notes, chat }: LeadFacts): Prompt {
  if (brief !== null) c.brief("lead", brief);
  c.fill({ area, charter_note: notes.charter, standing_note: notes.standing, chat_project: chat });
  return c.print(LEAD);
}

export function task(c: Composer, { name, brief }: TaskFacts): Prompt {
  c.brief("task", brief);
  c.fill({ name });
  return c.print(TASK);
}
