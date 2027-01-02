// A step of the tick (PAGE.md, _How to abstract here_; RISA-5075): what it reads from the facts, a decision
// that is a pure function of values, and an act through a door it is given (step-door.ts). A step never
// reads another's variables: it gets the facts, and what earlier steps returned by name (tick-list.ts).
import type { gather } from "./facts.ts";
import { isSeatLost } from "../store/seat-fence.ts";
import { hubOut } from "./loop.ts";
import type { Handed } from "./handed.ts";
import type { pathsOf } from "./state.ts";
import type { Tell } from "./tell.ts";

/** What this tick may do: all a step's condition reads. */
export interface Mode {
  dryRun: boolean;
  paused: boolean;
  /** Usage is at its limit: nothing that opens a claude runs. */
  limited: boolean;
  /**
   * Why what is done once per project, and the standing sessions' keep-alive, isn't this machine's (another
   * machine leads, nobody says who does, or work is off here), or null: this machine leads, or no lease is in use.
   */
  notLead: string | null;
  /** Why this machine's work switch is off for the project, or null: nothing starts, plans or reopens here then. */
  workOff: string | null;
  /** The facts were gathered without the hub: running work is tended, nothing starts, plans, reopens or asks. */
  hubDown: boolean;
}

/** What every step is handed: the project's paths, what the tick gathered, its env and seconds between ticks. */
export interface StepFacts {
  p: ReturnType<typeof pathsOf>;
  g: ReturnType<typeof gather>;
  env: NodeJS.ProcessEnv;
  every: number;
  mode: Mode;
  /** What the dispatcher's program hands it. */
  handed: Handed;
  /** How the coordinator is told; unset: a message to its mailbox. */
  tell?: Tell | null;
}

/** What a step that runs before the facts are gathered is handed. */
export type EarlyFacts = Pick<StepFacts, "p" | "env"> & { mode: Pick<Mode, "dryRun"> };

/** Adds a line to what the step said. */
export type Say = (line: string) => void;

/**
 * What a step's failure does to the tick. `said`: one line under its name, and the tick goes on. `throws`: it
 * is thrown on as it is, and the loop ends or rides it out. `ends`: a hub that went down ends the tick with
 * one line, anything else is thrown on.
 */
export type Fails = "said" | "throws" | "ends";

/**
 * EARLIER: the results of earlier steps it takes, by name. RESULT: what it returns, whether it acted by
 * default. FACTS: what it is handed, less than the tick's for one that needs less.
 */
export interface Step<Earlier = object, Result = boolean, Facts extends { mode: object } = StepFacts> {
  /** Its lines begin with it, and so does the line of its failure. */
  name: string;
  /** The condition it runs under. Pure. */
  runs: (mode: Facts["mode"]) => boolean;
  fails: Fails;
  step: (facts: Facts, earlier: Earlier, say: Say) => Result;
}

/** A step taken: the lines it said, its result, `ended` when its failure ends the tick, `replaced` when the hub refused its launch. */
export type Took<Result> = { lines: string[]; result: Result | null; ended?: true; replaced?: true };

/**
 * STEP taken in a tick: the lines it said, each told to HEARD as it says it, and its result, null when its
 * condition says no or it failed. A failure does what the step says (Fails), after what it had said by then.
 */
export function takeStep<Earlier, Result, Facts extends { mode: object } = StepFacts>(
  { name, runs, fails, step }: Step<Earlier, Result, Facts>,
  facts: Facts,
  earlier: Earlier,
  heard: Say = () => {},
): Took<Result> {
  const lines: string[] = [];
  const say = (l: string) => {
    lines.push(l);
    heard(l);
  };
  if (!runs(facts.mode)) return { lines, result: null };
  try {
    return { lines, result: step(facts, earlier, say) };
  } catch (e) {
    const said = e instanceof Error ? e.message : String(e);
    if (fails === "throws" || (fails === "ends" && !hubOut(e))) throw e;
    if (fails === "ends") say(`asks: the hub went down mid-tick (${said}); this tick ends here`);
    else say(`${name}: ${said}`);
    return {
      ...{ lines, result: null },
      ...(fails === "ends" ? { ended: true } : {}),
      ...(isSeatLost(e) ? { replaced: true } : {}),
    };
  }
}
