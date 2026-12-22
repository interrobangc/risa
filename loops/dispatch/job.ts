// The job commands jobs itself doesn't know (RISA-4773: this module goes part by part): `agent`
// and `tick`, and `stop` of an agent job. The rest is loops/jobs/'s, behind its door;
// commands/job-front.ts, what `risa job` runs, sends each command to the one that has it.
//
//   risa job agent [--label L] [--model M] [--role R] [--then "<cmd>"] -- "<prompt>"
//                                          (job-agent.ts) side work as a side session
//                                          (side-<id>, model default sonnet; planner, skeptic
//                                          and review roles opus; --model wins) in a terminal tab
//                                          with Remote Control, under a runner; prints the id:
//                                          wait for its result with `risa job wait <id>` (its
//                                          final message, in the log). Refused where no tab opens
//   risa job tick [--drain <state>] [--codex-drain <state>] [--dry-run]
//                                          (job-tick.ts) re-arms a waiting job whose runner is
//                                          gone and a lost --rearm one, reports a lost one (a
//                                          lost agent job's side session stopped first); one
//                                          line an action (the dispatcher runs it each tick);
//                                          a wait is re-armed every time, never reported
//                                          lost, and its failed follow-up run again
//
// An agent job runs under a runner of this file's (`job.ts supervise <id>`), every other job, a
// wait included, under jobs' own of the same name.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startAgent, stopLostAgent, stopSide, superviseAgent } from "./job-agent.ts";
import { tick } from "./job-tick.ts";
import {
  JOB_USAGE,
  JobRefusal,
  claimRecord,
  jobState,
  jobsDir,
  readRecord,
  runToExit,
  runnerAlive,
  stopJob,
} from "../jobs/door.ts";

const SELF = fileURLToPath(import.meta.url);
export const USAGE = `usage: risa job ${JOB_USAGE} | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | tick [--drain <state>] [--codex-drain <state>] [--dry-run] | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`;

/**
 * What to run for a lost job that was a landing (`risa land` as the command itself, not a word in
 * another's args), which resumes; null for any other, which is run again (RISA-4407, RISA-4512).
 */
export function lostNext(record: { cmd?: string[]; shown?: string[] }) {
  const cmd = record.shown ?? record.cmd ?? [];
  return /(^|\/)risa$/.test(cmd[0] ?? "") && cmd[1] === "land" ? "risa land --resume" : null;
}

/** `stop` of the agent job ID: its side session is stopped too, at whatever stage (RISA-2178). */
function stopAgent(
  id: string,
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const record = readRecord(jobsDir(env, cwd), id);
  if (!record) throw new JobRefusal(`no job ${id} in ${jobsDir(env, cwd)}`);
  const state = jobState(record, runnerAlive(record));
  const say = (lines: string[]) => lines.forEach((line) => out(`job ${id}: ${line}\n`));
  // A lost one has no runner to stop its session.
  if (state === "lost") say(stopLostAgent(record, env).stopped);
  stopJob(id, { env, cwd, out });
  // A live one's runner stops its session as it ends; one it couldn't (killed past the grace) is stopped here.
  const r = readRecord(jobsDir(env, cwd), id);
  if (["waiting", "running"].includes(state) && r?.session) say(stopSide(r, env));
}

/** One of the commands above: returns the exit code. */
export function job(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
) {
  const out = (s: string | Uint8Array) => void process.stdout.write(s);
  const [sub, ...args] = argv;
  switch (sub) {
    case "agent":
      out(`${startAgent(args, env, cwd)}\n`);
      return 0;
    case "stop":
      if (!args[0] || args.length > 1) throw new JobRefusal(USAGE);
      stopAgent(args[0], env, cwd, out);
      return 0;
    case "tick":
      return tick(args, env, cwd, out);
    default:
      throw new JobRefusal(sub ? `unknown subcommand ${sub}; ${USAGE}` : USAGE);
  }
}

/** The runner of the agent job ID. */
function supervise(id: string, env: Record<string, string | undefined>) {
  const record = claimRecord(jobsDir(env, process.cwd()), id);
  if (!record) return process.exit(0);
  return superviseAgent(record, env);
}

// ---- CLI ---------------------------------------------------------------------

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(SELF);
  } catch {
    return false;
  }
};

if (isMain()) {
  const argv = process.argv.slice(2);
  if (argv[0] === "supervise" && argv[1]) supervise(argv[1], process.env);
  else runToExit(() => job(argv));
}
