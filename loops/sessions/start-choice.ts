// The one choice of what a session runs on (PAGE.md), its model and that model's program together: the
// dispatcher, a start by hand, an open and a hand-over all ask here, so a restart and a hand-over never
// differ. Which model wins is agent roles' answer (describe); which program runs it, programFor's.
import type { Effort, Machine } from "../config/machine.ts";
import { Refusal, programOf, programOfModel } from "../providers/door.ts";
import { countsAs, describe } from "../roles/door.ts";
import type { ModelBy, Occasion, RoleFacts, RoleGets } from "../roles/door.ts";
import { AGENT_ROLES } from "./agent-cli.ts";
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

/**
 * Whether the machine's entry for KIND's role, or its lack of one, names another program than the one RECORD's session
 * ran on (RISA-4383): its next conversation starts there. Never for a model asked for or set by its row, for a kind
 * `agents` can't name, for a config that isn't there or didn't read, nor for an entry that is refused.
 */
export function programMoved({
  kind,
  record,
  machine,
}: {
  kind: string;
  record: StartAsk["record"];
  machine: StartAsk["machine"];
}): boolean {
  const role = countsAs(kind).machine;
  if (!record || record.modelBy || !AGENT_ROLES.includes(role)) return false;
  const set = typeof machine === "function" ? machine() : machine;
  if (!set) return false;
  try {
    return programFor({ role, machine: set }).cli !== programOf(record);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    // fallback: it stays where it ran; the machine check names the fault
    return false;
  }
}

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
  // It stays on its program, unless the row had moved it there and no longer does, or the machine's entry moved its role.
  if (ran && record?.modelBy !== "row" && !programMoved({ kind, record, machine }))
    return ran === home ? on(home) : entry(record);
  return entry(null);
}
