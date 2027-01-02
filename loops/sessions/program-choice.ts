// The one choice of a start's program (PAGE.md): a model is the thing named, and the program that
// runs it follows. Every start asks here, and nothing else reads the machine's `agents` entry for a
// program. It launches nothing, and a refusal's message stands alone: it is said where a model was
// named, never at a start in the night.
import type { Effort, Machine } from "../config/machine.ts";
import { Refusal, adapterFor, programOf, programOfModel } from "../providers/door.ts";
import { describe, isRole } from "../roles/door.ts";

/** What a start runs on: the program, the model the start or the machine named, and the machine entry's effort. */
export type ProgramChoice = {
  cli: string;
  /** None: the caller asks the role's own model for that program. */
  model?: string;
  effort?: Effort;
};

export type ProgramAsk = {
  /** The role as the machine's `agents` names it; null: a kind it can't name. */
  role: string | null;
  /** The model named for this one start. */
  asked?: string | null;
  /** The record of a session that stays on its program: start-choice.ts hands none for one that leaves it. */
  recorded?: { cli?: unknown } | null;
  machine?: Machine | null;
};

/** The program of the machine's entry for ROLE, or null without one. Refuses a model its `cli` doesn't run. */
function entryProgram(role: string, entry: NonNullable<Machine["agents"]>[string]): string | null {
  if (!entry) return null;
  if (!entry.model) return entry.cli ?? null;
  let program: string;
  try {
    program = programOfModel(entry.model);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    throw new Refusal(`the machine's agents.${role}: ${e.message}`);
  }
  if (entry.cli && entry.cli !== program)
    throw new Refusal(
      `the machine's agents.${role}: the model "${entry.model}" is ${adapterFor(program).label}'s, not its cli "${entry.cli}"'s`,
    );
  return program;
}

/** entryProgram's, but null for a refused entry where the program is SETTLED without it. */
function entryOr(role: string, entry: NonNullable<Machine["agents"]>[string], settled: boolean) {
  try {
    return entryProgram(role, entry);
  } catch (e) {
    if (!settled || !(e instanceof Refusal)) throw e;
    // fallback: the entry gives this start no model and no effort; the machine check names the fault
    return null;
  }
}

/**
 * The program a start of ROLE runs on. In order: the record's program; the asked model's; the
 * machine's entry for the role (its model's program, which must be its `cli` when it names one;
 * its `cli` alone); the default program. Throws a Refusal for a model no program runs, and for an
 * entry whose model isn't its `cli`'s where the entry decides: a program settled before it goes on without it.
 */
export function programFor({ role, asked, recorded, machine }: ProgramAsk): ProgramChoice {
  const entry = role ? machine?.agents?.[role] : undefined;
  const settled = !!recorded || !!asked;
  const ofEntry = role && entry ? entryOr(role, entry, settled) : null;
  const ofAsked = asked ? programOfModel(asked) : null;
  const cli = recorded ? programOf(recorded) : (ofAsked ?? ofEntry ?? programOf(null));
  // A model named for another program than the one it stays on is no model for this start.
  const model = ofAsked === cli ? asked : ofEntry === cli ? entry?.model : undefined;
  return {
    cli,
    ...(model ? { model } : {}),
    ...(ofEntry === cli && entry?.effort ? { effort: entry.effort } : {}),
  };
}

/** A tool setting's stand-in: whether a role's tools are a fixed list is asked, not which. */
const SOME_TOOLS = "Read";

/**
 * Why a session of KIND can't start on the program CLI, or null: the adapter's own refusal of the
 * shape that kind starts with (its role's fixed tool list; a terminal's start). Nothing is launched.
 */
export function startRefusal({
  cli,
  kind,
  terminal = false,
}: {
  cli: string;
  kind: string | null;
  terminal?: boolean;
}): string | null {
  const tools =
    kind !== null &&
    isRole(kind) &&
    Object.values(describe(kind, { when: "open", tools: SOME_TOOLS }).tools).some((t) => t.only !== null);
  const why = adapterFor(cli).refusal({ terminal, tools });
  return why && kind ? `a ${kind} session can't run on ${adapterFor(cli).label}: ${why}` : why;
}

/**
 * What the machine's check says of the models MACHINE names (`loops/machine.mjs check`): a problem
 * for each `agents` entry the choice refuses and each `sessions` model no program runs; a note for
 * an entry with no `cli`, which a release older than this one refuses.
 */
export function modelProblems(machine: Machine): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const tried = (at: string, run: () => unknown) => {
    try {
      run();
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      problems.push(at ? `${at}: ${e.message}` : e.message);
    }
  };
  for (const [role, entry] of Object.entries(machine?.agents ?? {})) {
    tried("", () => programFor({ role, machine }));
    if (entry && !entry.cli)
      notes.push(
        `agents.${role} names no cli: a project on this machine that pins an older release refuses the whole machine config over it; keep "cli" until every project is on this release or later`,
      );
  }
  for (const key of ["inboxModel", "landerModel"] as const) {
    const model = machine?.sessions?.[key];
    if (model) tried(`sessions.${key}`, () => programOfModel(model));
  }
  return { problems, notes };
}
