// Steps of the tick called alone, for the tests that hand one its paths and facts and read the lines it said:
// each taken with takeStep as the tick takes it, its lines given to OUT.
import { HANDED } from "../test-support/dispatch-calls.ts";
import type { Journal, Release } from "../landing/door.ts";
import { deadLaneStep as deadLane } from "./dead-lane.ts";
import { finishStep as finish, finishReadStep } from "./step-finish.ts";
import { holdStep as hold } from "./step-hold.ts";
import { resumeStep } from "./step-resume.ts";
import type { Resumed } from "./step-resume.ts";
import { takeStep } from "./step.ts";
import type { Limits } from "./step-drain.ts";
import type { Step, StepFacts } from "./step.ts";
import { stepDoor } from "./step-door.ts";
import { laneAccountsStep, laneClaimsStep } from "./step-lanes.ts";
import { machineRecordStep } from "./step-machine.ts";
import { settleSwapped } from "./step-reopen.ts";
import type { SwapDeps } from "./swap-reopen.ts";
import type { Tell } from "./tell.ts";
import { tenderWaitStep as tenderWait } from "./tender-wait-step.ts";
import { watcherStep as watcher } from "./watcher.ts";

type Call = { dryRun: boolean; env?: NodeJS.ProcessEnv; out: (line: string) => void; tell?: Tell };
type Drain = Limits["drain"];
type Reason = Parameters<typeof deadLane.step>[1]["reasons"][number];
type Paths = StepFacts["p"];
type Gathered = StepFacts["g"];

/** STEP taken on P and G, in a tick that is neither limited nor led elsewhere. */
function call<Earlier, Result>(
  step: Step<Earlier, Result>,
  { p, g }: { p: Paths; g: Gathered },
  earlier: Earlier,
  { dryRun, env = process.env, out, tell }: Call,
) {
  const paused = g.facts.paused === true;
  const mode = { dryRun, paused, limited: false, notLead: null, workOff: null, hubDown: false };
  const { lines, result } = takeStep(step, { p, g, env, every: 60, mode, handed: HANDED, tell }, earlier);
  lines.forEach(out);
  return result;
}

export const watcherStep = (
  p: Paths,
  {
    home,
    dryRun,
    env,
    homeLines,
    ...earlier
  }: { home: unknown; dryRun: boolean; env: NodeJS.ProcessEnv; homeLines: string[] } & Omit<
    Parameters<typeof watcher.step>[1],
    "home"
  >,
) =>
  void homeLines.push(
    ...takeStep(watcher, { p, env, mode: { dryRun } }, { ...earlier, home: Boolean(home) }).lines,
  );

/** What a step that reads only the time is handed. */
const at = (now: number) => ({ facts: { now } }) as Gathered;

export const finishStep = (p: Paths, g: Gathered, drain: Drain, how: Call) =>
  call(finish, { p, g }, { drain, candidates: call(finishReadStep, { p, g }, { drain }, how) ?? [] }, how) ===
  true;

export const resumePrep = (
  p: Paths,
  g: Gathered,
  drain: Drain,
  {
    journal,
    acct,
    ...how
  }: Call & { journal?: Pick<Journal, "list"> } & Pick<Taken<typeof resumeStep>, "acct">,
): Resumed | null => call(resumeStep, { p, g }, { drain, journal, acct }, how);

export const deadLaneStep = (
  p: Paths,
  reasons: Reason[],
  { now, facts, claimed = null, ...how }: Call & { now: number; facts?: object; claimed?: string | null },
) => {
  const g = { facts: { now, rows: [], ...facts } } as unknown as Gathered;
  void call(deadLane, { p, g }, { reasons, read: g.facts, claimed }, how);
};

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
  }: Omit<Call, "dryRun" | "env"> & {
    env: NodeJS.ProcessEnv;
    list: () => Release[];
    hub?: Parameters<typeof hold.step>[1]["hub"];
  },
) =>
  takeStep(
    hold,
    { p, g, env, handed: HANDED, mode: { dryRun: false, paused: true, hubDown: false } },
    { releases: list, hub },
  ).lines.forEach(out);

type Taken<S> = S extends Step<infer Earlier, any, any> ? Earlier : never;
type Now = { env: NodeJS.ProcessEnv; now: number; dryRun: boolean };
/** STEP's lines, taken on P and G (its time NOW). */
function linesOf<Earlier>(
  step: Step<Earlier, void, any>,
  { p, g }: { p: Paths; g?: Partial<Gathered> },
  { env, now, dryRun, ...earlier }: Earlier & Now,
) {
  const facts = {
    p,
    g: { ...g, facts: { ...g?.facts, now } },
    env,
    handed: HANDED,
    mode: { dryRun, hubDown: false },
  };
  return takeStep(step, facts, earlier as Earlier).lines;
}

export const machineTick = (p: Paths, g: Gathered, o: Taken<typeof machineRecordStep> & Now) =>
  linesOf(machineRecordStep, { p, g }, o);

export const laneAccountsTick = (p: Paths, o: Taken<typeof laneAccountsStep> & Now) =>
  linesOf(laneAccountsStep, { p }, o);

export const laneTick = (p: Paths, o: Taken<typeof laneClaimsStep> & Now) =>
  linesOf(laneClaimsStep, { p }, o);

type Swapped = Parameters<typeof settleSwapped>;
/** The swap's reopen on FACTS, a slice reopened by DEPS. */
export function swapReopenStep(
  p: Paths,
  {
    now,
    records,
    rows,
    paused,
    ...earlier
  }: Swapped[1] & Pick<Gathered["facts"], "now" | "rows" | "paused"> & Pick<Gathered, "records">,
  { dryRun, env = process.env, out, tell, deps }: Call & { deps: SwapDeps },
) {
  const g = { facts: { now, rows, paused }, records } as Gathered;
  const facts = { p, g, env, handed: HANDED, tell, mode: { dryRun, hubDown: false } };
  const slices = { claimSlice: deps.claim, restartSlice: deps.restart, sliceDone: deps.done };
  return settleSwapped(facts, earlier, { ...stepDoor(facts), ...slices }, out);
}
