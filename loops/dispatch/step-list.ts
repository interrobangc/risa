// The runner of the tick's list (tick-list.ts, RISA-5075): each line's step taken in order, handed the facts
// as they are by then and what it takes of the earlier results, its result kept under the line's name for it.
import { isSeatLost } from "../store/seat-fence.ts";
import { takeStep } from "./step.ts";
import type { Say, Step } from "./step.ts";

/** Where a line's words wait: until the pick's are said, the resume's then before the lead's. */
export type Held = "resume" | "lead";

/**
 * One line of the list. TAKEN: what its `takes` reads. RESULTS: the results kept so far, by name.
 */
export interface Line<Taken, Results> {
  /** Its own in the list; the step's name, which its lines begin with, may be another's too. */
  name: string;
  step: Step<any, any, any>;
  /** What the step is handed; null: what it needs isn't there this tick, so it isn't taken. */
  takes: (taken: Taken) => object | null;
  /** The name its result is kept under. */
  as?: keyof Results;
  /** Its words wait for the pick's. */
  held?: Held;
  /** Its words are the pick's: those held follow. */
  opens?: true;
  /** What it did counts as the tick having acted. */
  acts?: true;
  /** Done once per project, by the dispatcher in its seat: it acts as that launch, which the hub refuses once replaced. */
  once?: true;
}

/** The lines taken in a tick: which of those that count acted, and whether one ended the tick. */
export type TookList = { acted: Set<string>; ended: boolean };

const acted = (result: unknown) =>
  result === true || (typeof result === "object" && (result as { acted?: unknown } | null)?.acted === true);

/**
 * Takes LIST in order. FACTS and TAKEN are asked anew for each line, so each sees what those before it changed;
 * A line marked `once` whose launch was replaced ends the rest of those so marked, and no other. KEEP is told each result that has a name; SAY hears the lines in the order they are printed.
 */
export function takeList<Taken, Results>(
  list: Line<Taken, Results>[],
  {
    facts,
    taken,
    keep,
    say,
    once = (act) => act(),
  }: {
    facts: () => { mode: object };
    taken: (acted: Set<string>) => Taken;
    keep: (name: keyof Results, result: unknown) => void;
    say: Say;
    /** Takes a line that is done once per project, as the launch that has the seat. */
    once?: <T>(act: () => T) => T;
  },
): TookList {
  const did: Set<string> = new Set();
  const waiting: Record<Held, string[]> = { resume: [], lead: [] };
  let replaced = false;
  for (const line of list) {
    if (line.once && replaced) continue;
    const now = facts();
    // What it takes is worked out only for a step that runs.
    if (!line.step.runs(now.mode)) continue;
    const earlier = line.takes(taken(did));
    if (earlier === null) continue;
    const { held } = line;
    const heard = held ? (l: string) => void waiting[held].push(l) : say;
    const take = () => takeStep(line.step, now, earlier, heard);
    let took;
    try {
      took = line.once ? once(take) : take();
    } catch (e) {
      if (!line.once || !isSeatLost(e)) throw e;
      heard(`${line.name}: ${e.message}`);
      took = { result: null, ended: undefined, replaced: true };
    }
    const { result, ended } = took;
    if (line.once && took.replaced) replaced = true;
    if (line.opens) for (const l of [...waiting.resume.splice(0), ...waiting.lead.splice(0)]) say(l);
    if (ended) return { acted: did, ended: true };
    if (line.as !== undefined && result !== null) keep(line.as, result);
    if (line.acts && acted(result)) did.add(line.name);
  }
  return { acted: did, ended: false };
}
