// A model named for a session now (`risa open` and `risa rotate` --model), checked before anything is ended or
// started; start-choice.ts then takes it as the one asked for, which the session keeps.
//
//   node named-model.ts <kind> <model>
//       exit 0 when a session of KIND can start on MODEL, 1 with why not on stderr
import { Refusal, programOfModel } from "../providers/door.ts";
import { describe, isRole } from "../roles/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { startRefusal } from "./program-choice.ts";

/** The sessions that run once and briefly, on their own model: none is handed over to another. */
const ONE_RUN = ["recovery", "task"];

/** Refuses MODEL, named now, for a session of KIND (a task's: `task`): a Refusal saying why. */
export function namedModel(kind: string, model: string): void {
  const own =
    isRole(kind) && !Object.values(describe(kind, { when: "open", asked: model }).modelBy).includes("asked");
  if (own || ONE_RUN.includes(kind))
    throw new Refusal(`a ${kind} session always runs on its own model, so none can be named for it`);
  const why = startRefusal({ cli: programOfModel(model), kind });
  if (why) throw new Refusal(why);
}

if (isMain(import.meta.url)) {
  const [kind, model] = process.argv.slice(2);
  try {
    if (!kind || !model) throw new Refusal("usage: named-model.ts <kind> <model>");
    namedModel(kind, model);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
