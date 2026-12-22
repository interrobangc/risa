// The inbox agent's prompt: self-contained and short, since its session opens outside any repository,
// where the agents doc never loads, and it reads no doc. With an inbox store it is the one inbox
// session for every project on the machine, and routes each idea to one.
import type { CommonFacts, Composer, PersonaFacts, Prompt } from "../compose.ts";

const WORDS = new URL("../words/inbox.md", import.meta.url);

/** A project the store has an inbox for: the name to give the command, its own, and its checkout here. */
export type InboxProject = { project: string; name: string | null; main: string | null };

export type InboxFacts = CommonFacts & {
  /** The tool's own command, as it runs from outside the repository. */
  mainPrd: string;
  /** Where the lines go: the store and the command that writes it, or the trunk's inbox. */
  inbox: { store: string; command: string; projects: readonly InboxProject[] } | { command: string };
  persona: PersonaFacts | null;
};

const row = (c: Composer, { project, name, main }: InboxProject): string => {
  const other = name && name !== project ? name : "";
  const on = [...(other ? ["other-name"] : []), ...(main ? ["checkout"] : [])];
  return c.rule(
    "inbox-project",
    { inbox_project: project, other_name: other, checkout_path: main ?? "" },
    on,
  );
};

export function inbox(c: Composer, { mainPrd, inbox: to, persona }: InboxFacts): Prompt {
  c.fill({ main_prd: mainPrd, report_cmd: mainPrd });
  if (!("projects" in to)) c.fill({ main_backlog: to.command });
  else {
    c.choose("store");
    c.fill({ store_repo: to.store, store_cmd: to.command });
    if (to.projects.length) {
      c.switch("listed");
      c.fill({ projects: to.projects.map((p) => row(c, p)).join("\n") });
    }
  }
  return c.print(WORDS, persona ? { persona: { role: "inbox", ...persona } } : {});
}
