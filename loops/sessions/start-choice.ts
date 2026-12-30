// The one choice of what a session runs on (PAGE.md), its model and that model's program together: the
// dispatcher, a start by hand, an open and a hand-over all ask here, so a restart and a hand-over never
// differ. Which model wins is agent roles' answer (describe); which program runs it, programFor's.
import type { Effort, Machine } from "../config/machine.ts";
import { programOf, programOfModel } from "../providers/door.ts";
import { countsAs, describe } from "../roles/door.ts";
import type { ModelBy, Occasion, RoleFacts, RoleGets } from "../roles/door.ts";
import { programFor } from "./program-choice.ts";
import type { SessionRecord } from "./record.ts";

export type StartAsk = {
  /** The session's kind. */
  kind: string;
  when: Occasion;
  /** Its record; none: it never ran, or its topic was closed. */
  record?: { cli?: unknown; model?: string; modelBy?: ModelBy } | null;
  /** Its topic's row's flags; null: the row wasn't read, so nothing was taken off it. */
  flags?: readonly string[] | null;
  /** The setting that names its model: a lander topic's, the tender's. */
  configured?: string | null;
  /** The model named for this start. */
  asked?: string | null;
  /** Read only when the machine's entry for the role can count. */
  machine?: Machine | null | (() => Machine | null);
};

/** Whose row is asked for: a session's of KIND on TOPIC, its RECORD, and the model named for this start. */
export type RowAsk = {
  kind: string;
  topic: string;
  main: string;
  record: SessionRecord | null;
  asked?: string | null;
};
/** What a topic's row says of its session's model, for startChoice; its record goes on in it (build's settingFacts may set it aside). */
export type RowFacts = Pick<StartAsk, "flags" | "configured" | "record">;

export type StartChoice = {
  cli: string;
  /** None: the program's own default. */
  model?: string;
  /** Who chose it, for the record (session.sh --model-by). */
  by?: ModelBy;
  effort?: Effort;
};

/** What the session of ASK starts on. Throws a Refusal for a model no program runs. */
export function startChoice({
  kind,
  when,
  record = null,
  flags = [],
  configured,
  asked,
  machine,
}: StartAsk): StartChoice {
  const home = programOf(null);
  const ran = record ? programOf(record) : null;
  const facts: RoleFacts = {
    when,
    flags,
    configured,
    asked,
    recorded: ran ? { provider: ran, model: record?.model, by: record?.modelBy } : null,
  };
  const told = describe(kind, facts);
  const on = (cli: string, { model, modelBy }: Pick<RoleGets, "model" | "modelBy"> = told): StartChoice => ({
    cli,
    ...(model[cli] ? { model: model[cli] } : {}),
    ...(modelBy[cli] ? { by: modelBy[cli] } : {}),
  });
  /** On the program programFor says, RECORDED's or the role's usual one, with the machine's entry for it. */
  const entry = (recorded: StartAsk["record"]): StartChoice => {
    const own = programFor({
      role: countsAs(kind).machine,
      recorded,
      machine: typeof machine === "function" ? machine() : machine,
    });
    return {
      ...on(own.cli, own.cli === home ? told : describe(kind, { ...facts, machine: own })),
      ...(own.effort ? { effort: own.effort } : {}),
    };
  };
  // Asked for now, on its own program; or before, on the one it ran on.
  if (asked && told.modelBy[home] === "asked") return { ...on(home), cli: programOfModel(asked) };
  if (ran && told.modelBy[ran] === "asked") return on(ran);
  // The row's, though the session ran on another program.
  const named = told.model[home];
  if (named && flags !== null && told.modelBy[home] === "row")
    return { ...on(home), cli: programOfModel(named) };
  // The row's of an earlier start, and the row wasn't read: nothing says it was taken off.
  if (ran && flags === null && record?.modelBy === "row") return on(ran);
  // It stays on its program, unless the row had moved it there and no longer does.
  if (ran && record?.modelBy !== "row") return ran === home ? on(home) : entry(record);
  return entry(null);
}
