// How a reviewer (review/door.ts runSkeptic) is started on this machine: whose work it checks (the
// authors' programs, so review can choose another's), the machine config's choice for the `skeptic` role
// when it names one, the hook a one-shot run is given, and an environment that is no session's.
import { MachineConfigError, loadMachineConfig, mainOf, permissionModeOf } from "../config/machine.ts";
import { outageTeller } from "./program-outage.ts";
import { rowFlags } from "../planning/door.ts";
import { type ReviewerLaunch, SkepticError } from "../review/door.ts";
import { Refusal, programOf, withoutSession } from "../providers/door.ts";
import { readName } from "../roles/door.ts";
import {
  CONTEXT_LINK,
  DEFAULT_HOOK,
  ONE_SHOT_TURN_LINE,
  callerSession,
  programFor,
  readRecords,
  sessionsDirOf,
  sideProgram,
} from "../sessions/door.ts";

/** What makes a hook or a `risa` command act as the session, or the job, it runs in. */
const PARENT_SESSION = [
  "RISA_SESSION",
  "RISA_SESSION_NAME",
  "RISA_SESSION_PID",
  "RISA_SESSION_ID",
  "RISA_JOB_ID",
  "RISA_CONTEXT_HOOK",
];

const machineHere = () => {
  try {
    return loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    throw new SkepticError(`machine config: ${e.problems.join("; ")}`);
  }
};

/**
 * TOPIC's row flags in MAIN's registry (the checkout's own when MAIN isn't given), which may name the
 * reviewer's model. A row that can't be read has none, said in a line: the review runs as with no flag.
 */
export function reviewFlags(
  topic: string | null | undefined,
  main: string | null = mainOf(process.cwd()),
): string[] {
  if (!topic || !main) return [];
  try {
    return rowFlags(topic, main, process.env);
  } catch (e) {
    console.error(
      `skeptic: ${topic}'s row can't be read (${e instanceof Error ? e.message : e}), so its flags don't count`,
    );
    return [];
  }
}

/** What is reviewed: a code review (`code`) names its topic, whose slices wrote the code. */
export type Reviewed = { kind?: string; topic?: string | null };

/**
 * The programs of the sessions whose work is checked. A code review's authors are the sessions that
 * built the tip, not whoever runs the review: the topic's slice sessions when it has any (an
 * orchestrator or the lander's woken agent reviews what slices wrote), else the caller (a builder
 * reviews its own work). Every other kind's is the calling session, an agent job's on the program its job
 * chose (MACHINE's entry counts, RISA-5426); a run from no session counts as the default program's.
 */
export function authorsOf(
  { kind, topic }: Reviewed,
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
  machine: ReturnType<typeof machineHere> = null,
): string[] {
  const main = mainOf(cwd);
  if (!main) return [programOf(null)];
  const records = readRecords(env.RISA_SESSIONS_DIR || sessionsDirOf(main));
  if (kind === "code" && topic) {
    const slices = records.filter(({ name }) => {
      const parts = readName(name);
      return parts?.kind === "slice" && parts.topic === topic;
    });
    if (slices.length) return [...new Set(slices.map(({ record }) => programOf(record)))];
  }
  const caller = callerSession(main, env, cwd);
  const side = caller ? sideProgram(caller, machine, env, cwd) : null;
  return [side ?? programOf(records.find(({ name }) => name === caller)?.record ?? null)];
}

/**
 * This machine's launch of a reviewer of WHAT; a machine config that doesn't load, or whose `skeptic`
 * entry the choice refuses, is a SkepticError.
 */
export function reviewerLaunch(what: Reviewed = {}): ReviewerLaunch {
  const machine = machineHere();
  let chosen: ReviewerLaunch["machine"] = null;
  try {
    // Only an entry is the machine's word: with none the choice is review's, by the author.
    if (machine?.agents?.skeptic) chosen = programFor({ role: "skeptic", machine });
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    throw new SkepticError(e.message);
  }
  // Read before the session's marks are taken off the child's environment.
  const authors = authorsOf(what, process.env, process.cwd(), machine);
  // The child is no Risa session: its hooks and `risa` calls must not act as the one that runs it.
  // RISA_NO_SESSION: it runs in the parent's checkout, and without the marker callerSession
  // would take it for the session whose record names that dir.
  const env: NodeJS.ProcessEnv = { ...withoutSession(process.env), RISA_NO_SESSION: "1" };
  for (const name of PARENT_SESSION) delete env[name];
  const main = mainOf(process.cwd());
  return {
    authors,
    machine: chosen,
    permissionMode: permissionModeOf(machine),
    hook: DEFAULT_HOOK,
    hookLink: CONTEXT_LINK,
    turnLine: ONE_SHOT_TURN_LINE,
    env,
    // Outside a checkout there is no project to tell.
    ...(main ? outageTeller(main, process.env) : {}),
  };
}
