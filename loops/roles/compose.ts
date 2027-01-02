// How a prompt is put together (RISA-4803): a kind's module turns its facts into the values and
// sections its words name (words/<kind>.md), through a Composer, and the rules several prompts print
// (words/shared.md) are turned on here, each in one place. shared/prompt-text.ts documents the marks.
//
// A section that says which blocks a prompt has is `chosen`, and its name is kept, so a test reads
// the choice without reading the words (RISA-2879); one that only picks a wording is `switched`.
//
// Who prints which shared rule, and why it exists:
//   mail            the mail an addressed session gets: the hotfix's, the task's, the recovery's, the
//                   cleanup's, the planner's and the topic roles' briefs. The backlog and the coordinator word their own.
//   report          how to report a fault or inefficiency to the backlog (RISA-1289): every kind but
//                   the backlog, which receives them. report-whole is the inbox's, which opens no skill.
//   push-back       an order with a fault, a danger or an earlier word against it, or one that isn't
//                   finished, is questioned before it is carried out, and a thought is no order: every
//                   kind (the user, 2026-12-29, RISA-5877; 2026-12-30, RISA-6021).
//   skim            how to write what the user reads: every kind but the slice, which writes to its
//                   orchestrator (the user, 2026-12-29, p599). risa:orders and risa:writing have them in full.
//   temp-files      the one folder a session may write temp files in: a write to /tmp waits on a
//                   permission prompt nobody sees, all night (RISA-2522).
//   bye             a message of just "bye": the role doc's own checks (bye_checks), then the command.
//                   bye-clean is what follows a clean one; bye-report the tender's and coordinator's line.
//   claim-handed    an item a builder or an orchestrator is given after its start is claimed before it is
//                   built, so two topics never build one (RISA-5477).
//   in-context      the agents doc is loaded already, so nobody reads it twice.
//   one-wait        the one background wait for answers, messages and jobs (RISA-4702); in the
//                   foreground for a session with no background tasks (no-agent-tool).
//   start-reading   the one command that prints a role's first reads (RISA-4703).
//   lanes-first     a night or morning report opens with what each lane built (RISA-5241).
//   asking-cue, skills   when to open one of Risa's skills (RISA-4683, RISA-4692): the steps live there,
//                   not in a prompt, whose size has a limit (commands/prompt-size.test.mjs, RISA-5736).
//   long-work       a long command is a job, and an outside wait is declared.
//   message-fallback   a message to a project session can fail upstream (RISA-1457): the text goes
//                   again by the command, whose copy waits until that session reads it.
//   override        a session the user tells to do one of the backlog session's jobs talks it over first.
//   worktree        a headless session's EnterWorktree call, and a bare cd, can hang (RISA-1830).
import { flavorLine } from "./persona.ts";
import type { Persona } from "./persona.ts";
import { fragmentText, promptText, wordsAt } from "../shared/prompt-text.ts";
import type { Source } from "../shared/prompt-text.ts";

/** A project's own entry for a role: a file merged into its doc, or printed in its place. */
type RoleEntry = { additions?: string; replacement?: string };

/** One live wait that will tell the prompt's session: its job, what it waits for, and a note. */
export type Wait = { id: string; condition: string; note?: string };

/** What every prompt takes. A value the project hasn't set is undefined: its section is off. */
export type CommonFacts = {
  /** What the tool's own commands are called, and the project's commands a prompt mentions. */
  commands: {
    prd: string;
    backlog: string;
    check: string;
    toolingTests: string;
    log: string;
    docBudget: string | undefined;
    format: string | undefined;
  };
  /** Folders and files, from the repo's root. */
  paths: {
    agentsDoc: string;
    plans: string;
    docs: string;
    inbox: string;
    preferences: string | undefined;
  };
  prefixes: { id: string; prd: string; slice: string; plan: string; hotfix: string };
  project: string;
  trunk: string;
  /** The main checkout, and the worktrees' folder. */
  main: string;
  loopsDir: string;
  /** The project's own role docs, and the folder their paths start from. */
  roleDocs: { config: { roles?: Record<string, RoleEntry> }; root: string };
  /** The preferences are kept in the store, so a command prints them. */
  prefsInStore: boolean;
  /** The session's program has no Agent tool and no background tasks. */
  noAgentTool: boolean;
};

/** Who the session is, for the line that ends a prompt the user talks to; null: none. */
export type PersonaFacts = { persona: Persona | null; flavor: string };

/**
 * A prompt's text, the names of the sections it chose, in order, and what its caller should hear of:
 * a project's file it went without.
 */
export type Prompt = { text: string; sections: string[]; notes: string[] };

const SHARED = new URL("./words/shared.md", import.meta.url);

/** The rules every agent the user directs works by, for a prompt that is no role's (a side job's). */
export const userRules = (): string =>
  ["push-back", "skim"]
    .map((name) => fragmentText(name, wordsAt(SHARED), { values: new Map(), on: new Set() }))
    .join("\n");

