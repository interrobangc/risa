// Which model a skeptic runs on, and so which program (PAGE.md): with nothing set, the first of its
// role's reviewer models that another program than the work's author runs, so a reviewer is never of
// the author's provider. It reads nothing and launches nothing: the authors and the machine's choice
// are handed in.
import type { Effort } from "../config/machine.ts";
import { Refusal, adapterFor, programOfModel } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import { SkepticError } from "./verdict-values.ts";

/** The roles a review runs as: a plan's, a question's, a stall's and a landing's skeptic, and the code review. */
export type ReviewRole = "skeptic" | "review";

/** What a skeptic runs on, and WHY: one line for its run to print. */
export type SkepticChoice = { cli: string; model: string; effort?: Effort; why: string };

export type SkepticAsk = {
  role: ReviewRole;
  /** The programs of the sessions whose work is checked. */
  authors: readonly string[];
  /** The model a person named for this run. */
  asked?: string | null;
  /** The machine's choice for the role, already made (sessions' programFor); null: it names none. */
  machine?: { cli: string; model?: string; effort?: Effort } | null;
  /** The topic row's flags. */
  flags?: readonly string[];
};

/** MODEL's program; a model no program runs is a SkepticError that says where it was named. */
function programOf(model: string, where: string): string {
  try {
    return programOfModel(model);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    throw new SkepticError(`${where}: ${e.message}`);
  }
}

const labels = (programs: readonly string[]) => programs.map((p) => adapterFor(p).label).join(" and ");

/**
 * The model a skeptic of ROLE runs on. In order: the one ASKED for; the MACHINE's choice for the role;
 * a row's flag; else the first of the role's reviewers on another program than every author's. With
 * no such reviewer it is a SkepticError: a review never falls back to the author's provider.
 */
export function skepticModel({ role, authors, asked, machine, flags = [] }: SkepticAsk): SkepticChoice {
  const { reviewers, model: flagged } = describe(role, { when: "job", flags });
  const by = `the work is ${labels(authors) || "no session"}'s`;
  if (asked) return { cli: programOf(asked, "the model asked for"), model: asked, why: `asked for (${by})` };
  if (machine) {
    // An entry that names a program alone takes the first reviewer that program runs.
    const own = reviewers.find((r) => programOf(r.model, `the ${role} role's reviewers`) === machine.cli);
    const model = machine.model ?? own?.model;
    if (!model)
      throw new SkepticError(
        `the machine's agents entry for ${role} names ${adapterFor(machine.cli).label} and no model, and no reviewer model is that program's: name its model`,
      );
    const effort = machine.effort ?? (machine.model ? undefined : own?.effort);
    return {
      cli: machine.cli,
      model,
      ...(effort ? { effort } : {}),
      why: `the machine's agents entry (${by})`,
    };
  }
  const flag = Object.values(flagged)[0];
  if (flag) return { cli: programOf(flag, "the row's flag"), model: flag, why: `the row's flag (${by})` };
  for (const { model, effort } of reviewers) {
    const cli = programOf(model, `the ${role} role's reviewers`);
    if (authors.includes(cli)) continue;
    return {
      cli,
      model,
      ...(effort ? { effort } : {}),
      why: `the first reviewer on another program than the author's (${by})`,
    };
  }
  throw new SkepticError(
    `no reviewer for ${role} runs on another program than the author's (${by}; its reviewers: ${reviewers.map((r) => r.model).join(", ") || "none"}): name one with --model`,
  );
}
