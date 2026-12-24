// Steps of the tick called alone, for the tests that hand one its paths and facts and read the lines it said:
// each taken with takeStep as the tick takes it, its lines given to OUT.
import type { Journal, Release } from "../landing/door.ts";
import { deadLaneStep as deadLane } from "./dead-lane.ts";
import { finishStep as finish } from "./step-finish.ts";
import { holdStep as hold } from "./step-hold.ts";
import { resumeStep } from "./step-resume.ts";
import type { Resumed } from "./step-resume.ts";
import { takeStep } from "./step.ts";
import type { Limits } from "./step-drain.ts";
import type { Step, StepFacts } from "./step.ts";
import type { HubOpts } from "./dispatch-pause.ts";
import type { Tell } from "./tell.ts";
import { tenderWaitStep as tenderWait } from "./tender-wait-step.ts";

type Call = { dryRun: boolean; env?: NodeJS.ProcessEnv; out: (line: string) => void; tell?: Tell };
type Drain = Limits["drain"];
type Reason = Parameters<typeof deadLane.step>[1]["reasons"][number];
type Paths = StepFacts["p"];
type Gathered = StepFacts["g"];

/** STEP taken on P and G, in a tick that is neither limited nor away from its home. */
function call<Earlier, Result>(
  step: Step<Earlier, Result>,
  { p, g }: { p: Paths; g: Gathered },
  earlier: Earlier,
  { dryRun, env = process.env, out, tell }: Call,
) {
  const paused = g.facts.paused === true;
  const mode = { dryRun, paused, limited: false, homeBlocked: null, hubDown: false };
  const { lines, result } = takeStep(step, { p, g, env, every: 60, mode, tell }, earlier);
  lines.forEach(out);
  return result;
}

/** What a step that reads only the time is handed. */
const at = (now: number) => ({ facts: { now } }) as Gathered;

export const finishStep = (p: Paths, g: Gathered, drain: Drain, how: Call) =>
  call(finish, { p, g }, { drain }, how) === true;

export const resumePrep = (
  p: Paths,
  g: Gathered,
  drain: Drain,
  { journal, ...how }: Call & { journal?: Pick<Journal, "list"> },
): Resumed | null => call(resumeStep, { p, g }, { drain, journal }, how);

export const deadLaneStep = (p: Paths, reasons: Reason[], { now, ...how }: Call & { now: number }) =>
  void call(deadLane, { p, g: at(now) }, { reasons }, how);

export const tenderWaitStep = (p: Paths, { now, ...how }: Call & { now: number }) =>
  call(tenderWait, { p, g: at(now) }, {}, how) === true;

export const holdStep = (
  p: Paths,
  g: Gathered,
  {
    env,
    out,
    list,
    hub,
  }: Omit<Call, "dryRun" | "env"> & { env: NodeJS.ProcessEnv; list: () => Release[]; hub?: HubOpts["hub"] },
) =>
  takeStep(hold, { p, g, env, mode: { dryRun: false, paused: true } }, { releases: list, hub }).lines.forEach(
    out,
  );
