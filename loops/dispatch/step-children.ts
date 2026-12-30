// The parts of the tick that are a child process of their own (cut from steps.ts and tick-steps.ts, RISA-5075),
// beside the pick, never in its way: the pickup of what was pushed, the job tick, the console's kept messages
// and the lander's.
import { dirname, join } from "node:path";
import { frontDoor } from "../shared/front-door.ts";
import { toolCmd } from "../config/config.ts";
import { readRecords as readJobRecords } from "../jobs/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { leftConsole } from "../messaging/door.ts";
import { landerWork } from "../build/door.ts";
import { readRecords } from "../sessions/door.ts";
import { PICKUP_TIMEOUT_MS, pickupDue, pickupEvery } from "./cadence.ts";
import { HERE } from "./code-stamp.ts";
import type { gather } from "./facts.ts";
import { run } from "./run.ts";
import { updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import type { Step } from "./step.ts";
import { tickWords } from "./tick-jobs.ts";

/**
 * The pickup: lines pushed to origin/dev reach the main checkout. Beside the pick, never in
 * its way: a failure is one line.
 */
function pickup(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { dryRun, out, env }: { dryRun: boolean; out: (l: string) => void; env: NodeJS.ProcessEnv },
) {
  const now = g.facts.now;
  const everyMs = pickupEvery(env.RISA_PICKUP_EVERY);
  if (!pickupDue(g.state, now, { paused: g.facts.paused, everyMs })) return;
  if (dryRun) return void out(`pickup: would run ${toolCmd.prd} dev-sync`);
  updateState(p.state, (s) => void (s.lastPickup = now));
  // This release's front door (HERE is its loops folder).
  const [door, ...doorArgs] = frontDoor(dirname(HERE));
  const r = run(door as string, [...doorArgs, "dev-sync", "the dispatcher's pickup"], {
    cwd: p.main,
    timeout: PICKUP_TIMEOUT_MS,
  });
  const last = (r.err || r.out).split("\n").pop() || "";
  if (!r.ok) out(`pickup: failed (exit ${r.code ?? "timeout"}): ${last}`);
  else if (!/already has/.test(last)) out(`pickup: ${last}`);
}

export const pickupStep: Step<object, void> = {
  name: "pickup",
  runs: () => true,
  fails: "throws",
  step: ({ p, g, env, mode }, _earlier, say) => pickup(p, g, { dryRun: mode.dryRun, out: say, env }),
};

// ---- the job tick ----------------------------------------------------------------

/**
 * Whether the job tick has a job to look at (RISA-3725): with none in the jobs folder
 * (jobs/door.ts readRecords) it acts on nothing and prints nothing, so no child starts, as the
 * lander's (RISA-3006). A folder that can't be read is true: the child runs and says what failed.
 */
export function jobsToTick(p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv) {
  try {
    return readJobRecords({ env, main: p.main }).length > 0;
  } catch {
    // fallback: the job tick's child reads it again and reports the failure
    return true;
  }
}

/**
 * The job tick (jobs/tick.ts, RISA-1202): `job.ts tick` with tick-jobs.ts tickWords
 * (and --dry-run on a dry tick) in the main checkout, each line it prints logged as
 * `jobs: <line>`; one that fails is one line, never the tick's failure.
 */
export function jobStep(
  p: ReturnType<typeof pathsOf>,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  const args = [
    join(HERE, "jobs", "job.ts"),
    "tick",
    ...tickWords({ env, cwd: p.main }),
    ...(dryRun ? ["--dry-run"] : []),
  ];
  const r = run("node", args, { cwd: p.main, env });
  for (const l of r.out.split("\n")) if (l.trim()) out(`jobs: ${l}`);
  if (!r.ok)
    out(`jobs: the job tick failed (exit ${r.code ?? "timeout"}): ${r.err.split("\n").pop() || "no output"}`);
}

/** A job's re-arm or report, with a job there. */
export const jobsStep: Step<object, void> = {
  name: "jobs",
  runs: () => true,
  fails: "said",
  step({ p, env, mode }, _earlier, say) {
    if (jobsToTick(p, env)) jobStep(p, { dryRun: mode.dryRun, env, out: say });
  },
};

// ---- the console's messages kept -----------------------------------------------------

/** The console's messages whose send was cut off (RISA-6081), sent by a child, with any there. */
export const keptConsoleStep: Step<object, void> = {
  name: "kept console messages",
  runs: () => true,
  fails: "said",
  step({ p, env, mode }, _earlier, say) {
    const left = leftConsole(p.main).length;
    if (!left) return;
    if (mode.dryRun) return void say(`console: would send ${left} kept message${left === 1 ? "" : "s"}`);
    const r = run("node", [join(HERE, "commands", "console-kept.ts"), "--main", p.main], {
      cwd: p.main,
      env,
    });
    for (const l of r.out.split("\n")) if (l.trim()) say(`console: ${l}`);
    if (!r.ok) say(`console: the kept messages weren't all sent: ${r.err.split("\n").pop() || "no output"}`);
  },
};

// ---- the lander tick ---------------------------------------------------------------

/** The lander tick's own limit (fix-lander, PRD _The switch_): 90 seconds. */
export const LANDER_TIMEOUT_MS = 90_000;

/**
 * The lander tick (fix-lander, PRD _The switch_): `commands/lander-front.ts tick --drain <DRAIN>` (and
 * --dry-run on a dry tick) of this release, in the main checkout, with its own limit
 * (TIMEOUT, LANDER_TIMEOUT_MS), each line it prints logged as `lander: <line>`; one that fails
 * or runs past its limit is one line, never the tick's failure. With no marker and no session
 * record marked `running` (lander-store.ts landerWork) no child is spawned: its load alone costs
 * most of a second a tick (RISA-3006). A failed read of either is one line, and the child runs
 * as before: it says what failed.
 */
export function landerStep(
  p: ReturnType<typeof pathsOf>,
  drain: string,
  {
    dryRun,
    env,
    out,
    timeout = LANDER_TIMEOUT_MS,
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; timeout?: number },
) {
  let due = true;
  try {
    due = landerWork(readRecords(p.sessions), { env, cwd: p.main });
  } catch (e) {
    out(
      `lander: the lander's marker or records couldn't be read (${e instanceof Error ? e.message : e}); the lander tick runs`,
    );
  }
  if (!due) return;
  const args = [
    join(HERE, "commands", "lander-front.ts"),
    "tick",
    "--drain",
    drain,
    ...(dryRun ? ["--dry-run"] : []),
  ];
  const r = run("node", args, { cwd: p.main, env, timeout });
  for (const l of r.out.split("\n")) if (l.trim()) out(`lander: ${l}`);
  if (r.ok) return;
  if (r.code === null) out(`lander: the lander tick ended: ${r.err}`);
  else out(`lander: the lander tick failed (exit ${r.code}): ${r.err.split("\n").pop() || "no output"}`);
}

/** Right after the job tick, paused or not: a pause stops new topic work, not a wave in flight (RISA-2305). */
export const landerTickStep: Step<{ drain: Drain }, void> = {
  name: "lander",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step: ({ p, env, mode }, { drain }, say) =>
    landerStep(p, drain.state, { dryRun: mode.dryRun, env, out: say }),
};
