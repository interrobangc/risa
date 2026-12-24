// A step of the tick (PAGE.md, _How to abstract here_; RISA-5075): what it reads from the facts, a decision
// that is a pure function of values, and an act through a door it is given (step-door.ts). A step never
// reads another's variables: it gets the facts, and what earlier steps returned by name.
import type { gather } from "./facts.ts";
import type { pathsOf } from "./state.ts";
import type { Tell } from "./tell.ts";

/** What this tick may do: all a step's condition reads. */
export interface Mode {
  dryRun: boolean;
  paused: boolean;
  /** Usage is at its limit: nothing that opens a claude runs. */
  limited: boolean;
  /** Why the project's home isn't this machine, or null: it is. */
  homeBlocked: string | null;
  hubDown: boolean;
}

/** What every step is handed: the project's paths, what the tick gathered, its env and seconds between ticks. */
export interface StepFacts {
  p: ReturnType<typeof pathsOf>;
  g: ReturnType<typeof gather>;
  env: NodeJS.ProcessEnv;
  every: number;
  mode: Mode;
  /** How the coordinator is told; unset: a message to its mailbox. */
  tell?: Tell | null;
}

/** Adds a line to what the step said. */
export type Say = (line: string) => void;

/**
 * EARLIER: the results of earlier steps it takes, by name. RESULT: what it returns, whether it acted by
 * default. FACTS: what it is handed, less than the tick's for one that runs before they are gathered.
 */
export interface Step<Earlier = object, Result = boolean, Facts extends { mode: object } = StepFacts> {
  /** Its lines begin with it, and so does the line of its failure. */
  name: string;
  /** The condition it runs under. Pure. */
  runs: (mode: Facts["mode"]) => boolean;
  /** Its failure ends the tick, thrown on as it is; unset: one line, and the tick goes on. */
  throws?: true;
  step: (facts: Facts, earlier: Earlier, say: Say) => Result;
}

/**
 * STEP taken in a tick: the lines it said and its result, null when its condition says no or it failed. A
 * failure is one line under its name, after what it had said by then, and the tick goes on; one that THROWS
 * has it thrown on.
 */
export function takeStep<Earlier, Result, Facts extends { mode: object } = StepFacts>(
  { name, runs, throws, step }: Step<Earlier, Result, Facts>,
  facts: Facts,
  earlier: Earlier,
): { lines: string[]; result: Result | null } {
  const lines: string[] = [];
  if (!runs(facts.mode)) return { lines, result: null };
  try {
    return { lines, result: step(facts, earlier, (l) => lines.push(l)) };
  } catch (e) {
    if (throws) throw e;
    lines.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    return { lines, result: null };
  }
}
