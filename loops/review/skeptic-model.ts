// Which model a skeptic runs on, and so which program (PAGE.md): with nothing set, the first of its
// role's reviewer models that another program than the work's author runs, so a reviewer is of the
// author's provider only where no other is left: the others are out, or wrote part of the work. It reads nothing and launches nothing: the authors and the machine's choice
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
  /** The programs a run just found out (`Adapter.outage`): none of them is chosen, whoever named it. */
  out?: readonly string[];
};

/** MODEL's program; a model no program runs is a SkepticError that says where it was named. */
export function programOf(model: string, where: string): string {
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
 * a row's flag; else the first of the role's reviewers on another program than every author's, and with
 * none, the first there is (RISA-5440: work of every program has no other reader). A choice whose program
 * is OUT is passed over (the user, 2026-12-25: the checks run on the next reviewer until it is back).
 */
export function skepticModel({
  role,
  authors,
  asked,
  machine,
  flags = [],
  out = [],
}: SkepticAsk): SkepticChoice {
  const { reviewers, model: flagged } = describe(role, { when: "job", flags });
  const by = `the work is ${labels(authors) || "no session"}'s`;
  const askedOn = asked ? programOf(asked, "the model asked for") : null;
  if (asked && askedOn && !out.includes(askedOn))
    return { cli: askedOn, model: asked, why: `asked for (${by})` };
  if (machine && !out.includes(machine.cli)) {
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
  const flagOn = flag ? programOf(flag, "the row's flag") : null;
  if (flag && flagOn && !out.includes(flagOn))
    return { cli: flagOn, model: flag, why: `the row's flag (${by})` };
  const left = reviewers
    .map((r) => ({ ...r, cli: programOf(r.model, `the ${role} role's reviewers`) }))
    .filter((r) => !out.includes(r.cli));
  const other = left.find((r) => !authors.includes(r.cli));
  const chosen = other ?? left[0];
  if (!chosen)
    throw new SkepticError(
      `no reviewer for ${role} is left (${by}; its reviewers: ${reviewers.map((r) => r.model).join(", ") || "none"}${out.length ? `; out: ${labels(out)}` : ""}): name one with --model`,
    );
  const { cli, model, effort } = chosen;
  const first = other
    ? "the first reviewer on another program than the author's"
    : "the first reviewer left, none being on another program than the author's";
  return { cli, model, ...(effort ? { effort } : {}), why: `${first} (${by})` };
}
