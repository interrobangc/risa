// The job commands jobs itself doesn't know (RISA-4773: this module goes part by part): `agent`,
// `watch` and `tick`, and `stop` of an agent job. The rest is loops/jobs/'s, behind its door;
// commands/job-front.ts, what `risa job` runs, sends each command to the one that has it.
//
//   risa job agent [--label L] [--model M] [--role R] [--then "<cmd>"] -- "<prompt>"
//                                          (job-agent.ts) side work as a side session
//                                          (side-<id>, model default sonnet; planner, skeptic
//                                          and review roles opus; --model wins) in a terminal tab
//                                          with Remote Control, under a runner; prints the id:
//                                          wait for its result with `risa job wait <id>` (its
//                                          final message, in the log). Refused where no tab opens
//   risa job watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>]
//                                          a wait (RISA-1708, job-watch.ts declares it): a
//                                          re-arm job whose command polls the condition and
//                                          whose follow-up tells the role; runs from the main
//                                          checkout (its id named after the declarer's
//                                          worktree; a `cmd` condition runs in the declaring
//                                          worktree: poll --cwd); a live twin (same condition,
//                                          role, note and worktree) starts nothing. Prints the id, then the
//                                          line naming the wait to run in the background
//   risa job watch --stop-for <session>    stops each live wait that tells SESSION (`prd-<topic>`,
//                                          `plan-<topic>`, `backlog`); prints its line per wait
//   risa job watch --stop-from <worktree>  stops each live wait declared in WORKTREE (its
//                                          record's `checkout`, exactly); commands/rm.sh runs both
//   risa job tick [--drain <state>] [--codex-drain <state>] [--dry-run]
//                                          (job-tick.ts) re-arms a waiting job whose runner is
//                                          gone and a lost --rearm one, reports a lost one (a
//                                          lost agent job's side session stopped first); one
//                                          line an action (the dispatcher runs it each tick);
//                                          a wait is re-armed every time, never reported
//                                          lost, and told if its tell didn't run
//
// An agent job runs under a runner of this file's (`job.ts supervise <id>`), every other job, a
// wait included, under jobs' own of the same name.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startAgent, stopLostAgent, stopSide, superviseAgent } from "./job-agent.ts";
import { tick } from "./job-tick.ts";
import { declare, sameWatch, told } from "./job-watch-rules.ts";
import {
  JOB_USAGE,
  JobRefusal,
  claimRecord,
  jobState,
  jobsDir,
  liveWait,
  newId,
  newRecord,
  readRecord,
  readRecords,
  runToExit,
  runnerAlive,
  spawnRunner,
  stopJob,
  writeRecord,
} from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import { callerIdName, callerOwner, checkoutOf, mainCheckout } from "../shared/checkout.ts";
const require = createRequire(import.meta.url);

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

/** The commit CWD's checkout has checked out (`HEAD`), or null outside a repo. */
function headOf(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The branch CWD's checkout has checked out, or null (detached, outside a repo). */
function branchOf(cwd: string) {
  const r = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * `watch`: a wait (job-watch.ts `declare`). Attaches to a live twin (`sameWatch`: same
 * condition, role and note, also one whose runner is lost), else writes the record (its
 * id, owner and checkout the declarer's, as `start`'s; its `cwd` the main checkout) and
 * starts its runner there, so removing the declarer's worktree leaves the wait running.
 */
export function startWatch(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): { id: string; attached: boolean } {
  const top = mainCheckout(cwd);
  if (!top) throw new JobRefusal("job watch: not in a git repo");
  const main = realpathSync(top);
  const head = headOf(cwd);
  const checkout = checkoutOf(cwd);
  const d = declare(args, { main, checkout, branch: branchOf(cwd), head });
  const dir = jobsDir(env, cwd);
  const twin = readRecords(dir).find((r: JobRecord) => sameWatch(r, jobState(r, runnerAlive(r)), d));
  if (twin) return { id: twin.id, attached: true };
  const id = newId(callerIdName(env, cwd), new Date());
  writeRecord(dir, {
    ...newRecord({
      id,
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: callerOwner(env, cwd),
      now: new Date(),
      then: d.then,
      rearm: d.rearm,
      head,
      watch: d.watch,
      about: `for ${d.watch.condition}, tell ${d.watch.tell}`,
    }),
    ...(d.topic ? { topic: d.topic } : {}),
    checkout,
  });
  spawnRunner(dir, id, env, d.cwd);
  return { id, attached: false };
}

/**
 * `watch --stop-for <session>` / `--stop-from <worktree>`: stops each live wait that
 * tells SESSION (job-watch `told`), or whose record's `checkout` is WORKTREE exactly (a
 * realpath when it exists); `stop` prints a line for each.
 */
export function stopWatches(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const [flag, value] = args;
  if (!value || args.length > 2) throw new JobRefusal(USAGE);
  const dir = jobsDir(env, cwd);
  const stateOf = (r: JobRecord) => jobState(r, runnerAlive(r));
  const records = readRecords(dir);
  let picked;
  if (flag === "--stop-for") picked = told(records, value, stateOf);
  else {
    let where = resolve(cwd, value);
    try {
      where = realpathSync(where);
    } catch {
      // gone already: its path as given
    }
    picked = records.filter((r: JobRecord) => r.watch && r.checkout === where && liveWait(r, stateOf(r)));
  }
  for (const r of picked) stopJob(r.id, { env, cwd, out });
}

/** Whether the caller keeps the one wait (sessions/wait-words.ts); never where only the job modules are copied. */
export function oneWait(env: Record<string, string | undefined>, cwd: string): boolean {
  const file = fileURLToPath(new URL("../sessions/wait-words.ts", import.meta.url));
  if (!existsSync(file)) return false;
  return (require(file) as typeof import("../sessions/wait-words.ts")).keepsOneWait(env, cwd);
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
    case "watch": {
      if (args[0] === "--stop-for" || args[0] === "--stop-from") {
        stopWatches(args, env, cwd, out);
        return 0;
      }
      const { id, attached } = startWatch(args, env, cwd);
      if (attached) console.error(`job ${id} (already running: attached)`);
      out(`${id}\nrun \`risa ${oneWait(env, cwd) ? "wait any" : `job wait ${id}`}\` in the background\n`);
      return 0;
    }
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