/** One prompt being put together: its values, the sections that are on, and those it chose. */
export class Composer {
  readonly facts: CommonFacts;
  readonly chosen: string[] = [];
  private readonly notes: string[] = [];
  private readonly shared: Source;
  private readonly values = new Map<string, string>();
  private readonly on = new Set<string>();

  constructor(kind: string, facts: CommonFacts) {
    this.facts = facts;
    this.shared = wordsAt(SHARED);
    const { commands, paths, prefixes } = facts;
    this.fill({
      prd: commands.prd,
      report_cmd: commands.prd,
      backlog: commands.backlog,
      check: commands.check,
      log: commands.log,
      doc_budget: commands.docBudget,
      format: commands.format,
      prefs_doc: paths.preferences,
      agents_doc: paths.agentsDoc,
      plans_dir: paths.plans,
      inbox_file: paths.inbox,
      main: facts.main,
      trunk: facts.trunk,
      project: facts.project,
      loops_dir: facts.loopsDir,
      id_prefix: prefixes.id,
      prd_prefix: prefixes.prd,
      slice_prefix: prefixes.slice,
      plan_prefix: prefixes.plan,
      hotfix_prefix: prefixes.hotfix,
    });
    if (facts.noAgentTool) this.choose("no-agent-tool");
    this.choose(kind);
  }

  /** Gives each {{name}} its value; undefined gives none, so printing it is a fault. */
  fill(values: Record<string, string | undefined>): void {
    for (const [name, value] of Object.entries(values)) if (value !== undefined) this.values.set(name, value);
  }

  /** Turns the section NAME on. */
  switch(name: string): void {
    this.on.add(name);
  }

  /** The same, and keeps its name among the prompt's sections. */
  choose(name: string): void {
    this.switch(name);
    this.chosen.push(name);
  }

  /** The shared rule NAME, with VALUES and the sections ON beside this prompt's own: a list's row. */
  rule(name: string, values: Record<string, string> = {}, on: readonly string[] = []): string {
    return fragmentText(name, this.shared, {
      values: new Map([...this.values, ...Object.entries(values)]),
      on: new Set([...this.on, ...on]),
    });
  }

  /** WORDS filled, then the live waits and the persona's line. */
  print(words: URL, { waits = [], persona }: { waits?: readonly Wait[]; persona?: LineFacts } = {}): Prompt {
    let text = promptText(wordsAt(words), this.shared, { values: this.values, on: this.on });
    if (waits.length) {
      this.choose("watches");
      text += `${this.rule("waits-head")}\n`;
      for (const w of waits) text += `${this.waitRow(w)}\n`;
    }
    const line = persona && flavorLine(persona.role, persona.persona, persona.flavor);
    if (line) {
      this.choose("flavor");
      text += `${line}\n`;
    }
    return { text, sections: this.chosen, notes: this.notes };
  }

  private waitRow({ id, condition, note }: Wait): string {
    const values = { wait_id: id, wait_cond: condition };
    return note
      ? this.rule("wait-row", { ...values, wait_note: note }, ["wait-note"])
      : this.rule("wait-row", values);
  }

  /** The bye line, after the checks ROLE's doc names. A prompt names a doc by its command, never its path. */
  bye(role: string): void {
    this.fill({ bye_checks: `\`${this.facts.commands.prd} doc ${role}\`` });
    this.choose("bye");
  }

  /** How prefs-read names the preferences: the command that prints the store's, else the doc, else neither. */
  prefsRead(): void {
    if (this.facts.prefsInStore) this.switch("prefs-store");
    else if (this.facts.paths.preferences) this.switch("prefs-doc");
  }

  /** The brief the session that asked for this ROLE session wrote, which its prompt opens with. */
  brief(role: string, text: string): void {
    this.choose("brief");
    if (quotesUser(text)) this.switch("brief-quotes-user");
    this.fill({ brief_role: role, brief_text: text });
  }

  /** The project's file for ROLE's doc, the one a session edits: its replacement, else its additions. */
  roleFile(role: string): string {
    const entry = this.facts.roleDocs.config.roles?.[role];
    return entry?.replacement ?? entry?.additions ?? this.rule("role-file-fallback", { role });
  }
}

/** The persona's line: who the session is, and in which role. */
type LineFacts = PersonaFacts & { role: string };

const hasHeading = (text: string, heading: string) =>
  text.split("\n").some((line) => new RegExp(`^#{2,3} ${heading}\\s*$`).test(line));

/** Whether a brief quotes the user, under its _From the user_ heading. */
export const quotesUser = (brief: string): boolean => hasHeading(brief, "From the user");

/** Whether a brief quotes the user under the heading used before that one. */
export const quotesDirectives = (brief: string): boolean => hasHeading(brief, "Directives");
