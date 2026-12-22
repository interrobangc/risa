// What `risa job` still has here (RISA-4773: this module goes with the tick, in its Part 6): the
// tick, the usage of every job command, and a lost landing's way on. The rest is loops/jobs/'s, behind
// its door, and an agent job's sessions/agent-job.ts's; commands/job-front.ts, what `risa job` runs,
// sends each command to the one that has it.
//
//   risa job tick [--dry-run]
//                                          (job-tick.ts) re-arms a waiting job whose runner is
//                                          gone and a lost --rearm one, reports a lost one (its
//                                          caller's own clean-up run first); one
//                                          line an action (the dispatcher runs it each tick);
//                                          a wait is re-armed every time, never reported
//                                          lost, and its failed follow-up run again
import { tick } from "./job-tick.ts";
import { JOB_USAGE, JobRefusal, runToExit } from "../jobs/door.ts";
import { isMain } from "../shared/is-main.mjs";

export const USAGE = `usage: risa job ${JOB_USAGE} | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | tick [--dry-run] | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`;

/**
 * What to do about a lost job where running its command again isn't it: a landing (`risa land` as the
 * command itself, not a word in another's args) resumes (RISA-4407, RISA-4512), and an agent job's
 * command is its own start's, so only its starter can run it again. Null for any other.
 */
export function lostNext(record: { kind?: string; cmd?: string[]; shown?: string[] }) {
  if (record.kind === "agent") return "rerun it";
  const cmd = record.shown ?? record.cmd ?? [];
  return /(^|\/)risa$/.test(cmd[0] ?? "") && cmd[1] === "land" ? "risa land --resume" : null;
}

/** `tick`: returns the exit code. */
export function job(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
) {
  const [sub, ...args] = argv;
  if (sub !== "tick") throw new JobRefusal(sub ? `unknown subcommand ${sub}; ${USAGE}` : USAGE);
  return tick(args, env, cwd, (s) => void process.stdout.write(s));
}

if (isMain(import.meta.url)) runToExit(() => job(process.argv.slice(2)));
